import { Prisma, type ClinicBillingState } from "@prisma/client";
import { prisma } from "../db/client";
import { env } from "../config/env";
import { listPlatformAdminEmails } from "../repositories/platform-secrets.repository";
import { recordSystemAudit } from "./audit";
import { sendBillingNoticeEmail, sendCardExpiryEmail } from "./email";
import { describeError, recordSystemEvent, SYSTEM_EVENT_KINDS } from "./system-events";
import { CARD_EXPIRY_WARNING_DAYS, DAY_MS, OVERDUE_GRACE_DAYS, cardDaysLeft, cardExpiryKey, daysToNextCut, dunningStateFor, isBillable, noticeDue, type NoticeStage } from "./billing-rules";
import { clinicDateKey } from "./time";

/**
 * El ciclo de cobro de la membresía (2026-12-17). **Es independiente de la pasarela**: quien cobra (Stripe, Fintoc o una
 * transferencia registrada a mano) solo le avisa a este servicio «pagó» o «falló», y de ahí sale todo: el estado de la
 * clínica, los avisos y qué se apaga. Las reglas de plazos viven en `billing-rules.ts`.
 *
 * - `pago_fallido`: todo sigue funcionando, con avisos.
 * - `suspendida` (día 7): se apaga lo que INICIA la clínica (`listOutreachClinics()`); el asistente sigue contestando.
 * - `inactiva` (día 14): `Clinic.active` pasa a false. Al pagar se revierte, **solo si la inactivamos nosotros**.
 *
 * Todo evento de la pasarela es idempotente (`BillingEvent.providerEventId` único): un webhook repetido no se aplica dos veces.
 * **Nada de esto guarda datos de tarjeta ni de cuenta.**
 */

export interface BillingEventMeta {
  /** El id del evento en la pasarela. Sin él (un pago manual) no hay idempotencia por id. */
  providerEventId?: string | null;
  amount?: number | null;
  currency?: string | null;
  now?: Date;
}

export type BillingResult =
  | { ok: true; state: ClinicBillingState; duplicate?: false }
  | { ok: true; duplicate: true; state: ClinicBillingState }
  | { ok: false; reason: "clinica_no_encontrada" | "no_facturable" };

/** Registra el evento; devuelve false si ese `providerEventId` ya se había aplicado. */
async function registerEvent(
  tx: Prisma.TransactionClient,
  clinicId: string,
  kind: string,
  meta: BillingEventMeta,
  details?: Prisma.InputJsonValue
): Promise<boolean> {
  try {
    await tx.billingEvent.create({
      data: {
        clinicId,
        kind,
        providerEventId: meta.providerEventId ?? null,
        amount: meta.amount ?? null,
        currency: meta.currency ?? null,
        details: details ?? Prisma.JsonNull,
      },
    });
    return true;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return false;
    throw error;
  }
}

async function loadClinic(clinicId: string) {
  return prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { id: true, name: true, email: true, active: true, membershipPricing: true, billing: true },
  });
}

/** Un cobro falló. Arranca (o continúa) la racha: de `firstFailureAt` se cuentan los plazos. */
export async function recordPaymentFailed(clinicId: string, meta: BillingEventMeta = {}, provider?: string): Promise<BillingResult> {
  const now = meta.now ?? new Date();
  const clinic = await loadClinic(clinicId);
  if (!clinic) return { ok: false, reason: "clinica_no_encontrada" };
  if (!isBillable(clinic)) return { ok: false, reason: "no_facturable" };

  const result = await prisma.$transaction(async (tx) => {
    if (!(await registerEvent(tx, clinicId, "pago_fallido", meta))) {
      return { duplicate: true as const, state: clinic.billing?.state ?? ("sin_cobro" as ClinicBillingState) };
    }
    const actual = clinic.billing;
    // Una clínica ya suspendida o inactiva no «vuelve» a pago_fallido: la racha sigue donde estaba.
    const state: ClinicBillingState = actual && (actual.state === "suspendida" || actual.state === "inactiva") ? actual.state : "pago_fallido";
    await tx.clinicBilling.upsert({
      where: { clinicId },
      create: { clinicId, provider: provider ?? null, state, firstFailureAt: now, lastFailureAt: now, failureCount: 1 },
      update: {
        state,
        firstFailureAt: actual?.firstFailureAt ?? now,
        lastFailureAt: now,
        failureCount: { increment: 1 },
        ...(provider ? { provider } : {}),
      },
    });
    return { duplicate: false as const, state };
  });

  if (result.duplicate) return { ok: true, duplicate: true, state: result.state };
  await processClinicDunning(clinicId, now);
  const actualizada = await prisma.clinicBilling.findUnique({ where: { clinicId }, select: { state: true } });
  return { ok: true, state: actualizada?.state ?? result.state };
}

