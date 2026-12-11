import { describe, expect, it } from "vitest";
import { aplicarAMarcados, filtrarItems } from "./checklist-filter";

const items = [
  { id: "1", label: "Limpieza dental" },
  { id: "2", label: "Carillas de cerámica" },
  { id: "3", label: "Carillas de resina" },
  { id: "4", label: "Extracción simple" },
];

describe("filtrarItems", () => {
  it("busca sin acentos ni mayúsculas", () => {
    expect(filtrarItems(items, "CERAMICA").map((i) => i.id)).toEqual(["2"]);
    expect(filtrarItems(items, "extraccion").map((i) => i.id)).toEqual(["4"]);
  });
  it("sin texto devuelve todo y sin coincidencias devuelve nada", () => {
    expect(filtrarItems(items, "  ")).toHaveLength(4);
    expect(filtrarItems(items, "zzz")).toEqual([]);
  });
});

describe("aplicarAMarcados", () => {
  it("marcar todos respeta lo que muestra el filtro y no duplica", () => {
    const visibles = filtrarItems(items, "carillas");
    expect(aplicarAMarcados(["1", "2"], visibles, true)).toEqual(["1", "2", "3"]);
  });
  it("quitar todos solo desmarca lo visible: lo oculto se conserva", () => {
    const visibles = filtrarItems(items, "carillas");
    expect(aplicarAMarcados(["1", "2", "3", "4"], visibles, false)).toEqual(["1", "4"]);
  });
});
