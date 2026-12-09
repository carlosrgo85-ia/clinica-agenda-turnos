import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { purgeAuditForClinics } from "./helpers/audit";
import type { ClinicWithCalendarAccount } from "../src/repositories/clinics.repository";
import { runAgentTurn, type AgentTurnDeps } from "../src/services/agent-turn";
import { encryptToken } from "../src/services/crypto";
import type { ClaudeAgentResponse } from "../src/types";

/**
 * Regresión (2026-12-09): cuando la persona da su nombre en el MISMO mensaje en que agenda, la reserva recibía la ficha de antes de guardarlo y el
 * evento del calendario y el aviso al profesional salían con el TELÉFONO («Valoración Inicial — 5215564051042»).
 */

const clinicIds: string[] = [];
afterAll(async () => {
  await purgeAuditForClinics(clinicIds);
  for (const clinicId of clinicIds) {
    await prisma.systemEvent.deleteMany({ where: { clinicId } });
    await prisma.agentRequest.deleteMany({ where: { clinicId } });
    await prisma.conversationMessage.deleteMany({ where: { clinicId } });
    await prisma.escalation.deleteMany({ where: { clinicId } });
    await prisma.appointment.deleteMany({ where: { clinicId } });
    await prisma.patient.deleteMany({ where: { clinicId } });
    await prisma.workingHours.deleteMany({ where: { clinicId } });
    await prisma.professional.deleteMany({ where: { clinicId } });
    await prisma.room.deleteMany({ where: { clinicId } });
    await prisma.clinic.delete({ where: { id: clinicId } }).catch(() => undefined);
  }
});

const respuesta = (o: Partial<ClaudeAgentResponse> = {}): ClaudeAgentResponse =>
  ({
    intent: "agendar", servicio: "Limpieza", fecha_solicitada: "2030-06-18", hora_solicitada: "11:00",
    nombre_paciente: "Atenea", apellido_paciente: "García", turno_a_modificar: null,
    requiere_horarios_disponibles: false, confirmacion_explicita: true, pidio_ubicacion: false, escalar_a_humano: false, motivo_escalar: null,
    motivo_cancelacion: null, motivo_es_queja: false, turno_cancelado: null, respuesta_al_paciente: "Listo.", ...o,
  }) as ClaudeAgentResponse;

async function turno(opts: { nombreAntes: string | null }) {
  const clinic = await prisma.clinic.create({
    data: {
      name: `Clínica nombre reserva ${Date.now()}-${Math.random()}`, whatsappPhoneNumberId: `bn-${Date.now()}-${Math.random()}`, whatsappTokenEncrypted: encryptToken("test"),
      email: "t@example.com", timezone: "UTC", services: "Limpieza",
      professionals: { create: [{ name: "Dra. Uno" }] }, rooms: { create: [{ name: "Sala 1" }] },
    },
    include: { sharedCalendarAccount: true },
  });
  clinicIds.push(clinic.id);
  const patient = await prisma.patient.create({
    data: {
      clinicId: clinic.id, phone: `5215${Math.floor(Math.random() * 1e8)}`, name: opts.nombreAntes, firstName: opts.nombreAntes?.split(" ")[0] ?? null, lastName: opts.nombreAntes?.split(" ")[1] ?? null,
      privacyNoticeSentAt: new Date(), assistantIntroSentAt: new Date(),
    },
  });
  let pacienteDeLaReserva: { name: string | null; phone: string } | null = null;
  const deps = {
    interpret: (async () => respuesta()) as AgentTurnDeps["interpret"],
    findSlots: (async () => ({ days: [], totalSlots: 0, durationMinutes: 30, blocker: null, restrictedToProfessionalId: null })) as AgentTurnDeps["findSlots"],
    send: (async () => undefined) as AgentTurnDeps["send"],
    book: (async (p: { patient: { name: string | null; phone: string } }) => {
      pacienteDeLaReserva = p.patient;
      return { ok: false, reason: "conflicto_concurrente" };
    }) as unknown as AgentTurnDeps["book"],
    retryDelayMs: 0,
  } as AgentTurnDeps;
  await runAgentTurn({ clinic: clinic as ClinicWithCalendarAccount, patient, from: patient.phone, text: "Sí, mañana a las 11. Me llamo Atenea García" }, deps);
  return { pacienteDeLaReserva: pacienteDeLaReserva as { name: string | null; phone: string } | null, patient };
}

describe("la reserva recibe a la persona CON su nombre", () => {
  it("el nombre que llega en el mismo mensaje en que agenda ya viaja a la reserva (no el teléfono)", async () => {
    const r = await turno({ nombreAntes: null });
    expect(r.pacienteDeLaReserva).not.toBeNull();
    expect(r.pacienteDeLaReserva?.name).toBe("Atenea García");
    // Es lo que usan el evento del calendario y el aviso al profesional: `patient.name ?? patient.phone`.
    expect((r.pacienteDeLaReserva?.name ?? r.pacienteDeLaReserva?.phone)).not.toBe(r.patient.phone);
  });

  it("quien ya tenía nombre lo conserva", async () => {
    const r = await turno({ nombreAntes: "Carla Ruiz" });
    expect(r.pacienteDeLaReserva?.name).toBe("Carla Ruiz");
  });
});