/**
 * Un cobro salió (o se registró un pago manual). Limpia la racha y **deshace lo que apagamos**: si la clínica estaba
 * inactiva por falta de pago, vuelve a estar activa; si estaba suspendida, se le devuelven los mensajes.
 */
export async function recordPaymentSucceeded(
  clinicId: string,
  meta: BillingEventMeta & {
    paidThrough?: Date | null;
    provider?: string;
    providerCustomerId?: string | null;
    providerSubscriptionId?: string | null;
    cardBrand?: string | null;
    cardLast4?: string | null;
    cardExpMonth?: number | null;
    cardExpYear?: number | null;
    /** Quién lo registró, si fue una persona (un pago manual). */
    byUserId?: string | null;
  } = {}
): Promise<BillingResult> {
  const clinic = await loadClinic(clinicId);
  if (!clinic) return { ok: false, reason: "clinica_no_encontrada" };
  if (!isBillable(clinic)) return { ok: false, reason: "no_facturable" };
  const eraInactivaPorNosotros = !!clinic.billing?.inactivatedAt;
  const estabaEn = clinic.billing?.state ?? "sin_cobro";

  const duplicado = await prisma.$transaction(async (tx) => {
    const kind = meta.provider === "manual" ? "pago_manual" : "pago_exitoso";
    if (!(await registerEvent(tx, clinicId, kind, meta, meta.byUserId ? { registradoPor: meta.byUserId } : undefined))) return true;
    const datos = {
      state: "al_corriente" as ClinicBillingState,
      firstFailureAt: null,
      lastFailureAt: null,
      failureCount: 0,
      suspendedAt: null,
      inactivatedAt: null,
      lastNoticeStage: null,
      lastNoticeAt: null,
      // «Pagado hasta» solo retrocede si una persona lo fija a mano: un aviso de la pasarela (un reenvío, un pago fuera de orden) nunca
      // lo adelanta hacia atrás, porque la red de seguridad marcaría como vencida a una clínica al corriente.
      ...(meta.paidThrough !== undefined
        ? {
            paidThrough:
              meta.provider === "manual" || !meta.paidThrough || !clinic.billing?.paidThrough || meta.paidThrough > clinic.billing.paidThrough
                ? meta.paidThrough
                : clinic.billing.paidThrough,
          }
        : {}),
      ...(meta.provider ? { provider: meta.provider } : {}),
      ...(meta.providerCustomerId !== undefined ? { providerCustomerId: meta.providerCustomerId } : {}),
      ...(meta.providerSubscriptionId !== undefined ? { providerSubscriptionId: meta.providerSubscriptionId } : {}),
      ...(meta.cardBrand !== undefined ? { cardBrand: meta.cardBrand } : {}),
      ...(meta.cardLast4 !== undefined ? { cardLast4: meta.cardLast4 } : {}),
      ...(meta.cardExpMonth !== undefined ? { cardExpMonth: meta.cardExpMonth } : {}),
      ...(meta.cardExpYear !== undefined ? { cardExpYear: meta.cardExpYear } : {}),
    };
    await tx.clinicBilling.upsert({ where: { clinicId }, create: { clinicId, ...datos }, update: datos });
    if (eraInactivaPorNosotros) {
      await tx.clinic.update({ where: { id: clinicId }, data: { active: true } });
      await registerEvent(tx, clinicId, "reactivacion", {}, { motivo: "pago" });
    }
    return false;
  });

  if (duplicado) return { ok: true, duplicate: true, state: clinic.billing?.state ?? "sin_cobro" };
  if (eraInactivaPorNosotros || estabaEn === "suspendida" || estabaEn === "pago_fallido") {
    await recordSystemAudit({
      origin: meta.byUserId ? "panel" : "sistema",
      userId: meta.byUserId ?? null,
      clinicId,
      action: "billing.recovered",
      resourceType: "ClinicBilling",
      resourceId: clinic.billing?.id ?? clinicId,
      details: { desde: estabaEn, reactivada: eraInactivaPorNosotros },
    });
  }
  return { ok: true, state: "al_corriente" };
}

