import { afterAll, describe, expect, it } from "vitest";
import type { Patient } from "@prisma/client";
import { prisma } from "../src/db/client";
import { purgeAuditForClinics } from "./helpers/audit";
import type { ClinicWithCalendarAccount } from "../src/repositories/clinics.repository";
import { runAgentTurn, type AgentTurnDeps } from "../src/services/agent-turn";
import { encryptToken } from "../src/services/crypto";
import { onSlotFreed } from "../src/services/waitlist";
import type { ClaudeAgentResponse } from "../src/types";

/**
 * La lista de espera DENTRO del turno del asistente: que el modelo marque la intención y el código anote (con una frase fija de
 * confirmación), que el modelo vea la lista de la persona, y que una cancelación por WhatsApp avise a quienes esperan ese lugar.
 */

const clinicIds: string[] = [];
const LUGAR = new Date("2030-06-18T14:00:00.000Z");

function respuesta(overrides?: Partial<ClaudeAgentResponse>): ClaudeAgentResponse {
  return {
    intent: "otro",
    servicio: "Limpieza",
    fecha_solicitada: null,
    hora_solicitada: null,
    nombre_paciente: null,
    turno_a_modificar: null,
    requiere_horarios_disponibles: false,
    confirmacion_explicita: false,
    pidio_ubicacion: false,
    escalar_a_humano: false,
    motivo_escalar: null,
    motivo_cancelacion: null,
    motivo_es_queja: false,
    turno_cancelado: null,
    respuesta_al_paciente: "Claro.",
    ...overrides,
  };
}

async function crear(opts?: { avisos?: boolean; nombre?: string | null }) {
  const clinic = await prisma.clinic.create({
    data: {
      name: `Clínica espera agente ${Date.now()}-${Math.random()}`,
      whatsappPhoneNumberId: `wa-${Date.now()}-${Math.random()}`,
      whatsappTokenEncrypted: encryptToken("test"),
      email: "test@example.com",
      timezone: "UTC",
      services: "Limpieza",
      waitlistOffersEnabled: opts?.avisos ?? true,
      professionals: { create: [{ name: "Dra. Ejemplo" }] },
      rooms: { create: [{ name: "Sala 1" }] },
    },
    include: { sharedCalendarAccount: true },
  });
  clinicIds.push(clinic.id);
  const nombre = opts?.nombre === undefined ? "Ana Paz" : opts.nombre;
  const patient = await prisma.patient.create({
    data: {
      clinicId: clinic.id,
      phone: `5215${Math.floor(Math.random() * 1e8)}`,
      name: nombre,
      firstName: nombre?.split(" ")[0] ?? null,
      lastName: nombre?.split(" ")[1] ?? null,
      privacyNoticeSentAt: new Date(),
      assistantIntroSentAt: new Date(),
    },
  });
  return { clinic: clinic as ClinicWithCalendarAccount, patient };
}

function fakeDeps(respuestas: ClaudeAgentResponse[]) {
  const interpret: Array<{ listaDeEspera: string }> = [];
  const enviados: string[] = [];
  const avisos: Array<{ to: string; params: string[] }> = [];
  const deps: AgentTurnDeps = {
    interpret: (async (p: { listaDeEspera: string }) => {
      interpret.push({ listaDeEspera: p.listaDeEspera });
      return respuestas[Math.min(interpret.length - 1, respuestas.length - 1)];
    }) as AgentTurnDeps["interpret"],
    findSlots: (async () => ({ days: [], totalSlots: 0, durationMinutes: 30, blocker: null, restrictedToProfessionalId: null })) as AgentTurnDeps["findSlots"],
    send: (async (_c: unknown, _to: string, body: string) => {
      enviados.push(body);
    }) as AgentTurnDeps["send"],
    book: (async () => ({ ok: false, reason: "conflicto_concurrente" })) as unknown as AgentTurnDeps["book"],
    retryDelayMs: 0,
    waitlist: {
      send: (async (_c: unknown, to: string, _n: string, _l: string, params: string[]) => {
        avisos.push({ to, params });
      }) as NonNullable<AgentTurnDeps["waitlist"]>["send"],
      findSlots: (async (p: { clinic: { id: string } }) => {
        const prof = await prisma.professional.findFirstOrThrow({ where: { clinicId: p.clinic.id } });
        return {
          days: [
            {
              dateKey: "2030-06-18",
              weekday: "martes",
              reason: null,
              exceptionReason: null,
              slots: [
                {
                  start: LUGAR,
                  end: new Date(LUGAR.getTime() + 1_800_000),
                  dateKey: "2030-06-18",
                  time: "14:00",
                  professionalId: prof.id,
                  professionalName: prof.name,
                  professionalTitle: null,
                  candidateProfessionalIds: [prof.id],
                  candidateProfessionals: [],
                },
              ],
            },
          ],
          totalSlots: 1,
          durationMinutes: 30,
          blocker: null,
          restrictedToProfessionalId: null,
        };
      }) as unknown as NonNullable<AgentTurnDeps["waitlist"]>["findSlots"],
    },
  };
  return { deps, interpret, enviados, avisos };
}

