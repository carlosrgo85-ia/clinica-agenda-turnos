import { execSync } from "node:child_process";
import { describe, expect, it } from "vitest";

/**
 * Las pruebas del frontend (lógica pura y pantallas), con SU configuración de vitest (`frontend/vite.config.ts`:
 * jsdom, la API falsa, `src/test/`). Corren aparte de las del backend, y por eso es fácil olvidarse de correrlas:
 * este archivo hace que `npm test` de la raíz las incluya.
 */
describe("frontend", () => {
  it("las pruebas del frontend pasan", () => {
    try {
      // maxBuffer grande: la salida de las pruebas de pantalla pasa de 1 MB (el valor por defecto) y cortaba el proceso.
      execSync("npx vitest run", { cwd: "frontend", stdio: "pipe", encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; message?: string };
      // Lo que falló, no todo el ruido de la salida.
      const lineas = `${e.stdout ?? ""}${e.stderr ?? ""}`.split("\n").filter((l) => /×|FAIL|Error|expected/.test(l)).slice(0, 30);
      const salida = lineas.length > 0 ? lineas.join("\n") : (e.message ?? "sin detalle");
      expect.fail(`Fallaron pruebas del frontend:\n${salida}`);
    }
  }, 180_000);
});
