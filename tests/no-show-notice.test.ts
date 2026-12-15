import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn());
vi.mock("../src/services/whatsapp", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/whatsapp")>();
  return { ...original, sendTemplateMessage: send, clinicWhatsAppCreds: () => ({ token: "t", phoneNumberId: "p" }) };
});

import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { notifyPatientOfNoShow } from "../src/services/patient-notifications";
import { renderTemplateBody } from "../src/services/whatsapp-templates";

/** Aviso al paciente que no asistió: un solo aviso por cita, respeta las preferencias del paciente y deja la conversación al día. */

const INICIO = new Date("2030-06-17T10:00:00.000Z");
const clinicIds: string[] = [];

async function escenario(o?: { status?: "no_asistio" | "confirmado"; patient?: Record<string, unknown> }) {
  const clinic = await prisma.clinic.create({
    data: {
      name: `Clínica aviso ${Date.now()}-${Math.random()}`,
      whatsappPhoneNumberId: `na-${Date.now()}-${Math.random()}`,
      whatsappTokenEncrypted: encryptToken("t"),
      email: "t@example.com",
      timezone: "UTC",
      services: "x",
      professionals: { create: [{ name: "Gómez" }] },
      rooms: { create: [{ name: "Sala 1" }] },
    },
    include: { professionals: true, rooms: true },
  });
  clinicIds.push(clinic.id);
  const patient = await prisma.patient.create({ data: { clinicId: clinic.id, phone: `5215${Math.floor(Math.random() * 1e9)}`, name: "Ana Pérez", firstName: "Ana", ...(o?.patient ?? {}) } });
  const cita = await prisma.appointment.create({
    data: {
      clinicId: clinic.id, patientId: patient.id, professionalId: clinic.professionals[0].id, roomId: clinic.rooms[0].id,
      service: "Limpieza", startTime: INICIO, endTime: new Date(INICIO.getTime() + 30 * 60_000), status: o?.status ?? "no_asistio",
    },
  });
  return { clinic, patient, cita };
}

beforeEach(() => {
  send.mockReset();
  send.mockResolvedValue(undefined);
});
afterEach(async () => {
  for (const id of clinicIds) {
    await prisma.systemEvent.deleteMany({ where: { clinicId: id } });
    await prisma.conversationMessage.deleteMany({ where: { clinicId: id } });
    await prisma.appointment.deleteMany({ where: { clinicId: id } });
    await prisma.patient.deleteMany({ where: { clinicId: id } });
    await prisma.professional.deleteMany({ where: { clinicId: id } });
    await prisma.room.deleteMany({ where: { clinicId: id } });
    await prisma.clinic.delete({ where: { id } });
  }
  clinicIds.length = 0;
});

describe("avisar al paciente que no asistió", () => {
  it("manda la plantilla con sus datos, deja la marca y lo guarda en la conversación; no se repite", async () => {
    const e = await escenario();
    const r = await notifyPatientOfNoShow({ clinic: e.clinic, appointmentId: e.cita.id });
    expect(r).toEqual({ enviado: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1]).toBe(e.patient.phone);
    expect(send.mock.calls[0][2]).toBe("cita_no_asistida");
    expect(send.mock.calls[0][4]).toEqual(["Ana", "Limpieza", "17/06/2030", e.clinic.name]);
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: e.cita.id } })).noShowNoticeSentAt).not.toBeNull();
    const msgs = await prisma.conversationMessage.findMany({ where: { clinicId: e.clinic.id, patientPhone: e.patient.phone } });
    expect(msgs[0].content).toBe(renderTemplateBody("cita_no_asistida", ["Ana", "Limpieza", "17/06/2030", e.clinic.name]));

    const otra = await notifyPatientOfNoShow({ clinic: e.clinic, appointmentId: e.cita.id });
    expect(otra).toMatchObject({ enviado: false });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("respeta «Sin notificaciones», «No contactar» y a quien no tiene WhatsApp; no manda si la cita no es un «no asistió»", async () => {
    for (const patient of [{ notificationsOff: true }, { outreachOptOut: true }, { phone: "sin-whatsapp:abc" }]) {
      const e = await escenario({ patient });
      expect(await notifyPatientOfNoShow({ clinic: e.clinic, appointmentId: e.cita.id })).toMatchObject({ enviado: false });
    }
    const confirmada = await escenario({ status: "confirmado" });
    expect(await notifyPatientOfNoShow({ clinic: confirmada.clinic, appointmentId: confirmada.cita.id })).toMatchObject({ enviado: false });
    expect(send).not.toHaveBeenCalled();
  });

  it("si ya tiene otra cita por venir (reagendó directo en la Agenda), no se le ofrece reagendar", async () => {
    const e = await escenario();
    await prisma.appointment.create({
      data: {
        clinicId: e.clinic.id, patientId: e.patient.id, professionalId: e.clinic.professionals[0].id, roomId: e.clinic.rooms[0].id,
        service: "Limpieza", startTime: new Date(Date.now() + 7 * 86_400_000), endTime: new Date(Date.now() + 7 * 86_400_000 + 30 * 60_000), status: "confirmado",
      },
    });
    const r = await notifyPatientOfNoShow({ clinic: e.clinic, appointmentId: e.cita.id });
    expect(r).toMatchObject({ enviado: false });
    expect((r as { motivo: string }).motivo).toMatch(/ya tiene otra cita/);
    expect(send).not.toHaveBeenCalled();
  });

  it("si el envío falla, se libera la marca (se puede reintentar) y queda en Monitoreo sin el teléfono", async () => {
    const e = await escenario();
    send.mockRejectedValueOnce(new Error(`Meta rechazó el número ${e.patient.phone}`));
    const r = await notifyPatientOfNoShow({ clinic: e.clinic, appointmentId: e.cita.id });
    expect(r).toMatchObject({ enviado: false });
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: e.cita.id } })).noShowNoticeSentAt).toBeNull();
    const ev = await prisma.systemEvent.findMany({ where: { clinicId: e.clinic.id, kind: "whatsapp_envio" } });
    expect(ev[0].message).not.toContain(e.patient.phone);
    expect(await notifyPatientOfNoShow({ clinic: e.clinic, appointmentId: e.cita.id })).toEqual({ enviado: true });
  });

  it("solo de esa clínica", async () => {
    const a = await escenario();
    const b = await escenario();
    expect(await notifyPatientOfNoShow({ clinic: b.clinic, appointmentId: a.cita.id })).toMatchObject({ enviado: false });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("la cuenta de inasistencias de la ficha", () => {
  it("cuenta solo las «no asistió» de esa persona", async () => {
    const { getPatientDetail } = await import("../src/services/patient-admin");
    const e = await escenario();
    await prisma.appointment.create({
      data: {
        clinicId: e.clinic.id, patientId: e.patient.id, professionalId: e.clinic.professionals[0].id, roomId: e.clinic.rooms[0].id,
        service: "Control", startTime: new Date("2030-07-01T10:00:00Z"), endTime: new Date("2030-07-01T10:30:00Z"), status: "confirmado",
      },
    });
    const d = await getPatientDetail({ clinicId: e.clinic.id, patientId: e.patient.id });
    expect(d.ok && d.value.paciente.noShows).toBe(1);
  });
});
