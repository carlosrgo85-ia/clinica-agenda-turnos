/**
 * `Clinic.assistantName`: el nombre con que el asistente se presenta ("Andy"). Es opcional.
 *
 * **No lo hace pasar por una persona**: la presentación siempre dice que es el asistente virtual ("Le atiende Andy, el asistente virtual de …") y el
 * prompt le prohíbe negarlo. Va DENTRO del prompt y de un mensaje al paciente, así que se acota: una sola línea, corta y solo con letras, espacios,
 * apóstrofo, punto o guion. Lo escribe el super-admin, pero un salto de línea o un texto largo lo convertirían en una forma de meter instrucciones al modelo.
 */
export const ASSISTANT_NAME_MAX_LENGTH = 30;

export function isValidAssistantName(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const v = value.trim();
  return v.length >= 2 && v.length <= ASSISTANT_NAME_MAX_LENGTH && /^[\p{L}][\p{L}\p{M}'’. -]*$/u.test(v);
}
