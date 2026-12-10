import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { purgeAuditForClinics } from "./helpers/audit";
import { encryptToken } from "../src/services/crypto";
import { CLEANUP_ACTOR, previewClinicCleanup, runClinicCleanup, type CleanupDeps } from "../src/services/clinic-cleanup";

/**
 * La limpieza de todos los pacientes de una clínica con sus citas. Lo que se prueba: que la simulación no escriba, que el seguro del nombre funcione,
 * que NO toque otra clínica, que las citas futuras se cancelen por la vía normal y los eventos del calendario se retiren, y el orden (la lista de espera primero).
 */

const clinicIds: string[] = [];
const AHORA = new Date("2030-06-17T12:00:00.000Z");
const FUTURO = new Date("2030-06-20T15:00:00.000Z");
const PASADO = new Date("2030-06-10T15:00:00.000Z");

afterAll(async () => {
  await purgeAuditForClinics(clinicIds);
  for (const clinicId of clinicIds) {
    await prisma.systemEvent.deleteMany({ where: { clinicId } });
    await prisma.waitlistOffer.deleteMany({ where: { clinicId } });
    await prisma.waitlistEntry.deleteMany({ where: { clinicId } });
    await prisma.campaignLead.deleteMany({ where: { clinicId } });
    await prisma.conversationMessage.deleteMany({ where: { clinicId } });
    await prisma.pendingInboundMessage.deleteMany({ where: { clinicId } });
    await prisma.escalation.deleteMany({ where: { clinicId } });
    await prisma.patientComment.deleteMany({ where: { clinicId } });
    await prisma.package.deleteMany({ where: { clinicId } });
    await prisma.appointment.deleteMany({ where: { clinicId } });
    await prisma.patient.deleteMany({ where: { clinicId } });
    await prisma.professional.deleteMany({ where: { clinicId } });
    await prisma.room.deleteMany({ where: { clinicId } });
    await prisma.clinic.delete({ where: { id: clinicId } }).catch(() => undefined);
  }
});

async function escenario(nombre: string) {
  const clinic = await prisma.clinic.create({
    data: {
      name: nombre,
      whatsappPhoneNumberId: `cl-${Date.now()}-${Math.random()}`,
      whatsappTokenEncrypted: encryptToken("test"),
      email: "t@example.com",
      timezone: "UTC",
      services: "x",
      professionals: { create: [{ name: "Dra. Uno" }] },
      rooms: { create: [{ name: "Sala 1" }] },
    },
    include: { professionals: true, rooms: true },
  });
  clinicIds.push(clinic.id);
  const prof = clinic.professionals[0].id;
  const sala = clinic.rooms[0].id;

  const paciente = (n: string, phone: string) => prisma.patient.create({ data: { clinicId: clinic.id, phone, name: n, firstName: n.split(" ")[0], lastName: n.split(" ")[1] } });
  const cita = (patientId: string, inicio: Date, status: "confirmado" | "cancelado" | "atendido", googleEventId: string | null = null) =>
    prisma.appointment.create({
      data: { clinicId: clinic.id, patientId, professionalId: prof, roomId: sala, service: "Limpieza", startTime: inicio, endTime: new Date(inicio.getTime() + 1_800_000), status, googleEventId },
    });

  const ana = await paciente("Ana Paz", `5215${Math.floor(Math.random() * 1e8)}`);
  const luis = await paciente("Luis Mora", `5215${Math.floor(Math.random() * 1e8)}`);
  const prueba = await paciente("Prueba Chat", `prueba:${Math.random()}`);
  const futura = await cita(ana.id, FUTURO, "confirmado", "ev-futura");
  const pasada = await cita(luis.id, PASADO, "atendido", "ev-pasada");
  const cancelada = await cita(luis.id, FUTURO, "cancelado", "ev-cancelada");
  await prisma.appointmentEvent.create({ data: { clinicId: clinic.id, appointmentId: futura.id, type: "creada", actorKind: "usuario" } as never });
  await prisma.conversationMessage.createMany({ data: [ana, luis, prueba].map((p) => ({ clinicId: clinic.id, patientPhone: p.phone, role: "patient", content: "hola" })) });
  await prisma.patientComment.create({ data: { clinicId: clinic.id, patientId: ana.id, authorName: "x", text: "nota" } as never });
  await prisma.waitlistEntry.create({
    data: { clinicId: clinic.id, patientId: luis.id, serviceName: "Limpieza", source: "panel", validFrom: new Date("2030-06-01T00:00:00Z"), validUntil: new Date("2030-09-01T00:00:00Z") },
  });
  return { clinic, ana, luis, prueba, futura, pasada, cancelada };
}

