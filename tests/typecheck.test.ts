import { execSync } from "node:child_process";
import { describe, expect, it } from "vitest";

/**
 * La revisión de tipos del frontend, **la misma que corre el build de Render** (`tsc -b`, de `npm run build --prefix frontend`).
 *
 * `tsc --noEmit` NO sirve para esto: el `tsconfig.json` del frontend tiene `files: []` y solo referencia a `tsconfig.app.json`, así que sin `-b` no revisa ningún
 * archivo y pasa siempre. Pasó el 2026-12-10: se usó `addressNotes` en una pantalla sin agregarlo al tipo, la revisión local salió en blanco y el despliegue falló en Render.
 */
function revisar(comando: string, cwd: string): string {
  try {
    execSync(comando, { cwd, stdio: "pipe", encoding: "utf8" });
    return "";
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    return `${e.stdout ?? ""}${e.stderr ?? ""}`.trim();
  }
}

describe("tipos", () => {
  it("el frontend compila con `tsc -b` (lo que hace el build de Render)", () => {
    expect(revisar("npx tsc -b", "frontend"), "errores de tipos en el frontend").toBe("");
  }, 120_000);

  it("el backend compila con `tsc --noEmit`", () => {
    expect(revisar("npx tsc --noEmit -p .", "."), "errores de tipos en el backend").toBe("");
  }, 120_000);
});
