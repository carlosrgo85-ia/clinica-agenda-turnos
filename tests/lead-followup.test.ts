import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLAN_FEATURES } from "../src/config/plan-features";
import { prisma } from "../src/db/client";
import { runLeadFollowUp } from "../src/jobs/lead-followup";
import { createCampaign } from "../src/services/campaigns";
import { encryptToken } from "../src/services/crypto";
import {
  buildLeadFollowUpText,
  isValidLeadFollowUpAfterMinutes,
  isValidLeadFollowUpAttempts,
  isValidLeadFollowUpIntervalMinutes,
  nextLeadFollowUpAt,
} from "../src/services/lead-follow-up";
import { parseAgentResponse } from "../src/services/claude";
import { purgeAuditForClinics } from "./helpers/audit";

/**
 * Seguimiento a quien escribió por su cuenta y dejó de contestar: texto libre dentro de la ventana de 24 h, configurable,
 * con tope y con la pregunta de si prefiere que dejemos de escribirle. Contra el Postgres local.
 */

const MIN = 60_000;
const HORA = 60 * MIN;
/** Mediodía UTC: dentro del horario de la clínica (9 a 18). */
const AHORA = new Date("2030-06-12T12:00:00.000Z");
const hace = (min: number) => new Date(AHORA.getTime() - min * MIN);
const clinicIds: string[] = [];
let telefono = 5491100003000;
const send = vi.fn();
const deps = { send: send as never };

async function planPlus() {
  return prisma.plan.upsert({
    where: { name: "Test seguimiento interesados" },
    update: { features: [PLAN_FEATURES.LEAD_FOLLOWUP] },
    create: { name: "Test seguimiento interesados", description: "t", features: [PLAN_FEATURES.LEAD_FOLLOWUP] },
  });
}

async function crearClinica(o?: Partial<{ leadFollowUpMaxAttempts: number; leadFollowUpAfterMinutes: number; leadFollowUpIntervalMinutes: number; timezone: string; sinPlan: boolean }>) {
  const plan = o?.sinPlan ? null : await planPlus();
  const clinic = await prisma.clinic.create({
    data: {
      name: `Clínica interesados ${Date.now()}-${Math.random()}`,
      whatsappPhoneNumberId: `li-${Date.now()}-${Math.random()}`,
      whatsappTokenEncrypted: encryptToken("test"),
      email: "test@example.com",
      timezone: o?.timezone ?? "UTC",
      planId: plan?.id,
      services: "x",
      leadFollowUpMaxAttempts: o?.leadFollowUpMaxAttempts ?? 2,
      leadFollowUpAfterMinutes: o?.leadFollowUpAfterMinutes ?? 90,
      leadFollowUpIntervalMinutes: o?.leadFollowUpIntervalMinutes ?? 120,
      professionals: { create: [{ name: "Gómez" }] },
      rooms: { create: [{ name: "Sala 1" }] },
    },
    include: { professionals: true, rooms: true },
  });
  clinicIds.push(clinic.id);
  return clinic;
}
type Clinica = Awaited<ReturnType<typeof crearClinica>>;

/** Una conversación: la persona escribió hace `minutos` y el asistente le contestó (salvo `sinRespuesta`). */
async function interesado(
  c: Clinica,
  o?: { minutos?: number; stage?: "nuevo_contacto" | "interesado" | "turno_agendado" | "atendido"; count?: number; ultimoSeguimientoHace?: number | null; optOut?: boolean; phone?: string; sinRespuesta?: boolean }
) {
  const phone = o?.phone ?? String(telefono++);
  const minutos = o?.minutos ?? 100;
  const patient = await prisma.patient.create({
    data: {
      clinicId: c.id, phone, name: "María López", stage: o?.stage ?? "interesado", outreachOptOut: o?.optOut ?? false,
      leadFollowUpCount: o?.count ?? 0, leadFollowUpAt: o?.ultimoSeguimientoHace == null ? null : hace(o.ultimoSeguimientoHace),
    },
  });
  await prisma.conversationMessage.create({ data: { clinicId: c.id, patientPhone: phone, role: "patient", content: "Hola, quiero una cita", createdAt: hace(minutos) } });
  if (!o?.sinRespuesta) {
    await prisma.conversationMessage.create({ data: { clinicId: c.id, patientPhone: phone, role: "assistant", content: "Claro, ¿qué día le queda bien?", createdAt: hace(minutos - 1) } });
  }
  if (o?.ultimoSeguimientoHace != null) {
    await prisma.conversationMessage.create({ data: { clinicId: c.id, patientPhone: phone, role: "assistant", content: "seguimiento previo", createdAt: hace(o.ultimoSeguimientoHace) } });
  }
  return { patient, phone };
}
const recargar = (id: string) => prisma.patient.findUniqueOrThrow({ where: { id } });

