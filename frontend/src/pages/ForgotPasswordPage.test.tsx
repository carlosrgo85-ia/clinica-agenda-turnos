// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { ForgotPasswordPage } from "./ForgotPasswordPage";
import { renderPantalla } from "../test/render";

describe("Recuperar contraseña", () => {
  it("pide el email y vuelve a iniciar sesión", async () => {
    renderPantalla(<ForgotPasswordPage />, { sesion: null });
    expect(await screen.findByLabelText("Email")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Volver a iniciar sesión" })).toHaveAttribute("href", "/login");
  });

  it("manda el email y responde lo mismo exista o no la cuenta (no revela qué emails están registrados)", async () => {
    const { api, user } = renderPantalla(<ForgotPasswordPage />, { sesion: null, rutas: { "POST /auth/forgot-password": {} } });
    await user.type(await screen.findByLabelText("Email"), "ana@clinica.test");
    await user.click(screen.getByRole("button", { name: "Enviar link" }));
    expect(await screen.findByText("Si el email existe, te llegó un link para elegir una contraseña nueva.")).toBeInTheDocument();
    expect(api.de("POST /auth/forgot-password")[0].cuerpo).toEqual({ email: "ana@clinica.test" });
    expect(screen.queryByLabelText("Email")).not.toBeInTheDocument();
  });

  it("aunque el servidor falle dice lo mismo (nunca delata la cuenta)", async () => {
    const { user } = renderPantalla(<ForgotPasswordPage />, {
      sesion: null,
      rutas: { "POST /auth/forgot-password": { status: 500, body: { error: "SMTP caído" } } },
    });
    await user.type(await screen.findByLabelText("Email"), "nadie@x.test");
    await user.click(screen.getByRole("button", { name: "Enviar link" }));
    expect(await screen.findByText(/Si el email existe/)).toBeInTheDocument();
    expect(screen.queryByText("SMTP caído")).not.toBeInTheDocument();
  });

  it("sin email no manda nada", async () => {
    const { api, user } = renderPantalla(<ForgotPasswordPage />, { sesion: null, rutas: { "POST /auth/forgot-password": {} } });
    await user.click(await screen.findByRole("button", { name: "Enviar link" }));
    expect(api.de("POST /auth/forgot-password")).toHaveLength(0);
  });
});
