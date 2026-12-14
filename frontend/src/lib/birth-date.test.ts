import { describe, expect, it } from "vitest";
import { edadEnAnios, textoDeEdad } from "./birth-date";

describe("edad", () => {
  it("cuenta años cumplidos: el día antes del cumpleaños todavía no", () => {
    expect(edadEnAnios("1990-12-15", "2030-12-14")).toBe(39);
    expect(edadEnAnios("1990-12-15", "2030-12-15")).toBe(40);
  });
  it("texto: años, un año, y meses para los menores de un año", () => {
    expect(textoDeEdad("2020-06-01", "2030-06-01")).toBe("10 años");
    expect(textoDeEdad("2029-06-01", "2030-06-01")).toBe("1 año");
    expect(textoDeEdad("2030-01-10", "2030-06-09")).toBe("4 meses");
  });
});
