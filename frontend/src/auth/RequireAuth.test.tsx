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

// --- Sesión que vence con la aplicación abierta ---
import { Route, Routes } from "react-router-dom";
import { useState } from "react";
import { api } from "../api/client";
import { LoginPage } from "../pages/LoginPage";

function Pantalla() {
  const [dato, setDato] = useState("sin datos");
  return (
    <div>
      <p>Pantalla privada</p>
      <p>{dato}</p>
      <button onClick={() => api.get("/dashboard/clinics/c1/algo").then(() => setDato("datos cargados")).catch(() => setDato("falló"))}>Cargar</button>
    </div>
  );
}

function App() {
  return (
    <>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/users" element={<RequireAuth><Pantalla /></RequireAuth>} />
      </Routes>
      <Ubicacion />
    </>
  );
}

describe("la sesión vence con la aplicación abierta", () => {
  const rutasVencida = {
    "GET /dashboard/clinics/c1/algo": { status: 401, body: { error: "Sesión inválida o vencida" } },
  };

  it("un 401 de la API manda a iniciar sesión, avisa por qué y recuerda la pantalla", async () => {
    const { user } = renderPantalla(<App />, { sesion: usuario(), ruta: "/users?pagina=2", rutas: rutasVencida });
    await screen.findByText("Pantalla privada");
    await user.click(screen.getByRole("button", { name: "Cargar" }));
    await waitFor(() => expect(screen.getByTestId("ubicacion")).toHaveTextContent("/login?redirect=%2Fusers%3Fpagina%3D2&expirada=1"));
    expect(screen.getByText(/Tu sesión venció/)).toBeInTheDocument();
    expect(screen.queryByText("Pantalla privada")).not.toBeInTheDocument();
  });

  it("al volver a entrar regresa a la pantalla en la que estaba, y el aviso ya no sale", async () => {
    const { user } = renderPantalla(<App />, {
      sesion: usuario(),
      ruta: "/users",
      rutas: { ...rutasVencida, "POST /auth/login": usuario() },
    });
    await screen.findByText("Pantalla privada");
    await user.click(screen.getByRole("button", { name: "Cargar" }));
    await screen.findByText(/Tu sesión venció/);
    await user.type(screen.getByLabelText("Email"), "ana@clinica.test");
    await user.type(screen.getByLabelText("Contraseña"), "una-contraseña");
    await user.click(screen.getByRole("button", { name: "Ingresar" }));
    await waitFor(() => expect(screen.getByTestId("ubicacion")).toHaveTextContent("/users"));
    expect(await screen.findByText("Pantalla privada")).toBeInTheDocument();
    expect(screen.queryByText(/Tu sesión venció/)).not.toBeInTheDocument();
  });

  it("un 401 de «contraseña incorrecta» NO se confunde con una sesión vencida", async () => {
    const { user } = renderPantalla(<App />, {
      sesion: null,
      ruta: "/login",
      rutas: { "POST /auth/login": { status: 401, body: { error: "Email o contraseña inválidos" } } },
    });
    await user.type(await screen.findByLabelText("Email"), "ana@clinica.test");
    await user.type(screen.getByLabelText("Contraseña"), "mala");
    await user.click(screen.getByRole("button", { name: "Ingresar" }));
    expect(await screen.findByText("Email o contraseña inválidos")).toBeInTheDocument();
    expect(screen.queryByText(/Tu sesión venció/)).not.toBeInTheDocument();
    expect(screen.getByTestId("ubicacion")).toHaveTextContent("/login");
  });

  it("sin sesión abierta, un 401 no dispara el aviso de «venció» (nunca hubo sesión)", async () => {
    renderPantalla(<App />, { sesion: null, ruta: "/users" });
    await waitFor(() => expect(screen.getByTestId("ubicacion")).toHaveTextContent("/login?redirect=%2Fusers"));
    expect(screen.getByTestId("ubicacion")).not.toHaveTextContent("expirada");
    expect(screen.queryByText(/Tu sesión venció/)).not.toBeInTheDocument();
  });
});
