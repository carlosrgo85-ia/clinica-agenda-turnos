// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { HolidaysPage } from "./HolidaysPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";
const ANIO = new Date().getFullYear();

function respuesta(over: Record<string, unknown> = {}) {
  return {
    year: ANIO,
    aniosRelevantes: [ANIO],
    country: "MX",
    paisSoportado: true,
    paisesSoportados: [{ id: "MX", name: "México" }],
    pendientes: 2,
    feriados: [
      { dateKey: `${ANIO}-01-01`, name: "Año Nuevo", yaCargado: true },
      { dateKey: `${ANIO}-02-05`, name: "Día de la Constitución", yaCargado: false },
      { dateKey: `${ANIO}-12-25`, name: "Navidad", yaCargado: false },
    ],
    ...over,
  };
}

const edita = usuario({ permissions: ["feriados.ver", "feriados.editar"] });
const soloVer = usuario({ permissions: ["feriados.ver"] });

describe("Feriados", () => {
  it("lista los feriados del año con su estado y el país de la clínica", async () => {
    const { api } = renderPantalla(<HolidaysPage />, {
      sesion: soloVer,
      rutas: { [`GET ${BASE}/holidays`]: respuesta() },
    });
    expect(await screen.findByText(/País: México \(MX\)/)).toBeInTheDocument();
    const nuevo = screen.getByText("Año Nuevo").closest("tr")!;
    expect(within(nuevo).getByText("Cargado")).toBeInTheDocument();
    expect(within(nuevo).getByText(`01/01/${ANIO}`)).toBeInTheDocument();
    const navidad = screen.getByText("Navidad").closest("tr")!;
    expect(within(navidad).getByText("Pendiente")).toBeInTheDocument();
    expect(api.de(`GET ${BASE}/holidays`)[0].query.get("year")).toBe(String(ANIO));
  });

  it("quien solo puede ver no tiene casillas ni botones de aplicar", async () => {
    renderPantalla(<HolidaysPage />, { sesion: soloVer, rutas: { [`GET ${BASE}/holidays`]: respuesta() } });
    await screen.findByText("Navidad");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Aplicar/ })).not.toBeInTheDocument();
  });

  it("sin país (o sin catálogo para ese país) pide configurarlo en lugar de mostrar una lista vacía", async () => {
    renderPantalla(<HolidaysPage />, {
      sesion: edita,
      rutas: { [`GET ${BASE}/holidays`]: respuesta({ country: null, feriados: [], pendientes: 0 }) },
    });
    expect(await screen.findByText("Falta configurar el país")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Ir a Configuración/ })).toHaveAttribute("href", "/configuration");
  });

  it("un año sin feriados lo dice", async () => {
    renderPantalla(<HolidaysPage />, {
      sesion: edita,
      rutas: { [`GET ${BASE}/holidays`]: respuesta({ feriados: [], pendientes: 0 }) },
    });
    expect(await screen.findByText("Sin feriados para este año")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<HolidaysPage />, {
      sesion: edita,
      rutas: { [`GET ${BASE}/holidays`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : respuesta()) },
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Navidad")).toBeInTheDocument();
  });

  describe("aplicar", () => {
    it("solo los pendientes tienen casilla (los ya cargados no se pueden volver a aplicar)", async () => {
      renderPantalla(<HolidaysPage />, { sesion: edita, rutas: { [`GET ${BASE}/holidays`]: respuesta() } });
      await screen.findByText("Navidad");
      expect(within(screen.getByText("Año Nuevo").closest("tr")!).queryByRole("checkbox")).not.toBeInTheDocument();
      expect(within(screen.getByText("Navidad").closest("tr")!).getByRole("checkbox")).toBeInTheDocument();
    });

    it("«Aplicar seleccionados» manda solo las fechas marcadas y avisa cuántas cargó", async () => {
      const { api, user } = renderPantalla(<HolidaysPage />, {
        sesion: edita,
        rutas: { [`GET ${BASE}/holidays`]: respuesta(), [`POST ${BASE}/holidays/apply`]: { cargados: [`${ANIO}-12-25`], omitidos: [] } },
      });
      await screen.findByText("Navidad");
      const aplicar = screen.getByRole("button", { name: /Aplicar seleccionados \(0\)/ });
      expect(aplicar).toBeDisabled();
      await user.click(within(screen.getByText("Navidad").closest("tr")!).getByRole("checkbox"));
      await user.click(screen.getByRole("button", { name: /Aplicar seleccionados \(1\)/ }));

      expect(await screen.findByText("Se cargaron 1 feriado(s).")).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/holidays/apply`)[0].cuerpo).toEqual({ year: ANIO, dateKeys: [`${ANIO}-12-25`] });
    });

    it("«Aplicar todos los pendientes» no manda fechas: el servidor aplica todas", async () => {
      const { api, user } = renderPantalla(<HolidaysPage />, {
        sesion: edita,
        rutas: { [`GET ${BASE}/holidays`]: respuesta(), [`POST ${BASE}/holidays/apply`]: { cargados: ["a", "b"], omitidos: [] } },
      });
      await user.click(await screen.findByRole("button", { name: /Aplicar todos los pendientes \(2\)/ }));
      expect(await screen.findByText("Se cargaron 2 feriado(s).")).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/holidays/apply`)[0].cuerpo).toEqual({ year: ANIO });
    });

    it("sin pendientes no ofrece aplicar", async () => {
      renderPantalla(<HolidaysPage />, {
        sesion: edita,
        rutas: { [`GET ${BASE}/holidays`]: respuesta({ pendientes: 0, feriados: [{ dateKey: `${ANIO}-01-01`, name: "Año Nuevo", yaCargado: true }] }) },
      });
      await screen.findByText("Año Nuevo");
      expect(screen.queryByRole("button", { name: /Aplicar/ })).not.toBeInTheDocument();
    });

    it("si falla muestra el motivo y no recarga", async () => {
      const { user } = renderPantalla(<HolidaysPage />, {
        sesion: edita,
        rutas: { [`GET ${BASE}/holidays`]: respuesta(), [`POST ${BASE}/holidays/apply`]: { status: 400, body: { error: "El país de la clínica no tiene catálogo" } } },
      });
      await user.click(await screen.findByRole("button", { name: /Aplicar todos los pendientes/ }));
      expect(await screen.findByText("El país de la clínica no tiene catálogo")).toBeInTheDocument();
    });
  });

  it("cambiar de año pide ese año", async () => {
    const { api, user } = renderPantalla(<HolidaysPage />, { sesion: edita, rutas: { [`GET ${BASE}/holidays`]: respuesta() } });
    await screen.findByText("Navidad");
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: String(ANIO + 1) }));
    await waitFor(() => expect(api.de(`GET ${BASE}/holidays`).at(-1)?.query.get("year")).toBe(String(ANIO + 1)));
  });
});
