/**
 * Validación del correo electrónico que da un paciente. Sin dependencias y sin red: la forma se comprueba acá, y **que el correo sea
 * de esa persona** lo comprueba ella misma cuando el asistente se lo repite ("Registré su correo como…"). No se hace una consulta
 * de DNS ni se manda un correo de verificación: sería una llamada de red en medio de la conversación.
 */

export type EmailCheck =
  | { ok: true; email: string }
  /** No parece un correo, o es un error de tipeo muy común. `sugerencia` solo si se puede adivinar con seguridad. */
  | { ok: false; sugerencia?: string };

/** Errores de tipeo frecuentes en el dominio → el dominio correcto. Solo los que casi nunca son un dominio real. */
const DOMINIOS_CON_ERROR: Record<string, string> = {
  "gmial.com": "gmail.com",
  "gmai.com": "gmail.com",
  "gmaill.com": "gmail.com",
  "gamil.com": "gmail.com",
  "gnail.com": "gmail.com",
  "gmail.con": "gmail.com",
  "gmail.co": "gmail.com",
  "gmail.cm": "gmail.com",
  "hotmial.com": "hotmail.com",
  "hotmal.com": "hotmail.com",
  "hotmail.con": "hotmail.com",
  "hotmail.co": "hotmail.com",
  "hotamil.com": "hotmail.com",
  "outlok.com": "outlook.com",
  "outllok.com": "outlook.com",
  "outlook.con": "outlook.com",
  "yaho.com": "yahoo.com",
  "yahho.com": "yahoo.com",
  "yahoo.con": "yahoo.com",
  "yahoo.com.m": "yahoo.com.mx",
  "icloud.con": "icloud.com",
  "iclod.com": "icloud.com",
  "live.con": "live.com",
};

const MAX_TOTAL = 254;
const MAX_LOCAL = 64;
/** Forma práctica de un correo (no la de la RFC entera): parte local sin espacios ni arrobas, dominio con al menos un punto. */
const FORMA = /^[a-z0-9][a-z0-9._%+'-]*@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/;

/**
 * Lo que dictó la persona, limpio: sin espacios de más, sin <> ni comillas ni el punto o la coma con que cierra la frase, en minúsculas.
 * Un correo escrito con "arroba" y "punto" ("juan arroba gmail punto com") lo entiende el modelo; acá solo llega ya escrito.
 */
function limpiar(raw: string): string {
  return raw
    .trim()
    .replace(/^mailto:/i, "")
    .replace(/^[<"'\s(]+|[>"'\s).,;:!?]+$/g, "")
    .toLowerCase();
}

export function parseEmail(raw: unknown): EmailCheck {
  if (typeof raw !== "string") return { ok: false };
  const email = limpiar(raw);
  if (!email || email.length > MAX_TOTAL || /\s/.test(email)) return { ok: false };

  const [local, dominio, ...resto] = email.split("@");
  if (resto.length > 0 || !local || !dominio || local.length > MAX_LOCAL) return { ok: false };
  if (local.includes("..") || local.endsWith(".") || dominio.includes("..")) return { ok: false };

  const corregido = DOMINIOS_CON_ERROR[dominio];
  if (corregido) return { ok: false, sugerencia: `${local}@${corregido}` };

  return FORMA.test(email) ? { ok: true, email } : { ok: false };
}
