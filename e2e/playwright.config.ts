import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { defineConfig } from "@playwright/test";
import { NOMBRE_BASE, PUERTO, SESION_ADMIN, URL_BASE } from "./datos";

/**
 * El navegador: el de Playwright si está instalado (`npx playwright install chromium`); si no, el que se
 * indique con `E2E_CHROMIUM`, o el Chromium ya descargado en la máquina de desarrollo.
 */
function navegador(): string | undefined {
  if (process.env.E2E_CHROMIUM) return process.env.E2E_CHROMIUM;
  const local = `${homedir()}/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome`;
  return existsSync(local) ? local : undefined;
}

function baseDeLosRecorridos(): string {
  const u = new URL(process.env.DATABASE_URL ?? "postgresql://clinica:clinica@localhost:5433/clinica_agenda");
  u.pathname = `/${NOMBRE_BASE}`;
  return u.toString();
}

export default defineConfig({
  testDir: "./tests",
  // Una sola base compartida: los recorridos van de a uno, en orden.
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  outputDir: "../test-results/e2e",
  use: {
    baseURL: URL_BASE,
    locale: "es-MX",
    timezoneId: "America/Mexico_City",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: { executablePath: navegador(), args: ["--no-sandbox"] },
  },
  projects: [
    { name: "sesion", testMatch: /sesion\.setup\.ts/ },
    { name: "recorridos", testMatch: /.*\.spec\.ts/, testIgnore: /login\.spec\.ts/, dependencies: ["sesion"], use: { storageState: SESION_ADMIN } },
    // El de iniciar sesión parte sin sesión.
    { name: "login", testMatch: /login\.spec\.ts/, dependencies: ["sesion"], use: { storageState: { cookies: [], origins: [] } } },
  ],
  webServer: {
    // Rehace la base y recién entonces levanta la API (que sirve también la SPA compilada en /app).
    command: "npx tsx e2e/prepare.ts && npx tsx src/index.ts",
    cwd: "..",
    url: `${URL_BASE}/auth/me`,
    // /auth/me responde 401 sin sesión: alcanza para saber que el servidor ya atiende.
    ignoreHTTPSErrors: true,
    reuseExistingServer: false,
    timeout: 180_000,
    env: { PORT: String(PUERTO), DATABASE_URL: baseDeLosRecorridos(), NODE_ENV: "test", PUBLIC_BASE_URL: URL_BASE },
    stdout: "pipe",
  },
});