afterAll(async () => {
  await purgeAuditForClinics(clinicIds);
  for (const clinicId of clinicIds) {
    await prisma.systemEvent.deleteMany({ where: { clinicId } });
    await prisma.agentRequest.deleteMany({ where: { clinicId } });
    await prisma.conversationMessage.deleteMany({ where: { clinicId } });
    await prisma.escalation.deleteMany({ where: { clinicId } });
    await prisma.waitlistOffer.deleteMany({ where: { clinicId } });
    await prisma.waitlistEntry.deleteMany({ where: { clinicId } });
    await prisma.appointment.deleteMany({ where: { clinicId } });
    await prisma.patient.deleteMany({ where: { clinicId } });
    await prisma.professional.deleteMany({ where: { clinicId } });
    await prisma.room.deleteMany({ where: { clinicId } });
    await prisma.clinic.delete({ where: { id: clinicId } }).catch(() => undefined);
  }
});

const turno = (c: ClinicWithCalendarAccount, p: Patient, text: string, deps: AgentTurnDeps) =>
  runAgentTurn({ clinic: c, patient: p, from: p.phone, text }, deps);

describe("el asistente anota en la lista de espera", () => {
  it("anota, con la vigencia y la franja que dijo, y confirma con una frase fija con lo que quedó guardado", async () => {
    const { clinic, patient } = await crear();
    // Hasta dentro de 30 días (el máximo que se acepta es 180, contado desde hoy).
    const hasta = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const { deps, enviados } = fakeDeps([
      respuesta({ lista_espera: "anotar", servicio: "Limpieza", espera_hasta: hasta, espera_franja: "tarde", respuesta_al_paciente: "Con gusto." }),
    ]);
    await turno(clinic, patient, "avíseme si se libera algo antes, por la tarde", deps);

    const e = await prisma.waitlistEntry.findFirstOrThrow({ where: { clinicId: clinic.id } });
    expect(e).toMatchObject({ patientId: patient.id, serviceName: "Limpieza", status: "activa", source: "asistente", timeFromMinute: 720, timeToMinute: 1440 });
    expect(e.validUntil.toISOString().slice(0, 10)).toBe(hasta);
    expect(enviados[0]).toContain("Con gusto.");
    expect(enviados[0]).toContain(`Quedó registrada la lista de espera de Ana para Limpieza, hasta el ${hasta.split("-").reverse().join("/")}.`);
    expect(enviados[0]).toContain("le avisamos por este WhatsApp");
  });

  it("con los avisos apagados no promete avisar por WhatsApp: dice que el equipo lo avisará", async () => {
    const { clinic, patient } = await crear({ avisos: false });
    const { deps, enviados } = fakeDeps([respuesta({ lista_espera: "anotar" })]);
    await turno(clinic, patient, "avíseme si se libera algo", deps);
    expect(enviados[0]).toContain("nuestro equipo se lo avisará");
    expect(enviados[0]).not.toContain("por este WhatsApp");
  });

  it("sin nombre y apellido no la anota y se los pide", async () => {
    const { clinic, patient } = await crear({ nombre: null });
    const { deps, enviados } = fakeDeps([respuesta({ lista_espera: "anotar" })]);
    await turno(clinic, patient, "avíseme si se libera algo", deps);
    expect(await prisma.waitlistEntry.count({ where: { clinicId: clinic.id } })).toBe(0);
    expect(enviados[0]).toContain("necesito su nombre y apellido");
  });

  it("un dato inválido del modelo no rompe el turno ni anota basura", async () => {
    const { clinic, patient } = await crear();
    const { deps, enviados } = fakeDeps([respuesta({ lista_espera: "anotar", espera_hasta: "2020-01-01" })]);
    await turno(clinic, patient, "avíseme", deps);
    expect(await prisma.waitlistEntry.count({ where: { clinicId: clinic.id } })).toBe(0);
    expect(enviados[0]).toContain("No pude anotarlo en la lista de espera");
  });

  it("puede quitarla de la lista", async () => {
    const { clinic, patient } = await crear();
    const a = fakeDeps([respuesta({ lista_espera: "anotar" })]);
    await turno(clinic, patient, "avíseme", a.deps);
    const b = fakeDeps([respuesta({ lista_espera: "quitar", servicio: null })]);
    await turno(clinic, patient, "ya no, quíteme de la lista", b.deps);
    expect(await prisma.waitlistEntry.count({ where: { clinicId: clinic.id, status: "activa" } })).toBe(0);
    expect(b.enviados[0]).toContain("quedó fuera de la lista de espera");
  });

  it("el modelo ve la lista de espera de la persona en el mensaje siguiente", async () => {
    const { clinic, patient } = await crear();
    await turno(clinic, patient, "avíseme", fakeDeps([respuesta({ lista_espera: "anotar" })]).deps);
    const b = fakeDeps([respuesta()]);
    await turno(clinic, patient, "¿sigo en la lista?", b.deps);
    expect(b.interpret[0].listaDeEspera).toContain("Esperas activas:");
    expect(b.interpret[0].listaDeEspera).toContain("Ana Paz espera un lugar para Limpieza");
  });

  it("sin lista de espera el modelo recibe el bloque vacío (no falta el parámetro)", async () => {
    const { clinic, patient } = await crear();
    const a = fakeDeps([respuesta()]);
    await turno(clinic, patient, "hola", a.deps);
    expect(a.interpret[0].listaDeEspera).toContain("Ninguna");
  });
});

