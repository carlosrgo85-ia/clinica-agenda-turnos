import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { markAppointmentNoShow, unmarkAppointmentNoShow } from "../src/services/no-show";
import { markAppointmentAttended, packageCapacity } from "../src/services/packages";
import { purgeAuditForClinics } from "./helpers/audit";

/** «No asistió»: solo desde que la cita empezó, no consume sesión, no pisa una asistencia confirmada y es reversible. */

const INICIO = new Date("2030-06-17T10:00:00.000Z");
const ANTES = new Date("2030-06-17T09:00:00.000Z");
const DESPUES = new Date("2030-06-17T11:00:00.000Z");
const clinicIds: string[] = [];

async function escenario(over?: { status?: "confirmado" | "cancelado" | "atendido"; conPaquete?: boolean }) {
  const clinic = await prisma.clinic.create({
    data: {
      name: `Clínica noshow ${Date.now()}-${Math.random()}`,
      whatsappPhoneNumberId: `ns-${Date.now()}-${Math.random()}`,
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
  const patient = await prisma.patient.create({ data: { clinicId: clinic.id, phone: `5215${Math.floor(Math.random() * 1e9)}`, name: "Ana Pérez" } });
  const pkg = over?.conPaquete
    ? await prisma.package.create({ data: { clinicId: clinic.id, patientId: patient.id, serviceName: "Láser", totalSessions: 3, usedSessions: 0 } })
    : null;
  const cita = await prisma.appointment.create({
    data: {
      clinicId: clinic.id, patientId: patient.id, professionalId: clinic.professionals[0].id, roomId: clinic.rooms[0].id,
      service: "Láser", startTime: INICIO, endTime: new Date(INICIO.getTime() + 30 * 60_000), status: over?.status ?? "confirmado", packageId: pkg?.id ?? null,
    },
  });
  return { clinic, patient, pkg, cita };
}

afterEach(async () => {
  await purgeAuditForClinics(clinicIds);
  for (const id of clinicIds) {
    await prisma.appointment.deleteMany({ where: { clinicId: id } });
    await prisma.package.deleteMany({ where: { clinicId: id } });
    await prisma.patient.deleteMany({ where: { clinicId: id } });
    await prisma.professional.deleteMany({ where: { clinicId: id } });
    await prisma.room.deleteMany({ where: { clinicId: id } });
    await prisma.clinic.delete({ where: { id } });
  }
  clinicIds.length = 0;
});

describe("marcar «no asistió»", () => {
  it("no se puede antes de la hora de la cita", async () => {
    const e = await escenario();
    const r = await markAppointmentNoShow({ clinicId: e.clinic.id, appointmentId: e.cita.id, userId: "u1", now: ANTES });
    expect(r).toMatchObject({ ok: false, reason: "todavia_no_es_la_hora" });
  });

  it("después de la hora: queda marcada, deja un evento y es idempotente", async () => {
    const e = await escenario();
    const r = await markAppointmentNoShow({ clinicId: e.clinic.id, appointmentId: e.cita.id, userId: "u1", now: DESPUES });
    expect(r).toMatchObject({ ok: true, yaEstabaMarcada: false });
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: e.cita.id } })).status).toBe("no_asistio");
    const ev = await prisma.appointmentEvent.findMany({ where: { appointmentId: e.cita.id, type: "no_asistio" } });
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ actorKind: "usuario", actorUserId: "u1" });
    expect(await markAppointmentNoShow({ clinicId: e.clinic.id, appointmentId: e.cita.id, userId: "u1", now: DESPUES })).toMatchObject({ ok: true, yaEstabaMarcada: true });
    expect(await prisma.appointmentEvent.count({ where: { appointmentId: e.cita.id, type: "no_asistio" } })).toBe(1);
  });

  it("no pisa una cancelada ni una asistencia confirmada por una persona; sí una «atendida» automática", async () => {
    const cancelada = await escenario({ status: "cancelado" });
    expect(await markAppointmentNoShow({ clinicId: cancelada.clinic.id, appointmentId: cancelada.cita.id, userId: "u", now: DESPUES })).toMatchObject({ ok: false, reason: "cita_cancelada" });

    const confirmada = await escenario();
    await markAppointmentAttended({ clinicId: confirmada.clinic.id, appointmentId: confirmada.cita.id, userId: "u", now: DESPUES });
    expect(await markAppointmentNoShow({ clinicId: confirmada.clinic.id, appointmentId: confirmada.cita.id, userId: "u", now: DESPUES })).toMatchObject({ ok: false, reason: "ya_atendida" });

    const automatica = await escenario({ status: "atendido" });
    const r = await markAppointmentNoShow({ clinicId: automatica.clinic.id, appointmentId: automatica.cita.id, userId: "u", now: DESPUES });
    expect(r.ok).toBe(true);
    const ev = await prisma.appointmentEvent.findFirstOrThrow({ where: { appointmentId: automatica.cita.id, type: "no_asistio" } });
    expect(ev.details).toMatchObject({ eraAutomaticaAtendida: true });
  });

  it("solo de esa clínica", async () => {
    const a = await escenario();
    const b = await escenario();
    expect(await markAppointmentNoShow({ clinicId: b.clinic.id, appointmentId: a.cita.id, userId: "u", now: DESPUES })).toMatchObject({ ok: false, reason: "no_encontrado" });
  });
});

