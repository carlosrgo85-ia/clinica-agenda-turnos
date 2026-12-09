import type { EmailChange } from "../repositories/patients.repository";

/**
 * Lo que se le dice a la persona cuando dio, corrigió o pidió quitar su correo. **Lo arma el código y no el modelo**: lo que ve la
 * persona tiene que ser EXACTAMENTE lo que quedó guardado (un correo que el modelo reescribe es un correo que puede salir mal, como
 * el link de Maps). Va de usted y dentro de la misma respuesta, no como un mensaje aparte.
 *
 * Devuelve null si no hay nada que decir (no dio ningún correo, o ya figuraba ese mismo).
 */
export function mensajeDeCorreo(cambio: EmailChange | null): string | null {
  if (!cambio) return null;
  switch (cambio.estado) {
    case "guardado":
      return cambio.reemplazo
        ? `Listo, actualicé su correo: ${cambio.email}. Si no es correcto, escríbamelo de nuevo y lo corrijo.`
        : `Registré su correo: ${cambio.email}. Lo usaremos para enviarle recordatorios de su cita. Si no es correcto, escríbamelo de nuevo y lo corrijo.`;
    case "quitado":
      return "Listo, borré su correo de nuestros registros. Ya no le enviaremos correos.";
    case "invalido":
      return cambio.sugerencia
        ? `El correo «${cambio.texto}» no parece estar bien escrito. ¿Quiso decir ${cambio.sugerencia}? Si es ése, escríbamelo así para anotarlo.`
        : `No pude anotar «${cambio.texto}» porque no parece un correo válido. ¿Me lo podría escribir de nuevo?`;
    case "sin_cambios":
      return null;
  }
}
