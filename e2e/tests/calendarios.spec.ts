import { test, expect } from "@playwright/test";

test.describe("Calendarios: conectar una cuenta de Google", () => {
  test("«Conectar Google Calendar» lleva a Google con el cliente de la plataforma y un state firmado", async ({ page }) => {
    await page.goto("/app/calendars");
    await expect(page.getByRole("heading", { name: "Calendarios" })).toBeVisible();

    // El botón es un enlace que abre otra pestaña. No se sigue la redirección a Google (nunca se sale de verdad):
    // se pide el enlace con la sesión de la persona y se lee a dónde la mandaría el servidor.
    const enlace = page.getByRole("link", { name: "Conectar Google Calendar" });
    await expect(enlace).toHaveAttribute("target", "_blank");
    const href = await enlace.getAttribute("href");
    expect(href).toContain("/oauth/google/start");

    const respuesta = await page.request.get(href!, { maxRedirects: 0 });
    expect(respuesta.status()).toBe(302);
    const url = new URL(respuesta.headers()["location"]);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("e2e-client-id.apps.googleusercontent.com");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:3100/oauth/google/callback");
    expect(url.searchParams.get("access_type")).toBe("offline"); // sin esto Google no entrega refresh token
    expect(url.searchParams.get("prompt")).toBe("consent");
    const scope = url.searchParams.get("scope") ?? "";
    expect(scope).toContain("calendar.events");
    expect(scope.split(" ")).not.toContain("https://www.googleapis.com/auth/calendar"); // nunca el scope completo
    expect(url.searchParams.get("state")).toMatch(/\./); // el state va firmado
  });

  test("sin sesión, el enlace de conexión no lleva a Google", async ({ playwright }) => {
    const anonimo = await playwright.request.newContext({ baseURL: "http://localhost:3100", storageState: { cookies: [], origins: [] } });
    const respuesta = await anonimo.get("/oauth/google/start?clinicId=cualquiera", { maxRedirects: 0 });
    expect(respuesta.status()).toBe(401);
    await anonimo.dispose();
  });

  test("un callback con un state adulterado se rechaza y no deja ninguna cuenta conectada", async ({ page }) => {
    const respuesta = await page.goto("/oauth/google/callback?code=cualquiera&state=adulterado.firma");
    expect(respuesta?.status()).toBe(400); // con sesión válida: el rechazo es por el state, no por falta de sesión
    await page.goto("/app/calendars");
    await expect(page.getByRole("heading", { name: "Calendarios" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Conectar Google Calendar" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Reconectar" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Desconectar" })).toHaveCount(0);
  });
});
