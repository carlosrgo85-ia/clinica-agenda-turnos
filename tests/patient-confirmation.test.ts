import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { confirmAttendanceByPatient } from "../src/services/patient-confirmation";
import { purgeAuditForClinics } from "./helpers/audit";

/** «Confirmó asistencia»: solo una respuesta clara confirma, nunca cancela y queda registrado. */

const AHORA = new Date("2030-06-17T12:00:00.000Z");
const clinicIds: string[] = [];

async function escenario() {
  const clinic = await prisma.clinic.create({
    data: {
      name: `Clínica confirma ${Date.now()}-${Math.random()}`,
      whatsappPhoneNumberId: `cf-${Date.now()}-${Math.random()}`,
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
  const patient = await prisma.patient.create({
    data: { clinicId: clinic.id, phone: `5215${Math.floor(Math.random() * 1e9)}`, name: "Ana Pérez", stage: "turno_agendado" },
  });
  const cita = (horas: number, extra: object = {}) =>
    prisma.appointment.create({
      data: {
        clinicId: clinic.id, patientId: patient.id, professionalId: clinic.professionals[0].id, roomId: clinic.rooms[0].id,
        service: "Valoración", startTime: new Date(AHORA.getTime() + horas * 3_600_000), endTime: new Date(AHORA.getTime() + (horas + 0.5) * 3_600_000),
        status: "confirmado", ...extra,
      },
    });
  return { clinic, patient, cita };
}

afterEach(async () => {
  await purgeAuditForClinics(clinicIds);
  for (const id of clinicIds) {
    await prisma.appointment.deleteMany({ where: { clinicId: id } });
    await prisma.patient.deleteMany({ where: { clinicId: id } });
    await prisma.professional.deleteMany({ where: { clinicId: id } });
    await prisma.room.deleteMany({ where: { clinicId: id } });
    await prisma.clinic.delete({ where: { id } });
  }
  clinicIds.length = 0;
});

describe("confirmar asistencia por el paciente", () => {
  it("marca la cita, deja el evento, mueve la etapa y NO cambia el estado de la cita", async () => {
    const e = await escenario();
    const c = await e.cita(20);
    const r = await confirmAttendanceByPatient({ clinicId: e.clinic.id, patientIds: [e.patient.id], appointmentId: c.id, now: AHORA });
    expect(r.confirmedAppointmentIds).toEqual([c.id]);
    const despues = await prisma.appointment.findUniqueOrThrow({ where: { id: c.id } });
    expect(despues.confirmedByPatientAt).toEqual(AHORA);
    expect(despues.status).toBe("confirmado");
    expect(await prisma.appointmentEvent.count({ where: { appointmentId: c.id, type: "confirmada_por_paciente", actorKind: "paciente" } })).toBe(1);
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: e.patient.id } })).stage).toBe("turno_confirmado");
    expect(await prisma.auditLog.count({ where: { clinicId: e.clinic.id, action: "appointment.patient_confirm", origin: "whatsapp" } })).toBe(1);
  });

  it("es idempotente: confirmar dos veces no duplica el evento", async () => {
    const e = await escenario();
    const c = await e.cita(20);
    await confirmAttendanceByPatient({ clinicId: e.clinic.id, patientIds: [e.patient.id], appointmentId: c.id, now: AHORA });
    const otra = await confirmAttendanceByPatient({ clinicId: e.clinic.id, patientIds: [e.patient.id], appointmentId: c.id, now: AHORA });
    expect(otra.confirmedAppointmentIds).toEqual([]);
    expect(await prisma.appointmentEvent.count({ where: { appointmentId: c.id, type: "confirmada_por_paciente" } })).toBe(1);
  });

  it("sin id, confirma solo las próximas 72 h (las que pudieron recibir el recordatorio)", async () => {
    const e = await escenario();
    const cerca = await e.cita(20);
    const lejos = await e.cita(24 * 10);
    const r = await confirmAttendanceByPatient({ clinicId: e.clinic.id, patientIds: [e.patient.id], appointmentId: null, now: AHORA });
    expect(r.confirmedAppointmentIds).toEqual([cerca.id]);
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: lejos.id } })).confirmedByPatientAt).toBeNull();
  });

  it("no confirma una cita ajena, cancelada ni pasada", async () => {
    const e = await escenario();
    const otra = await escenario();
    const ajena = await otra.cita(20);
    const cancelada = await e.cita(20, { status: "cancelado" });
    const pasada = await e.cita(-5);
    const r = await confirmAttendanceByPatient({ clinicId: e.clinic.id, patientIds: [e.patient.id], appointmentId: ajena.id, now: AHORA });
    expect(r.confirmedAppointmentIds).toEqual([]);
    for (const id of [cancelada.id, pasada.id]) {
      const sinId = await confirmAttendanceByPatient({ clinicId: e.clinic.id, patientIds: [e.patient.id], appointmentId: id, now: AHORA });
      expect(sinId.confirmedAppointmentIds).toEqual([]);
    }
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: ajena.id } })).confirmedByPatientAt).toBeNull();
  });
});
