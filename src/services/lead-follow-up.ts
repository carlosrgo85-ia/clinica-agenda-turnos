/**
 * Seguimiento a quien escribió por su cuenta, se interesó y dejó de contestar (reglas puras; el envío está en
 * `jobs/lead-followup.ts`).
 *
 * Es un texto libre DENTRO de la ventana de 24 horas de WhatsApp: no usa plantilla ni pasa por el modelo. Se le escribe una o dos
 * horas después de su último mensaje y solo mientras la ventana siga abierta (con un margen, para que el mensaje no llegue justo
 * cuando Meta ya la cerró). Con varios intentos, desde el segundo se le pregunta si prefiere que dejemos de escribirle.
 */

export const LEAD_FOLLOWUP_MAX_ATTEMPTS_LIMIT = 5;
export const LEAD_FOLLOWUP_AFTER_RANGE = { min: 15, max: 720 } as const;
export const LEAD_FOLLOWUP_INTERVAL_RANGE = { min: 30, max: 720 } as const;
/** La ventana de WhatsApp dura 24 h desde el último mensaje de la persona; se deja media hora de margen. */
export const WHATSAPP_WINDOW_MS = 24 * 3_600_000;
export const WINDOW_MARGIN_MS = 30 * 60_000;
const MINUTO_MS = 60_000;

function isIntInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

export function isValidLeadFollowUpAttempts(v: unknown): v is number {
  return isIntInRange(v, 0, LEAD_FOLLOWUP_MAX_ATTEMPTS_LIMIT);
}
export function isValidLeadFollowUpAfterMinutes(v: unknown): v is number {
  return isIntInRange(v, LEAD_FOLLOWUP_AFTER_RANGE.min, LEAD_FOLLOWUP_AFTER_RANGE.max);
}
export function isValidLeadFollowUpIntervalMinutes(v: unknown): v is number {
  return isIntInRange(v, LEAD_FOLLOWUP_INTERVAL_RANGE.min, LEAD_FOLLOWUP_INTERVAL_RANGE.max);
}

export interface LeadFollowUpState {
  /** Último mensaje que escribió la persona. */
  lastInboundAt: Date;
  /** Seguimientos ya mandados Y cuándo fue el último (de la ficha titular). */
  count: number;
  lastFollowUpAt: Date | null;
}
export interface LeadFollowUpConfig {
  maxAttempts: number;
  afterMinutes: number;
  intervalMinutes: number;
}

/** Seguimientos que cuentan: solo los posteriores al último mensaje de la persona (si escribió de nuevo, arranca de cero). */
export function effectiveAttempts(state: LeadFollowUpState): number {
  if (!state.lastFollowUpAt || state.lastFollowUpAt.getTime() <= state.lastInboundAt.getTime()) return 0;
  return state.count;
}

/** Cuándo toca el próximo seguimiento, o null si ya no corresponde (apagado, sin intentos o la ventana ya no alcanza). */
export function nextLeadFollowUpAt(state: LeadFollowUpState, config: LeadFollowUpConfig): Date | null {
  const hechos = effectiveAttempts(state);
  if (config.maxAttempts <= 0 || hechos >= config.maxAttempts) return null;
  const base =
    hechos === 0 || !state.lastFollowUpAt
      ? state.lastInboundAt.getTime() + config.afterMinutes * MINUTO_MS
      : state.lastFollowUpAt.getTime() + config.intervalMinutes * MINUTO_MS;
  const limite = state.lastInboundAt.getTime() + WHATSAPP_WINDOW_MS - WINDOW_MARGIN_MS;
  if (base >= limite) return null;
  return new Date(base);
}

/**
 * El texto del seguimiento. Fijo y de usted, sin datos de salud ni del servicio. Del segundo intento en adelante pregunta si prefiere
 * que dejemos de escribirle (si dice que sí, el asistente lo marca y no se le vuelve a escribir por iniciativa nuestra).
 */
export function buildLeadFollowUpText(params: { firstName: string | null; clinicName: string; attempt: number }): string {
  const nombre = params.firstName?.trim();
  const saludo = nombre ? `Hola ${nombre}` : "Hola";
  if (params.attempt <= 1) {
    return `${saludo}, quedamos pendientes de dejarle agendada su cita en ${params.clinicName}. ¿Le ayudo a elegir día y horario? Dígame qué le queda mejor y lo reviso.`;
  }
  return (
    `${saludo}, le escribimos de nuevo por si todavía le interesa su cita en ${params.clinicName}; con gusto le busco un horario que le acomode. ` +
    `¿Prefiere que dejemos de escribirle? Si es así, respóndame «sí» y no le volveremos a escribir para ofrecerle citas.`
  );
}
