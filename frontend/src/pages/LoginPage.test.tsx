// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { LoginPage } from "./LoginPage";
import { renderPantalla, usuario } from "../test/render";
import { Ubicacion } from "../test/ubicacion";

function pantalla() {
  return (
    <>
      <LoginPage />
      <Ubicacion />
    </>
  );
}

describe("Iniciar sesión", () => {
  it("muestra el formulario y el enlace para recuperar la contraseña", async () => {
    renderPantalla(pantalla(), { sesion: null, ruta: "/login" });
    expect(await screen.findByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
    expect(screen.getByLabelText("Contraseña")).toHaveAttribute("type", "password");
    expect(screen.getByRole("link", { name: "Olvidé mi contraseña" })).toHaveAttribute("href", "/forgot-password");
  });

  it("manda el email y la contraseña y, entrando, va al inicio", async () => {
    const { api, user } = renderPantalla(pantalla(), {
      sesion: null,
      ruta: "/login",
      rutas: { "POST /auth/login": usuario({ permissions: ["citas.ver"] }) },
    });
    await user.type(await screen.findByLabelText("Email"), "ana@clinica.test");
    await user.type(screen.getByLabelText("Contraseña"), "secreta123");
    await user.click(screen.getByRole("button", { name: "Ingresar" }));

    await waitFor(() => expect(screen.getByTestId("ubicacion")).toHaveTextContent(/^\/$/));
    expect(api.de("POST /auth/login")[0].cuerpo).toEqual({ email: "ana@clinica.test", password: "secreta123" });
  });

  it("vuelve a la pantalla que se quería abrir (redirect)", async () => {
    const { user } = renderPantalla(pantalla(), {
      sesion: null,
      ruta: "/login?redirect=%2Fusers",
      rutas: { "POST /auth/login": usuario() },
    });
    await user.type(await screen.findByLabelText("Email"), "ana@clinica.test");
    await user.type(screen.getByLabelText("Contraseña"), "x");
    await user.click(screen.getByRole("button", { name: "Ingresar" }));
    await waitFor(() => expect(screen.getByTestId("ubicacion")).toHaveTextContent("/users"));
  });

  it("con credenciales inválidas muestra el mensaje, no entra y deja volver a intentar", async () => {
    const { user } = renderPantalla(pantalla(), {
      sesion: null,
      ruta: "/login",
      rutas: { "POST /auth/login": { status: 401, body: { error: "Email o contraseña inválidos" } } },
    });
    await user.type(await screen.findByLabelText("Email"), "ana@clinica.test");
    await user.type(screen.getByLabelText("Contraseña"), "mala");
    await user.click(screen.getByRole("button", { name: "Ingresar" }));

    expect(await screen.findByText("Email o contraseña inválidos")).toBeInTheDocument();
    expect(screen.getByTestId("ubicacion")).toHaveTextContent("/login");
    expect(screen.getByRole("button", { name: "Ingresar" })).toBeEnabled();
    expect(screen.getByLabelText("Email")).toHaveValue("ana@clinica.test");
  });

  it("si se pasa por un exceso de intentos (429) muestra el motivo del servidor", async () => {
    const { user } = renderPantalla(pantalla(), {
      sesion: null,
      ruta: "/login",
      rutas: { "POST /auth/login": { status: 429, body: { error: "Demasiados intentos, espera un rato." } } },
    });
    await user.type(await screen.findByLabelText("Email"), "ana@clinica.test");
    await user.type(screen.getByLabelText("Contraseña"), "x");
    await user.click(screen.getByRole("button", { name: "Ingresar" }));
    expect(await screen.findByText("Demasiados intentos, espera un rato.")).toBeInTheDocument();
  });

  it("mientras espera la respuesta no deja volver a enviar", async () => {
    let soltar: (v: unknown) => void = () => {};
    const { api, user } = renderPantalla(pantalla(), {
      sesion: null,
      ruta: "/login",
      rutas: { "POST /auth/login": () => new Promise((resolver) => (soltar = resolver)) },
    });
    await user.type(await screen.findByLabelText("Email"), "ana@clinica.test");
    await user.type(screen.getByLabelText("Contraseña"), "x");
    await user.click(screen.getByRole("button", { name: "Ingresar" }));
    const enCurso = await screen.findByRole("button", { name: "Ingresando…" });
    expect(enCurso).toBeDisabled();
    await user.click(enCurso);
    expect(api.de("POST /auth/login")).toHaveLength(1);
    soltar(usuario());
  });

  it("sin completar el formulario no manda nada", async () => {
    const { api, user } = renderPantalla(pantalla(), { sesion: null, ruta: "/login", rutas: { "POST /auth/login": usuario() } });
    await user.click(await screen.findByRole("button", { name: "Ingresar" }));
    expect(api.de("POST /auth/login")).toHaveLength(0);
  });

  it("quien ya tiene sesión no ve el formulario: sigue de largo", async () => {
    renderPantalla(pantalla(), { sesion: usuario(), ruta: "/login?redirect=%2Fcalendar" });
    await waitFor(() => expect(screen.getByTestId("ubicacion")).toHaveTextContent("/calendar"));
    expect(screen.queryByRole("heading", { name: "Iniciar sesión" })).not.toBeInTheDocument();
  });
});
