import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { advanceAllDunning, markOverdueClinics, processClinicDunning, recordPaymentFailed, recordPaymentSucceeded, type DunningDeps } from "../src/services/billing";
import { DAY_MS } from "../src/services/billing-rules";
import { clinicMayInitiateMessages, excludeOutreachSuspended } from "../src/repositories/clinics.repository";

/** Ciclo de cobro de la membresía contra el Postgres local, con la pasarela y el correo simulados. */

const clinicIds: string[] = [];
const enviados: { stage: string; to: string[]; cc?: string[] }[] = [];
let correoFalla = false;
const deps: DunningDeps = {
  sendNotice: async (p) => {
    if (correoFalla) throw new Error("SMTP caído");
    enviados.push({ stage: p.stage, to: p.to, cc: p.cc });
  },
  listAdminEmails: async () => ["admin@plataforma.test"],
};

const t0 = new Date("2026-03-01T10:00:00Z");
const despues = (dias: number) => new Date(t0.getTime() + dias * DAY_MS);

beforeEach(() => {
  enviados.length = 0;
  correoFalla = false;
});
afterEach(async () => {
  await prisma.billingEvent.deleteMany({ where: { clinicId: { in: clinicIds } } });
  await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
  clinicIds.length = 0;
});

async function clinica(over: { membershipPricing?: "lista" | "especial" | "exonerada" | null; active?: boolean } = {}) {
  const pricing = over.membershipPricing === undefined ? "especial" : over.membershipPricing;
  const c = await prisma.clinic.create({
    data: {
      name: `Clínica cobro ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      whatsappPhoneNumberId: String(Math.floor(1e14 + Math.random() * 9e14)),
      whatsappTokenEncrypted: encryptToken("t"),
      email: "clinica@cobro.test",
      timezone: "UTC",
      services: "x",
      active: over.active ?? true,
      ...(pricing === "exonerada"
        ? { membershipPricing: "exonerada" as const, membershipReason: "convenio" }
        : pricing
          ? { membershipPricing: pricing, membershipCost: 500, membershipCurrency: "MXN", membershipBillingPeriod: "mensual" as const, membershipReason: pricing === "especial" ? "pruebas" : null }
          : {}),
    },
  });
  clinicIds.push(c.id);
  return c;
}

const estado = async (id: string) => (await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: id } })).state;
const activa = async (id: string) => (await prisma.clinic.findUniqueOrThrow({ where: { id } })).active;

describe("un cobro falla", () => {
  it("pasa a pago_fallido, todo sigue funcionando y se manda el primer aviso", async () => {
    const c = await clinica();
    const r = await recordPaymentFailed(c.id, { providerEventId: "evt_1", now: t0 }, "stripe");
    expect(r).toMatchObject({ ok: true, state: "pago_fallido" });
    expect(await activa(c.id)).toBe(true);
    const b = await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } });
    expect(b.failureCount).toBe(1);
    expect(b.firstFailureAt?.toISOString()).toBe(t0.toISOString());
    expect(b.provider).toBe("stripe");
  });

  it("el mismo evento de la pasarela repetido no se aplica dos veces", async () => {
    const c = await clinica();
    await recordPaymentFailed(c.id, { providerEventId: "evt_dup", now: t0 });
    const otra = await recordPaymentFailed(c.id, { providerEventId: "evt_dup", now: despues(1) });
    expect(otra).toMatchObject({ ok: true, duplicate: true });
    const b = await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } });
    expect(b.failureCount).toBe(1);
    expect(b.firstFailureAt?.toISOString()).toBe(t0.toISOString());
  });

  it("los plazos se cuentan desde el PRIMER fallo aunque lleguen más reintentos fallidos", async () => {
    const c = await clinica();
    await recordPaymentFailed(c.id, { providerEventId: "a", now: t0 });
    await recordPaymentFailed(c.id, { providerEventId: "b", now: despues(3) });
    await recordPaymentFailed(c.id, { providerEventId: "c", now: despues(5) });
    const b = await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } });
    expect(b.failureCount).toBe(3);
    expect(b.firstFailureAt?.toISOString()).toBe(t0.toISOString());
  });

  it("una clínica exonerada o sin precio no entra al ciclo", async () => {
    for (const pricing of ["exonerada", null] as const) {
      const c = await clinica({ membershipPricing: pricing });
      expect(await recordPaymentFailed(c.id, { now: t0 })).toEqual({ ok: false, reason: "no_facturable" });
      expect(await prisma.clinicBilling.findUnique({ where: { clinicId: c.id } })).toBeNull();
    }
    expect(await recordPaymentFailed("no-existe")).toEqual({ ok: false, reason: "clinica_no_encontrada" });
  });
});

describe("el tiempo sin pago", () => {
  async function fallida() {
    const c = await clinica();
    await recordPaymentFailed(c.id, { providerEventId: `f-${c.id}`, now: t0 });
    return c;
  }

  it("a los 7 días se suspende lo que inicia la clínica, pero la clínica sigue activa", async () => {
    const c = await fallida();
    await processClinicDunning(c.id, despues(6), deps);
    expect(await estado(c.id)).toBe("pago_fallido");
    await processClinicDunning(c.id, despues(7), deps);
    expect(await estado(c.id)).toBe("suspendida");
    expect(await activa(c.id)).toBe(true);
    expect(await clinicMayInitiateMessages(c.id)).toBe(false);
  });

  it("a los 14 días la clínica queda inactiva", async () => {
    const c = await fallida();
    await processClinicDunning(c.id, despues(14), deps);
    expect(await estado(c.id)).toBe("inactiva");
    expect(await activa(c.id)).toBe(false);
    expect((await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } })).inactivatedAt).not.toBeNull();
  });

  it("las suspendidas salen de la lista de quienes pueden iniciar mensajes; las demás siguen", async () => {
    const buena = await clinica();
    const mala = await fallida();
    await processClinicDunning(mala.id, despues(8), deps);
    const lista = await excludeOutreachSuspended([{ id: buena.id }, { id: mala.id }]);
    expect(lista.map((c) => c.id)).toEqual([buena.id]);
  });

  it("repetir el job el mismo día no repite transiciones ni avisos", async () => {
    const c = await fallida();
    await processClinicDunning(c.id, despues(7), deps);
    await processClinicDunning(c.id, despues(7), deps);
    expect(enviados.map((e) => e.stage)).toEqual(["suspendida"]);
    const suspensiones = await prisma.billingEvent.count({ where: { clinicId: c.id, kind: "suspension" } });
    expect(suspensiones).toBe(1);
  });

  it("mientras no paga, se avisa todos los días; la inactivación se avisa una vez y después se calla", async () => {
    const c = await fallida();
    for (const dia of [0, 1, 2, 3, 4]) await processClinicDunning(c.id, despues(dia), deps);
    expect(enviados.map((e) => e.stage)).toEqual(["fallo", "fallo", "fallo", "fallo", "fallo"]);
    for (const dia of [5, 6, 7, 8]) await processClinicDunning(c.id, despues(dia), deps);
    expect(enviados.slice(5).map((e) => e.stage)).toEqual(["suspension_proxima", "suspension_proxima", "suspendida", "suspendida"]);
    enviados.length = 0;
    for (const dia of [12, 13, 14, 15, 16, 30]) await processClinicDunning(c.id, despues(dia), deps);
    expect(enviados.map((e) => e.stage)).toEqual(["inactivacion_proxima", "inactivacion_proxima", "inactiva"]);
  });

  it("todos los avisos van a la clínica con copia a los administradores", async () => {
    const c = await fallida();
    for (const dia of [0, 1, 14]) await processClinicDunning(c.id, despues(dia), deps);
    expect(enviados.every((e) => e.to[0] === "clinica@cobro.test" && e.cc?.[0] === "admin@plataforma.test")).toBe(true);
  });

  it("los avisos llegan a la clínica con copia a los administradores de la plataforma", async () => {
    const c = await fallida();
    await processClinicDunning(c.id, t0, deps);
    expect(enviados).toEqual([{ stage: "fallo", to: ["clinica@cobro.test"], cc: ["admin@plataforma.test"] }]);
  });

  it("si el correo no sale no se marca como avisado y se reintenta en la siguiente pasada", async () => {
    const c = await fallida();
    correoFalla = true;
    await processClinicDunning(c.id, despues(7), deps);
    expect(enviados).toHaveLength(0);
    expect((await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } })).lastNoticeStage).toBeNull();
    correoFalla = false;
    await processClinicDunning(c.id, despues(7), deps);
    expect(enviados.map((e) => e.stage)).toEqual(["suspendida"]);
  });

  it("el job diario recorre todas, y un aviso que no sale en una clínica no frena a las demás", async () => {
    const a = await fallida();
    const b = await fallida();
    const parcial: DunningDeps = {
      ...deps,
      sendNotice: async (p) => {
        if (p.clinicName.includes(a.name)) throw new Error("rebota");
        enviados.push({ stage: p.stage, to: p.to, cc: p.cc });
      },
    };
    await advanceAllDunning(despues(7), parcial);
    // Las dos pasaron a suspendida (la transición no depende del correo); solo la que no rebotó quedó avisada.
    expect(await estado(a.id)).toBe("suspendida");
    expect(await estado(b.id)).toBe("suspendida");
    expect((await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: a.id } })).lastNoticeStage).toBeNull();
    expect((await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: b.id } })).lastNoticeStage).toBe("suspendida");
  });

  it("una clínica dada de baja por otro motivo no se «reactiva» al pagar", async () => {
    const c = await clinica({ active: false });
    await recordPaymentFailed(c.id, { providerEventId: "x", now: t0 });
    await processClinicDunning(c.id, despues(14), deps);
    expect(await activa(c.id)).toBe(false);
    expect((await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } })).inactivatedAt).toBeNull();
    await recordPaymentSucceeded(c.id, { providerEventId: "ok", now: despues(15) });
    expect(await activa(c.id)).toBe(false);
  });
});

describe("la red de seguridad: pagos que vencieron sin que nadie avisara", () => {
  async function alCorriente(paidThrough: Date) {
    const c = await clinica();
    await recordPaymentSucceeded(c.id, { providerEventId: `ok-${c.id}`, paidThrough });
    return c;
  }

  it("una clínica al corriente cuyo «pagado hasta» ya pasó (con margen) se trata como cobro fallido", async () => {
    const c = await alCorriente(t0);
    expect(await markOverdueClinics(despues(1))).toBe(0); // dentro del margen de 2 días
    expect(await estado(c.id)).toBe("al_corriente");
    expect(await markOverdueClinics(despues(3))).toBeGreaterThanOrEqual(1);
    expect(await estado(c.id)).toBe("pago_fallido");
    const b = await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } });
    expect(b.firstFailureAt?.toISOString()).toBe(despues(3).toISOString());
  });

  it("es idempotente: repetirlo no suma fallos", async () => {
    const c = await alCorriente(t0);
    await markOverdueClinics(despues(3));
    await markOverdueClinics(despues(4));
    expect((await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } })).failureCount).toBe(1);
  });

  it("si el pago llega a tiempo (o se registra después) no se marca nada", async () => {
    const c = await alCorriente(despues(40));
    await markOverdueClinics(despues(3));
    expect(await estado(c.id)).toBe("al_corriente");
    await recordPaymentSucceeded(c.id, { providerEventId: "renovo", paidThrough: despues(70) });
    await markOverdueClinics(despues(45));
    expect(await estado(c.id)).toBe("al_corriente");
  });

  it("sin «pagado hasta» no hay nada que vencer", async () => {
    const c = await clinica();
    await recordPaymentSucceeded(c.id, { providerEventId: "sin-fecha" });
    await markOverdueClinics(despues(400));
    expect(await estado(c.id)).toBe("al_corriente");
  });

  it("el job diario la corre antes de avanzar los plazos", async () => {
    const c = await alCorriente(t0);
    await advanceAllDunning(despues(3), deps);
    expect(await estado(c.id)).toBe("pago_fallido");
    expect(enviados.map((e) => e.stage)).toContain("fallo");
  });
});

describe("el pago llega", () => {
  it("devuelve a una clínica inactiva por falta de pago a activa y limpia la racha", async () => {
    const c = await clinica();
    await recordPaymentFailed(c.id, { providerEventId: "f", now: t0 });
    await processClinicDunning(c.id, despues(15), deps);
    expect(await activa(c.id)).toBe(false);

    const r = await recordPaymentSucceeded(c.id, { providerEventId: "p", provider: "stripe", paidThrough: despues(45), cardBrand: "visa", cardLast4: "4242" });
    expect(r).toMatchObject({ ok: true, state: "al_corriente" });
    expect(await activa(c.id)).toBe(true);
    const b = await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } });
    expect(b).toMatchObject({ state: "al_corriente", firstFailureAt: null, failureCount: 0, inactivatedAt: null, suspendedAt: null, lastNoticeStage: null, cardLast4: "4242" });
    expect(await clinicMayInitiateMessages(c.id)).toBe(true);
  });

  it("al pagar estando suspendida se le devuelven los mensajes; una racha nueva arranca de cero", async () => {
    const c = await clinica();
    await recordPaymentFailed(c.id, { providerEventId: "f1", now: t0 });
    await processClinicDunning(c.id, despues(8), deps);
    await recordPaymentSucceeded(c.id, { providerEventId: "p1" });
    expect(await clinicMayInitiateMessages(c.id)).toBe(true);
    await recordPaymentFailed(c.id, { providerEventId: "f2", now: despues(40) });
    const b = await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } });
    expect(b.state).toBe("pago_fallido");
    expect(b.firstFailureAt?.toISOString()).toBe(despues(40).toISOString());
  });

  it("un pago repetido no hace nada, y un pago manual queda en el historial con quién lo registró", async () => {
    const c = await clinica();
    await recordPaymentSucceeded(c.id, { providerEventId: "dup" });
    expect(await recordPaymentSucceeded(c.id, { providerEventId: "dup" })).toMatchObject({ ok: true, duplicate: true });
    await recordPaymentSucceeded(c.id, { provider: "manual", paidThrough: despues(30), byUserId: "u-1" });
    const manual = await prisma.billingEvent.findFirstOrThrow({ where: { clinicId: c.id, kind: "pago_manual" } });
    expect(manual.details).toEqual({ registradoPor: "u-1" });
  });

  it("el historial no guarda datos de tarjeta", async () => {
    const c = await clinica();
    await recordPaymentSucceeded(c.id, { providerEventId: "t", cardBrand: "visa", cardLast4: "4242" });
    const eventos = await prisma.billingEvent.findMany({ where: { clinicId: c.id } });
    expect(JSON.stringify(eventos)).not.toContain("4242");
  });
});
