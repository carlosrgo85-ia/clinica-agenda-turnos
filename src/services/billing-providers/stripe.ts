import Stripe from "stripe";
import { prisma } from "../../db/client";
import { env } from "../../config/env";
import { recordSystemAudit } from "../audit";
import { linkBillingProvider, recordBillingNote, recordCardChange, recordPaymentFailed, recordPaymentSucceeded, recordSubscriptionCanceled } from "../billing";
import { recordSystemEvent, SYSTEM_EVENT_KINDS } from "../system-events";
import { isBillable } from "../billing-rules";

/**
 * Stripe como pasarela del cobro de la membresía (2026-12-17). Todo lo que sabe de Stripe está acá: `services/billing.ts`
 * solo recibe «pagó» / «falló». **Pontic nunca ve ni guarda un número de tarjeta**: la clínica la registra en la página
 * alojada de Stripe (Checkout) y acá solo llegan identificadores, marca, últimos 4 dígitos y vencimiento.
 *
 * El modelo (decidido el 2026-12-17): suscripción con tarjeta guardada. Stripe cobra solo cada período y hace los
 * reintentos; nosotros reflejamos el resultado por webhook. **El primer cobro se hace al registrar la tarjeta**
 * (Checkout en modo suscripción sin período de prueba), así se sabe desde el primer día que funciona.
 */

export class StripeNotConfiguredError extends Error {
  constructor() {
    super("Stripe no está configurado en el servidor (falta STRIPE_SECRET_KEY).");
  }
}

let cached: { key: string; client: Stripe } | null = null;

/** El cliente de Stripe de verdad. Lanza `StripeNotConfiguredError` si no hay clave. */
export function getStripe(): Stripe {
  const key = env.stripe.secretKey;
  if (!key) throw new StripeNotConfiguredError();
  if (!cached || cached.key !== key) cached = { key, client: new Stripe(key) };
  return cached.client;
}

export const isStripeConfigured = () => !!env.stripe.secretKey;

const INTERVALO = { mensual: "month", anual: "year" } as const;

/** La tasa de IVA (16 %, no incluida en el precio): el precio de la membresía se cotiza SIN IVA. Se busca y, si no existe, se crea. */
async function ivaTaxRate(client: Stripe): Promise<string> {
  const tasas = await client.taxRates.list({ active: true, limit: 100 });
  const existente = tasas.data.find((t) => t.display_name === "IVA" && t.percentage === 16 && !t.inclusive);
  if (existente) return existente.id;
  const nueva = await client.taxRates.create({ display_name: "IVA", percentage: 16, inclusive: false, country: "MX", jurisdiction: "MX" });
  return nueva.id;
}

type BillableClinic = NonNullable<Awaited<ReturnType<typeof findClinic>>>;
const findClinic = (clinicId: string) => prisma.clinic.findUnique({ where: { id: clinicId }, include: { billing: true } });

async function loadBillable(
  clinicId: string
): Promise<{ clinic: BillableClinic; error?: undefined } | { clinic?: undefined; error: "clinica_no_encontrada" | "no_facturable" }> {
  const clinic = await findClinic(clinicId);
  if (!clinic) return { error: "clinica_no_encontrada" };
  if (!isBillable(clinic) || !clinic.membershipCost || !clinic.membershipCurrency || !clinic.membershipBillingPeriod) {
    return { error: "no_facturable" };
  }
  return { clinic };
}

async function ensureCustomer(client: Stripe, clinic: BillableClinic): Promise<string> {
  if (clinic.billing?.providerCustomerId) return clinic.billing.providerCustomerId;
  const customer = await client.customers.create({
    name: clinic.billingLegalName ?? clinic.name,
    email: clinic.billingEmail ?? clinic.email,
    metadata: { clinicId: clinic.id },
  });
  await linkBillingProvider(clinic.id, { provider: "stripe", providerCustomerId: customer.id });
  return customer.id;
}

export type LinkResult = { ok: true; url: string } | { ok: false; reason: "clinica_no_encontrada" | "no_facturable" | "ya_suscrita" | "sin_cliente" };

