// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { PlatformInsurersPage } from "./PlatformInsurersPage";
import { renderPantalla, usuario } from "../test/render";

const SEGUROS = [
  { id: "i1", name: "GNP", active: true, isNetwork: false, clinicas: 3, clinicasActivas: 2 },
  { id: "i2", name: "Centauro", active: true, isNetwork: true, clinicas: 1, clinicasActivas: 0 },
  { id: "i3", name: "AXA", active: false, isNetwork: false, clinicas: 0, clinicasActivas: 0 },
];

const edita = usuario({ clinicId: null, permissions: ["seguros.ver", "seguros.editar"] });
const soloVer = usuario({ clinicId: null, permissions: ["seguros.ver"] });

function rutas(extra: Record<string, unknown> = {}) {
  return { "GET /platform/insurers": SEGUROS, ...extra } as never;
}

describe("Catálogo de seguros (plataforma)", () => {
  it("lista cada seguro con su tipo, en cuántas clínicas está y si está vigente", async () => {
    renderPantalla(<PlatformInsurersPage />, { sesion: soloVer, rutas: rutas() });
    const gnp = (await screen.findByText("GNP")).closest("tr")!;
    expect(within(gnp).getByText("Aseguradora")).toBeInTheDocument();
    expect(within(gnp).getByText("3")).toBeInTheDocument();
    expect(within(screen.getByText("Centauro").closest("tr")!).getByText("Red")).toBeInTheDocument();
    expect(within(screen.getByText("AXA").closest("tr")!).getByText("—")).toBeInTheDocument();
  });

  it("un usuario de una clínica no tiene acceso", async () => {
    renderPantalla(<PlatformInsurersPage />, { sesion: usuario({ clinicId: "c1", permissions: ["seguros.ver"] }), rutas: rutas() });
    expect(await screen.findByText(/Esta pantalla es de plataforma/)).toBeInTheDocument();
  });

  it("sin seguros invita a cargar el primero", async () => {
    renderPantalla(<PlatformInsurersPage />, { sesion: soloVer, rutas: rutas({ "GET /platform/insurers": [] }) });
    expect(await screen.findByText("Todavía no hay seguros")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<PlatformInsurersPage />, {
      sesion: soloVer,
      rutas: rutas({ "GET /platform/insurers": () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : SEGUROS) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("GNP")).toBeInTheDocument();
  });

  it("quien solo puede ver no tiene formulario ni interruptores activos", async () => {
    renderPantalla(<PlatformInsurersPage />, { sesion: soloVer, rutas: rutas() });
    await screen.findByText("GNP");
    expect(screen.queryByRole("heading", { name: "Nuevo seguro" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Renombrar" })).not.toBeInTheDocument();
    for (const s of screen.getAllByRole("switch")) expect(s).toBeDisabled();
  });

  describe("crear", () => {
    it("manda el nombre y si es una red", async () => {
      const { api, user } = renderPantalla(<PlatformInsurersPage />, { sesion: edita, rutas: rutas({ "POST /platform/insurers": { id: "i9" } }) });
      await user.type(await screen.findByLabelText("Nombre"), "  Odontoprev ");
      await user.click(screen.getByLabelText(/Es una red o administradora de planes/));
      await user.click(screen.getByRole("button", { name: "Agregar" }));
      expect(await screen.findByText('"Odontoprev" agregado.')).toBeInTheDocument();
      expect(api.de("POST /platform/insurers")[0].cuerpo).toEqual({ name: "Odontoprev", isNetwork: true });
      expect(screen.getByLabelText("Nombre")).toHaveValue("");
    });

    it("sin marcar la casilla es una aseguradora", async () => {
      const { api, user } = renderPantalla(<PlatformInsurersPage />, { sesion: edita, rutas: rutas({ "POST /platform/insurers": { id: "i9" } }) });
      await user.type(await screen.findByLabelText("Nombre"), "MetLife");
      await user.click(screen.getByRole("button", { name: "Agregar" }));
      await screen.findByText('"MetLife" agregado.');
      expect(api.de("POST /platform/insurers")[0].cuerpo).toEqual({ name: "MetLife", isNetwork: false });
    });

    it("muestra el rechazo del servidor", async () => {
      const { user } = renderPantalla(<PlatformInsurersPage />, {
        sesion: edita,
        rutas: rutas({ "POST /platform/insurers": { status: 409, body: { error: "Ya existe ese seguro" } } }),
      });
      await user.type(await screen.findByLabelText("Nombre"), "GNP");
      await user.click(screen.getByRole("button", { name: "Agregar" }));
      expect(await screen.findByText("Ya existe ese seguro")).toBeInTheDocument();
    });
  });

  describe("renombrar y tipo", () => {
    it("renombrar manda el nombre nuevo", async () => {
      const { api, user } = renderPantalla(<PlatformInsurersPage />, { sesion: edita, rutas: rutas({ "PUT /platform/insurers/i1": {} }) });
      await user.click(within((await screen.findByText("GNP")).closest("tr")!).getByRole("button", { name: "Renombrar" }));
      const campo = screen.getByLabelText("Nombre");
      await user.clear(campo);
      await user.type(campo, "GNP Seguros");
      await user.click(screen.getByRole("button", { name: "Guardar nombre" }));
      expect(await screen.findByText('Renombrado a "GNP Seguros".')).toBeInTheDocument();
      expect(api.de("PUT /platform/insurers/i1")[0].cuerpo).toEqual({ name: "GNP Seguros" });
    });

    it("el interruptor de tipo pasa una aseguradora a red (y al revés)", async () => {
      const { api, user } = renderPantalla(<PlatformInsurersPage />, { sesion: edita, rutas: rutas({ "PUT /platform/insurers/i1": {}, "PUT /platform/insurers/i2": {} }) });
      await user.click(await screen.findByRole("switch", { name: "GNP es una red o administradora de planes" }));
      expect(await screen.findByText('"GNP" ahora es una red.')).toBeInTheDocument();
      expect(api.de("PUT /platform/insurers/i1")[0].cuerpo).toEqual({ isNetwork: true });
      await user.click(await screen.findByRole("switch", { name: "Centauro es una red o administradora de planes" }));
      expect(await screen.findByText('"Centauro" ahora es una aseguradora.')).toBeInTheDocument();
      expect(api.de("PUT /platform/insurers/i2")[0].cuerpo).toEqual({ isNetwork: false });
    });
  });

  describe("vigencia", () => {
    it("uno que alguna clínica tiene ACTIVO no se puede desactivar: se frena antes de llamar a la API", async () => {
      const { api, user } = renderPantalla(<PlatformInsurersPage />, { sesion: edita, rutas: rutas() });
      const gnp = (await screen.findByText("GNP")).closest("tr")!;
      await user.click(within(gnp).getAllByRole("switch")[1]); // el de «Vigente»
      const aviso = await screen.findByRole("alertdialog");
      expect(within(aviso).getByText(/2 clínica\(s\) lo tienen activo/)).toBeInTheDocument();
      expect(api.llamadas.filter((l) => l.metodo === "PUT")).toEqual([]);
    });

    it("uno tomado solo por clínicas que ya lo dieron de baja sí se desactiva", async () => {
      const { api, user } = renderPantalla(<PlatformInsurersPage />, { sesion: edita, rutas: rutas({ "PUT /platform/insurers/i2": {} }) });
      const centauro = (await screen.findByText("Centauro")).closest("tr")!;
      await user.click(within(centauro).getAllByRole("switch")[1]);
      expect(await screen.findByText('"Centauro" desactivado.')).toBeInTheDocument();
      expect(api.de("PUT /platform/insurers/i2")[0].cuerpo).toEqual({ active: false });
    });

    it("si el servidor lo rechaza igual muestra el motivo y recarga para reflejar lo guardado", async () => {
      const { api, user } = renderPantalla(<PlatformInsurersPage />, {
        sesion: edita,
        rutas: rutas({ "PUT /platform/insurers/i2": { status: 409, body: { error: "Hay clínicas que lo usan" } } }),
      });
      const centauro = (await screen.findByText("Centauro")).closest("tr")!;
      const antes = api.de("GET /platform/insurers").length;
      await user.click(within(centauro).getAllByRole("switch")[1]);
      expect(await screen.findByText("Hay clínicas que lo usan")).toBeInTheDocument();
      expect(api.de("GET /platform/insurers").length).toBeGreaterThan(antes);
    });

    it("reactivar uno vigente=false", async () => {
      const { api, user } = renderPantalla(<PlatformInsurersPage />, { sesion: edita, rutas: rutas({ "PUT /platform/insurers/i3": {} }) });
      await user.click(within((await screen.findByText("AXA")).closest("tr")!).getAllByRole("switch")[1]);
      expect(await screen.findByText('"AXA" activado.')).toBeInTheDocument();
      expect(api.de("PUT /platform/insurers/i3")[0].cuerpo).toEqual({ active: true });
    });
  });
});