/** Dependencias falsas: la cancelación "real" solo cambia el estado; se registra todo lo que se llama. */
function fakeDeps(extra?: { alCancelar?: () => Promise<void>; falla?: boolean }) {
  const llamadas = { cancel: [] as string[], removeMirror: [] as Array<string | null> };
  const deps: CleanupDeps = {
    cancel: async (p) => {
      if (extra?.falla) throw new Error("SMTP caído");
      await extra?.alCancelar?.();
      llamadas.cancel.push(p.appointmentId);
      expect(p.userId).toBe(CLEANUP_ACTOR);
      expect(p.notifyPatient).toBe(false); // a los pacientes no se les avisa
      await prisma.appointment.update({ where: { id: p.appointmentId }, data: { status: "cancelado" } });
      return { ok: true };
    },
    removeMirror: async (p) => {
      llamadas.removeMirror.push(p.googleEventId);
    },
  };
  return { deps, llamadas };
}

const contar = async (clinicId: string) => ({
  pacientes: await prisma.patient.count({ where: { clinicId } }),
  citas: await prisma.appointment.count({ where: { clinicId } }),
  eventos: await prisma.appointmentEvent.count({ where: { clinicId } }),
  mensajes: await prisma.conversationMessage.count({ where: { clinicId } }),
  comentarios: await prisma.patientComment.count({ where: { clinicId } }),
  esperas: await prisma.waitlistEntry.count({ where: { clinicId } }),
});

describe("simulación", () => {
  it("cuenta lo que borraría y no escribe nada", async () => {
    const e = await escenario(`Clínica limpieza sim ${Date.now()}`);
    const antes = await contar(e.clinic.id);
    const r = await previewClinicCleanup(e.clinic.id, AHORA);
    expect(r).toMatchObject({
      patients: 3,
      sandboxPatients: 1,
      appointments: 3,
      futureConfirmed: 1, // solo la confirmada que no pasó
      withCalendarEvent: 3,
      conversationMessages: 3,
      waitlistEntries: 1,
      comments: 1,
    });
    expect(await contar(e.clinic.id)).toEqual(antes);
  });
});

describe("el seguro del nombre", () => {
  it("con un nombre que no coincide no se borra nada", async () => {
    const e = await escenario(`Clínica limpieza seguro ${Date.now()}`);
    const antes = await contar(e.clinic.id);
    const { deps, llamadas } = fakeDeps();
    await expect(runClinicCleanup({ clinicId: e.clinic.id, confirmName: "Otra clínica", now: AHORA }, deps)).rejects.toThrow(/no coincide/);
    await expect(runClinicCleanup({ clinicId: e.clinic.id, confirmName: e.clinic.name.toLowerCase(), now: AHORA }, deps)).rejects.toThrow(/no coincide/);
    expect(await contar(e.clinic.id)).toEqual(antes);
    expect(llamadas.cancel).toHaveLength(0);
  });

  it("una clínica que no existe falla", async () => {
    await expect(runClinicCleanup({ clinicId: "no-existe", confirmName: "x" })).rejects.toThrow(/no existe/);
    await expect(previewClinicCleanup("no-existe")).rejects.toThrow(/no existe/);
  });
});