export interface DunningDeps {
  sendNotice: typeof sendBillingNoticeEmail;
  listAdminEmails: () => Promise<string[]>;
}

const defaultDeps: DunningDeps = { sendNotice: sendBillingNoticeEmail, listAdminEmails: listPlatformAdminEmails };

export interface CardExpiryDeps {
  sendExpiry: typeof sendCardExpiryEmail;
  listAdminEmails: () => Promise<string[]>;
}
const defaultExpiryDeps: CardExpiryDeps = { sendExpiry: sendCardExpiryEmail, listAdminEmails: listPlatformAdminEmails };

/**
 * Avisa cuando la tarjeta registrada está a 30 días de vencer (o ya venció), ANTES de que falle un cobro. Se manda una vez por
 * vencimiento (`cardExpiryNoticeFor`): si la clínica cambia la tarjeta, el vencimiento nuevo es otro y el aviso queda disponible
 * para después. Solo se marca avisado si el correo salió. Devuelve a cuántas clínicas se les avisó.
 */
export async function warnExpiringCards(now = new Date(), deps: CardExpiryDeps = defaultExpiryDeps): Promise<number> {
  const filas = await prisma.clinicBilling.findMany({
    where: { providerSubscriptionId: { not: null }, cardExpMonth: { not: null }, cardExpYear: { not: null }, state: { not: "inactiva" } },
    select: { clinicId: true, cardExpMonth: true, cardExpYear: true, cardExpiryNoticeFor: true },
  });
  let avisadas = 0;
  for (const f of filas) {
    try {
      const dias = cardDaysLeft(f.cardExpMonth!, f.cardExpYear!, now);
      const clave = cardExpiryKey(f.cardExpMonth!, f.cardExpYear!);
      if (dias === null || dias > CARD_EXPIRY_WARNING_DAYS || f.cardExpiryNoticeFor === clave) continue;
      const clinic = await prisma.clinic.findUnique({ where: { id: f.clinicId }, select: { id: true, name: true, email: true } });
      if (!clinic) continue;
      await deps.sendExpiry({
        clinicName: clinic.name,
        to: [clinic.email],
        cc: await deps.listAdminEmails(),
        vence: `${String(f.cardExpMonth).padStart(2, "0")}/${f.cardExpYear}`,
        diasRestantes: dias,
        cambiarUrl: env.stripe.portalLoginUrl ?? `${env.frontendUrl}/app/configuration`,
      });
      await prisma.clinicBilling.update({ where: { clinicId: f.clinicId }, data: { cardExpiryNoticeFor: clave } });
      avisadas++;
    } catch (error) {
      console.error(`No se pudo avisar del vencimiento de la tarjeta de la clínica ${f.clinicId}:`, describeError(error));
      await recordSystemEvent({
        kind: SYSTEM_EVENT_KINDS.CORREO_ENVIO,
        clinicId: f.clinicId,
        message: `Aviso de tarjeta por vencer no enviado: ${describeError(error)}`,
      });
    }
  }
  return avisadas;
}

/**
 * Lleva a una clínica con un cobro fallido al estado que le corresponde por el tiempo transcurrido (suspender, inactivar) y
 * manda el aviso que toque. Se llama al fallar un cobro y desde el job diario; es seguro repetirla.
 */
