import { mkdirSync } from "node:fs";
import { test as setup, expect } from "@playwright/test";
import { ADMIN, SESION_ADMIN } from "../datos";

// Se inicia sesión UNA vez y se reutiliza: el login tiene un tope de intentos por IP (10 cada 15 minutos).
setup("iniciar sesión como admin de la clínica", async ({ page }) => {
  mkdirSync("e2e/.auth", { recursive: true });
  await page.goto("/app/login");
  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Contraseña").fill(ADMIN.password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByRole("heading", { name: "Citas" })).toBeVisible();
  await page.context().storageState({ path: SESION_ADMIN });
});