describe("borrar de verdad", () => {
  it("borra todos los pacientes con sus citas y datos, cancela la futura por la vía normal y retira los eventos del calendario", async () => {
    const e = await escenario(`Clínica limpieza real ${Date.now()}`);
    const { deps, llamadas } = fakeDeps();
    const r = await runClinicCleanup({ clinicId: e.clinic.id, confirmName: e.clinic.name, now: AHORA }, deps);

    expect(await contar(e.clinic.id)).toEqual({ pacientes: 0, citas: 0, eventos: 0, mensajes: 0, comentarios: 0, esperas: 0 });
    expect(r).toMatchObject({ patients: 3, appointments: 3, cancelled: 1, calendarErrors: 0 });
    // La futura se cancela por la vía normal (que ya borra su espejo y avisa al profesional); no se vuelve a borrar el evento.
    expect(llamadas.cancel).toEqual([e.futura.id]);
    // La pasada (atendida) pierde su evento; la cancelada ya lo había perdido al cancelarse.
    expect(llamadas.removeMirror).toEqual(["ev-pasada"]);
    // Lo que no es de un paciente queda.
    expect(await prisma.professional.count({ where: { clinicId: e.clinic.id } })).toBe(1);
    expect(await prisma.room.count({ where: { clinicId: e.clinic.id } })).toBe(1);
  });

  it("NO toca a otra clínica", async () => {
    const e = await escenario(`Clínica limpieza A ${Date.now()}`);
    const otra = await escenario(`Clínica limpieza B ${Date.now()}`);
    const antesOtra = await contar(otra.clinic.id);
    await runClinicCleanup({ clinicId: e.clinic.id, confirmName: e.clinic.name, now: AHORA }, fakeDeps().deps);
    expect(await contar(otra.clinic.id)).toEqual(antesOtra);
    expect((await prisma.appointment.findMany({ where: { clinicId: otra.clinic.id } })).every((c) => c.status !== undefined)).toBe(true);
  });

  it("quita la lista de espera ANTES de cancelar: así no sale un aviso de «se liberó un lugar» a otro paciente de prueba", async () => {
    const e = await escenario(`Clínica limpieza orden ${Date.now()}`);
    let esperasAlCancelar = -1;
    const { deps } = fakeDeps({ alCancelar: async () => { esperasAlCancelar = await prisma.waitlistEntry.count({ where: { clinicId: e.clinic.id } }); } });
    await runClinicCleanup({ clinicId: e.clinic.id, confirmName: e.clinic.name, now: AHORA }, deps);
    expect(esperasAlCancelar).toBe(0);
  });

  it("si la cancelación falla (por ejemplo el correo), igual borra los datos y lo cuenta para quitar esos eventos a mano", async () => {
    const e = await escenario(`Clínica limpieza falla ${Date.now()}`);
    const r = await runClinicCleanup({ clinicId: e.clinic.id, confirmName: e.clinic.name, now: AHORA }, fakeDeps({ falla: true }).deps);
    expect(r.calendarErrors).toBe(1);
    expect(r.cancelled).toBe(0);
    expect((await contar(e.clinic.id)).pacientes).toBe(0);
  });

  it("deja UN registro en la auditoría, solo con cantidades (sin teléfonos ni nombres)", async () => {
    const e = await escenario(`Clínica limpieza auditoría ${Date.now()}`);
    await runClinicCleanup({ clinicId: e.clinic.id, confirmName: e.clinic.name, now: AHORA }, fakeDeps().deps);
    const filas = await prisma.auditLog.findMany({ where: { clinicId: e.clinic.id, action: "clinic.patients_cleanup" } });
    expect(filas).toHaveLength(1);
    expect(filas[0].origin).toBe("sistema");
    expect(filas[0].details).toMatchObject({ pacientes: 3, citas: 3, canceladas: 1, eventosDeCalendarioBorrados: 1 });
    const texto = JSON.stringify(filas[0]);
    for (const dato of [e.ana.phone, e.luis.phone, "Ana", "Luis"]) expect(texto).not.toContain(dato);
  });

  it("una clínica sin pacientes no hace nada (y no deja registro)", async () => {
    const e = await escenario(`Clínica limpieza vacía ${Date.now()}`);
    const { deps, llamadas } = fakeDeps();
    await runClinicCleanup({ clinicId: e.clinic.id, confirmName: e.clinic.name, now: AHORA }, deps);
    llamadas.cancel.length = 0;
    const segunda = await runClinicCleanup({ clinicId: e.clinic.id, confirmName: e.clinic.name, now: AHORA }, deps);
    expect(segunda.patients).toBe(0);
    expect(llamadas.cancel).toHaveLength(0);
    expect(await prisma.auditLog.count({ where: { clinicId: e.clinic.id, action: "clinic.patients_cleanup" } })).toBe(1);
  });
});
