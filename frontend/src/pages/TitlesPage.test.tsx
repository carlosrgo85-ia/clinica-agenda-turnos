// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { TitlesPage } from "./TitlesPage";
import { renderPantalla, usuario } from "../test/render";

const TITULOS = [
  { id: "t1", name: "Dra.", active: true, profesionales: 4, clinicas: 2 },
  { id: "t2", name: "Lic.", active: true, profesionales: 0, clinicas: 1 },
  { id: "t3", name: "Prof.", active: false, profesionales: 0, clinicas: 0 },
];

const edita = usuario({ clinicId: null, permissions: ["titulos.ver", "titulos.editar"] });
const soloVer = usuario({ clinicId: null, permissions: ["titulos.ver"] });

function rutas(extra: Record<string, unknown> = {}) {
  return { "GET /platform/titles": TITULOS, ...extra } as never;
}

describe("Títulos (plataforma)", () => {
  it("lista cada título con cuántos profesionales lo usan y en cuántas clínicas está habilitado", async () => {
    renderPantalla(<TitlesPage />, { sesion: soloVer, rutas: rutas() });
    const dra = (await screen.findByText("Dra.")).closest("tr")!;
    expect(within(dra).getByText("4")).toBeInTheDocument();
    expect(within(dra).getByText("2")).toBeInTheDocument();
    expect(within(dra).getByRole("switch")).toBeChecked();
    expect(within(screen.getByText("Lic.").closest("tr")!).getByText("—")).toBeInTheDocument();
    expect(within(screen.getByText("Prof.").closest("tr")!).getByRole("switch")).not.toBeChecked();
  });

  it("un usuario de una clínica no tiene acceso", async () => {
    renderPantalla(<TitlesPage />, { sesion: usuario({ clinicId: "c1", permissions: ["titulos.ver"] }), rutas: rutas() });
    expect(await screen.findByText(/Esta pantalla es de plataforma/)).toBeInTheDocument();
  });

  it("sin títulos invita a cargar el primero", async () => {
    renderPantalla(<TitlesPage />, { sesion: soloVer, rutas: rutas({ "GET /platform/titles": [] }) });
    expect(await screen.findByText("Todavía no hay títulos")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<TitlesPage />, {
      sesion: soloVer,
      rutas: rutas({ "GET /platform/titles": () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : TITULOS) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Dra.")).toBeInTheDocument();
  });

  it("quien solo puede ver no tiene formulario, ni «Renombrar», y los interruptores están bloqueados", async () => {
    renderPantalla(<TitlesPage />, { sesion: soloVer, rutas: rutas() });
    await screen.findByText("Dra.");
    expect(screen.queryByRole("heading", { name: "Nuevo título" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Renombrar" })).not.toBeInTheDocument();
    for (const s of screen.getAllByRole("switch")) expect(s).toBeDisabled();
  });

  describe("crear", () => {
    it("manda el nombre recortado y limpia el campo; sin nombre no manda nada", async () => {
      const { api, user } = renderPantalla(<TitlesPage />, { sesion: edita, rutas: rutas({ "POST /platform/titles": { id: "t9" } }) });
      await user.click(await screen.findByRole("button", { name: "Agregar" }));
      expect(api.de("POST /platform/titles")).toHaveLength(0);
      await user.type(screen.getByLabelText("Nombre"), "  Manicurista ");
      await user.click(screen.getByRole("button", { name: "Agregar" }));
      expect(await screen.findByText('Título "Manicurista" creado.')).toBeInTheDocument();
      expect(api.de("POST /platform/titles")[0].cuerpo).toEqual({ name: "Manicurista" });
      expect(screen.getByLabelText("Nombre")).toHaveValue("");
    });

    it("muestra el rechazo del servidor (nombre repetido)", async () => {
      const { user } = renderPantalla(<TitlesPage />, {
        sesion: edita,
        rutas: rutas({ "POST /platform/titles": { status: 409, body: { error: "Ya existe un título con ese nombre" } } }),
      });
      await user.type(await screen.findByLabelText("Nombre"), "Dra.");
      await user.click(screen.getByRole("button", { name: "Agregar" }));
      expect(await screen.findByText("Ya existe un título con ese nombre")).toBeInTheDocument();
    });
  });

  describe("renombrar", () => {
    it("se puede aunque esté en uso, y avisa que se propaga a las fichas", async () => {
      const { api, user } = renderPantalla(<TitlesPage />, { sesion: edita, rutas: rutas({ "PUT /platform/titles/t1": {} }) });
      await user.click(within((await screen.findByText("Dra.")).closest("tr")!).getByRole("button", { name: "Renombrar" }));
      expect(screen.getByRole("heading", { name: 'Renombrar "Dra."' })).toBeInTheDocument();
      expect(screen.getByText(/Se renombra en las 4 ficha\(s\) que lo usan/)).toBeInTheDocument();
      const campo = screen.getByLabelText("Nombre");
      expect(campo).toHaveValue("Dra.");
      await user.clear(campo);
      await user.type(campo, "Dra");
      await user.click(screen.getByRole("button", { name: "Guardar nombre" }));
      expect(await screen.findByText('Título renombrado a "Dra".')).toBeInTheDocument();
      expect(api.de("PUT /platform/titles/t1")[0].cuerpo).toEqual({ name: "Dra" });
      expect(screen.getByRole("heading", { name: "Nuevo título" })).toBeInTheDocument();
    });

    it("cancelar vuelve al formulario de alta sin mandar nada", async () => {
      const { api, user } = renderPantalla(<TitlesPage />, { sesion: edita, rutas: rutas() });
      await user.click(within((await screen.findByText("Lic.")).closest("tr")!).getByRole("button", { name: "Renombrar" }));
      await user.click(screen.getByRole("button", { name: "Cancelar" }));
      expect(screen.getByRole("heading", { name: "Nuevo título" })).toBeInTheDocument();
      expect(api.llamadas.filter((l) => l.metodo === "PUT")).toEqual([]);
    });
  });

  describe("activar y desactivar", () => {
    it("uno sin profesionales se desactiva directo", async () => {
      const { api, user } = renderPantalla(<TitlesPage />, { sesion: edita, rutas: rutas({ "PUT /platform/titles/t2": {} }) });
      await user.click(within((await screen.findByText("Lic.")).closest("tr")!).getByRole("switch"));
      expect(await screen.findByText('"Lic." desactivado.')).toBeInTheDocument();
      expect(api.de("PUT /platform/titles/t2")[0].cuerpo).toEqual({ active: false });
    });

    it("uno que algún profesional tiene puesto NO se puede desactivar: la pantalla lo frena antes de llamar a la API", async () => {
      const { api, user } = renderPantalla(<TitlesPage />, { sesion: edita, rutas: rutas() });
      await user.click(within((await screen.findByText("Dra.")).closest("tr")!).getByRole("switch"));
      const aviso = await screen.findByRole("alertdialog");
      expect(within(aviso).getByText('No se puede desactivar "Dra."')).toBeInTheDocument();
      expect(within(aviso).getByText(/4 profesional\(es\) lo tienen puesto/)).toBeInTheDocument();
      expect(api.llamadas.filter((l) => l.metodo === "PUT")).toEqual([]);
      await user.click(within(aviso).getByRole("button", { name: "Entendido" }));
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });

    it("reactivar uno desactivado", async () => {
      const { api, user } = renderPantalla(<TitlesPage />, { sesion: edita, rutas: rutas({ "PUT /platform/titles/t3": {} }) });
      await user.click(within((await screen.findByText("Prof.")).closest("tr")!).getByRole("switch"));
      expect(await screen.findByText('"Prof." activado.')).toBeInTheDocument();
      expect(api.de("PUT /platform/titles/t3")[0].cuerpo).toEqual({ active: true });
    });
  });
});