export async function processClinicDunning(clinicId: string, now = new Date(), deps: DunningDeps = defaultDeps): Promise<void> {
  const clinic = await loadClinic(clinicId);
  const billing = clinic?.billing;
  if (!clinic || !billing || !billing.firstFailureAt || !isBillable(clinic)) return;
  if (billing.state === "al_corriente" || billing.state === "sin_cobro") return;

  const objetivo = dunningStateFor(billing.firstFailureAt, now);
  let estado: ClinicBillingState = billing.state;

  if (objetivo === "suspendida" && estado === "pago_fallido") {
    await prisma.$transaction(async (tx) => {
      await tx.clinicBilling.update({ where: { clinicId }, data: { state: "suspendida", suspendedAt: now } });
      await registerEvent(tx, clinicId, "suspension", {}, { dias: "7" });
    });
    estado = "suspendida";
    await auditar(clinic.id, billing.id, "billing.suspend");
  }
  if (objetivo === "inactiva" && estado !== "inactiva") {
    await prisma.$transaction(async (tx) => {
      await tx.clinicBilling.update({
        where: { clinicId },
        data: { state: "inactiva", suspendedAt: billing.suspendedAt ?? now, inactivatedAt: now },
      });
      // Solo la desactivamos si estaba activa: una clínica dada de baja por otro motivo no se toca ni se «reactiva» después.
      if (clinic.active) await tx.clinic.update({ where: { id: clinicId }, data: { active: false } });
      else await tx.clinicBilling.update({ where: { clinicId }, data: { inactivatedAt: null } });
      await registerEvent(tx, clinicId, "inactivacion", {}, { dias: "14" });
    });
    estado = "inactiva";
    await auditar(clinic.id, billing.id, "billing.inactivate");
  }

  const aviso = noticeDue(billing.firstFailureAt, billing.lastNoticeStage, billing.lastNoticeAt, now, (d) => clinicDateKey(d, env.platformTimezone));
  if (aviso) await sendNotice(clinic, aviso, billing.firstFailureAt, now, deps);
  void estado;
}

async function auditar(clinicId: string, billingId: string, action: string) {
  await recordSystemAudit({ origin: "sistema", clinicId, action, resourceType: "ClinicBilling", resourceId: billingId });
}

async function sendNotice(
  clinic: { id: string; name: string; email: string },
  stage: NoticeStage,
  firstFailureAt: Date,
  now: Date,
  deps: DunningDeps
) {
  try {
    const admins = await deps.listAdminEmails();
    await deps.sendNotice({
      clinicName: clinic.name,
      to: [clinic.email],
      cc: admins,
      stage,
      diasParaElCorte: daysToNextCut(firstFailureAt, now),
      billingUrl: `${env.frontendUrl}/app/configuration`,
    });
    // Solo se marca avisado si el correo salió: un SMTP caído se reintenta en la siguiente pasada.
    await prisma.clinicBilling.update({ where: { clinicId: clinic.id }, data: { lastNoticeStage: stage, lastNoticeAt: now } });
    await registerNotice(clinic.id, stage);
  } catch (error) {
    console.error(`No se pudo mandar el aviso de cobro (${stage}) a la clínica ${clinic.id}:`, describeError(error));
    await recordSystemEvent({
      kind: SYSTEM_EVENT_KINDS.CORREO_ENVIO,
      clinicId: clinic.id,
      message: `Aviso de cobro (${stage}) no enviado: ${describeError(error)}`,
    });
  }
}

async function registerNotice(clinicId: string, stage: NoticeStage) {
  await prisma.billingEvent.create({ data: { clinicId, kind: "aviso", details: { etapa: stage } } });
}

/**
 * La red de seguridad del cobro: una clínica «al corriente» cuyo «pagado hasta» ya pasó (más el margen) y de la que nadie avisó
 * un pago nuevo se trata como un cobro fallido. Cubre un webhook que no llegó y a quien paga por transferencia (nadie le
 * reporta a Pontic que NO pagó). Idempotente por clínica y por período vencido.
 */
export async function markOverdueClinics(now = new Date()): Promise<number> {
  const limite = new Date(now.getTime() - OVERDUE_GRACE_DAYS * DAY_MS);
  const vencidas = await prisma.clinicBilling.findMany({
    where: { state: "al_corriente", paidThrough: { not: null, lt: limite } },
    select: { clinicId: true, paidThrough: true },
  });
  let marcadas = 0;
  for (const v of vencidas) {
    try {
      const r = await recordPaymentFailed(v.clinicId, { providerEventId: `vencido-${v.clinicId}-${v.paidThrough!.toISOString()}`, now });
      if (r.ok && !r.duplicate) marcadas++;
    } catch (error) {
      console.error(`Error marcando vencida la clínica ${v.clinicId}:`, describeError(error));
    }
  }
  return marcadas;
}

/** El job diario: avanza todas las clínicas con un cobro fallido. Una clínica con problemas no frena a las demás. */
export async function advanceAllDunning(now = new Date(), deps: DunningDeps = defaultDeps): Promise<number> {
  await markOverdueClinics(now);
  await warnExpiringCards(now);
  const pendientes = await prisma.clinicBilling.findMany({
    where: { state: { in: ["pago_fallido", "suspendida", "inactiva"] }, firstFailureAt: { not: null } },
    select: { clinicId: true },
  });
  let procesadas = 0;
  for (const { clinicId } of pendientes) {
    try {
      await processClinicDunning(clinicId, now, deps);
      procesadas++;
    } catch (error) {
      console.error(`Error avanzando el cobro de la clínica ${clinicId}:`, describeError(error));
    }
  }
  return procesadas;
}

