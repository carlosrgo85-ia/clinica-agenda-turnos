// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { CatalogsHubPage } from "./CatalogsHubPage";
import { renderPantalla, usuario } from "../test/render";

describe("Catálogos", () => {
  it("cada tarjeta lleva a su catálogo", async () => {
    renderPantalla(<CatalogsHubPage />, {
      sesion: usuario({ clinicId: null, permissions: ["planes.ver", "titulos.ver", "paises.ver", "secretos.ver", "seguros.ver"] }),
    });
    expect(await screen.findByRole("heading", { name: "Catálogos" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Planes/ })).toHaveAttribute("href", "/platform/catalogs/plans");
    expect(screen.getByRole("link", { name: /Títulos/ })).toHaveAttribute("href", "/platform/catalogs/titles");
    expect(screen.getByRole("link", { name: /Países/ })).toHaveAttribute("href", "/platform/catalogs/countries");
    expect(screen.getByRole("link", { name: /Secretos/ })).toHaveAttribute("href", "/platform/catalogs/secrets");
  });

  it("solo aparecen las tarjetas para las que hay permiso (la misma regla que el menú)", async () => {
    renderPantalla(<CatalogsHubPage />, { sesion: usuario({ clinicId: null, permissions: ["paises.ver"] }) });
    expect(await screen.findByRole("link", { name: /Países/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Planes/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Secretos/ })).not.toBeInTheDocument();
  });

  it("sin permiso sobre ningún catálogo lo dice", async () => {
    renderPantalla(<CatalogsHubPage />, { sesion: usuario({ clinicId: null, permissions: [] }) });
    expect(await screen.findByText(/no tiene permisos sobre ninguno de los catálogos/)).toBeInTheDocument();
  });

  it("un usuario de una clínica no tiene acceso", async () => {
    renderPantalla(<CatalogsHubPage />, { sesion: usuario({ clinicId: "c1", permissions: ["paises.ver"] }) });
    expect(await screen.findByText(/Esta pantalla es de plataforma/)).toBeInTheDocument();
  });
});
