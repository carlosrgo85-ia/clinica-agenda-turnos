import { describe, expect, it } from "vitest";
import { ADDRESS_NOTES_MAX_LENGTH, isValidAddressNotes, normalizeAddressNotes } from "../src/services/address-notes";
import { buildSystemPrompt } from "../src/prompts/system-prompt";

describe("señas de la dirección: validación", () => {
  it("se normalizan a una sola línea, sin espacios de más; vacío = sin señas", () => {
    expect(normalizeAddressNotes("  Frente al banco\n edificio   azul ")).toBe("Frente al banco edificio azul");
    for (const vacio of ["", "   ", "\n\t", null, undefined, 42]) expect(normalizeAddressNotes(vacio)).toBeNull();
  });

  it("acepta hasta el límite y rechaza lo que pasa o no es texto", () => {
    expect(isValidAddressNotes(undefined)).toBe(true);
    expect(isValidAddressNotes(null)).toBe(true);
    expect(isValidAddressNotes("")).toBe(true);
    expect(isValidAddressNotes("x".repeat(ADDRESS_NOTES_MAX_LENGTH))).toBe(true);
    expect(isValidAddressNotes("x".repeat(ADDRESS_NOTES_MAX_LENGTH + 1))).toBe(false);
    expect(isValidAddressNotes(42)).toBe(false);
    expect(isValidAddressNotes({})).toBe(false);
    // El límite se cuenta DESPUÉS de normalizar: los espacios de sobra no cuentan.
    expect(isValidAddressNotes(`${"x".repeat(ADDRESS_NOTES_MAX_LENGTH)}      `)).toBe(true);
  });
});

describe("el asistente conoce las señas", () => {
  const base = { name: "RL Orthodontics", country: "MX", serviceNoun: "servicio", address: "Durango 33, Roma Nte." };
  const prompt = (extra: Record<string, unknown>) => buildSystemPrompt({ ...base, ...extra } as never, { esPrimeraVez: false, workingHours: [], seguros: [] } as never);

  it("las ve junto a la dirección, y sin señas no aparece nada de más", () => {
    expect(prompt({ addressNotes: "Frente al banco, edificio azul" })).toContain("Otras señas o puntos de referencia de la dirección: Frente al banco, edificio azul");
    expect(prompt({ addressNotes: null })).not.toContain("Otras señas");
    expect(prompt({ addressNotes: "  " })).not.toContain("Otras señas");
    expect(prompt({})).not.toContain("Otras señas");
  });
});
