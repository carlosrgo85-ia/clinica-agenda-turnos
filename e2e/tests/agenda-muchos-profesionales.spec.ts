import { test, expect } from "@playwright/test";

// Lo que jsdom no puede probar: el diseño real (encabezado y horas fijos al desplazarse) y el filtro con muchas columnas.
test.describe("Agenda con muchos profesionales", () => {
  test("al desplazarse, los nombres quedan fijos arriba y las horas a la izquierda", async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 700 });
    await page.goto("/app/calendar");
    const caja = page.locator(".calendar-grid-scroll");
    const encabezado = page.locator(".calendar-grid__header");
    await expect(page.locator(".calendar-grid__col-title")).toHaveCount(10);

    const desbordaAbajo = await caja.evaluate((e) => e.scrollHeight > e.clientHeight);
    const desbordaLados = await caja.evaluate((e) => e.scrollWidth > e.clientWidth);
    expect(desbordaAbajo).toBe(true);
    expect(desbordaLados).toBe(true);

    // Distancia del encabezado (y de las horas) al borde de la caja: si son «fijos», no cambia al desplazarse.
    const distancias = () =>
      page.evaluate(() => {
        const c = document.querySelector(".calendar-grid-scroll")!.getBoundingClientRect();
        const h = document.querySelector(".calendar-grid__header")!.getBoundingClientRect();
        const g = document.querySelector(".calendar-grid__body > .calendar-grid__gutter")!.getBoundingClientRect();
        return { arriba: h.top - c.top, izquierda: g.left - c.left };
      });
    const antes = await distancias();
    await caja.evaluate((e) => { e.scrollTop = 250; e.scrollLeft = 300; });
    expect(await caja.evaluate((e) => [e.scrollTop, e.scrollLeft])).toEqual([250, 300]);
    await expect.poll(async () => (await distancias()).arriba).toBeCloseTo(antes.arriba, 0);
    await expect.poll(async () => (await distancias()).izquierda).toBeCloseTo(antes.izquierda, 0);
    // Y la primera hora del día ya salió de la vista (de verdad se desplazó, no es que no había nada que mover).
    expect((await page.locator(".calendar-grid__body").boundingBox())!.y).toBeLessThan((await encabezado.boundingBox())!.y);
  });

  test("el filtro quita a quien se desmarca y la elección se recuerda al recargar", async ({ page }) => {
    await page.goto("/app/calendar");
    await expect(page.locator(".calendar-grid__col-title")).toHaveCount(10);

    await page.locator("#profesional").click();
    // Con «Todos» marcados, desmarcar a alguien lo quita de la vista.
    await page.getByRole("checkbox", { name: "Equipo 03" }).click();
    await page.getByRole("checkbox", { name: "Equipo 05" }).click();
    await page.keyboard.press("Escape");
    await expect(page.locator(".calendar-grid__col-title")).toHaveCount(8);
    await expect(page.locator(".calendar-grid__col-title", { hasText: "Equipo 03" })).toHaveCount(0);

    await page.reload();
    await expect(page.locator(".calendar-grid__col-title")).toHaveCount(8);
    await expect(page.locator(".calendar-grid__col-title", { hasText: "Equipo 05" })).toHaveCount(0);

    await page.locator("#profesional").click();
    await page.getByRole("button", { name: "Mostrar todos" }).click();
    await expect(page.locator(".calendar-grid__col-title")).toHaveCount(10);
  });
});
