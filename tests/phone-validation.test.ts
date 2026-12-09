import { describe, expect, it } from "vitest";
import { validateWhatsAppNumber } from "../src/services/phone";
import { parseFacebookProfile, parseInstagramHandle } from "../src/services/social-handles";

describe("validateWhatsAppNumber: reglas de cada país", () => {
  it("acepta números válidos de varios países, con formato libre, y devuelve solo dígitos", () => {
    expect(validateWhatsAppNumber("+52 55 1234 5678")).toEqual({ ok: true, digits: "525512345678", country: "MX" });
    expect(validateWhatsAppNumber("+54 9 11 5555-1234")).toMatchObject({ ok: true, country: "AR" });
    expect(validateWhatsAppNumber("+1 (305) 555-1234")).toMatchObject({ ok: true, country: "US" });
    expect(validateWhatsAppNumber("0052 55 1234 5678")).toMatchObject({ ok: true, digits: "525512345678" });
  });

  it("acepta el 521 de WhatsApp en México y lo guarda como vino (no lo reescribe)", () => {
    expect(validateWhatsAppNumber("5215512345678")).toEqual({ ok: true, digits: "5215512345678", country: "MX" });
  });

  it("rechaza lo que no es un número del país que dice su prefijo", () => {
    expect(validateWhatsAppNumber("+52 55 1234")).toEqual({ ok: false, reason: "invalido" });
    expect(validateWhatsAppNumber("52551234567")).toMatchObject({ ok: false, reason: "invalido" }); // 9 dígitos nacionales
    expect(validateWhatsAppNumber("123456789")).toMatchObject({ ok: false, reason: "invalido" }); // sin código de país
    expect(validateWhatsAppNumber("55 1234 5678 99999 999")).toEqual({ ok: false, reason: "formato" });
    expect(validateWhatsAppNumber("abc")).toEqual({ ok: false, reason: "formato" });
  });
});

describe("cuentas de Instagram y Facebook", () => {
  it("Instagram: usuario con o sin @ o link, en minúsculas", () => {
    expect(parseInstagramHandle("@Mi.Usuario_1")).toEqual({ ok: true, value: "mi.usuario_1" });
    expect(parseInstagramHandle("https://www.instagram.com/mi.usuario/?hl=es")).toEqual({ ok: true, value: "mi.usuario" });
    expect(parseInstagramHandle("con espacios").ok).toBe(false);
    expect(parseInstagramHandle("a".repeat(31)).ok).toBe(false);
    expect(parseInstagramHandle(".empieza").ok).toBe(false);
    expect(parseInstagramHandle(42).ok).toBe(false);
  });

  it("Facebook: usuario, link o id numérico", () => {
    expect(parseFacebookProfile("https://www.facebook.com/maria.lopez.123")).toEqual({ ok: true, value: "maria.lopez.123" });
    expect(parseFacebookProfile("fb.com/maria.lopez")).toEqual({ ok: true, value: "maria.lopez" });
    expect(parseFacebookProfile("https://facebook.com/profile.php?id=100012345678901")).toEqual({ ok: true, value: "100012345678901" });
    expect(parseFacebookProfile("abc").ok).toBe(false); // menos de 5
    expect(parseFacebookProfile("con espacios").ok).toBe(false);
  });
});
