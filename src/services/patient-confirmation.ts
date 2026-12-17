import { prisma } from "../db/client";
import { recordAppointmentEvent } from "./appointment-events";
import { recordSystemAudit } from "./audit";
import { updatePatientStage } from "../repositories/patients.repository";

/**
 * «Confirmó asistencia» (2026-12-16): el paciente responde «sí» al recordatorio y queda registrado que va a ir.
 *
 * Cómo trabaja la clínica piloto, y por eso las reglas:
 * - **Solo una respuesta clara confirma.** El silencio NO confirma (la clínica insiste por su cuenta cuando no contestan).
 * - **Nunca cancela ni libera el lugar** por no haber confirmado: lo único que se pierde es la certeza.
 * - La marca vive en `Appointment.confirmedByPatientAt`. **No es `status`** (`confirmado` solo significa «agendada») y **no es `attendedAt`**
 *   (que lo pone una persona de la clínica cuando el paciente ya fue).
 * - Mover la cita de hora la borra (otro horario, otra confirmación).
 */

/** Sin una cita elegida, se confirman las que caen dentro de esta ventana: son las que pudieron recibir el recordatorio. */
export const CONFIRMATION_WINDOW_MS = 72 * 60 * 60 * 1000;

export interface PatientConfirmationResult {
  /** Ids de las citas que quedaron confirmadas por esta respuesta. */
  confirmedAppointmentIds: string[];
}

/**
 * Registra la confirmación del paciente. Acotada por clínica y por las fichas del número que escribe: el id que devuelve el modelo
 * nunca se busca solo. Idempotente (una cita ya confirmada no se toca ni deja otro evento). Nunca lanza hacia afuera de un fallo ajeno:
 * quien la llama la envuelve en try/catch porque no puede tumbar la respuesta al paciente.
 */
export async function confirmAttendanceByPatient(params: {
  clinicId: string;
  patientIds: string[];
  /** El id que eligió el modelo, o null si no estaba claro cuál (entonces rige la ventana). */
  appointmentId: string | null;
  now?: Date;
}): Promise<PatientConfirmationResult> {
  const now = params.now ?? new Date();
  const citas = await prisma.appointment.findMany({
    where: {
      clinicId: params.clinicId,
      patientId: { in: params.patientIds },
      status: "confirmado",
      confirmedByPatientAt: null,
      startTime: params.appointmentId
        ? { gt: now }
        : { gt: now, lte: new Date(now.getTime() + CONFIRMATION_WINDOW_MS) },
      ...(params.appointmentId ? { id: params.appointmentId } : {}),
    },
    select: { id: true, patientId: true },
  });

  const confirmed: string[] = [];
  for (const cita of citas) {
    const ok = await prisma.$transaction(async (tx) => {
      // UPDATE condicionado: dos mensajes a la vez no la confirman dos veces.
      const { count } = await tx.appointment.updateMany({
        where: { id: cita.id, status: "confirmado", confirmedByPatientAt: null },
        data: { confirmedByPatientAt: now },
      });
      if (count === 0) return false;
      await recordAppointmentEvent(tx, {
        clinicId: params.clinicId,
        appointmentId: cita.id,
        type: "confirmada_por_paciente",
        actorKind: "paciente",
        occurredAt: now,
      });
      return true;
    });
    if (!ok) continue;
    confirmed.push(cita.id);

    const ficha = await prisma.patient.findUnique({ where: { id: cita.patientId }, select: { stage: true } });
    if (ficha?.stage === "turno_agendado") {
      await updatePatientStage(cita.patientId, "turno_confirmado", { origin: "whatsapp", motivo: "confirmacion_del_paciente" });
    }
    await recordSystemAudit({
      origin: "whatsapp",
      clinicId: params.clinicId,
      action: "appointment.patient_confirm",
      resourceType: "appointments",
      resourceId: cita.id,
      details: { camposModificados: ["confirmedByPatientAt"] },
    });
  }
  return { confirmedAppointmentIds: confirmed };
}