describe("deshacer", () => {
  it("vuelve a confirmada y deja su evento; sin marca no hace nada", async () => {
    const e = await escenario();
    expect(await unmarkAppointmentNoShow({ clinicId: e.clinic.id, appointmentId: e.cita.id, userId: "u" })).toMatchObject({ ok: false, reason: "no_estaba_marcada" });
    await markAppointmentNoShow({ clinicId: e.clinic.id, appointmentId: e.cita.id, userId: "u", now: DESPUES });
    expect(await unmarkAppointmentNoShow({ clinicId: e.clinic.id, appointmentId: e.cita.id, userId: "u" })).toMatchObject({ ok: true });
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: e.cita.id } })).status).toBe("confirmado");
    expect(await prisma.appointmentEvent.count({ where: { appointmentId: e.cita.id, type: "no_asistio_deshecha" } })).toBe(1);
  });
});

describe("paquetes", () => {
  it("no consume la sesión y deja de reservarla; al deshacer vuelve a reservar", async () => {
    const e = await escenario({ conPaquete: true });
    const cap = () => prisma.package.findUniqueOrThrow({ where: { id: e.pkg!.id } }).then((p) => packageCapacity(prisma, p));
    expect(await cap()).toMatchObject({ used: 0, reserved: 1, available: 2 });
    await markAppointmentNoShow({ clinicId: e.clinic.id, appointmentId: e.cita.id, userId: "u", now: DESPUES });
    expect(await cap()).toMatchObject({ used: 0, reserved: 0, available: 3 });
    await unmarkAppointmentNoShow({ clinicId: e.clinic.id, appointmentId: e.cita.id, userId: "u" });
    expect(await cap()).toMatchObject({ used: 0, reserved: 1, available: 2 });
  });
});

describe("la etapa del CRM", () => {
  it("al marcar «No asistió» pasa a «no_asistio» (con auditoría) si no tiene otra cita por venir; al deshacer vuelve a «turno_agendado»", async () => {
    const e = await escenario();
    await prisma.patient.update({ where: { id: e.patient.id }, data: { stage: "turno_agendado" } });
    await markAppointmentNoShow({ clinicId: e.clinic.id, appointmentId: e.cita.id, userId: "u1", now: DESPUES });
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: e.patient.id } })).stage).toBe("no_asistio");
    const filas = await prisma.auditLog.findMany({ where: { clinicId: e.clinic.id, action: "patient.stage_change" } });
    expect(filas.map((f) => f.details)).toContainEqual({ desde: "turno_agendado", hasta: "no_asistio", motivo: "no_asistio" });

    await unmarkAppointmentNoShow({ clinicId: e.clinic.id, appointmentId: e.cita.id, userId: "u1" });
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: e.patient.id } })).stage).toBe("turno_agendado");
  });

  it("si ya tiene otra cita confirmada por venir, la etapa no cambia", async () => {
    const e = await escenario();
    await prisma.patient.update({ where: { id: e.patient.id }, data: { stage: "turno_agendado" } });
    await prisma.appointment.create({
      data: {
        clinicId: e.clinic.id, patientId: e.patient.id, professionalId: e.clinic.professionals[0].id, roomId: e.clinic.rooms[0].id,
        service: "Control", startTime: new Date("2030-07-01T10:00:00Z"), endTime: new Date("2030-07-01T10:30:00Z"), status: "confirmado",
      },
    });
    await markAppointmentNoShow({ clinicId: e.clinic.id, appointmentId: e.cita.id, userId: "u1", now: DESPUES });
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: e.patient.id } })).stage).toBe("turno_agendado");
  });

  it("no pisa etapas que no corresponden (interesado, cancelado)", async () => {
    const e = await escenario();
    await prisma.patient.update({ where: { id: e.patient.id }, data: { stage: "interesado" } });
    await markAppointmentNoShow({ clinicId: e.clinic.id, appointmentId: e.cita.id, userId: "u1", now: DESPUES });
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: e.patient.id } })).stage).toBe("interesado");
  });
});
