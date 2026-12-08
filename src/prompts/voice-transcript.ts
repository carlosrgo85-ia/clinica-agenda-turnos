/**
 * La marca con la que entra al sistema una nota de voz ya transcrita. Va al principio del texto que se encola, así queda
 * en el historial y el modelo sabe que NO lo escribió la persona (puede tener errores) y que tiene que repetir lo que entendió
 * antes de agendar. Vive aparte, sin dependencias, para que la usen el webhook, el prompt y los tests sin arrastrar la base.
 */
export const VOICE_TRANSCRIPT_MARKER = "[Nota de voz transcrita automáticamente]";
