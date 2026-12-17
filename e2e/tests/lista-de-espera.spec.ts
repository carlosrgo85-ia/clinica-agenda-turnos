import { test, expect } from "@playwright/test";
import { PACIENTE, SERVICIO } from "../datos";

test.describe("Lista de espera", () => {
  test("se anota a alguien, aparece en la lista y se quita", async ({ page }) => {
    await page.goto("/app/waitlist");
    await expect(page.getByRole("heading", { name: "Lista de espera", level: 1 })).toBeVisible();

    await page.getByRole("button", { name: "Anotar a alguien" }).click();
    await page.locator("#espera-paciente").fill(PACIENTE.nombre);
    await page.getByRole("button", { name: new RegExp(PACIENTE.apellido) }).click();
    await page.locator("#espera-svc").selectOption({ label: SERVICIO });
    await page.getByRole("button", { name: /^Anotar/ }).last().click();

    await expect(page.getByText("Anotado en la lista de espera.")).toBeVisible();
    const fila = page.getByRole("row", { name: new RegExp(PACIENTE.nombre) });
    await expect(fila).toBeVisible();

    await fila.getByRole("button", { name: "Quitar" }).click();
    await expect(page.getByText("Quitada de la lista de espera.")).toBeVisible();
    await expect(page.getByRole("row", { name: new RegExp(PACIENTE.nombre) })).toHaveCount(0);
  });
});
