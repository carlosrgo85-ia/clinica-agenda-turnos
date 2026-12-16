// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { RequireAuth } from "./RequireAuth";
import { renderPantalla, usuario } from "../test/render";
import { Ubicacion } from "../test/ubicacion";

describe("la puerta de acceso (RequireAuth)", () => {
  it("sin sesión manda a iniciar sesión y recuerda a dónde se quería ir", async () => {
    renderPantalla(
      <>
        <RequireAuth>
          <p>Contenido privado</p>
        </RequireAuth>
        <Ubicacion />
      </>,
      { sesion: null, ruta: "/users?pagina=2" }
    );
    await waitFor(() => expect(screen.getByTestId("ubicacion")).toHaveTextContent("/login?redirect=%2Fusers%3Fpagina%3D2"));
    expect(screen.queryByText("Contenido privado")).not.toBeInTheDocument();
  });

  it("con sesión muestra el contenido", async () => {
    renderPantalla(
      <RequireAuth>
        <p>Contenido privado</p>
      </RequireAuth>,
      { sesion: usuario() }
    );
    expect(await screen.findByText("Contenido privado")).toBeInTheDocument();
  });

  it("mientras verifica la sesión no muestra el contenido ni redirige", async () => {
    renderPantalla(
      <>
        <RequireAuth>
          <p>Contenido privado</p>
        </RequireAuth>
        <Ubicacion />
      </>,
      { sesion: null, ruta: "/users", rutas: { "GET /auth/me": () => new Promise(() => {}) } }
    );
    expect(await screen.findByText("Cargando…")).toBeInTheDocument();
    expect(screen.queryByText("Contenido privado")).not.toBeInTheDocument();
    expect(screen.getByTestId("ubicacion")).toHaveTextContent("/users");
  });
});
