import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Los enlaces que el SERVIDOR arma hacia la aplicación (correos de cobro, el regreso desde Stripe, invitaciones) tienen que apuntar a
 * pantallas que EXISTEN. Un `/app/settings` que no existía (la pantalla es `/configuration`) dejó en blanco la pantalla de una persona
 * que acababa de pagar (2026-12-18). Esta prueba recorre `src/` y comprueba cada `/app/<ruta>` contra las rutas de `frontend/src/App.tsx`.
 */

const raiz = path.resolve(__dirname, "..");

function archivosTs(dir: string): string[] {
  return readdirSync(dir).flatMap((nombre) => {
    const completo = path.join(dir, nombre);
    return statSync(completo).isDirectory() ? archivosTs(completo) : completo.endsWith(".ts") ? [completo] : [];
  });
}

const app = readFileSync(path.join(raiz, "frontend/src/App.tsx"), "utf8");
// `/settings` es solo una redirección para enlaces viejos mal armados: NO cuenta como una pantalla a la que el servidor pueda apuntar.
const REDIRECCIONES_VIEJAS = new Set(["settings"]);
const rutasDeLaApp = new Set([...app.matchAll(/<Route\s+path="\/([^"*]+)"/g)].map((m) => m[1]).filter((r) => !REDIRECCIONES_VIEJAS.has(r)));

describe("los enlaces del servidor hacia la aplicación", () => {
  const enlaces: { archivo: string; ruta: string }[] = [];
  for (const archivo of archivosTs(path.join(raiz, "src"))) {
    const texto = readFileSync(archivo, "utf8");
    for (const m of texto.matchAll(/\/app\/([a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*)/g)) {
      enlaces.push({ archivo: path.relative(raiz, archivo), ruta: m[1] });
    }
  }

  it("encuentra los enlaces (si no, la prueba no estaría revisando nada)", () => {
    expect(enlaces.length).toBeGreaterThan(3);
    expect(rutasDeLaApp.size).toBeGreaterThan(10);
  });

  it("todo `/app/<ruta>` que arma el servidor es una pantalla que existe en la aplicación", () => {
    const rotos = enlaces.filter((e) => !rutasDeLaApp.has(e.ruta) && !["login"].includes(e.ruta));
    expect(rotos, `Enlaces a pantallas que no existen en App.tsx: ${JSON.stringify(rotos)}`).toEqual([]);
  });

  it("la pantalla de Configuración (a donde van los avisos de cobro) existe", () => {
    expect(rutasDeLaApp.has("configuration")).toBe(true);
  });
});
