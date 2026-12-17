import { addDaysToDateKey, clinicDateKey, clinicMinutesFromMidnight, clinicWallTimeToUtc, minutesToWallTime } from "./time";

/**
 * La cadencia de los mensajes de confirmación de una cita (2026-12-16). **Horas FIJAS de la clínica, no «exactamente 24 h antes»**: con el
 * cálculo exacto, una cita a las 8:00 o a las 20:00 mandaba el recordatorio de madrugada o de noche. Reglas puras, sin base de datos.
 *
 * | Mensaje | Cuándo | Marca en `Appointment` |
 * |---|---|---|
 * | 1 | 9:00 del día anterior | `reminder24SentAt` |
 * | 2 | 17:00 del día anterior, si no confirmó | `confirmNotice2SentAt` |
 * | 3 | al abrir la clínica el día de la cita (nunca antes de las 8:00), si sigue sin confirmar | `confirmNotice3SentAt` |
 *
 * **La cita agendada tarde** (después de la hora del mensaje 1) igual lo recibe, en la siguiente hora hábil, si faltan 3 h o más y no la
 * agendaron hace menos de 3 h (si la persona acaba de agendarla, pedirle que confirme sobra). Cada mensaje exige que el anterior haya salido y
 * haya pasado un rato (así una cita agendada tarde no recibe dos avisos seguidos). **Nunca se cancela nada ni se libera el lugar.**
 */

const HORA_MS = 3_600_000;
/** Los mensajes solo salen entre estas horas (de la clínica). */
export const SEND_FROM_HOUR = 8;
export const SEND_TO_HOUR = 18;
export const STAGE1_HOUR = 9;
export const STAGE2_HOUR = 17;
/** El día de la cita, el mensaje 3 sale a la apertura de la clínica pero nunca antes de esta hora (minutos desde medianoche). */
export const STAGE3_EARLIEST_MINUTE = 8 * 60;
/** Cuánto antes de la cita tiene que faltar, como mínimo, para que valga la pena avisar. */
export const MIN_LEAD_MS = { 1: 3 * HORA_MS, 2: 3 * HORA_MS, 3: 2 * HORA_MS } as const;
/** Cuánto tiene que haber pasado desde el mensaje anterior. */
export const MIN_GAP_AFTER_PREVIOUS_MS = { 2: 4 * HORA_MS, 3: 3 * HORA_MS } as const;
/** Una cita agendada hace menos de esto no recibe el mensaje 1: la persona acaba de pedirla. */
export const JUST_BOOKED_MS = 3 * HORA_MS;

export type ConfirmationStage = 1 | 2 | 3;

/** ¿Es una hora a la que se le puede escribir a un paciente? (hora de pared de la clínica) */
export function isInSendWindow(now: Date, timezone: string): boolean {
  const hora = Math.floor(clinicMinutesFromMidnight(now, timezone) / 60);
  return hora >= SEND_FROM_HOUR && hora < SEND_TO_HOUR;
}

/**
 * A partir de qué instante le toca a la cita cada mensaje. `openingMinute` es cuándo abre la clínica ese día (null si no se sabe: se usa
 * el piso de las 8:00). Si la hora no existe en la zona (el salto del horario de verano) se cae a 24 h / 17 h antes.
 */
export function confirmationDueTimes(params: { startTime: Date; timezone: string; openingMinute: number | null }): Record<ConfirmationStage, Date> {
  const { startTime, timezone } = params;
  const diaDeLaCita = clinicDateKey(startTime, timezone);
  const diaAnterior = addDaysToDateKey(diaDeLaCita, -1);
  const apertura = Math.max(params.openingMinute ?? STAGE3_EARLIEST_MINUTE, STAGE3_EARLIEST_MINUTE);
  const aLas = (dia: string | null, hora: string, respaldo: Date) => (dia ? (clinicWallTimeToUtc(dia, hora, timezone) ?? respaldo) : respaldo);
  return {
    1: aLas(diaAnterior, `${STAGE1_HOUR}:00`, new Date(startTime.getTime() - 24 * HORA_MS)),
    2: aLas(diaAnterior, `${STAGE2_HOUR}:00`, new Date(startTime.getTime() - 16 * HORA_MS)),
    3: aLas(diaDeLaCita, minutesToWallTime(apertura), new Date(startTime.getTime() - 3 * HORA_MS)),
  };
}

export interface StageCheck {
  stage: ConfirmationStage;
  now: Date;
  startTime: Date;
  createdAt: Date;
  timezone: string;
  openingMinute: number | null;
  /** Cuándo salió el mensaje anterior (para el 2 y el 3). */
  previousSentAt: Date | null;
}

/** ¿Le toca ahora este mensaje a la cita? (No mira confirmación, estado ni preferencias del paciente: eso es de quien llama.) */
export function isStageDue(c: StageCheck): boolean {
  if (!isInSendWindow(c.now, c.timezone)) return false;
  if (c.startTime.getTime() - c.now.getTime() < MIN_LEAD_MS[c.stage]) return false;
  if (c.now.getTime() < confirmationDueTimes(c)[c.stage].getTime()) return false;
  // El mensaje 2 es «el de la tarde anterior»: el mismo día de la cita ya no tiene sentido (el 3 es el de ese día).
  if (c.stage === 2 && clinicDateKey(c.now, c.timezone) >= clinicDateKey(c.startTime, c.timezone)) return false;
  if (c.stage === 1) return c.now.getTime() - c.createdAt.getTime() >= JUST_BOOKED_MS;
  if (!c.previousSentAt) return false;
  return c.now.getTime() - c.previousSentAt.getTime() >= MIN_GAP_AFTER_PREVIOUS_MS[c.stage];
}

/** Para validar `Clinic.confirmationFollowUps`. */
export function isValidConfirmationFollowUps(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 2;
}
