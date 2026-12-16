import { test, expect } from "@playwright/test";
import { PACIENTE, PROFESIONAL, SERVICIO } from "../datos";

test.describe("Agenda: agendar y cancelar una cita", () => {
  test("se agenda para mañana a las 11:00, se ve en la grilla y se cancela con motivo", async ({ page }) => {
    await page.goto("/app/calendar");
    await expect(page.getByRole("heading", { name: "Agenda" })).toBeVisible();
    await page.getByRole("button", { name: "Siguiente" }).click(); // mañana: siempre es futuro y cae dentro del horario

    await page.getByRole("button", { name: "Nueva cita" }).click();
    const dialogo = page.getByRole("dialog", { name: "Nueva cita" });

    // Paciente existente, buscado por nombre.
    await dialogo.getByPlaceholder("Busca por nombre o teléfono").fill(PACIENTE.nombre);
    await dialogo.getByRole("button", { name: new RegExp(`${PACIENTE.nombre} ${PACIENTE.apellido}`) }).click();

    await dialogo.locator("#cita-servicio").click();
    await page.getByRole("option", { name: new RegExp(SERVICIO) }).click();
    await dialogo.locator("#cita-profesional").click();
    await page.getByRole("option", { name: PROFESIONAL }).click();
    await dialogo.getByLabel("Hora").fill("11:00");
    await dialogo.getByRole("button", { name: "Crear cita" }).click();

    await expect(dialogo).toBeHidden();
    const cita = page.locator(".calendar-cita", { hasText: PACIENTE.nombre });
    await expect(cita).toBeVisible();

    // Se abre, se cancela con motivo y deja de verse.
    await cita.click();
    const edicion = page.getByRole("dialog", { name: "Editar cita" });
    await edicion.getByRole("button", { name: "Cancelar cita" }).click();
    await page.getByLabel("Motivo (opcional)").fill("Prueba de recorrido");
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar cita" }).click();

    await expect(page.locator(".calendar-cita", { hasText: PACIENTE.nombre })).toHaveCount(0);
  });

  test("agendar a quien ya tiene una cita a esa hora pide confirmación y no escribe nada hasta confirmarla", async ({ page }) => {
    await page.goto("/app/calendar");
    await page.getByRole("button", { name: "Siguiente" }).click();

    const crear = async () => {
      await page.getByRole("button", { name: "Nueva cita" }).click();
      const d = page.getByRole("dialog", { name: "Nueva cita" });
      await d.getByPlaceholder("Busca por nombre o teléfono").fill(PACIENTE.nombre);
      await d.getByRole("button", { name: new RegExp(PACIENTE.apellido) }).click();
      await d.locator("#cita-servicio").click();
      await page.getByRole("option", { name: new RegExp(SERVICIO) }).click();
      await d.locator("#cita-profesional").click();
      await page.getByRole("option", { name: PROFESIONAL }).click();
      await d.getByLabel("Hora").fill("15:00");
      await d.getByRole("button", { name: "Crear cita" }).click();
      return d;
    };

    const primero = await crear();
    await expect(primero).toBeHidden();
    await expect(page.locator(".calendar-cita", { hasText: PACIENTE.nombre })).toHaveCount(1);

    // La misma persona, a la misma hora: es una regla dura (no se salta confirmando).
    const segundo = await crear();
    await expect(segundo.getByText(/otra cita|se pisa|superpone/i)).toBeVisible();
    await expect(page.locator(".calendar-cita", { hasText: PACIENTE.nombre })).toHaveCount(1);
  });
});
