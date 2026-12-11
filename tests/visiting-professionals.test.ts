import { afterEach, describe, expect, it } from "vitest";
import type { Clinic, Patient, Weekday } from "@prisma/client";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { findAvailableSlots } from "../src/services/availability-slots";
import { createAppointmentFromRequest } from "../src/services/booking";
import { listVisits, removeVisit, saveVisit } from "../src/services/visits";
import { checkWorkingHours } from "../src/services/working-hours";
import { clinicWallTimeToUtc } from "../src/services/time";

/**
 * Profesionales visitantes: solo atienden en las visitas programadas (una excepción de fecha suya con tramos), nunca
 * heredan el horario de la clínica, y el resto de los profesionales queda exactamente igual. Va contra el Postgres local.
 */

const LUNES = "2030-06-17";
const MARTES = "2030-06-18";
const DIAS: Weekday[] = ["lunes", "martes", "miercoles", "jueves", "viernes"];
const ANTES = new Date("2030-06-17T06:00:00.000Z");
const clinicIds: string[] = [];

async function escenario() {
  const clinic = await prisma.clinic.create({
    data: {
      name: `Clínica visitantes ${Date.now()}-${Math.random()}`,
      whatsappPhoneNumberId: `visit-${Date.now()}-${Math.random()}`,
      whatsappTokenEncrypted: encryptToken("test"),
      email: "test@example.com",
      timezone: "UTC",
      services: "Consulta",
      minLeadMinutes: 0,
      professionals: { create: [{ name: "Fijo" }, { name: "Visitante", visitingOnly: true }] },
      rooms: { create: [{ name: "Sala 1" }, { name: "Sala 2" }] },
      workingHours: {
        create: DIAS.flatMap((weekday) => [
          { weekday, startMinute: 9 * 60, endMinute: 13 * 60 },
          { weekday, startMinute: 14 * 60, endMinute: 18 * 60 },
        ]),
      },
    },
    include: { professionals: true, rooms: { orderBy: { name: "asc" } } },
  });
  clinicIds.push(clinic.id);
  const patient = await prisma.patient.create({ data: { clinicId: clinic.id, phone: `5491${Math.floor(Math.random() * 1e9)}`, name: "Paciente Test" } });
  const fijo = clinic.professionals.find((p) => p.name === "Fijo")!;
  const visitante = clinic.professionals.find((p) => p.name === "Visitante")!;
  return { clinic: clinic as Clinic, patient: patient as Patient, fijo, visitante, salas: clinic.rooms };
}

const visita = (e: Awaited<ReturnType<typeof escenario>>, dateKey: string, tramos: Array<[number, number]>, extra?: { roomId?: string; force?: boolean }) =>
  saveVisit({
    clinicId: e.clinic.id,
    professionalId: e.visitante.id,
    dateKey,
    tramos: tramos.map(([a, b]) => ({ startMinute: a * 60, endMinute: b * 60 })),
    timezone: "UTC",
    now: ANTES,
    ...extra,
  });

async function ofrecidos(e: Awaited<ReturnType<typeof escenario>>, dateKey: string) {
  const r = await findAvailableSlots({ clinic: e.clinic, fromDateKey: dateKey, days: 1, durationMinutes: 30, now: ANTES });
  return r.days.find((d) => d.dateKey === dateKey)?.slots ?? [];
}

afterEach(async () => {
  for (const id of clinicIds.splice(0)) {
    await prisma.appointment.deleteMany({ where: { clinicId: id } });
    await prisma.scheduleException.deleteMany({ where: { clinicId: id } });
    await prisma.calendarBlock.deleteMany({ where: { clinicId: id } });
    await prisma.patient.deleteMany({ where: { clinicId: id } });
    await prisma.workingHours.deleteMany({ where: { clinicId: id } });
    await prisma.professional.deleteMany({ where: { clinicId: id } });
    await prisma.room.deleteMany({ where: { clinicId: id } });
    await prisma.clinic.delete({ where: { id } }).catch(() => undefined);
  }
});