describe("una cancelación por WhatsApp libera el lugar", () => {
  it("le avisa a quien lo esperaba, y no a quien canceló", async () => {
    const { clinic, patient } = await crear();
    const prof = await prisma.professional.findFirstOrThrow({ where: { clinicId: clinic.id } });
    const sala = await prisma.room.findFirstOrThrow({ where: { clinicId: clinic.id } });
    const cita = await prisma.appointment.create({
      data: {
        clinicId: clinic.id, patientId: patient.id, professionalId: prof.id, roomId: sala.id, service: "Limpieza",
        startTime: LUGAR, endTime: new Date(LUGAR.getTime() + 1_800_000), status: "confirmado",
      },
    });
    const espera = await prisma.patient.create({
      data: { clinicId: clinic.id, phone: `5215${Math.floor(Math.random() * 1e8)}`, name: "Luis Mora", firstName: "Luis", lastName: "Mora" },
    });
    await prisma.waitlistEntry.create({
      data: {
        clinicId: clinic.id, patientId: espera.id, serviceName: "Limpieza", source: "panel",
        validFrom: new Date("2030-06-01T00:00:00.000Z"), validUntil: new Date("2030-12-01T00:00:00.000Z"),
      },
    });
    // La que cancela también está en lista de espera: no se le ofrece su propio lugar.
    await prisma.waitlistEntry.create({
      data: {
        clinicId: clinic.id, patientId: patient.id, serviceName: "Limpieza", source: "panel",
        validFrom: new Date("2030-06-01T00:00:00.000Z"), validUntil: new Date("2030-12-01T00:00:00.000Z"),
      },
    });

    const { deps, enviados, avisos } = fakeDeps([respuesta({ intent: "cancelar", turno_a_modificar: cita.id, respuesta_al_paciente: "Listo, la cancelé." })]);
    await turno(clinic, patient, "cancele mi cita", deps);

    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: cita.id } })).status).toBe("cancelado");
    expect(enviados[0]).toContain("Listo, la cancelé."); // la respuesta al paciente sale primero
    expect(avisos).toHaveLength(1);
    expect(avisos[0].to).toBe(espera.phone);
    expect(avisos[0].params.slice(0, 4)).toEqual(["Luis", "Limpieza", "18/06/2030", "14:00"]);
  });

  it("con los avisos apagados la cancelación sale igual y no se avisa a nadie", async () => {
    const { clinic, patient } = await crear({ avisos: false });
    const prof = await prisma.professional.findFirstOrThrow({ where: { clinicId: clinic.id } });
    const sala = await prisma.room.findFirstOrThrow({ where: { clinicId: clinic.id } });
    const cita = await prisma.appointment.create({
      data: { clinicId: clinic.id, patientId: patient.id, professionalId: prof.id, roomId: sala.id, service: "Limpieza", startTime: LUGAR, endTime: new Date(LUGAR.getTime() + 1_800_000), status: "confirmado" },
    });
    const { deps, avisos } = fakeDeps([respuesta({ intent: "cancelar", turno_a_modificar: cita.id })]);
    await turno(clinic, patient, "cancele mi cita", deps);
    expect(avisos).toHaveLength(0);
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: cita.id } })).status).toBe("cancelado");
  });

  it("onSlotFreed no lanza aunque la clínica no exista", async () => {
    await expect(
      onSlotFreed({ clinicId: "no-existe", professionalId: "x", start: LUGAR, end: new Date(LUGAR.getTime() + 1_800_000) })
    ).resolves.toMatchObject({ ofrecidos: 0 });
  });
});
