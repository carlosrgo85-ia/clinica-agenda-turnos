import { test, expect } from "@playwright/test";
import { ADMIN } from "../datos";

// Parten sin sesión. Pocos intentos a propósito: el login tiene un tope por IP (10 cada 15 minutos).
test.describe("Iniciar y cerrar sesión", () => {
  test("una contraseña incorrecta no deja entrar y lo dice", async ({ page }) => {
    await page.goto("/app/login");
    await page.getByLabel("Email").fill(ADMIN.email);
    await page.getByLabel("Contraseña").fill("no-es-esta");
    await page.getByRole("button", { name: "Ingresar" }).click();
    await expect(page.getByText("Email o contraseña inválidos")).toBeVisible();
    await expect(page).toHaveURL(/\/app\/login/);
  });

  test("sin sesión, una pantalla interna manda al login", async ({ page }) => {
    await page.goto("/app/patients");
    await expect(page).toHaveURL(/\/app\/login/);
  });

  test("entra con la contraseña correcta, queda en Citas y cerrar sesión vuelve al login", async ({ page }) => {
    await page.goto("/app/login");
    await page.getByLabel("Email").fill(ADMIN.email);
    await page.getByLabel("Contraseña").fill(ADMIN.password);
    await page.getByRole("button", { name: "Ingresar" }).click();
    await expect(page.getByRole("heading", { name: "Citas", level: 1 })).toBeVisible();

    await page.getByRole("button", { name: new RegExp(ADMIN.name) }).click();
    await page.getByRole("menuitem", { name: "Cerrar sesión" }).click();
    await expect(page).toHaveURL(/\/app\/login/);

    // La sesión se cerró de verdad: volver a una pantalla interna no la recupera.
    await page.goto("/app/calendar");
    await expect(page).toHaveURL(/\/app\/login/);
  });
});