beforeEach(() => {
  send.mockReset();
  send.mockResolvedValue(undefined);
});

afterEach(async () => {
  await purgeAuditForClinics(clinicIds);
  for (const id of clinicIds) {
    await prisma.systemEvent.deleteMany({ where: { clinicId: id } });
    await prisma.conversationMessage.deleteMany({ where: { clinicId: id } });
    await prisma.pendingInboundMessage.deleteMany({ where: { clinicId: id } });
    await prisma.escalation.deleteMany({ where: { clinicId: id } });
    await prisma.appointment.deleteMany({ where: { clinicId: id } });
    await prisma.campaignLead.deleteMany({ where: { clinicId: id } });
    await prisma.campaign.deleteMany({ where: { clinicId: id } });
    await prisma.service.deleteMany({ where: { clinicId: id } });
    await prisma.patient.deleteMany({ where: { clinicId: id } });
    await prisma.room.deleteMany({ where: { clinicId: id } });
    await prisma.professional.deleteMany({ where: { clinicId: id } });
    await prisma.clinic.delete({ where: { id } });
  }
  clinicIds.length = 0;
});

describe("reglas de tiempo", () => {
  const cfg = { maxAttempts: 2, afterMinutes: 90, intervalMinutes: 120 };
  it("el primero a los X minutos de su último mensaje; el siguiente, Y minutos después del último seguimiento", () => {
    expect(nextLeadFollowUpAt({ lastInboundAt: hace(10), count: 0, lastFollowUpAt: null }, cfg)?.getTime()).toBe(hace(10).getTime() + 90 * MIN);
    expect(nextLeadFollowUpAt({ lastInboundAt: hace(300), count: 1, lastFollowUpAt: hace(10) }, cfg)?.getTime()).toBe(hace(10).getTime() + 120 * MIN);
  });
  it("si la persona escribió después del último seguimiento, el conteo arranca de cero", () => {
    expect(nextLeadFollowUpAt({ lastInboundAt: hace(5), count: 2, lastFollowUpAt: hace(60) }, cfg)?.getTime()).toBe(hace(5).getTime() + 90 * MIN);
  });
  it("se agotan los intentos, o 0 intentos = apagado", () => {
    expect(nextLeadFollowUpAt({ lastInboundAt: hace(300), count: 2, lastFollowUpAt: hace(10) }, cfg)).toBeNull();
    expect(nextLeadFollowUpAt({ lastInboundAt: hace(300), count: 0, lastFollowUpAt: null }, { ...cfg, maxAttempts: 0 })).toBeNull();
  });
  it("no se programa un seguimiento que caería cuando la ventana de 24 h ya no alcanza", () => {
    // Escribió hace 22 h; el siguiente tocaría a las 24 h: ya no se le puede escribir sin plantilla.
    expect(nextLeadFollowUpAt({ lastInboundAt: hace(22 * 60), count: 1, lastFollowUpAt: hace(10) }, { ...cfg, intervalMinutes: 720 })).toBeNull();
  });
});