/**
 * El enlace para que la clínica registre su tarjeta y empiece a pagar. Cobra el primer período al instante. Vence a las 24 horas.
 * El monto sale de `Clinic.membershipCost` (copiado, sin IVA) y se le suma el 16 % de IVA.
 */
export async function createCheckoutLink(clinicId: string, client: Stripe = getStripe()): Promise<LinkResult> {
  const cargada = await loadBillable(clinicId);
  if (cargada.error) return { ok: false, reason: cargada.error };
  const { clinic } = cargada;
  if (clinic.billing?.providerSubscriptionId) return { ok: false, reason: "ya_suscrita" };

  const customer = await ensureCustomer(client, clinic);
  const tasa = await ivaTaxRate(client);
  const session = await client.checkout.sessions.create({
    mode: "subscription",
    customer,
    client_reference_id: clinic.id,
    allowed_payment_method_types: ["card"],
    payment_method_collection: "always",
    locale: "es",
    line_items: [
      {
        quantity: 1,
        tax_rates: [tasa],
        price_data: {
          currency: clinic.membershipCurrency!.toLowerCase(),
          unit_amount: Math.round(Number(clinic.membershipCost) * 100),
          recurring: { interval: INTERVALO[clinic.membershipBillingPeriod!] },
          product_data: { name: `Membresía de Pontic — ${clinic.name}` },
        },
      },
    ],
    metadata: { clinicId: clinic.id },
    subscription_data: { metadata: { clinicId: clinic.id } },
    success_url: `${env.frontendUrl}/app/configuration?cobro=ok`,
    cancel_url: `${env.frontendUrl}/app/configuration?cobro=cancelado`,
  });
  if (!session.url) throw new Error("Stripe no devolvió la dirección del pago.");
  return { ok: true, url: session.url };
}

/** El enlace al portal de Stripe donde la clínica cambia su tarjeta, ve sus facturas o cancela. Dura pocos minutos. */
export async function createPortalLink(clinicId: string, client: Stripe = getStripe()): Promise<LinkResult> {
  const billing = await prisma.clinicBilling.findUnique({ where: { clinicId } });
  if (!billing?.providerCustomerId) return { ok: false, reason: "sin_cliente" };
  const session = await client.billingPortal.sessions.create({
    customer: billing.providerCustomerId,
    return_url: `${env.frontendUrl}/app/configuration`,
  });
  return { ok: true, url: session.url };
}

// --- Webhook ---

export type WebhookOutcome = { handled: true; kind: string } | { handled: false; reason: string };

/** Verifica la firma del webhook contra el cuerpo CRUDO. Lanza si no es de Stripe. */
export function verifyWebhook(rawBody: Buffer | string, signature: string | undefined, client: Stripe = getStripe()): Stripe.Event {
  const secret = env.stripe.webhookSecret;
  if (!secret) throw new StripeNotConfiguredError();
  if (!signature) throw new Error("Falta la firma del webhook.");
  return client.webhooks.constructEvent(rawBody, signature, secret);
}

type StripeId = string | { id: string } | null | undefined;
const idOf = (v: StripeId): string | null => (typeof v === "string" ? v : (v?.id ?? null));

/** De qué clínica es un evento: primero el `clinicId` que dejamos en los metadatos; si no, el cliente de Stripe. */
async function clinicIdFor(metadata: Record<string, string> | null | undefined, customer: StripeId): Promise<string | null> {
  if (metadata?.clinicId) return metadata.clinicId;
  const customerId = idOf(customer);
  if (!customerId) return null;
  const billing = await prisma.clinicBilling.findFirst({ where: { providerCustomerId: customerId }, select: { clinicId: true } });
  return billing?.clinicId ?? null;
}

async function cardDetails(client: Stripe, subscriptionId: string | null) {
  if (!subscriptionId) return {};
  try {
    const sub = await client.subscriptions.retrieve(subscriptionId, { expand: ["default_payment_method"] });
    const pm = sub.default_payment_method;
    if (pm && typeof pm !== "string" && pm.card) {
      return { cardBrand: pm.card.brand, cardLast4: pm.card.last4, cardExpMonth: pm.card.exp_month, cardExpYear: pm.card.exp_year };
    }
  } catch (error) {
    // Los datos de la tarjeta son un extra para mostrar y avisar del vencimiento: sin ellos el pago igual se registra.
    console.error("No se pudieron leer los datos de la tarjeta en Stripe:", error instanceof Error ? error.message : error);
  }
  return {};
}

