import { describe, expect, it } from "vitest";
import { parseEmail } from "../src/services/email-address";
import { mensajeDeCorreo } from "../src/services/email-confirmation";

describe("parseEmail: valida la forma y avisa de los errores de tipeo comunes", () => {
  it("acepta correos normales y los deja limpios y en minúsculas", () => {
    expect(parseEmail("maria@gmail.com")).toEqual({ ok: true, email: "maria@gmail.com" });
    expect(parseEmail("  María.López+citas@Example.COM.mx ")).toEqual({ ok: false }); // la í no es válida en la parte local
    expect(parseEmail("  Juan.Perez+citas@Example.COM.mx ")).toEqual({ ok: true, email: "juan.perez+citas@example.com.mx" });
    expect(parseEmail("<juan@correo.com>.")).toEqual({ ok: true, email: "juan@correo.com" });
    expect(parseEmail("mailto:ana_1@sub.dominio.org")).toEqual({ ok: true, email: "ana_1@sub.dominio.org" });
  });

  it("rechaza lo que no es un correo", () => {
    for (const malo of ["", "   ", "juan", "juan@", "@gmail.com", "juan@gmail", "juan@@gmail.com", "juan@gmail..com", "ju an@gmail.com", ".juan@gmail.com", "juan.@gmail.com", "juan@-gmail.com", "juan@gmail.c", "a..b@gmail.com"]) {
      expect(parseEmail(malo), malo).toMatchObject({ ok: false });
    }
    expect(parseEmail(undefined)).toEqual({ ok: false });
    expect(parseEmail(42)).toEqual({ ok: false });
    expect(parseEmail(`${"a".repeat(65)}@gmail.com`)).toEqual({ ok: false });
    expect(parseEmail(`a@${"b".repeat(250)}.com`)).toEqual({ ok: false });
  });

  it("un error de tipeo común no se guarda: se rechaza y se sugiere el correo bien escrito", () => {
    expect(parseEmail("juan@gmial.com")).toEqual({ ok: false, sugerencia: "juan@gmail.com" });
    expect(parseEmail("juan@hotmail.con")).toEqual({ ok: false, sugerencia: "juan@hotmail.com" });
    expect(parseEmail("Juan@Gmail.Con")).toEqual({ ok: false, sugerencia: "juan@gmail.com" });
  });
});

describe("mensajeDeCorreo: lo que se le dice a la persona sale de lo guardado", () => {
  it("repite el correo anotado, dice para qué se usa y pide corregirlo si no es", () => {
    const m = mensajeDeCorreo({ estado: "guardado", email: "juan@gmail.com", reemplazo: false })!;
    expect(m).toContain("juan@gmail.com");
    expect(m).toContain("recordatorios");
    expect(m).toContain("Si no es correcto");
  });

  it("cuando corrige uno que ya había, dice que lo actualizó", () => {
    expect(mensajeDeCorreo({ estado: "guardado", email: "nuevo@gmail.com", reemplazo: true })).toContain("actualicé su correo: nuevo@gmail.com");
  });

  it("un correo inválido pide escribirlo de nuevo, y con sugerencia pregunta si quiso decir ése", () => {
    expect(mensajeDeCorreo({ estado: "invalido", texto: "juan@gmail" })).toContain("¿Me lo podría escribir de nuevo?");
    const s = mensajeDeCorreo({ estado: "invalido", texto: "juan@gmial.com", sugerencia: "juan@gmail.com" })!;
    expect(s).toContain("¿Quiso decir juan@gmail.com?");
  });

  it("al quitarlo lo confirma; sin cambios o sin correo no dice nada", () => {
    expect(mensajeDeCorreo({ estado: "quitado" })).toContain("borré su correo");
    expect(mensajeDeCorreo({ estado: "sin_cambios" })).toBeNull();
    expect(mensajeDeCorreo(null)).toBeNull();
  });

  it("va de usted", () => {
    for (const c of [
      { estado: "guardado", email: "a@b.co", reemplazo: false },
      { estado: "invalido", texto: "x" },
      { estado: "quitado" },
    ] as const) {
      expect(mensajeDeCorreo(c)).not.toMatch(/puedes|podés|escríbeme|escribime|quisiste/i);
    }
  });
});
