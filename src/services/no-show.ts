import { prisma } from "../db/client";
import { recordAppointmentEvent } from "./appointment-events";
import type { Appointment } from "@prisma/client";
import { updatePatientStage } from "../repositories/patients.repository";

/**
 * «No asistió» (2026-12-14): una persona de la clínica marca que el paciente NO fue a su cita.
 *
 * Hasta ahora solo existía lo contrario (`markAppointmentAttended`). Sin esto, una cita a la que nadie fue quedaba `confirmado` hasta que
 * el job de seguimiento la daba por «atendida» a las 24 h, que es lo opuesto a la realidad, y no había forma de medir las inasistencias.
 *
 * - Solo desde que la cita **empezó** (no se puede marcar una futura).
 * - **No consume la sesión de un paquete** (y deja de reservarla: `packageCapacity()`); si la cita ya estaba confirmada como asistida
 *   (`attendedAt`) hay que deshacer la asistencia primero.
 * - Puede marcarse sobre una cita que el job dio por atendida SIN confirmación (`status: atendido` sin `attendedAt`).
 * - Reversible (`unmarkAppointmentNoShow`: vuelve a `confirmado`) y deja un `AppointmentEvent` (`no_asistio` / `no_asistio_deshecha`).
 * - `jobs/post-visit-followup.ts` solo mira las `confirmado`, así que a quien no fue no se le escribe el «¿cómo se siente?».
 */

export type NoShowFailure = "no_encontrado" | "cita_cancelada" | "ya_atendida" | "todavia_no_es_la_hora" | "no_estaba_marcada";

export const NO_SHOW_MESSAGE: Record<NoShowFailure, string> = {
  no_encontrado: "No se encontró esa cita en esta clínica.",
  cita_cancelada: "La cita está cancelada: no hay nada que marcar.",
  ya_atendida: "La asistencia de esta cita ya fue confirmada por una persona. Deshaz la asistencia primero si fue un error.",
  todavia_no_es_la_hora: "La cita todavía no empezó: solo se puede marcar «no asistió» desde su hora de inicio.",
  no_estaba_marcada: "Esa cita no estaba marcada como «no asistió».",
};

export type NoShowResult =
  | { ok: true; appointment: Appointment; yaEstabaMarcada: boolean }
  | { ok: false; reason: NoShowFailure; message: string };

const fail = (reason: NoShowFailure): NoShowResult => ({ ok: false, reason, message: NO_SHOW_MESSAGE[reason] });

export async function markAppointmentNoShow(params: {
  clinicId: string;
  appointmentId: string;
  userId: string;
  now?: Date;
}): Promise<NoShowResult> {
  const now = params.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const cita = await tx.appointment.findFirst({ where: { id: params.appointmentId, clinicId: params.clinicId } });
    if (!cita) return fail("no_encontrado");
    if (cita.status === "cancelado") return fail("cita_cancelada");
    if (cita.status === "no_asistio") return { ok: true as const, appointment: cita, yaEstabaMarcada: true };
    if (cita.attendedAt) return fail("ya_atendida");
    if (cita.startTime.getTime() > now.getTime()) return fail("todavia_no_es_la_hora");

    const appointment = await tx.appointment.update({ where: { id: cita.id }, data: { status: "no_asistio" } });
    await recordAppointmentEvent(tx, {
      clinicId: params.clinicId,
      appointmentId: cita.id,
      type: "no_asistio",
      actorKind: "usuario",
      actorUserId: params.userId,
      occurredAt: now,
      // Si el job ya la había dado por atendida sin confirmar, queda dicho.
      details: cita.status === "atendido" ? { eraAutomaticaAtendida: true } : undefined,
    });
    return { ok: true as const, appointment, yaEstabaMarcada: false };
  }).then(async (r) => {
    // CRM: si el paciente no tiene otra cita confirmada por venir, su etapa pasa a «No asistió» (punto de partida para reagendarlo). Fuera de la
    // transacción y sin poder fallarla: la etapa es información, no parte del cambio de la cita.
    if (r.ok && !r.yaEstabaMarcada) await syncStageAfterNoShow({ clinicId: params.clinicId, patientId: r.appointment.patientId, userId: params.userId, now, marcar: true });
    return r;
  });
}

/**
 * Ajusta la etapa del CRM después de marcar o deshacer un «no asistió».
 * - Marcar: de «cita agendada / confirmada / cumplida» a «no_asistio», solo si no hay otra cita confirmada por venir.
 * - Deshacer: de «no_asistio» de vuelta a «turno_agendado» (la cita vuelve a estar confirmada, pendiente de marcar).
 */
async function syncStageAfterNoShow(params: { clinicId: string; patientId: string; userId?: string | null; now: Date; marcar: boolean }): Promise<void> {
  try {
    const paciente = await prisma.patient.findFirst({ where: { id: params.patientId, clinicId: params.clinicId }, select: { stage: true } });
    if (!paciente) return;
    if (params.marcar) {
      if (paciente.stage !== "turno_agendado" && paciente.stage !== "turno_confirmado" && paciente.stage !== "atendido") return;
      const otra = await prisma.appointment.count({
        where: { clinicId: params.clinicId, patientId: params.patientId, status: "confirmado", startTime: { gt: params.now } },
      });
      if (otra > 0) return;
      await updatePatientStage(params.patientId, "no_asistio", { origin: "panel", userId: params.userId ?? null, motivo: "no_asistio" });
    } else if (paciente.stage === "no_asistio") {
      await updatePatientStage(params.patientId, "turno_agendado", { origin: "panel", userId: params.userId ?? null, motivo: "no_asistio_deshecho" });
    }
  } catch (error) {
    console.error(`No se pudo actualizar la etapa del paciente ${params.patientId} tras «no asistió»:`, error);
  }
}

/** Deshace «no asistió» (un click equivocado): la cita vuelve a `confirmado`. */
export async function unmarkAppointmentNoShow(params: {
  clinicId: string;
  appointmentId: string;
  userId?: string | null;
}): Promise<NoShowResult> {
  return prisma.$transaction(async (tx) => {
    const cita = await tx.appointment.findFirst({ where: { id: params.appointmentId, clinicId: params.clinicId } });
    if (!cita) return fail("no_encontrado");
    if (cita.status !== "no_asistio") return fail("no_estaba_marcada");
    const appointment = await tx.appointment.update({ where: { id: cita.id }, data: { status: "confirmado" } });
    await recordAppointmentEvent(tx, {
      clinicId: params.clinicId,
      appointmentId: cita.id,
      type: "no_asistio_deshecha",
      actorKind: "usuario",
      actorUserId: params.userId ?? null,
    });
    return { ok: true as const, appointment, yaEstabaMarcada: false };
  }).then(async (r) => {
    if (r.ok) await syncStageAfterNoShow({ clinicId: params.clinicId, patientId: r.appointment.patientId, userId: params.userId, now: new Date(), marcar: false });
    return r;
  });
}