async function audit(clinicId: string, action: string, kind: string) {
  await recordSystemAudit({ origin: "sistema", clinicId, action, resourceType: "ClinicBilling", resourceId: clinicId, details: { evento: kind } });
}

/**
 * Aplica un evento de Stripe. **Idempotente**: el id del evento (`evt_…`) es la clave, así que un reintento del webhook no se
 * aplica dos veces. Lo que no reconoce o no es de una clínica de Pontic se ignora (y se responde 200 para que Stripe no insista).
 */
export async function handleStripeEvent(event: Stripe.Event, client: Stripe = getStripe()): Promise<WebhookOutcome> {
  switch (event.type) {
    case "checkout.session.completed": {
      const s = event.data.object;
      if (s.mode !== "subscription") return { handled: false, reason: "no_es_suscripcion" };
      const clinicId = await clinicIdFor(s.metadata, s.customer);
      if (!clinicId) return { handled: false, reason: "sin_clinica" };
      await linkBillingProvider(clinicId, { provider: "stripe", providerCustomerId: idOf(s.customer), providerSubscriptionId: idOf(s.subscription) });
      await audit(clinicId, "billing.subscribed", event.type);
      return { handled: true, kind: "suscripcion_creada" };
    }
    case "invoice.paid": {
      const inv = event.data.object;
      const details = inv.parent?.subscription_details;
      const clinicId = await clinicIdFor(details?.metadata, inv.customer);
      if (!clinicId) return { handled: false, reason: "sin_clinica" };
      const subscriptionId = idOf(details?.subscription);
      const finPeriodo = Math.max(0, ...inv.lines.data.map((l) => l.period?.end ?? 0));
      // **Solo una factura de la SUSCRIPCIÓN mueve «pagado hasta» y el enlace con la suscripción.** Una factura suelta (un cobro
      // aparte) también cuenta como pago, pero su período es «ahora»: usarlo retrocedería la fecha y la red de seguridad marcaría
      // como vencida a una clínica al corriente; y no trae suscripción, así que borraría la que ya tiene.
      const deLaSuscripcion = !!subscriptionId;
      const r = await recordPaymentSucceeded(clinicId, {
        providerEventId: event.id,
        provider: "stripe",
        providerCustomerId: idOf(inv.customer),
        ...(deLaSuscripcion ? { providerSubscriptionId: subscriptionId } : {}),
        ...(deLaSuscripcion && finPeriodo > 0 ? { paidThrough: new Date(finPeriodo * 1000) } : {}),
        amount: inv.amount_paid / 100,
        currency: inv.currency.toUpperCase(),
        ...(await cardDetails(client, subscriptionId)),
      });
      if (!r.ok) return { handled: false, reason: r.reason };
      if (!r.duplicate) await audit(clinicId, "billing.payment_event", event.type);
      return { handled: true, kind: "pago_exitoso" };
    }
    case "invoice.payment_failed": {
      const inv = event.data.object;
      const details = inv.parent?.subscription_details;
      const clinicId = await clinicIdFor(details?.metadata, inv.customer);
      if (!clinicId) return { handled: false, reason: "sin_clinica" };
      const r = await recordPaymentFailed(
        clinicId,
        { providerEventId: event.id, amount: inv.amount_due / 100, currency: inv.currency.toUpperCase() },
        "stripe"
      );
      if (!r.ok) return { handled: false, reason: r.reason };
      if (!r.duplicate) await audit(clinicId, "billing.payment_event", event.type);
      return { handled: true, kind: "pago_fallido" };
    }
    case "customer.subscription.deleted": {
      const sub = event.data.object;
      const clinicId = await clinicIdFor(sub.metadata, sub.customer);
      if (!clinicId) return { handled: false, reason: "sin_clinica" };
      const r = await recordSubscriptionCanceled(clinicId, { providerEventId: event.id });
      if (!r.ok) return { handled: false, reason: r.reason };
      if (!r.duplicate) await audit(clinicId, "billing.payment_event", event.type);
      return { handled: true, kind: "suscripcion_cancelada" };
    }
    case "customer.subscription.updated": {
      // Llega por muchas razones (cada renovación, un cambio de plan…). Solo interesa si cambió la TARJETA: la clínica la cambió en el portal.
      const sub = event.data.object;
      const clinicId = await clinicIdFor(sub.metadata, sub.customer);
      if (!clinicId) return { handled: false, reason: "sin_clinica" };
      const r = await recordCardChange(clinicId, await cardDetails(client, sub.id), { providerEventId: event.id });
      if (!r.changed) return { handled: false, reason: "sin_cambios" };
      await audit(clinicId, "billing.payment_event", event.type);
      return { handled: true, kind: "tarjeta_actualizada" };
    }
    case "payment_method.automatically_updated": {
      // El banco renovó la tarjeta sola (servicio de actualización automática): se vuelve a leer la tarjeta de la suscripción.
      const pm = event.data.object;
      const clinicId = await clinicIdFor(null, pm.customer);
      if (!clinicId) return { handled: false, reason: "sin_clinica" };
      const billing = await prisma.clinicBilling.findUnique({ where: { clinicId }, select: { providerSubscriptionId: true } });
      const r = await recordCardChange(clinicId, await cardDetails(client, billing?.providerSubscriptionId ?? null), { providerEventId: event.id });
      if (!r.changed) return { handled: false, reason: "sin_cambios" };
      await audit(clinicId, "billing.payment_event", event.type);
      return { handled: true, kind: "tarjeta_actualizada" };
    }
    case "invoice.payment_action_required": {
      // El banco pide que la persona confirme el cobro (autenticación 3-D Secure): Stripe le manda su propio correo. Queda anotado para verlo.
      const inv = event.data.object;
      const clinicId = await clinicIdFor(inv.parent?.subscription_details?.metadata, inv.customer);
      if (!clinicId) return { handled: false, reason: "sin_clinica" };
      const r = await recordBillingNote(clinicId, "requiere_autenticacion", { providerEventId: event.id, amount: inv.amount_due / 100, currency: inv.currency.toUpperCase() });
      return r.ok ? { handled: true, kind: "requiere_autenticacion" } : { handled: false, reason: r.reason };
    }
    case "charge.refunded": {
      const ch = event.data.object;
      const clinicId = await clinicIdFor(ch.metadata, ch.customer);
      if (!clinicId) return { handled: false, reason: "sin_clinica" };
      const r = await recordBillingNote(clinicId, "reembolso", { providerEventId: event.id, amount: ch.amount_refunded / 100, currency: ch.currency.toUpperCase() });
      return r.ok ? { handled: true, kind: "reembolso" } : { handled: false, reason: r.reason };
    }
    case "charge.dispute.created": {
      // Un contracargo: la clínica (o su banco) desconoce un cobro. Hay plazo para responder en Stripe, así que se avisa en Monitoreo.
      const d = event.data.object;
      const chargeId = idOf(d.charge as StripeId);
      const ch = chargeId ? await client.charges.retrieve(chargeId) : null;
      const clinicId = ch ? await clinicIdFor(ch.metadata, ch.customer) : null;
      if (!clinicId) return { handled: false, reason: "sin_clinica" };
      await recordBillingNote(clinicId, "contracargo", { providerEventId: event.id, amount: d.amount / 100, currency: d.currency.toUpperCase() });
      await recordSystemEvent({
        kind: SYSTEM_EVENT_KINDS.COBRO_WEBHOOK,
        clinicId,
        message: "Contracargo: una clínica desconoció un cobro de la membresía. Hay que responder la disputa en Stripe antes de la fecha límite.",
      });
      await audit(clinicId, "billing.payment_event", event.type);
      return { handled: true, kind: "contracargo" };
    }
    default:
      return { handled: false, reason: "evento_no_usado" };
  }
}
