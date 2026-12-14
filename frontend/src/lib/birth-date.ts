/** Edad en años cumplidos de alguien nacido el `birth` ("YYYY-MM-DD") a la fecha `hoy` ("YYYY-MM-DD"). */
export function edadEnAnios(birth: string, hoy: string): number {
  const [by, bm, bd] = birth.split("-").map(Number);
  const [y, m, d] = hoy.split("-").map(Number);
  let edad = y - by;
  if (m < bm || (m === bm && d < bd)) edad -= 1;
  return Math.max(0, edad);
}

/** «34 años», «1 año», «8 meses» (menores de un año, por meses completos). */
export function textoDeEdad(birth: string, hoy: string): string {
  const anios = edadEnAnios(birth, hoy);
  if (anios >= 1) return `${anios} ${anios === 1 ? "año" : "años"}`;
  const [by, bm, bd] = birth.split("-").map(Number);
  const [y, m, d] = hoy.split("-").map(Number);
  let meses = (y - by) * 12 + (m - bm);
  if (d < bd) meses -= 1;
  meses = Math.max(0, meses);
  return `${meses} ${meses === 1 ? "mes" : "meses"}`;
}