/** Guarda con qué pasarela y con qué identificadores se cobra a la clínica. No cambia el estado del ciclo. */
export async function linkBillingProvider(
  clinicId: string,
  data: { provider: string; providerCustomerId?: string | null; providerSubscriptionId?: string | null }
): Promise<void> {
  const campos = {
    provider: data.provider,
    ...(data.providerCustomerId !== undefined ? { providerCustomerId: data.providerCustomerId } : {}),
    ...(data.providerSubscriptionId !== undefined ? { providerSubscriptionId: data.providerSubscriptionId } : {}),
  };
  await prisma.clinicBilling.upsert({ where: { clinicId }, create: { clinicId, ...campos }, update: campos });
}

/**
 * La suscripción se canceló en la pasarela. **No cambia el estado**: quien la canceló (la propia clínica desde el portal, o un
 * agotamiento de reintentos) ya no va a generar cobros, y la red de seguridad (`markOverdueClinics`) la marca cuando venza su
 * «pagado hasta». Solo queda el hecho en el historial y se suelta el identificador de la suscripción.
 */
export async function recordSubscriptionCanceled(clinicId: string, meta: BillingEventMeta = {}): Promise<BillingResult> {
  const clinic = await loadClinic(clinicId);
  if (!clinic) return { ok: false, reason: "clinica_no_encontrada" };
  const duplicado = await prisma.$transaction(async (tx) => {
    if (!(await registerEvent(tx, clinicId, "suscripcion_cancelada", meta))) return true;
    if (clinic.billing) await tx.clinicBilling.update({ where: { clinicId }, data: { providerSubscriptionId: null } });
    return false;
  });
  const state = clinic.billing?.state ?? "sin_cobro";
  return duplicado ? { ok: true, duplicate: true, state } : { ok: true, state };
}

/** Cuántos hechos importantes trae el resumen de la tarjeta de cobro; el resto se pide paginado. */
export const RECENT_EVENTS = 5;
const EVENTS_PAGE = 20;

const eventRow = (e: { id: string; kind: string; createdAt: Date; amount: Prisma.Decimal | null; currency: string | null }) => ({
  id: e.id,
  tipo: e.kind,
  en: e.createdAt,
  importe: e.amount ? Number(e.amount) : null,
  moneda: e.currency,
});

/**
 * El historial de cobro de una clínica, de lo más nuevo a lo más viejo y **paginado por cursor** (`siguiente`): crece sin límite
 * (hasta 14 avisos por cada racha de fallos) y no puede viajar entero. Sin `incluirAvisos` salen solo pagos, fallos y cambios de estado.
 * El cursor (`<fecha>_<id>`) desempata los hechos con la misma fecha, para que ninguno se repita ni se salte entre páginas.
 */
export async function listBillingEvents(clinicId: string, opts: { before?: string | null; limit?: number; incluirAvisos?: boolean } = {}) {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? EVENTS_PAGE), 1), 100);
  let cursor: Prisma.BillingEventWhereInput = {};
  if (opts.before) {
    const [iso, id] = opts.before.split("_");
    const fecha = new Date(iso);
    if (Number.isNaN(fecha.getTime()) || !id) return null;
    cursor = { OR: [{ createdAt: { lt: fecha } }, { createdAt: fecha, id: { lt: id } }] };
  }
  const filas = await prisma.billingEvent.findMany({
    where: { clinicId, ...(opts.incluirAvisos ? {} : { kind: { not: "aviso" } }), ...cursor },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
  });
  const pagina = filas.slice(0, limit);
  const ultimo = pagina[pagina.length - 1];
  return {
    eventos: pagina.map(eventRow),
    siguiente: filas.length > limit && ultimo ? `${ultimo.createdAt.toISOString()}_${ultimo.id}` : null,
  };
}

/**
 * Cómo va el cobro de una clínica, listo para mostrar. Lo usan plataforma (con todo el historial) y la propia clínica (sin él).
 * **Nunca incluye datos de tarjeta completos ni identificadores de la pasarela**: solo marca, últimos 4 y vencimiento.
 */
