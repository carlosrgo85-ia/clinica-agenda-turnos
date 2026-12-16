// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { InsurersPage } from "./InsurersPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

const SEGUROS = [
  { id: "i1", name: "GNP", enCatalogo: true, active: true },
  { id: "i2", name: "AXA", enCatalogo: true, active: false },
  { id: "i3", name: "MetLife", enCatalogo: true, active: null },
  { id: "i4", name: "Seguro viejo", enCatalogo: false, active: false },
  { id: "i5", name: "Seguro retirado", enCatalogo: false, active: true },
];

const edita = usuario({ permissions: ["seguros.ver", "seguros.editar"] });
const soloVer = usuario({ permissions: ["seguros.ver"] });

function rutas(seguros: unknown[] = SEGUROS, extra: Record<string, unknown> = {}) {
  return { [`GET ${BASE}/insurers`]: { seguros }, ...extra } as never;
}

function interruptor(nombre: string) {
  return within(screen.getByText(nombre).closest("tr")!).getByRole("switch");
}

describe("Seguros", () => {
  it("distingue activo, dado de baja y nunca tomado, y cuenta los activos", async () => {
    renderPantalla(<InsurersPage />, { sesion: soloVer, rutas: rutas() });
    await screen.findByText("GNP");
    expect(within(screen.getByText("GNP").closest("tr")!).getByText("Activo")).toBeInTheDocument();
    expect(within(screen.getByText("AXA").closest("tr")!).getByText("Dado de baja")).toBeInTheDocument();
    expect(within(screen.getByText("MetLife").closest("tr")!).getByText("—")).toBeInTheDocument();
    expect(screen.getByText(/2 activo\(s\)/)).toBeInTheDocument();
  });

  it("sin ningún activo avisa que el asistente va a derivar la consulta", async () => {
    renderPantalla(<InsurersPage />, { sesion: soloVer, rutas: rutas([{ id: "i1", name: "GNP", enCatalogo: true, active: null }]) });
    expect(await screen.findByText(/No hay ninguno activo: ante la pregunta, el asistente no va a afirmar ni negar nada/)).toBeInTheDocument();
  });

  it("un seguro que ya no está en el catálogo lo dice", async () => {
    renderPantalla(<InsurersPage />, { sesion: soloVer, rutas: rutas() });
    await screen.findByText("Seguro viejo");
    expect(within(screen.getByText("Seguro viejo").closest("tr")!).getByText(/Ya no está vigente en el catálogo/)).toBeInTheDocument();
  });

  it("catálogo vacío explica que lo administra la plataforma", async () => {
    renderPantalla(<InsurersPage />, { sesion: soloVer, rutas: rutas([]) });
    expect(await screen.findByText("Todavía no hay seguros en el catálogo")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<InsurersPage />, {
      sesion: soloVer,
      rutas: rutas([], { [`GET ${BASE}/insurers`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : { seguros: SEGUROS }) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("GNP")).toBeInTheDocument();
  });

  describe("redes", () => {
    const RED = { id: "i9", name: "Centauro", enCatalogo: true, active: true, isNetwork: true };

    it("una red lleva su etiqueta", async () => {
      renderPantalla(<InsurersPage />, { sesion: soloVer, rutas: rutas([RED]) });
      expect(within((await screen.findByText("Centauro")).closest("tr")!).getByText("Red")).toBeInTheDocument();
    });

    it("con una red ACTIVA explica que el asistente no niega las aseguradoras que no figuran", async () => {
      renderPantalla(<InsurersPage />, { sesion: soloVer, rutas: rutas([RED, SEGUROS[0]]) });
      expect(await screen.findByRole("note")).toHaveTextContent(/no le dice que no trabajan con ella/);
    });

    it("una red inactiva no cambia nada (rige la lista como única fuente)", async () => {
      renderPantalla(<InsurersPage />, { sesion: soloVer, rutas: rutas([{ ...RED, active: false }, SEGUROS[0]]) });
      await screen.findByText("Centauro");
      expect(screen.queryByRole("note")).not.toBeInTheDocument();
    });
  });

  describe("activar y dar de baja", () => {
    it("quien solo puede ver tiene todos los interruptores bloqueados", async () => {
      renderPantalla(<InsurersPage />, { sesion: soloVer, rutas: rutas() });
      await screen.findByText("GNP");
      for (const s of screen.getAllByRole("switch")) expect(s).toBeDisabled();
    });

    it("tomar uno manda active: true y lo avisa", async () => {
      const { api, user } = renderPantalla(<InsurersPage />, { sesion: edita, rutas: rutas(SEGUROS, { [`PUT ${BASE}/insurers/i3`]: {} }) });
      await screen.findByText("MetLife");
      await user.click(interruptor("MetLife"));
      expect(await screen.findByText("Trabajan con MetLife.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/insurers/i3`)[0].cuerpo).toEqual({ active: true });
    });

    it("darlo de baja manda active: false", async () => {
      const { api, user } = renderPantalla(<InsurersPage />, { sesion: edita, rutas: rutas(SEGUROS, { [`PUT ${BASE}/insurers/i1`]: {} }) });
      await screen.findByText("GNP");
      await user.click(interruptor("GNP"));
      expect(await screen.findByText("GNP dado de baja.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/insurers/i1`)[0].cuerpo).toEqual({ active: false });
    });

    it("uno que salió del catálogo se puede dar de baja pero no volver a tomar", async () => {
      renderPantalla(<InsurersPage />, { sesion: edita, rutas: rutas() });
      await screen.findByText("Seguro retirado");
      expect(interruptor("Seguro retirado")).toBeEnabled(); // activo: se puede dar de baja
      expect(interruptor("Seguro viejo")).toBeDisabled(); // ya de baja: no se retoma
      expect(interruptor("GNP")).toBeEnabled();
    });

    it("si el servidor lo rechaza muestra el motivo", async () => {
      const { user } = renderPantalla(<InsurersPage />, {
        sesion: edita,
        rutas: rutas(SEGUROS, { [`PUT ${BASE}/insurers/i3`]: { status: 409, body: { error: "El seguro ya no está en el catálogo" } } }),
      });
      await screen.findByText("MetLife");
      await user.click(interruptor("MetLife"));
      expect(await screen.findByText("El seguro ya no está en el catálogo")).toBeInTheDocument();
    });
  });
});
