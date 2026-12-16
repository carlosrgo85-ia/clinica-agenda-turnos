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
      execSync("npx vitest run", { cwd: "frontend", stdio: "pipe", encoding: "utf8" });
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string };
      // Lo que falló, no todo el ruido de la salida.
      const salida = `${e.stdout ?? ""}${e.stderr ?? ""}`.split("\n").filter((l) => /×|FAIL|Error|expected/.test(l)).slice(0, 30).join("\n");
      expect.fail(`Fallaron pruebas del frontend:\n${salida}`);
    }
  }, 180_000);
});
