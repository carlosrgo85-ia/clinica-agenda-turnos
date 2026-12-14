/**
 * Fecha de nacimiento del paciente (`Patient.birthDate`, 2026-12-11). Es un dato que la clínica necesita para atender (edad, menores, tratamientos
 * según la edad) y que identifica mejor que el nombre. **No se le manda al modelo de IA**: el asistente no la necesita para agendar.
 */

/** La fecha más antigua que se acepta (una fecha de 1850 es un error de tipeo, no una persona). */
export const MIN_BIRTH_DATE = "1900-01-01";

/** "YYYY-MM-DD" real, de 1900 en adelante y que no sea futura (según `hoy`, "YYYY-MM-DD" de la clínica). Devuelve la fecha o null. */
export function parseBirthDate(value: unknown, hoy: string): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) return null;
  if (value < MIN_BIRTH_DATE || value > hoy) return null;
  return d;
}

/** La edad en años cumplidos a la fecha `hoy` ("YYYY-MM-DD"). */
export function ageOn(birth: string, hoy: string): number {
  const [by, bm, bd] = birth.split("-").map(Number);
  const [y, m, d] = hoy.split("-").map(Number);
  let edad = y - by;
  if (m < bm || (m === bm && d < bd)) edad -= 1;
  return Math.max(0, edad);
}
