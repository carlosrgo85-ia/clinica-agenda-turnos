import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { confirmationDueTimes, isInSendWindow, isStageDue, isValidConfirmationFollowUps } from "../src/services/confirmation-cadence";

const sendTemplateMessage = vi.fn();
vi.mock("../src/services/whatsapp", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/whatsapp")>()),
  sendTemplateMessage: (...args: unknown[]) => sendTemplateMessage(...args),
}));

import { sendConfirmationFollowUps } from "../src/jobs/daily-reminders";

/** La cadencia de confirmación: reglas puras (horas fijas) y los mensajes 2 y 3 contra la base. */

const HORA = 3_600_000;
const iso = (s: string) => new Date(s);
const creds = { token: "t", phoneNumberId: "p" };
const clinicIds: string[] = [];

describe("reglas de la cadencia (UTC)", () => {
  const start = iso("2030-06-13T11:00:00Z"); // cita de mañana a las 11:00

  it("las horas fijas: 9:00 y 17:00 del día anterior, y la apertura del día de la cita (nunca antes de las 8:00)", () => {
    const due = confirmationDueTimes({ startTime: start, timezone: "UTC", openingMinute: 9 * 60 });
    expect(due[1].toISOString()).toBe("2030-06-12T09:00:00.000Z");
    expect(due[2].toISOString()).toBe("2030-06-12T17:00:00.000Z");
    expect(due[3].toISOString()).toBe("2030-06-13T09:00:00.000Z");
    expect(confirmationDueTimes({ startTime: start, timezone: "UTC", openingMinute: 6 * 60 })[3].toISOString()).toBe("2030-06-13T08:00:00.000Z");
    expect(confirmationDueTimes({ startTime: start, timezone: "UTC", openingMinute: null })[3].toISOString()).toBe("2030-06-13T08:00:00.000Z");
  });

  it("solo se escribe entre las 8 y las 18 de la clínica", () => {
    expect(isInSendWindow(iso("2030-06-12T07:59:00Z"), "UTC")).toBe(false);
    expect(isInSendWindow(iso("2030-06-12T08:00:00Z"), "UTC")).toBe(true);
    expect(isInSendWindow(iso("2030-06-12T17:59:00Z"), "UTC")).toBe(true);
    expect(isInSendWindow(iso("2030-06-12T18:00:00Z"), "UTC")).toBe(false);
    expect(isInSendWindow(iso("2030-06-12T16:00:00Z"), "America/Mexico_City")).toBe(true); // 10:00 allá
  });

  const base = { startTime: start, createdAt: iso("2030-06-01T00:00:00Z"), timezone: "UTC", openingMinute: 9 * 60 };
  it("el mensaje 1 no sale antes de su hora, ni con menos de 3 h de margen", () => {
    expect(isStageDue({ ...base, stage: 1, now: iso("2030-06-12T08:59:00Z"), previousSentAt: null })).toBe(false);
    expect(isStageDue({ ...base, stage: 1, now: iso("2030-06-12T09:00:00Z"), previousSentAt: null })).toBe(true);
    expect(isStageDue({ ...base, stage: 1, now: iso("2030-06-13T08:30:00Z"), previousSentAt: null })).toBe(false); // faltan 2 h 30
  });

  it("el mensaje 2 exige que el 1 haya salido hace 4 h o más, y solo sale la víspera, no el mismo día", () => {
    const m1 = iso("2030-06-12T09:00:00Z");
    expect(isStageDue({ ...base, stage: 2, now: iso("2030-06-12T17:00:00Z"), previousSentAt: null })).toBe(false);
    expect(isStageDue({ ...base, stage: 2, now: iso("2030-06-12T17:00:00Z"), previousSentAt: m1 })).toBe(true);
    expect(isStageDue({ ...base, stage: 2, now: iso("2030-06-12T17:00:00Z"), previousSentAt: iso("2030-06-12T15:00:00Z") })).toBe(false);
    expect(isStageDue({ ...base, stage: 2, now: iso("2030-06-12T16:59:00Z"), previousSentAt: m1 })).toBe(false);
    expect(isStageDue({ ...base, stage: 2, now: iso("2030-06-13T09:00:00Z"), previousSentAt: m1 })).toBe(false);
  });

  it("el mensaje 3 sale a la apertura del día de la cita y solo si faltan 2 h o más", () => {
    const m2 = iso("2030-06-12T17:00:00Z");
    expect(isStageDue({ ...base, stage: 3, now: iso("2030-06-13T08:59:00Z"), previousSentAt: m2 })).toBe(false);
    expect(isStageDue({ ...base, stage: 3, now: iso("2030-06-13T09:00:00Z"), previousSentAt: m2 })).toBe(true);
    expect(isStageDue({ ...base, stage: 3, now: iso("2030-06-13T09:00:00Z"), previousSentAt: null })).toBe(false);
    expect(isStageDue({ ...base, startTime: iso("2030-06-13T10:30:00Z"), stage: 3, now: iso("2030-06-13T09:00:00Z"), previousSentAt: m2 })).toBe(false); // faltan 1 h 30
  });

  it("el tope por clínica: entero de 0 a 2", () => {
    for (const v of [0, 1, 2]) expect(isValidConfirmationFollowUps(v)).toBe(true);
    for (const v of [-1, 3, 1.5, "1", null]) expect(isValidConfirmationFollowUps(v)).toBe(false);
  });
});

