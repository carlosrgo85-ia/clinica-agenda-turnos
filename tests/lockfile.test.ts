import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Los lockfiles solo pueden apuntar al registro PÚBLICO de npm.
 *
 * En la máquina de desarrollo `npm install` baja los paquetes de un Artifactory interno y **escribe esa URL en `package-lock.json`**. Render no
 * tiene acceso a ese host, y el build muere en `npm ci` (pasó el 2026-12-09 con `libphonenumber-js`: «npm ci … did not complete successfully»).
 * Si esta prueba falla: cambiar el host de la URL `resolved` por `https://registry.npmjs.org` (la integridad es la misma) y volver a correr.
 */
describe("package-lock.json", () => {
  for (const archivo of ["package-lock.json", "frontend/package-lock.json"]) {
    it(`${archivo}: todos los paquetes se bajan del registro público de npm`, () => {
      const lock = JSON.parse(readFileSync(archivo, "utf8")) as { packages?: Record<string, { resolved?: string }> };
      const fuera = Object.entries(lock.packages ?? {})
        .filter(([, p]) => p.resolved && !p.resolved.startsWith("https://registry.npmjs.org/"))
        .map(([nombre, p]) => `${nombre} → ${p.resolved}`);
      expect(fuera, `Paquetes que no vienen del registro público: ${fuera.join(", ")}`).toEqual([]);
    });
  }
});
