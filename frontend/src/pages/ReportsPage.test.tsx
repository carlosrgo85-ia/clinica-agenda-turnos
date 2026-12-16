// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { ReportsPage } from "./ReportsPage";
import { renderPantalla, usuario } from "../test/render";
import type { Pedido } from "../test/fake-api";

const BASE = "/dashboard/clinics/c1";

// Un día fijo: el rango por defecto son los últimos 30 días contados desde hoy.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2030-06-17T12:00:00.000Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

function informe(clave: string, over: Record<string, unknown> = {}) {
  return {
    informe: clave,
    titulo: clave,
    periodo: { desde: "2030-05-19", hasta: "2030-06-17", base: "evento" },
    desdeDatos: null,
    kpis: [
      { clave: "citas", etiqueta: "Citas del período", valor: 40, formato: "numero" },
      { clave: "atendidas", etiqueta: "Atendidas", valor: 30, formato: "numero" },
      { clave: "canceladas", etiqueta: "Canceladas", valor: 5, formato: "numero", ayuda: "Citas dadas de baja." },
      { clave: "tasa_cancelacion", etiqueta: "Tasa de cancelación", valor: 12.5, formato: "porcentaje" },
      { clave: "sin_confirmar", etiqueta: "Sin confirmar", valor: null, formato: "numero" },
    ],
    tablas: [],
    detalle: { titulo: "Detalle", columnas: [], filas: [], total: 0, truncado: false },
    notas: [],
    ...over,
  };
}

const sesion = usuario({ permissions: ["reportes.ver"] });

function rutas(over: Record<string, unknown> = {}) {
  return {
    [`GET ${BASE}/reports/options`]: {
      profesionales: [{ id: "pr1", name: "Dra. Gómez" }],
      servicios: [{ id: "s1", name: "Limpieza" }],
    },
    [`GET ${BASE}/reports/:informe`]: (p: Pedido) => informe(p.params.informe),
    ...over,
  } as never;
}

function consultas(api: ReturnType<typeof renderPantalla>["api"], informe: string) {
  return api.llamadas.filter((l) => l.ruta === `${BASE}/reports/${informe}`);
}