describe("el visitante solo atiende en sus visitas", () => {
  it("sin visita no se le ofrece nada (no hereda el horario de la clínica) y el profesional fijo queda igual", async () => {
    const e = await escenario();
    const slots = await ofrecidos(e, LUNES);
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots) expect(s.candidateProfessionalIds).not.toContain(e.visitante.id);
    expect(slots.some((s) => s.candidateProfessionalIds.includes(e.fijo.id))).toBe(true);
    // 09:00 a 17:30 con el de comida: el fijo sigue con el día completo de siempre.
    expect(slots.map((s) => s.time)).toContain("09:00");
    expect(slots.map((s) => s.time)).toContain("17:30");
  });

  it("con una visita se le ofrece solo dentro de ese tramo", async () => {
    const e = await escenario();
    expect((await visita(e, LUNES, [[10, 12]])).ok).toBe(true);
    const slots = await ofrecidos(e, LUNES);
    const delVisitante = slots.filter((s) => s.candidateProfessionalIds.includes(e.visitante.id)).map((s) => s.time);
    expect(delVisitante[0]).toBe("10:00");
    expect(delVisitante[delVisitante.length - 1]).toBe("11:30");
    expect(delVisitante).not.toContain("09:30");
    expect(delVisitante).not.toContain("12:00");
    // Otro día sin visita: nada.
    const martes = await ofrecidos(e, MARTES);
    expect(martes.some((s) => s.candidateProfessionalIds.includes(e.visitante.id))).toBe(false);
  });

  it("la visita no habilita nada fuera del horario de la clínica", async () => {
    const e = await escenario();
    await visita(e, LUNES, [[7, 9]]);
    const slots = await ofrecidos(e, LUNES);
    expect(slots.some((s) => s.candidateProfessionalIds.includes(e.visitante.id))).toBe(false);
  });

  it("al agendar: dentro de la visita sí, fuera no", async () => {
    const e = await escenario();
    await visita(e, LUNES, [[10, 12]]);
    const dentro = await createAppointmentFromRequest({
      clinic: e.clinic, patient: e.patient, requestedDate: LUNES, requestedTime: "10:30", requestedService: "consulta",
      requestedProfessionalId: e.visitante.id, now: ANTES,
    });
    expect(dentro.ok).toBe(true);
    const fuera = await createAppointmentFromRequest({
      clinic: e.clinic, patient: e.patient, requestedDate: LUNES, requestedTime: "15:00", requestedService: "consulta",
      requestedProfessionalId: e.visitante.id, now: ANTES,
    });
    expect(fuera.ok).toBe(false);
    const inicio = clinicWallTimeToUtc(LUNES, "15:00", "UTC")!;
    const v = await checkWorkingHours({ clinicId: e.clinic.id, clinicTimezone: "UTC", professionalId: e.visitante.id, start: inicio, end: new Date(inicio.getTime() + 1800_000) });
    expect(v).toMatchObject({ ok: false, reason: "profesional_fuera_de_horario" });
  });

  it("la visita puede traer un espacio, que manda sobre el habitual", async () => {
    const e = await escenario();
    await prisma.professional.update({ where: { id: e.visitante.id }, data: { preferredRoomId: e.salas[0].id } });
    await visita(e, LUNES, [[10, 12]], { roomId: e.salas[1].id });
    const r = await createAppointmentFromRequest({
      clinic: e.clinic, patient: e.patient, requestedDate: LUNES, requestedTime: "10:00", requestedService: "consulta",
      requestedProfessionalId: e.visitante.id, now: ANTES,
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.appointment.roomId).toBe(e.salas[1].id);
  });
});

describe("programar y quitar visitas", () => {
  it("solo para visitantes, con fecha futura, con tramos y con un espacio de la clínica", async () => {
    const e = await escenario();
    const aFijo = await saveVisit({ clinicId: e.clinic.id, professionalId: e.fijo.id, dateKey: LUNES, tramos: [{ startMinute: 600, endMinute: 720 }], timezone: "UTC", now: ANTES });
    expect(aFijo).toMatchObject({ ok: false, reason: "profesional_no_visitante" });
    expect(await saveVisit({ clinicId: e.clinic.id, professionalId: e.visitante.id, dateKey: "2030-06-10", tramos: [{ startMinute: 600, endMinute: 720 }], timezone: "UTC", now: ANTES })).toMatchObject({ reason: "fecha_en_el_pasado" });
    expect(await visita(e, LUNES, [])).toMatchObject({ reason: "sin_tramos" });
    expect(await visita(e, LUNES, [[10, 12]], { roomId: "no-existe" })).toMatchObject({ reason: "espacio_no_encontrado" });
  });

  it("acortar o quitar una visita con citas pide confirmación y nunca las cancela", async () => {
    const e = await escenario();
    await visita(e, LUNES, [[10, 12]]);
    const r = await createAppointmentFromRequest({
      clinic: e.clinic, patient: e.patient, requestedDate: LUNES, requestedTime: "11:00", requestedService: "consulta",
      requestedProfessionalId: e.visitante.id, now: ANTES,
    });
    expect(r.ok).toBe(true);

    const acortar = await visita(e, LUNES, [[10, 11]]);
    expect(acortar).toMatchObject({ ok: false, reason: "requiere_confirmacion", citasAfectadas: 1 });
    const quitar = await removeVisit({ clinicId: e.clinic.id, professionalId: e.visitante.id, dateKey: LUNES, timezone: "UTC" });
    expect(quitar).toMatchObject({ ok: false, reason: "requiere_confirmacion", citasAfectadas: 1 });

    expect((await visita(e, LUNES, [[10, 11]], { force: true })).ok).toBe(true);
    expect(await removeVisit({ clinicId: e.clinic.id, professionalId: e.visitante.id, dateKey: LUNES, timezone: "UTC", force: true })).toMatchObject({ ok: true });
    // La cita sigue confirmada: se trata aparte desde la Agenda.
    expect(await prisma.appointment.count({ where: { clinicId: e.clinic.id, status: "confirmado" } })).toBe(1);
  });

  it("se listan solo las de visitantes, y sin visitas de nadie no aparece nada", async () => {
    const e = await escenario();
    expect(await listVisits({ clinicId: e.clinic.id })).toEqual([]);
    await visita(e, LUNES, [[10, 12], [14, 16]]);
    const lista = await listVisits({ clinicId: e.clinic.id });
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({ professionalId: e.visitante.id, dateKey: LUNES });
    expect(lista[0].tramos.map((t) => t.desde)).toEqual(["10:00", "14:00"]);
  });
});

describe("el asistente sabe quiénes son visitantes", () => {
  it("el prompt lo dice solo si hay alguno, y manda a los horarios disponibles", async () => {
    const { buildSystemPrompt } = await import("../src/prompts/system-prompt");
    const clinic = { name: "RL", country: "MX", serviceNoun: "tratamiento", escalationCriteria: "x" };
    const con = buildSystemPrompt(clinic as never, { esPrimeraVez: false, workingHours: [], seguros: [], profesionales: ["Dr. Luna", "Dr. Paz"], profesionalesVisitantes: ["Dr. Paz"] } as never);
    expect(con).toContain("Profesionales visitantes: Dr. Paz");
    expect(con).toContain("atiende solo algunos días");
    const sin = buildSystemPrompt(clinic as never, { esPrimeraVez: false, workingHours: [], seguros: [], profesionales: ["Dr. Luna"] } as never);
    expect(sin).not.toContain("Profesionales visitantes");
  });
});
