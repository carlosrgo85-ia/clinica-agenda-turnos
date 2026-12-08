import { prisma } from "../db/client";

/**
 * El identificador (`UID`) con el que el calendario del profesional reconoce un evento.
 *
 * Reagendar por WhatsApp da de baja la cita vieja y crea una NUEVA con otro id
 * (`Appointment.rescheduledFromId` apunta a la anterior). Si la invitación se armara con el id de cada fila, el calendario
 * del profesional vería un evento distinto: la cita vieja quedaría ahí, sin moverse ni cancelarse, y aparecería otra al lado.
 *
 * Por eso el UID es el de la **primera cita de la cadena de reprogramaciones**: todas las versiones de "la misma cita" comparten
 * UID y el calendario la mueve (REQUEST con SEQUENCE mayor) o la saca (CANCEL) en lugar de duplicarla. Una cita que nunca se
 * reprogramó es su propia raíz, así que el comportamiento de siempre no cambia.
 */
export type BuscarAnterior = (appointmentId: string) => Promise<string | null>;

const buscarAnteriorEnLaBase: BuscarAnterior = async (appointmentId) => {
  const fila = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    select: { rescheduledFromId: true },
  });
  return fila?.rescheduledFromId ?? null;
};

/** Tope por si los datos tuvieran un ciclo: una cadena real de reprogramaciones es corta. */
const MAX_PASOS = 25;

export async function resolveIcsRootId(
  appointmentId: string,
  buscarAnterior: BuscarAnterior = buscarAnteriorEnLaBase
): Promise<string> {
  let actual = appointmentId;
  const vistos = new Set([appointmentId]);
  for (let i = 0; i < MAX_PASOS; i += 1) {
    const anterior = await buscarAnterior(actual);
    if (!anterior || vistos.has(anterior)) break;
    vistos.add(anterior);
    actual = anterior;
  }
  return actual;
}
