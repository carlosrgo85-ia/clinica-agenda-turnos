// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { NotFoundPage, RedirectToConfiguration } from "./NotFoundPage";
import { renderPantalla, usuario } from "../test/render";
import { Ubicacion } from "../test/ubicacion";

function rutas() {
  return (
    <>
      <Routes>
        <Route path="/settings" element={<RedirectToConfiguration />} />
        <Route path="/configuration" element={<h1>Pantalla de Configuración</h1>} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      <Ubicacion />
    </>
  );
}

const sesion = usuario({ permissions: ["configuracion.ver"] });

describe("direcciones que la aplicación no conoce", () => {
  it("una dirección inexistente muestra un mensaje y un camino de vuelta, no una pantalla en blanco", async () => {
    renderPantalla(rutas(), { sesion, ruta: "/no-existe-esta-pantalla" });
    expect(await screen.findByRole("heading", { name: "Esta página no existe" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ir al inicio" })).toHaveAttribute("href", "/");
  });

  it("/settings (el enlace mal armado que llegó a salir en pagos y avisos) lleva a Configuración y CONSERVA ?cobro=ok", async () => {
    renderPantalla(rutas(), { sesion, ruta: "/settings?cobro=ok" });
    expect(await screen.findByRole("heading", { name: "Pantalla de Configuración" })).toBeInTheDocument();
    expect(screen.getByTestId("ubicacion")).toHaveTextContent("/configuration?cobro=ok");
  });

  it("/settings sin parámetros también llega a Configuración", async () => {
    renderPantalla(rutas(), { sesion, ruta: "/settings" });
    expect(await screen.findByRole("heading", { name: "Pantalla de Configuración" })).toBeInTheDocument();
    expect(screen.getByTestId("ubicacion")).toHaveTextContent("/configuration");
  });

  it("una pantalla que sí existe no cae en «no existe»", async () => {
    renderPantalla(rutas(), { sesion, ruta: "/configuration" });
    expect(await screen.findByRole("heading", { name: "Pantalla de Configuración" })).toBeInTheDocument();
    expect(screen.queryByText("Esta página no existe")).not.toBeInTheDocument();
  });
});