async function escenario(followUps: number) {
  const clinic = await prisma.clinic.create({
    data: {
      name: `Clínica cadencia ${Date.now()}-${Math.random()}`,
      whatsappPhoneNumberId: `cad-${Date.now()}-${Math.random()}`,
      whatsappTokenEncrypted: encryptToken("t"),
      email: "t@example.com",
      timezone: "UTC",
      services: "x",
      confirmationFollowUps: followUps,
      professionals: { create: [{ name: "López" }] },
      rooms: { create: [{ name: "Sala 1" }] },
      workingHours: { create: ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"].map((weekday) => ({ weekday: weekday as never, startMinute: 9 * 60, endMinute: 18 * 60 })) },
    },
    include: { professionals: true, rooms: true },
  });
  clinicIds.push(clinic.id);
  return clinic;
}
let telefono = 5217700000000;
async function cita(clinic: Awaited<ReturnType<typeof escenario>>, start: Date, over: Record<string, unknown> = {}, patientOver: Record<string, unknown> = {}) {
  const patient = await prisma.patient.create({ data: { clinicId: clinic.id, phone: String(telefono++), name: "Ana Pérez", ...patientOver } });
  return prisma.appointment.create({
    data: {
      clinicId: clinic.id, patientId: patient.id, professionalId: clinic.professionals[0].id, roomId: clinic.rooms[0].id,
      service: "Valoración", startTime: start, endTime: new Date(start.getTime() + 30 * 60_000), status: "confirmado",
      reminder24SentAt: iso("2030-06-12T09:00:00Z"), ...over,
    },
    include: { patient: true },
  });
}

beforeEach(() => {
  sendTemplateMessage.mockReset();
  sendTemplateMessage.mockResolvedValue(undefined);
});
afterEach(async () => {
  for (const id of clinicIds) {
    await prisma.systemEvent.deleteMany({ where: { clinicId: id } });
    await prisma.conversationMessage.deleteMany({ where: { clinicId: id } });
    await prisma.appointment.deleteMany({ where: { clinicId: id } });
    await prisma.patient.deleteMany({ where: { clinicId: id } });
    await prisma.workingHours.deleteMany({ where: { clinicId: id } });
    await prisma.room.deleteMany({ where: { clinicId: id } });
    await prisma.professional.deleteMany({ where: { clinicId: id } });
    await prisma.clinic.delete({ where: { id } });
  }
  clinicIds.length = 0;
});

const START = iso("2030-06-13T11:00:00Z");
const TARDE = iso("2030-06-12T17:00:00Z");
const MANANA = iso("2030-06-13T09:00:00Z");

describe("mensajes 2 y 3 de confirmación", () => {
  it("con el tope en 0 (por defecto) no se manda nada", async () => {
    const c = await escenario(0);
    await cita(c, START);
    expect(await sendConfirmationFollowUps(c, creds, TARDE)).toEqual({ sent: 0, failed: 0 });
    expect(sendTemplateMessage).not.toHaveBeenCalled();
  });

  it("el 2 sale a las 17:00 del día anterior con [nombre, fecha, hora, profesional]; no se repite", async () => {
    const c = await escenario(2);
    const a = await cita(c, START);
    expect(await sendConfirmationFollowUps(c, creds, TARDE)).toEqual({ sent: 1, failed: 0 });
    expect(sendTemplateMessage).toHaveBeenCalledWith(creds, a.patient.phone, "confirmacion_pendiente", "es", ["Ana Pérez", "13/06/2030", "11:00", "López"]);
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: a.id } })).confirmNotice2SentAt).not.toBeNull();
    expect(await sendConfirmationFollowUps(c, creds, new Date(TARDE.getTime() + 5 * 60_000))).toEqual({ sent: 0, failed: 0 });
  });

  it("el 3 sale a la apertura del día de la cita con [nombre, hora, profesional], solo si salió el 2", async () => {
    const c = await escenario(2);
    const a = await cita(c, START, { confirmNotice2SentAt: TARDE });
    expect(await sendConfirmationFollowUps(c, creds, MANANA)).toEqual({ sent: 1, failed: 0 });
    expect(sendTemplateMessage).toHaveBeenCalledWith(creds, a.patient.phone, "recordatorio_cita_hoy", "es", ["Ana Pérez", "11:00", "López"]);
  });

  it("con el tope en 1 solo sale el 2, nunca el 3", async () => {
    const c = await escenario(1);
    await cita(c, START, { confirmNotice2SentAt: TARDE });
    expect(await sendConfirmationFollowUps(c, creds, MANANA)).toEqual({ sent: 0, failed: 0 });
  });

  it("no insiste a quien ya confirmó, a quien pidió no ser contactado ni a quien tiene las notificaciones apagadas", async () => {
    const c = await escenario(2);
    await cita(c, START, { confirmedByPatientAt: iso("2030-06-12T12:00:00Z") });
    await cita(c, START, {}, { outreachOptOut: true });
    await cita(c, START, {}, { notificationsOff: true });
    await cita(c, START, { status: "cancelado" });
    expect(await sendConfirmationFollowUps(c, creds, TARDE)).toEqual({ sent: 0, failed: 0 });
  });

  it("si el envío falla se libera la marca, se corta la tanda con UN evento y no se cancela nada", async () => {
    const c = await escenario(2);
    const a = await cita(c, START);
    const b = await cita(c, START);
    sendTemplateMessage.mockRejectedValue(new Error("plantilla sin aprobar"));
    const r = await sendConfirmationFollowUps(c, creds, TARDE);
    expect(r).toEqual({ sent: 0, failed: 1 });
    for (const id of [a.id, b.id]) {
      const despues = await prisma.appointment.findUniqueOrThrow({ where: { id } });
      expect(despues.confirmNotice2SentAt).toBeNull();
      expect(despues.status).toBe("confirmado");
    }
    expect(await prisma.systemEvent.count({ where: { clinicId: c.id, kind: "whatsapp_envio" } })).toBe(1);
  });
});
