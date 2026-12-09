import { clinicDateKey, formatWallTime } from "../services/time";

/**
 * La lista de espera de las personas de ESE WhatsApp, para el asistente (`services/waitlist.ts`).
 *
 * Dos cosas, las dos acotadas a las personas del número que escribe (nunca la lista de la clínica entera: son datos de otros pacientes):
 * - sus **esperas activas** (para no volver a anotarlas ni prometer lo que ya tienen), y
 * - los **lugares que se les avisó** que se liberaron en las últimas horas, con su estado: es lo que permite contestar «sí, lo tomo» (agendar
 *   ese lugar, cambiando la cita que ya tenían) o explicar que **ya se ocupó** a quien llega tarde.
 */

export const SIN_LISTA_DE_ESPERA = "Ninguna: no está en lista de espera ni se le avisó de ningún lugar.";

export interface WaitlistPromptEntry {
  personName: string;
  serviceName: string;
  professionalLabel: string | null;
  /** "YYYY-MM-DD" (día de la clínica). */
  validUntil: string;
  /** 0 = domingo … 6 = sábado. */
  weekdays: number[];
  timeFrom: string | null;
  timeTo: string | null;
}

export type OfferState = "disponible" | "ocupada" | "vencida" | "aceptada";

export interface WaitlistPromptOffer {
  personName: string;
  serviceName: string;
  professionalLabel: string;
  start: Date;
  state: OfferState;
  /** Si la persona ya tiene una cita de ese servicio, que se cambiaría por este lugar. */
  currentAppointmentId: string | null;
}

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

const fecha = (iso: string): string => iso.split("-").reverse().join("/");

const ESTADOS: Record<OfferState, string> = {
  disponible: "DISPONIBLE (se puede intentar reservar)",
  ocupada: "YA SE OCUPÓ (otra persona lo tomó antes)",
  vencida: "YA NO ESTÁ VIGENTE",
  aceptada: "YA LO TOMÓ",
};

export function describeWaitlistContext(
  entries: WaitlistPromptEntry[],
  offers: WaitlistPromptOffer[],
  timezone: string
): string {
  if (entries.length === 0 && offers.length === 0) return SIN_LISTA_DE_ESPERA;
  const partes: string[] = [];

  if (entries.length > 0) {
    partes.push("Esperas activas:");
    for (const e of entries) {
      const detalle = [
        e.professionalLabel ? `con ${e.professionalLabel}` : null,
        `hasta el ${fecha(e.validUntil)}`,
        e.weekdays.length > 0 ? `solo ${e.weekdays.map((d) => DIAS[d]).join(", ")}` : null,
        e.timeFrom && e.timeTo ? `entre las ${e.timeFrom} y las ${e.timeTo}` : null,
      ].filter(Boolean);
      partes.push(`- ${e.personName} espera un lugar para ${e.serviceName} (${detalle.join("; ")}).`);
    }
  }

  if (offers.length > 0) {
    partes.push("Lugares que se les avisó que se liberaron (últimas horas):");
    for (const o of offers) {
      const dia = fecha(clinicDateKey(o.start, timezone));
      const hora = formatWallTime(o.start, timezone);
      const cambio =
        o.state === "disponible" && o.currentAppointmentId
          ? ` Ya tiene una cita de ese servicio (id ${o.currentAppointmentId}): si lo toma, esa cita se cambia por este lugar (devuélvela en "turno_a_modificar").`
          : "";
      partes.push(`- ${o.personName}: ${o.serviceName} el ${dia} a las ${hora} con ${o.professionalLabel} — ${ESTADOS[o.state]}.${cambio}`);
    }
  }
  return partes.join("\n");
}
