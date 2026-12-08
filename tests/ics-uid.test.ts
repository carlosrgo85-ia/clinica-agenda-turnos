import { describe, expect, it } from "vitest";
import { resolveIcsRootId } from "../src/services/ics-uid";

const cadena = (mapa: Record<string, string | null>) => async (id: string) => mapa[id] ?? null;

describe("resolveIcsRootId: el UID del evento es el de la primera cita de la cadena", () => {
  it("una cita sin reprogramar es su propia raíz", async () => {
    expect(await resolveIcsRootId("a", cadena({}))).toBe("a");
  });
  it("sigue la cadena hasta la primera, aunque se haya movido varias veces", async () => {
    expect(await resolveIcsRootId("c", cadena({ c: "b", b: "a", a: null }))).toBe("a");
  });
  it("un ciclo en los datos no la cuelga", async () => {
    expect(await resolveIcsRootId("a", cadena({ a: "b", b: "a" }))).toBe("b");
  });
});
