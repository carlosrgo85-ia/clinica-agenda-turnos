// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { SetPasswordPage } from "./SetPasswordPage";
import { renderPantalla } from "../test/render";

describe("Elegir contraseña (invitación o recuperación)", () => {
  it("sin el token del link no deja elegir nada", async () => {
    renderPantalla(<SetPasswordPage />, { sesion: null, ruta: "/set-password" });
    expect(await screen.findByText(/Falta el token del link/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Contraseña nueva")).not.toBeInTheDocument();
  });

  it("manda el token del link junto con la contraseña y confirma", async () => {
    const { api, user } = renderPantalla(<SetPasswordPage />, {
      sesion: null,
      ruta: "/set-password?token=abc123",
      rutas: { "POST /auth/reset-password": {} },
    });
    await user.type(await screen.findByLabelText("Contraseña nueva"), "secreta1234");
    await user.click(screen.getByRole("button", { name: "Guardar contraseña" }));
    expect(await screen.findByText(/Contraseña establecida/)).toBeInTheDocument();
    expect(api.de("POST /auth/reset-password")[0].cuerpo).toEqual({ token: "abc123", password: "secreta1234" });
    expect(screen.getByRole("link", { name: "Ir a iniciar sesión" })).toHaveAttribute("href", "/login");
  });

  it("el campo pide al menos 8 caracteres (el navegador lo valida; el servidor también)", async () => {
    renderPantalla(<SetPasswordPage />, { sesion: null, ruta: "/set-password?token=abc123" });
    const campo = await screen.findByLabelText("Contraseña nueva");
    expect(campo).toHaveAttribute("minlength", "8");
    expect(campo).toBeRequired();
    expect(screen.getByText("Mínimo 8 caracteres.")).toBeInTheDocument();
  });

  it("un link vencido o ya usado muestra el motivo del servidor y deja intentar de nuevo", async () => {
    const { user } = renderPantalla(<SetPasswordPage />, {
      sesion: null,
      ruta: "/set-password?token=viejo",
      rutas: { "POST /auth/reset-password": { status: 400, body: { error: "El link venció" } } },
    });
    await user.type(await screen.findByLabelText("Contraseña nueva"), "secreta1234");
    await user.click(screen.getByRole("button", { name: "Guardar contraseña" }));
    expect(await screen.findByText("El link venció")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Guardar contraseña" })).toBeEnabled();
  });
});
