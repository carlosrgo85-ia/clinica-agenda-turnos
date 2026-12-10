import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { purgeAuditForClinics } from "./helpers/audit";
import { BATCH_SIZE, MAX_ATTEMPTS, isGone, processPendingCalendarCleanup, type OrphanCleanupDeps } from "../src/jobs/calendar-orphan-cleanup";
import { encryptToken } from "../src/services/crypto";
import { SYSTEM_EVENT_KINDS } from "../src/services/system-events";

/**
 * La limpieza de los calendarios después de borrar citas directo en la base: borra el evento espejo, cancela la invitación (mismo UID), reintenta, no escribe datos
 * de pacientes y respeta las preferencias del profesional.
 */

const clinicIds: string[] = [];
const AHORA = new Date("2030-06-17T12:00:00.000Z");
const INICIO = new Date("2030-06-20T15:00:00.000Z");

afterAll(async () => {
  await purgeAuditForClinics(clinicIds);
  for (const clinicId of clinicIds) {
    await prisma.pendingCalendarCleanup.deleteMany({ where: { clinicId } });
    await prisma.systemEvent.deleteMany({ where: { clinicId } });
    await prisma.professional.deleteMany({ where: { clinicId } });
    await prisma.googleAccount.deleteMany({ where: { clinicId } });
    await prisma.clinic.delete({ where: { id: clinicId } }).catch(() => undefined);
  }
});

async function escenario(prof: { notifyByEmail?: boolean; contactEmail?: string | null; notifyOnCancel?: boolean; conCalendario?: boolean } = {}) {
  const clinic = await prisma.clinic.create({
    data: { name: `Clínica huérfanos ${Date.now()}-${Math.random()}`, whatsappPhoneNumberId: `co-${Date.now()}-${Math.random()}`, whatsappTokenEncrypted: encryptToken("t"), email: "c@x.test", timezone: "UTC", services: "x" },
  });
  clinicIds.push(clinic.id);
  const cuenta = await prisma.googleAccount.create({ data: { clinicId: clinic.id, email: "agenda@gmail.com", scope: "x", refreshTokenEncrypted: "x" } as never });
  const profesional = await prisma.professional.create({
    data: {
      clinicId: clinic.id, name: "Dra. Uno",
      contactEmail: prof.contactEmail === undefined ? "dr@x.test" : prof.contactEmail,
      notifyByEmail: prof.notifyByEmail ?? true,
      notifyOnCancel: prof.notifyOnCancel ?? true,
      ...(prof.conCalendario === false ? {} : { googleCalendarId: "cal-1", googleAccountId: cuenta.id }),
    },
  });
  const fila = (o: { googleEventId?: string | null; icsUid?: string | null } = {}) =>
    prisma.pendingCalendarCleanup.create({
      data: { clinicId: clinic.id, professionalId: profesional.id, googleEventId: o.googleEventId ?? null, icsUid: o.icsUid ?? null, startTime: INICIO, endTime: new Date(INICIO.getTime() + 1_800_000), service: "Limpieza" },
    });
  return { clinic, profesional, fila };
}

function deps(over: { removeFalla?: unknown; correoFalla?: boolean } = {}) {
  const llamadas = { borrados: [] as string[], cancelaciones: [] as Array<Record<string, unknown>> };
  const d: OrphanCleanupDeps = {
    removeMirror: async (_t, id) => {
      if (over.removeFalla) throw over.removeFalla;
      llamadas.borrados.push(id);
    },
    sendCancel: (async (p: Record<string, unknown>) => {
      if (over.correoFalla) throw new Error("SMTP caído");
      llamadas.cancelaciones.push(p);
    }) as never,
  };
  return { d, llamadas };
}

