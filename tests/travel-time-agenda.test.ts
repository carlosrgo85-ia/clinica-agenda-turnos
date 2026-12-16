import { afterEach, describe, expect, it, vi } from "vitest";
import type { Weekday } from "@prisma/client";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { CLINIC_CALENDAR_INCLUDE } from "../src/services/calendar";
import type { ClinicWithCalendarAccount } from "../src/repositories/clinics.repository";
import { createManualAppointment } from "../src/services/appointment-admin";
import { findAvailableSlots } from "../src/services/availability-slots";
import { checkLink, linkProfessionals } from "../src/services/professional-links";

vi.mock("../src/services/professional-notifications", async (original) => ({
  ...(await original<typeof import("../src/services/professional-notifications")>()),
  notifyProfessionalOfAppointment: async () => undefined,
}));

/**
 * El mismo doctor en dos sedes del grupo: el asistente no ofrece el rato que no alcanza (regla DURA)
 * y la Agenda editable lo avisa como regla BLANDA que se puede confirmar.
 */

const DIAS: Weekday[] = ["lunes", "martes", "miercoles", "jueves", "viernes"];
const LUNES = "2030-06-17";
const ANTES = new Date("2030-06-17T06:00:00.000Z");
const clinicIds: string[] = [];
const groupIds: string[] = [];

async function sede(groupId: string) {
  const c = await prisma.clinic.create({
    data: {
      name: `Sede agenda ${Date.now()}-${Math.random()}`,
      whatsappPhoneNumberId: `trva-${Date.now()}-${Math.random()}`,
      whatsappTokenEncrypted: encryptToken("test"),
      email: "t@example.com",
      timezone: "UTC",
      services: "x",
      groupId,
      professionals: { create: [{ name: "Dra. Luna" }] },
      rooms: { create: [{ name: "Sala 1" }] },
      workingHours: { create: DIAS.map((weekday) => ({ weekday, startMinute: 9 * 60, endMinute: 18 * 60 })) },
    },
    include: { professionals: true, rooms: true },
  });
  clinicIds.push(c.id);
  const servicio = await prisma.service.create({
    data: { clinicId: c.id, name: "Limpieza", durationMinutes: 30, professionals: { connect: [{ id: c.professionals[0].id }] } },
  });
  const paciente = await prisma.patient.create({
    data: { clinicId: c.id, phone: `5491${Math.floor(Math.random() * 1e9)}`, name: "Paciente Uno" },
  });
  // Que no sea de primera vez.
  await prisma.appointment.create({
    data: {
      clinicId: c.id,
      patientId: paciente.id,
      professionalId: c.professionals[0].id,
      roomId: c.rooms[0].id,
      service: "Historial",
      startTime: new Date("2020-01-01T10:00:00.000Z"),
      endTime: new Date("2020-01-01T10:30:00.000Z"),
      status: "atendido",
    },
  });
  const clinic = (await prisma.clinic.findUniqueOrThrow({ where: { id: c.id }, include: CLINIC_CALENDAR_INCLUDE })) as ClinicWithCalendarAccount;
  return { clinic, pro: c.professionals[0], room: c.rooms[0], servicio, paciente };
}

async function escenario() {
  const group = await prisma.clinicGroup.create({ data: { name: `GA ${Math.random()}`, defaultTravelMinutes: 30 } });
  groupIds.push(group.id);
  const a = await sede(group.id);
  const b = await sede(group.id);
  const check = await checkLink({ clinicId: a.clinic.id, otherProfessionalId: b.pro.id, selfProfessionalId: a.pro.id, canAccessClinic: () => true });
  if (!check.ok) throw new Error(check.reason);
  await linkProfessionals({ selfProfessionalId: a.pro.id, otherProfessionalId: b.pro.id, groupId: group.id, otherPersonId: check.otherPersonId });
  // En B, de 10:00 a 11:00.
  await prisma.appointment.create({
    data: {
      clinicId: b.clinic.id,
      patientId: b.paciente.id,
      professionalId: b.pro.id,
      roomId: b.room.id,
      service: "Limpieza",
      startTime: new Date(`${LUNES}T10:00:00.000Z`),
      endTime: new Date(`${LUNES}T11:00:00.000Z`),
      status: "confirmado",
    },
  });
  return { a, b };
}

afterEach(async () => {
  await prisma.appointment.deleteMany({ where: { clinicId: { in: clinicIds } } });
  await prisma.patient.deleteMany({ where: { clinicId: { in: clinicIds } } });
  await prisma.service.deleteMany({ where: { clinicId: { in: clinicIds } } });
  await prisma.workingHours.deleteMany({ where: { clinicId: { in: clinicIds } } });
  await prisma.professional.updateMany({ where: { clinicId: { in: clinicIds } }, data: { personId: null } });
  await prisma.professional.deleteMany({ where: { clinicId: { in: clinicIds } } });
  await prisma.room.deleteMany({ where: { clinicId: { in: clinicIds } } });
  await prisma.professionalPerson.deleteMany({ where: { groupId: { in: groupIds } } });
  await prisma.clinic.updateMany({ where: { id: { in: clinicIds } }, data: { groupId: null } });
  await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
  await prisma.clinicGroup.deleteMany({ where: { id: { in: groupIds } } });
  clinicIds.length = groupIds.length = 0;
});

describe("el asistente (regla dura)", () => {
  it("no ofrece el rato de la otra sede ni el traslado, y sí el resto", async () => {
    const { a } = await escenario();
    const r = await findAvailableSlots({
      clinic: { id: a.clinic.id, timezone: "UTC", defaultAppointmentMinutes: 30 },
      fromDateKey: LUNES,
      days: 1,
      durationMinutes: 30,
      professionalId: a.pro.id,
      now: ANTES,
    });
    const horas = r.days[0].slots.map((s) => s.time);
    expect(horas).toContain("09:00"); // termina 09:30, justo cuando empieza el traslado
    expect(horas).not.toContain("09:15");
    expect(horas).not.toContain("10:00"); // en B
    expect(horas).not.toContain("11:15"); // todavía en traslado (11:00 + 30)
    expect(horas).toContain("11:30");
  });
});

describe("la Agenda editable (regla blanda)", () => {
  it("avisa «traslado_insuficiente» con la sede y deja confirmar", async () => {
    const { a, b } = await escenario();
    const pedido = {
      clinic: a.clinic,
      userId: "user-1",
      patientId: a.paciente.id,
      serviceId: a.servicio.id,
      professionalId: a.pro.id,
      date: LUNES,
      time: "11:15",
      now: ANTES,
    };
    const sin = await createManualAppointment(pedido);
    expect(sin).toMatchObject({ ok: false, reason: "requiere_confirmacion" });
    if (sin.ok || sin.reason !== "requiere_confirmacion") return;
    const v = sin.violations.find((x) => x.rule === "traslado_insuficiente");
    expect(v?.message).toContain(b.clinic.name);
    // Nunca el paciente ni el servicio de la otra sede.
    expect(v?.message).not.toContain("Paciente Uno");
    expect(await prisma.appointment.count({ where: { clinicId: a.clinic.id, source: "panel" } })).toBe(0);

    const con = await createManualAppointment({ ...pedido, force: true });
    expect(con.ok).toBe(true);
    if (con.ok) expect(con.appointment.forcedRules).toContain("traslado_insuficiente");

    // Con tiempo de sobra, sin aviso.
    const libre = await createManualAppointment({ ...pedido, time: "14:00" });
    expect(libre.ok).toBe(true);
  });
});
