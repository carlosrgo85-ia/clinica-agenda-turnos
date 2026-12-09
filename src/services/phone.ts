import { parsePhoneNumberFromString } from "libphonenumber-js";

/**
 * Un número de WhatsApp tal como lo dicta una persona ("+52 55 1234 5678", "(55) 1234-5678") a su forma de guardarlo: solo
 * dígitos, con el código de país. Devuelve null si no parece un número (menos de 8 o más de 15 dígitos, el máximo de E.164).
 * No adivina el código de país: si falta, el número se guarda como vino, y el asistente le pide a la persona que lo incluya.
 */
export function normalizeWhatsAppNumber(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

export type PhoneCheck =
  | { ok: true; /** Solo dígitos, tal como se tecleó (no se reescribe: es la clave con la que llega la conversación de WhatsApp). */ digits: string; /** País (ISO alpha-2) al que corresponde el prefijo. */ country: string }
  | { ok: false; reason: "formato" | "invalido" };

/**
 * Valida un número de WhatsApp **contra las reglas de su país** (largo y rangos que acepta cada plan de numeración, con
 * `libphonenumber-js`). El país sale del propio prefijo, no de la clínica: una clínica de México puede atender a quien vive en
 * Argentina. Exige el código de país (no se adivina, ver `normalizeWhatsAppNumber`).
 *
 * **No normaliza lo que guarda**: devuelve los dígitos como vinieron. México es el caso que obliga: WhatsApp todavía usa el
 * `521` + 10 dígitos para celulares, un formato que la numeración oficial ya no usa y `libphonenumber` marca inválido; se acepta
 * como válido (si no, se rechazaría el número con el que de verdad escribe la gente).
 */
export function validateWhatsAppNumber(raw: string): PhoneCheck {
  const digits = raw.replace(/\D/g, "").replace(/^00/, "");
  if (digits.length < 8 || digits.length > 15) return { ok: false, reason: "formato" };

  const directo = parsePhoneNumberFromString(`+${digits}`);
  if (directo?.isValid() && directo.country) return { ok: true, digits, country: directo.country };

  if (digits.startsWith("521") && digits.length === 13) {
    const sinUno = parsePhoneNumberFromString(`+52${digits.slice(3)}`);
    if (sinUno?.isValid()) return { ok: true, digits, country: "MX" };
  }
  return { ok: false, reason: "invalido" };
}