describe("limpieza de eventos huérfanos en los calendarios", () => {
  it("borra el evento espejo y cancela la invitación con el MISMO UID, sin datos de pacientes", async () => {
    const e = await escenario();
    const f = await e.fila({ googleEventId: "ev-1", icsUid: "uid-raiz" });
    const { d, llamadas } = deps();
    const r = await processPendingCalendarCleanup(AHORA, d);

    expect(r).toMatchObject({ hechas: 1, fallidas: 0 });
    expect(llamadas.borrados).toEqual(["ev-1"]);
    expect(llamadas.cancelaciones).toHaveLength(1);
    const mail = llamadas.cancelaciones[0];
    expect(mail).toMatchObject({ evento: "cancelada", appointmentId: "uid-raiz", to: "dr@x.test", service: "Limpieza", fecha: "2030-06-20", hora: "15:00" });
    // El correo sale con un texto genérico: la fila no guarda nombres.
    expect(String(mail.patientName)).toContain("limpieza de datos");
    expect((await prisma.pendingCalendarCleanup.findUniqueOrThrow({ where: { id: f.id } })).doneAt).not.toBeNull();
  });

  it("una fila solo con evento (cita pasada) no manda correo; una solo con invitación no toca el calendario", async () => {
    const e = await escenario();
    await e.fila({ googleEventId: "ev-pasada" });
    await e.fila({ icsUid: "uid-futura" });
    const { d, llamadas } = deps();
    await processPendingCalendarCleanup(AHORA, d);
    expect(llamadas.borrados).toEqual(["ev-pasada"]);
    expect(llamadas.cancelaciones.map((c) => c.appointmentId)).toEqual(["uid-futura"]);
  });

  it("un evento que ya no está (404 / 410) cuenta como hecho", async () => {
    const e = await escenario();
    const f = await e.fila({ googleEventId: "ev-ya-borrado" });
    const r = await processPendingCalendarCleanup(AHORA, deps({ removeFalla: Object.assign(new Error("Not Found"), { code: 404 }) }).d);
    expect(r.hechas).toBe(1);
    expect((await prisma.pendingCalendarCleanup.findUniqueOrThrow({ where: { id: f.id } })).doneAt).not.toBeNull();
    expect(isGone({ code: 410 })).toBe(true);
    expect(isGone({ response: { status: 404 } })).toBe(true);
    expect(isGone({ code: 500 })).toBe(false);
    expect(isGone(new Error("x"))).toBe(false);
  });

  it("si falla (Google o el correo) reintenta: suma un intento, guarda el error y no la da por hecha", async () => {
    const e = await escenario();
    const f = await e.fila({ googleEventId: "ev-x", icsUid: "uid-x" });
    const r = await processPendingCalendarCleanup(AHORA, deps({ correoFalla: true }).d);
    expect(r).toMatchObject({ hechas: 0, fallidas: 1, abandonadas: 0 });
    const fila = await prisma.pendingCalendarCleanup.findUniqueOrThrow({ where: { id: f.id } });
    expect(fila).toMatchObject({ attempts: 1, doneAt: null });
    expect(fila.lastError).toContain("SMTP caído");
    // Al reintentar con todo bien, termina.
    expect((await processPendingCalendarCleanup(AHORA, deps().d)).hechas).toBe(1);
  });

  it("al agotar los intentos deja UN evento en Monitoreo (sin datos de pacientes) y deja de reintentar", async () => {
    const e = await escenario();
    const f = await e.fila({ googleEventId: "ev-roto" });
    await prisma.pendingCalendarCleanup.update({ where: { id: f.id }, data: { attempts: MAX_ATTEMPTS - 1 } });
    const r = await processPendingCalendarCleanup(AHORA, deps({ removeFalla: new Error("Google caído") }).d);
    expect(r.abandonadas).toBe(1);
    const eventos = await prisma.systemEvent.findMany({ where: { clinicId: e.clinic.id, kind: SYSTEM_EVENT_KINDS.CRON_ERROR } });
    expect(eventos).toHaveLength(1);
    expect(eventos[0].message).toContain("hay que quitarlo a mano");
    // Ya no se vuelve a intentar.
    const { d, llamadas } = deps();
    await processPendingCalendarCleanup(AHORA, d);
    expect(llamadas.borrados).toHaveLength(0);
  });

  it("respeta al profesional: sin correo, con el aviso apagado o sin avisos de cancelación no se le escribe (el evento igual se borra)", async () => {
    for (const prof of [{ contactEmail: null }, { notifyByEmail: false }, { notifyOnCancel: false }]) {
      const e = await escenario(prof);
      await e.fila({ googleEventId: "ev-p", icsUid: "uid-p" });
      const { d, llamadas } = deps();
      await processPendingCalendarCleanup(AHORA, d);
      expect(llamadas.borrados).toEqual(["ev-p"]);
      expect(llamadas.cancelaciones, JSON.stringify(prof)).toHaveLength(0);
    }
  });

  it("sin calendario enlazado no hay evento que borrar, pero la fila se da por hecha", async () => {
    const e = await escenario({ conCalendario: false });
    const f = await e.fila({ googleEventId: "ev-sin-calendario" });
    const { d, llamadas } = deps();
    expect((await processPendingCalendarCleanup(AHORA, d)).hechas).toBe(1);
    expect(llamadas.borrados).toHaveLength(0);
    expect((await prisma.pendingCalendarCleanup.findUniqueOrThrow({ where: { id: f.id } })).doneAt).not.toBeNull();
  });

  it("si la clínica o el profesional ya no existen, la fila se da por hecha (no hay calendario que limpiar)", async () => {
    const fila = await prisma.pendingCalendarCleanup.create({
      data: { clinicId: "no-existe", professionalId: "no-existe", googleEventId: "ev-z", startTime: INICIO, endTime: INICIO, service: "x" },
    });
    expect((await processPendingCalendarCleanup(AHORA, deps().d)).hechas).toBeGreaterThanOrEqual(1);
    expect((await prisma.pendingCalendarCleanup.findUniqueOrThrow({ where: { id: fila.id } })).doneAt).not.toBeNull();
    await prisma.pendingCalendarCleanup.delete({ where: { id: fila.id } });
  });

  it("procesa por tandas y borra las filas hechas hace más de 30 días", async () => {
    expect(BATCH_SIZE).toBeGreaterThan(0);
    const e = await escenario();
    const vieja = await e.fila();
    await prisma.pendingCalendarCleanup.update({ where: { id: vieja.id }, data: { doneAt: new Date(AHORA.getTime() - 31 * 86_400_000) } });
    const reciente = await e.fila();
    await prisma.pendingCalendarCleanup.update({ where: { id: reciente.id }, data: { doneAt: new Date(AHORA.getTime() - 2 * 86_400_000) } });
    await processPendingCalendarCleanup(AHORA, deps().d);
    expect(await prisma.pendingCalendarCleanup.findUnique({ where: { id: vieja.id } })).toBeNull();
    expect(await prisma.pendingCalendarCleanup.findUnique({ where: { id: reciente.id } })).not.toBeNull();
  });
});
