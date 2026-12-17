import { test, expect } from "@playwright/test";
import { ADMIN } from "../datos";

test.describe("Sesión vencida con la aplicación abierta", () => {
  test("avisa, manda al login y al volver a entrar regresa a la aplicación", async ({ page, context }) => {
    await page.goto("/app/calendar");
    await expect(page.getByRole("heading", { name: "Agenda" })).toBeVisible();

    // Se simula el vencimiento: el servidor ya no reconoce la sesión.
    await context.clearCookies();
    await page.getByRole("link", { name: "Pacientes" }).first().click();

    await expect(page).toHaveURL(/\/app\/login\?.*expirada=1/);
    await expect(page.getByText(/Tu sesión venció/)).toBeVisible();

    await page.getByLabel("Email").fill(ADMIN.email);
    await page.getByLabel("Contraseña").fill(ADMIN.password);
    await page.getByRole("button", { name: "Ingresar" }).click();
    await expect(page).not.toHaveURL(/\/app\/login/);
  });
});
