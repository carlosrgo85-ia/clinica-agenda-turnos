/**
 * Cuentas de Instagram y Facebook de un paciente. **Son solo una referencia que carga el personal**: todavía no se responde por esos
 * canales. Cuando se haga, quien identifica la conversación no es el usuario sino un id que entrega Meta (IGSID / PSID, distinto por
 * página); estos campos sirven para que el personal vincule a la persona con su ficha, no como clave. No se le mandan al modelo.
 */

export type HandleCheck = { ok: true; value: string } | { ok: false };

const quitarUrl = (raw: string, dominios: RegExp): string =>
  raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^(www\.|m\.|web\.)/i, "")
    .replace(dominios, "");

/** Instagram: el usuario (letras, números, punto y guion bajo, hasta 30), con o sin @ y con o sin el link. Se guarda sin @, en minúsculas. */
export function parseInstagramHandle(raw: unknown): HandleCheck {
  if (typeof raw !== "string") return { ok: false };
  const sinLink = quitarUrl(raw, /^instagram\.com\//i).replace(/[/?#].*$/, "").replace(/^@/, "");
  if (!/^[a-z0-9._]{1,30}$/i.test(sinLink) || sinLink.startsWith(".") || sinLink.endsWith(".") || sinLink.includes("..")) {
    return { ok: false };
  }
  return { ok: true, value: sinLink.toLowerCase() };
}

/**
 * Facebook: el nombre de usuario del perfil (letras, números y puntos, de 5 a 50) o el id numérico (`profile.php?id=…`), con o sin el
 * link. Se guarda solo el usuario o el id.
 */
export function parseFacebookProfile(raw: unknown): HandleCheck {
  if (typeof raw !== "string") return { ok: false };
  const sinLink = quitarUrl(raw, /^(facebook\.com|fb\.com)\//i);
  const porId = /^profile\.php\?(?:.*&)?id=(\d{5,20})(?:&.*)?$/i.exec(sinLink);
  if (porId) return { ok: true, value: porId[1] };
  const usuario = sinLink.replace(/[/?#].*$/, "").replace(/^@/, "");
  if (/^\d{5,20}$/.test(usuario)) return { ok: true, value: usuario };
  if (!/^[a-z0-9.]{5,50}$/i.test(usuario) || usuario.startsWith(".") || usuario.endsWith(".") || usuario.includes("..")) {
    return { ok: false };
  }
  return { ok: true, value: usuario };
}