describe("validación y texto", () => {
  it("rangos", () => {
    expect(isValidLeadFollowUpAttempts(0)).toBe(true);
    expect(isValidLeadFollowUpAttempts(5)).toBe(true);
    expect(isValidLeadFollowUpAttempts(6)).toBe(false);
    expect(isValidLeadFollowUpAttempts(1.5)).toBe(false);
    expect(isValidLeadFollowUpAfterMinutes(14)).toBe(false);
    expect(isValidLeadFollowUpAfterMinutes(90)).toBe(true);
    expect(isValidLeadFollowUpIntervalMinutes(29)).toBe(false);
    expect(isValidLeadFollowUpIntervalMinutes("120")).toBe(false);
  });
  it("el primer texto no pregunta si deja de escribirle; desde el segundo, sí; siempre de usted", () => {
    const uno = buildLeadFollowUpText({ firstName: "María", clinicName: "Clínica Sol", attempt: 1 });
    const dos = buildLeadFollowUpText({ firstName: null, clinicName: "Clínica Sol", attempt: 2 });
    expect(uno).toContain("María");
    expect(uno).not.toContain("dejemos de escribirle");
    expect(dos).toContain("¿Prefiere que dejemos de escribirle?");
    expect(`${uno} ${dos}`).not.toMatch(/\b(puedes|podés|tienes|querés)\b/i);
  });
  it("el modelo puede marcar dejar_de_contactar; si falta, es false", () => {
    const base = { intent: "otro", respuesta_al_paciente: "ok", requiere_horarios_disponibles: false, confirmacion_explicita: false, escalar_a_humano: false };
    expect(parseAgentResponse(JSON.stringify({ ...base, dejar_de_contactar: true }))?.dejar_de_contactar).toBe(true);
    expect(parseAgentResponse(JSON.stringify(base))?.dejar_de_contactar).toBe(false);
    expect(parseAgentResponse(JSON.stringify({ ...base, dejar_de_contactar: "sí" }))?.dejar_de_contactar).toBe(false);
  });
});