export async function getBillingView(clinicId: string, pasarelaConfigurada: boolean, now = new Date()) {
  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { id: true, active: true, membershipPricing: true, membershipCost: true, membershipCurrency: true, membershipBillingPeriod: true },
  });
  if (!clinic) return null;
  const [billing, eventos] = await Promise.all([
    prisma.clinicBilling.findUnique({ where: { clinicId } }),
    // Solo lo importante y pocos: los avisos diarios y el historial largo se piden aparte (`listBillingEvents`).
    prisma.billingEvent.findMany({ where: { clinicId, kind: { not: "aviso" } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: RECENT_EVENTS }),
  ]);
  return {
    cobrable: isBillable(clinic),
    pasarelaConfigurada,
    suscrita: !!billing?.providerSubscriptionId,
    estado: billing?.state ?? ("sin_cobro" as ClinicBillingState),
    proveedor: billing?.provider ?? null,
    tarjeta: billing?.cardLast4
      ? {
          marca: billing.cardBrand,
          ultimos4: billing.cardLast4,
          vence: billing.cardExpMonth && billing.cardExpYear ? `${String(billing.cardExpMonth).padStart(2, "0")}/${billing.cardExpYear}` : null,
        }
      : null,
    pagadoHasta: billing?.paidThrough ?? null,
    primerFalloEn: billing?.firstFailureAt ?? null,
    fallos: billing?.failureCount ?? 0,
    suspendidaEn: billing?.suspendedAt ?? null,
    inactivadaEn: billing?.inactivatedAt ?? null,
    proximoCorteEnDias: billing?.firstFailureAt ? daysToNextCut(billing.firstFailureAt, now) : null,
    monto: clinic.membershipCost ? { importe: Number(clinic.membershipCost), moneda: clinic.membershipCurrency, periodo: clinic.membershipBillingPeriod } : null,
    eventos: eventos.map(eventRow),
  };
}

/**
 * Anota un hecho del cobro que NO cambia el estado de la clínica: un reembolso, un contracargo, un pedido de autenticación al banco. Queda
 * en el historial para que plataforma lo vea. Idempotente por `providerEventId`. **No guarda datos de tarjeta ni de personas.**
 */
export async function recordBillingNote(
  clinicId: string,
  kind: "reembolso" | "contracargo" | "requiere_autenticacion",
  meta: BillingEventMeta = {}
): Promise<{ ok: true; duplicate: boolean } | { ok: false; reason: "clinica_no_encontrada" }> {
  if (!(await prisma.clinic.findUnique({ where: { id: clinicId }, select: { id: true } }))) return { ok: false, reason: "clinica_no_encontrada" };
  const nueva = await prisma.$transaction((tx) => registerEvent(tx, clinicId, kind, meta));
  return { ok: true, duplicate: !nueva };
}

/**
 * La tarjeta registrada cambió (la clínica la cambió en el portal, o el banco la renovó con el servicio de actualización automática). Sin
 * esto la tarjeta que se muestra —y el aviso de «vence pronto»— seguirían siendo los del último PAGO, hasta un mes después. Solo se
 * escribe (y se anota) si de verdad cambió: `customer.subscription.updated` llega por muchas razones.
 */
export async function recordCardChange(
  clinicId: string,
  card: { cardBrand?: string | null; cardLast4?: string | null; cardExpMonth?: number | null; cardExpYear?: number | null },
  meta: BillingEventMeta = {}
): Promise<{ changed: boolean }> {
  if (!card.cardLast4) return { changed: false };
  const billing = await prisma.clinicBilling.findUnique({ where: { clinicId } });
  if (!billing) return { changed: false };
  if (billing.cardLast4 === card.cardLast4 && billing.cardExpMonth === (card.cardExpMonth ?? null) && billing.cardExpYear === (card.cardExpYear ?? null)) {
    return { changed: false };
  }
  return prisma.$transaction(async (tx) => {
    if (!(await registerEvent(tx, clinicId, "tarjeta_actualizada", meta))) return { changed: false };
    await tx.clinicBilling.update({
      where: { clinicId },
      data: { cardBrand: card.cardBrand ?? null, cardLast4: card.cardLast4, cardExpMonth: card.cardExpMonth ?? null, cardExpYear: card.cardExpYear ?? null },
    });
    return { changed: true };
  });
}
