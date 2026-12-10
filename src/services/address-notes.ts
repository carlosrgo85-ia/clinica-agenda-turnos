/**
 * `Clinic.addressNotes`: otras señas o puntos de referencia de la dirección («entre Av. Chapultepec y Durango, frente al banco, edificio azul, cuarto piso»). Opcional.
 *
 * Es lo que le sirve a quien llega y no encuentra el lugar con la dirección sola. Se manda al paciente junto con la ubicación (`services/location.ts`) y el asistente lo
 * tiene a la vista para contestar «¿cómo llego?». Va dentro del prompt y de un mensaje al paciente, así que se acota: una sola línea (los saltos de línea se vuelven espacios)
 * y hasta `ADDRESS_NOTES_MAX_LENGTH` caracteres.
 */
export const ADDRESS_NOTES_MAX_LENGTH = 300;

/** El texto limpio (una línea, sin espacios de más), o null si quedó vacío. */
export function normalizeAddressNotes(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const limpio = value.replace(/\s+/g, " ").trim();
  return limpio ? limpio : null;
}

/** Vacío, null o ausente = sin señas (válido); un texto tiene que caber en el límite. */
export function isValidAddressNotes(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== "string") return false;
  return (normalizeAddressNotes(value)?.length ?? 0) <= ADDRESS_NOTES_MAX_LENGTH;
}