describe("el job", () => {
  it("le escribe a quien dejó de contestar pasado el tiempo configurado, y lo deja en el historial y el contador", async () => {
    const c = await crearClinica();
    const { patient, phone } = await interesado(c, { minutos: 100 });
    expect(await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] })).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1]).toBe(phone);
    expect(send.mock.calls[0][2]).toContain("María");
    const p = await recargar(patient.id);
    expect(p.leadFollowUpCount).toBe(1);
    const historial = await prisma.conversationMessage.findMany({ where: { clinicId: c.id, patientPhone: phone }, orderBy: { createdAt: "desc" } });
    expect(historial[0].role).toBe("assistant");
    const auditoria = await prisma.auditLog.findMany({ where: { clinicId: c.id, action: "patient.lead_followup_sent" } });
    expect(auditoria).toHaveLength(1);
    expect(JSON.stringify(auditoria[0].details)).not.toContain(phone);
  });

  it("todavía no pasó el tiempo: no escribe", async () => {
    const c = await crearClinica();
    await interesado(c, { minutos: 60 });
    await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] });
    expect(send).not.toHaveBeenCalled();
  });

  it("respeta el tiempo configurado de cada clínica", async () => {
    const c = await crearClinica({ leadFollowUpAfterMinutes: 30 });
    await interesado(c, { minutos: 40 });
    expect(await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] })).toBe(1);
  });

  it("sin la función en el plan no escribe", async () => {
    const c = await crearClinica({ sinPlan: true });
    await interesado(c, { minutos: 200 });
    expect(await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] })).toBe(0);
  });

  it("0 intentos = apagado", async () => {
    const c = await crearClinica({ leadFollowUpMaxAttempts: 0 });
    await interesado(c, { minutos: 200 });
    expect(await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] })).toBe(0);
  });

  it("el segundo intento pregunta si prefiere que dejemos de escribirle y no pasa del tope", async () => {
    const c = await crearClinica({ leadFollowUpMaxAttempts: 2 });
    const { patient } = await interesado(c, { minutos: 300, count: 1, ultimoSeguimientoHace: 130 });
    expect(await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] })).toBe(1);
    expect(send.mock.calls[0][2]).toContain("dejemos de escribirle");
    expect((await recargar(patient.id)).leadFollowUpCount).toBe(2);
    // Un tercero ya no sale.
    send.mockClear();
    const despues = new Date(AHORA.getTime() + 5 * HORA);
    expect(await runLeadFollowUp(despues, deps, { clinicIds: [c.id] })).toBe(0);
  });

  it("no manda dos veces si corre otra vez enseguida", async () => {
    const c = await crearClinica();
    await interesado(c, { minutos: 100 });
    await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] });
    await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("no le escribe pasada la ventana de 24 horas", async () => {
    const c = await crearClinica();
    await interesado(c, { minutos: 24 * 60 + 10 });
    await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] });
    expect(send).not.toHaveBeenCalled();
  });

  it("no le escribe a quien pidió que no lo contacten, ya tiene cita, ya fue atendido, tiene una derivación o es del chat de pruebas", async () => {
    const c = await crearClinica();
    await interesado(c, { optOut: true });
    await interesado(c, { stage: "atendido" });
    await interesado(c, { stage: "turno_agendado" });
    const conCita = await interesado(c);
    await prisma.appointment.create({
      data: {
        clinicId: c.id, patientId: conCita.patient.id, professionalId: c.professionals[0].id, roomId: c.rooms[0].id, service: "Limpieza", status: "confirmado",
        startTime: new Date(AHORA.getTime() + 24 * HORA), endTime: new Date(AHORA.getTime() + 25 * HORA),
      },
    });
    const derivada = await interesado(c);
    await prisma.escalation.create({
      data: { clinicId: c.id, patientId: derivada.patient.id, patientPhone: derivada.phone, reason: "otro", patientMessage: "x", summary: "x" },
    });
    await interesado(c, { phone: "prueba:usuario1" });
    await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] });
    expect(send).not.toHaveBeenCalled();
  });

  it("no le escribe si lo último de la conversación es de la persona (el turno está en curso) ni si tiene un mensaje en la cola", async () => {
    const c = await crearClinica();
    await interesado(c, { sinRespuesta: true });
    const enCola = await interesado(c);
    await prisma.pendingInboundMessage.create({ data: { clinicId: c.id, patientPhone: enCola.phone, text: "hola" } });
    await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] });
    expect(send).not.toHaveBeenCalled();
  });

  it("no pisa el seguimiento de campañas: quien tiene un contacto de campaña abierto no recibe este", async () => {
    const c = await crearClinica();
    const { phone } = await interesado(c);
    const servicio = await prisma.service.create({
      data: { clinicId: c.id, name: "Limpieza", durationMinutes: 30, professionals: { connect: [{ id: c.professionals[0].id }] } },
    });
    const r = await createCampaign(c.id, {
      name: "Verano", serviceId: servicio.id, triggers: [{ kind: "texto", value: "promoción de verano" }],
      followUpMaxAttempts: 2, followUpAfterHours: 24, followUpIntervalHours: 48,
    });
    if (!r.ok) throw new Error(r.message);
    await prisma.campaignLead.create({
      data: { clinicId: c.id, campaignId: r.value.id, patientPhone: phone, triggerKind: "texto", isNewContact: true, status: "abierto", firstMessageAt: hace(200), lastInboundAt: hace(100) },
    });
    await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] });
    expect(send).not.toHaveBeenCalled();
  });

  it("solo en el horario de la clínica", async () => {
    const c = await crearClinica({ timezone: "America/Mexico_City" }); // 12:00 UTC = 06:00 en México
    await interesado(c, { minutos: 100 });
    await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] });
    expect(send).not.toHaveBeenCalled();
  });

  it("si el envío falla, se libera el conteo, se corta la tanda y queda un solo evento", async () => {
    const c = await crearClinica();
    const a = await interesado(c);
    const b = await interesado(c);
    send.mockRejectedValue(new Error("Meta rechazó"));
    await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] });
    expect(send).toHaveBeenCalledTimes(1);
    expect((await recargar(a.patient.id)).leadFollowUpCount + (await recargar(b.patient.id)).leadFollowUpCount).toBe(0);
    expect(await prisma.systemEvent.count({ where: { clinicId: c.id } })).toBe(1);
  });

  it("si escribió de nuevo después del seguimiento, se le puede volver a escribir desde cero", async () => {
    const c = await crearClinica();
    const { patient } = await interesado(c, { minutos: 100, count: 2, ultimoSeguimientoHace: 300 });
    expect(await runLeadFollowUp(AHORA, deps, { clinicIds: [c.id] })).toBe(1);
    expect((await recargar(patient.id)).leadFollowUpCount).toBe(1);
  });
});
