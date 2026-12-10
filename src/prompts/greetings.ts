import type { MomentoDelDia } from "./time-of-day";

/**
 * El saludo inicial para quien solo escribe «hola»: un saludo y UNA frase que pregunta **el motivo de su consulta o cita y qué día le queda mejor**.
 *
 * **El código elige la variante y se la sugiere al modelo** (en el mensaje de cada turno): con una sola frase de ejemplo en el prompt, el modelo la copiaba
 * tal cual en 9 de 9 conversaciones (2026-12-09: «Buenas noches, estamos para servirle…» siempre igual, monótono). Las variantes cambian el saludo, el tono y el orden,
 * pero conservan las dos preguntas. Todas son de usted y no nombran servicios.
 */

const SALUDO_DEL_MOMENTO: Record<MomentoDelDia, string> = {
  mañana: "Buenos días",
  tarde: "Buenas tardes",
  noche: "Buenas noches",
};

/** Cada variante recibe el saludo del momento («Buenas noches») y el nombre de la clínica. */
export const SALUDOS_INICIALES: Array<(saludo: string, clinica: string) => string> = [
  (s) => `${s}, estamos para servirle. ¿Cuál es el motivo de su consulta o cita y qué día le queda mejor?`,
  (s) => `${s}. Con gusto le atendemos: ¿para qué consulta o cita nos escribe y qué día le acomoda?`,
  (s) => `${s}, es un gusto saludarle. Cuéntenos, ¿cuál es el motivo de su cita y qué día le queda mejor?`,
  (s) => `Hola, ${s.toLowerCase()}. Estamos a sus órdenes: ¿qué consulta o cita necesita y para qué día?`,
  (s, c) => `${s}, gracias por escribir a ${c}. ¿Cuál es el motivo de su consulta y qué día le viene mejor?`,
  (s) => `${s}. Estamos para ayudarle: ¿cuál es el motivo de su cita y qué día prefiere?`,
  (s) => `${s}, un gusto atenderle. ¿Me cuenta el motivo de su consulta o cita y qué día le queda bien?`,
  (s, c) => `Gracias por comunicarse con ${c}. ${s}: ¿qué consulta o cita desea agendar y qué día le acomoda?`,
  (s) => `Hola, ${s.toLowerCase()}: con gusto agendamos su cita. ¿Cuál es el motivo de su consulta y qué día le viene bien?`,
  (s) => `${s}. Para orientarle mejor, ¿cuál es el motivo de su consulta o cita y qué día le queda mejor?`,
];

/** Una variante al azar (`rnd` inyectable para probar). */
export function pickInitialGreeting(momento: MomentoDelDia, clinicName: string, rnd: () => number = Math.random): string {
  const i = Math.min(SALUDOS_INICIALES.length - 1, Math.floor(rnd() * SALUDOS_INICIALES.length));
  return SALUDOS_INICIALES[i](SALUDO_DEL_MOMENTO[momento], clinicName);
}
