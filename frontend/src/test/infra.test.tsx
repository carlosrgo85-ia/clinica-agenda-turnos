// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { useAuth } from "../auth/AuthContext";
import { api as cliente } from "../api/client";
import { renderPantalla, usuario } from "./render";

function Quien() {
  const { user, hasPermission } = useAuth();
  return <p>{user ? `${user.name} ${hasPermission("x.ver") ? "puede" : "no puede"}` : "sin sesión"}</p>;
}

describe("infraestructura de pruebas de pantalla", () => {
  it("carga la sesión de la API falsa con el AuthProvider real", async () => {
    renderPantalla(<Quien />, { sesion: usuario({ name: "Ana", permissions: ["x.ver"] }) });
    expect(await screen.findByText("Ana puede")).toBeInTheDocument();
  });

  it("sin sesión (401) la pantalla ve a nadie", async () => {
    renderPantalla(<Quien />, { sesion: null });
    expect(await screen.findByText("sin sesión")).toBeInTheDocument();
  });

  it("una ruta sin declarar queda registrada y responde 599", async () => {
    const { api } = renderPantalla(<Quien />, { sesion: usuario() });
    await screen.findByText(/Ana/);
    await expect(cliente.get("/dashboard/no-declarada")).rejects.toMatchObject({ status: 599 });
    expect(api.sinManejar).toEqual(["GET /dashboard/no-declarada"]);
  });

  it("registra los pedidos con su cuerpo y sus parámetros", async () => {
    const { api } = renderPantalla(<Quien />, {
      sesion: usuario(),
      rutas: { "PUT /dashboard/clinics/:id/algo": { ok: true } },
    });
    await cliente.put("/dashboard/clinics/c9/algo", { a: 1 });
    expect(api.de("PUT /dashboard/clinics/:id/algo")[0]).toMatchObject({ params: { id: "c9" }, cuerpo: { a: 1 } });
  });
});