describe("Reportes", () => {
  it("al entrar pide el resumen de los últimos 30 días y muestra los indicadores", async () => {
    const { api } = renderPantalla(<ReportsPage />, { sesion, rutas: rutas() });
    expect(await screen.findByText("Citas del período")).toBeInTheDocument();
    const q = consultas(api, "resumen")[0].query;
    expect(q.get("desde")).toBe("2030-05-19");
    expect(q.get("hasta")).toBe("2030-06-17");
    expect(q.get("base")).toBe("evento");
    // Los números se muestran con su formato; un valor sin dato, con un guion.
    expect(screen.getByText("12,5 %")).toBeInTheDocument();
    expect(screen.getByText("40")).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.getByText(/Del 19\/05\/2030 al 17\/06\/2030/)).toBeInTheDocument();
  });

  it("el resumen dibuja cómo se repartieron las citas", async () => {
    renderPantalla(<ReportsPage />, {
      sesion,
      rutas: rutas({
        [`GET ${BASE}/reports/:informe`]: (p: Pedido) =>
          informe(p.params.informe, {
            kpis: [
              { clave: "citas", etiqueta: "Citas del período", valor: 10, formato: "numero" },
              { clave: "atendidas_confirmadas", etiqueta: "Atendidas confirmadas", valor: 6, formato: "numero" },
              { clave: "canceladas", etiqueta: "Canceladas", valor: 4, formato: "numero" },
            ],
          }),
      }),
    });
    expect(await screen.findByText("Cómo se repartieron las 10 citas del período")).toBeInTheDocument();
  });

  it("si el servidor no devuelve el reporte muestra el error", async () => {
    renderPantalla(<ReportsPage />, {
      sesion,
      rutas: rutas({ [`GET ${BASE}/reports/:informe`]: { status: 500, body: { error: "Base caída" } } }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
  });

  describe("filtros", () => {
    it("profesional y servicio salen de las opciones de la clínica y viajan en la consulta", async () => {
      const { api, user } = renderPantalla(<ReportsPage />, { sesion, rutas: rutas() });
      await screen.findByText("Citas del período");
      await user.selectOptions(screen.getByLabelText("Profesional"), "pr1");
      await user.selectOptions(screen.getByLabelText("Servicio"), "s1");
      await waitFor(() => {
        const q = consultas(api, "resumen").at(-1)!.query;
        expect(q.get("professionalId")).toBe("pr1");
        expect(q.get("serviceId")).toBe("s1");
      });
    });

    it("si las opciones no cargan el reporte igual se ve", async () => {
      renderPantalla(<ReportsPage />, {
        sesion,
        rutas: rutas({ [`GET ${BASE}/reports/options`]: { status: 500, body: { error: "x" } } }),
      });
      expect(await screen.findByText("Citas del período")).toBeInTheDocument();
    });

    it("«Contar por» solo existe en los reportes donde importa (cancelaciones, motivos, reagendadas)", async () => {
      const { api, user } = renderPantalla(<ReportsPage />, { sesion, rutas: rutas() });
      await screen.findByText("Citas del período");
      expect(screen.queryByLabelText("Contar por")).not.toBeInTheDocument();

      await user.click(screen.getByRole("tab", { name: "Canceladas" }));
      await waitFor(() => expect(consultas(api, "cancelaciones")).toHaveLength(1));
      await user.selectOptions(await screen.findByLabelText("Contar por"), "cita");
      await waitFor(() => expect(consultas(api, "cancelaciones").at(-1)!.query.get("base")).toBe("cita"));

      await user.click(screen.getByRole("tab", { name: "Servicios" }));
      await waitFor(() => expect(screen.queryByLabelText("Contar por")).not.toBeInTheDocument());
    });
  });

  describe("pestañas", () => {
    it("cada pestaña pide SU reporte y no muestra el de la anterior mientras llega", async () => {
      let soltar: (v: unknown) => void = () => {};
      const { api, user } = renderPantalla(<ReportsPage />, {
        sesion,
        rutas: rutas({
          [`GET ${BASE}/reports/:informe`]: (p: Pedido) =>
            p.params.informe === "origen" ? new Promise((r) => (soltar = r)) : informe(p.params.informe),
        }),
      });
      await screen.findByText("Citas del período");
      await user.click(screen.getByRole("tab", { name: "Origen" }));
      await waitFor(() => expect(consultas(api, "origen")).toHaveLength(1));
      // Todavía no llegó: no se ve el resumen como si fuera este reporte.
      expect(screen.queryByText("Citas del período")).not.toBeInTheDocument();
      soltar(informe("origen", { kpis: [{ clave: "panel", etiqueta: "Cargadas por la clínica", valor: 7, formato: "numero" }] }));
      expect(await screen.findByText("Cargadas por la clínica")).toBeInTheDocument();
    });
  });

  describe("tablas y detalle", () => {
    const CON_DETALLE = {
      tablas: [
        { clave: "por_profesional", titulo: "Por profesional", columnas: ["Profesional", "Canceladas"], filas: [["Dra. Gómez", 3], ["Dr. Ruiz", null]] },
        { clave: "vacia", titulo: "Sin datos", columnas: ["A", "B"], filas: [] },
        { clave: "barras", titulo: "Por día", visual: "barras", columnas: ["Día", "Cantidad"], filas: [["Lunes", 4]] },
      ],
      detalle: { titulo: "Citas canceladas", columnas: ["Fecha", "Paciente"], filas: [["17/06/2030", "Ana Torres"]], total: 1, truncado: false },
      notas: ["Antes del 13/11/2026 no hay eventos."],
    };

    it("dibuja las tablas de resumen, las barras, el detalle y las notas", async () => {
      renderPantalla(<ReportsPage />, { sesion, rutas: rutas({ [`GET ${BASE}/reports/:informe`]: (p: Pedido) => informe(p.params.informe, CON_DETALLE) }) });
      const tabla = (await screen.findByText("Por profesional")).parentElement!;
      expect(within(tabla).getByText("Dra. Gómez")).toBeInTheDocument();
      expect(within(tabla).getByText("—")).toBeInTheDocument(); // un valor nulo
      expect(screen.getByText("Sin datos en el período.")).toBeInTheDocument();
      expect(screen.getByText("Lunes")).toBeInTheDocument();
      expect(screen.getByText("Citas canceladas")).toBeInTheDocument();
      expect(screen.getByText("Ana Torres")).toBeInTheDocument();
      expect(screen.getByText("Antes del 13/11/2026 no hay eventos.")).toBeInTheDocument();
    });

    it("el enlace del CSV lleva los mismos filtros y pide formato csv", async () => {
      const { user } = renderPantalla(<ReportsPage />, { sesion, rutas: rutas({ [`GET ${BASE}/reports/:informe`]: (p: Pedido) => informe(p.params.informe, CON_DETALLE) }) });
      await screen.findByText("Citas canceladas");
      await user.selectOptions(screen.getByLabelText("Profesional"), "pr1");
      await waitFor(() => {
        const href = screen.getByRole("link", { name: /Descargar CSV/ }).getAttribute("href")!;
        const q = new URLSearchParams(href.split("?")[1]);
        expect(href.startsWith(`${BASE}/reports/resumen?`)).toBe(true);
        expect(q.get("formato")).toBe("csv");
        expect(q.get("professionalId")).toBe("pr1");
        expect(q.get("desde")).toBe("2030-05-19");
      });
    });

    it("sin filas no ofrece descargar y lo explica", async () => {
      renderPantalla(<ReportsPage />, {
        sesion,
        rutas: rutas({ [`GET ${BASE}/reports/:informe`]: (p: Pedido) => informe(p.params.informe, { detalle: { titulo: "Citas canceladas", columnas: ["Fecha"], filas: [], total: 0, truncado: false } }) }),
      });
      expect(await screen.findByText("Sin resultados")).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /Descargar CSV/ })).not.toBeInTheDocument();
    });

    it("cuando se trunca avisa que el CSV trae todas", async () => {
      renderPantalla(<ReportsPage />, {
        sesion,
        rutas: rutas({ [`GET ${BASE}/reports/:informe`]: (p: Pedido) => informe(p.params.informe, { detalle: { titulo: "Citas", columnas: ["Fecha"], filas: [["a"], ["b"]], total: 900, truncado: true } }) }),
      });
      expect(await screen.findByText(/Se muestran las primeras 2; el CSV trae todas/)).toBeInTheDocument();
    });
  });
});
