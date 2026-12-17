// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { CostsPage } from "./CostsPage";
import { renderPantalla, usuario } from "../test/render";
import type { Pedido } from "../test/fake-api";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2030-06-17T12:00:00.000Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

function totales(over: Record<string, unknown> = {}) {
  return {
    costoModeloUsd: 0,
    costoWhatsappUsd: 0,
    costoOtrosUsd: 0,
    costoTotalUsd: 0,
    llamadasModelo: 0,
    llamadasSinTarifa: 0,
    tokensEntrada: 0,
    tokensSalida: 0,
    tokensCache: 0,
    mensajesWhatsapp: 0,
    mensajesSinTarifa: 0,
    eventosOtros: 0,
    ...over,
  };
}

const NORTE = {
  ...totales({ costoModeloUsd: 8, costoWhatsappUsd: 4, costoTotalUsd: 12, llamadasModelo: 100, mensajesWhatsapp: 50, tokensEntrada: 20000, tokensSalida: 5000 }),
  clinicId: "c1",
  clinica: "Clínica Norte",
  pais: "MX",
  moneda: "MXN",
  cambio: { currency: "MXN", unitsPerUsd: 17, effectiveFrom: "2030-01-01" },
};
const SUR = { ...totales({ costoTotalUsd: 3, costoModeloUsd: 3, llamadasModelo: 10 }), clinicId: "c2", clinica: "Clínica Sur", pais: "AR", moneda: "ARS", cambio: null };
const SIN_PAIS = { ...totales({ costoTotalUsd: 1, costoModeloUsd: 1, llamadasModelo: 1 }), clinicId: "c3", clinica: "Clínica Nueva", pais: null, moneda: null, cambio: null };

function resumen(over: Record<string, unknown> = {}) {
  return {
    rango: { desde: "2030-05-19", hasta: "2030-06-17", zona: "UTC" },
    total: totales({ costoModeloUsd: 11, costoWhatsappUsd: 4, costoTotalUsd: 15, llamadasModelo: 110, mensajesWhatsapp: 50, tokensEntrada: 20000, tokensSalida: 5000, costoOtrosUsd: 0.5, eventosOtros: 7 }),
    pruebas: totales(),
    porDia: [
      { ...totales({ costoTotalUsd: 10 }), dia: "2030-06-16" },
      { ...totales({ costoTotalUsd: 5 }), dia: "2030-06-17" },
    ],
    porClinica: [NORTE, SUR, SIN_PAIS],
    porProveedor: [{ provider: "anthropic", etiqueta: "Anthropic (modelo)", eventos: 110, costoUsd: 11, sinTarifa: 0 }],
    sinTarifa: { modelos: [], mensajes: 0, llamadas: 0 },
    servicioMes: { mes: "2030-06", filas: [{ clinicId: "c1", clinica: "Clínica Norte", pais: "MX", enviados: 120, cupo: 1000, gratis: 120, cobrados: 0 }, { clinicId: "c2", clinica: "Clínica Sur", pais: "AR", enviados: 30, cupo: null, gratis: null, cobrados: null }] },
    ...over,
  };
}

const INVENTARIO = {
  filas: [
    { key: "a", proveedor: "Anthropic", operacion: "Mensajes", cobro: "por token", unidad: "token", gratis: false, registradoEn: "x", eventos: 110, costoUsd: 11, sinTarifa: 0, conTarifa: true },
    { key: "b", proveedor: "Google Calendar", operacion: "Crear evento", cobro: "gratis", unidad: null, gratis: true, registradoEn: "x", eventos: 40, costoUsd: 0, sinTarifa: 0, conTarifa: false },
    { key: "c", proveedor: "Google Places", operacion: "Buscar lugar", cobro: "por llamada", unidad: "llamada", gratis: false, registradoEn: "x", eventos: 3, costoUsd: 0, sinTarifa: 3, conTarifa: false },
  ],
  noRegistrado: ["La lectura de bloqueos de Calendar (cada 15 minutos)"],
};

const TARIFAS = {
  tarifas: [{ id: "t1", provider: "anthropic", item: "claude-sonnet-5:input", unit: "usd_por_millon_tokens", priceUsd: 2, effectiveFrom: "2030-01-01", note: null }],
  cambios: [{ id: "f1", currency: "MXN", unitsPerUsd: 17, effectiveFrom: "2030-01-01" }],
};

const sesion = usuario({ clinicId: null, permissions: ["costos.ver", "costos.editar"] });

function rutas(r: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return {
    "GET /platform/costs/summary": resumen(r),
    "GET /platform/costs/inventory": INVENTARIO,
    "GET /platform/costs/rates": TARIFAS,
    "GET /platform/costs/conversations": { filas: [] },
    "GET /platform/clinics": [{ id: "c1", name: "Clínica Norte" }, { id: "c2", name: "Clínica Sur" }],
    ...extra,
  } as never;
}

describe("Costos", () => {
  it("al entrar pide los últimos 30 días de todas las clínicas y muestra los totales", async () => {
    const { api } = renderPantalla(<CostsPage />, { sesion, rutas: rutas() });
    expect(await screen.findByText("Costo total")).toBeInTheDocument();
    const q = api.de("GET /platform/costs/summary")[0].query;
    expect(q.get("desde")).toBe("2030-05-19");
    expect(q.get("hasta")).toBe("2030-06-17");
    expect(q.get("clinicId")).toBeNull();
    // Sin clínica elegida no pide el detalle por conversación.
    expect(api.de("GET /platform/costs/conversations")).toHaveLength(0);
    expect(screen.getByText("US$ 15,00")).toBeInTheDocument();
    expect(screen.getByText(/110 llamadas · 25\.000 tokens/)).toBeInTheDocument();
    // El KPI de WhatsApp y la fila de la clínica Norte comparten el mismo texto.
    expect(screen.getAllByText("50 mensajes").length).toBeGreaterThan(0);
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<CostsPage />, {
      sesion,
      rutas: rutas({}, { "GET /platform/costs/summary": () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : resumen()) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Costo total")).toBeInTheDocument();
  });

  describe("lo que no tiene tarifa nunca se muestra como cero", () => {
    it("todo el consumo sin tarifa dice «Sin tarifa» y levanta una alerta", async () => {
      renderPantalla(<CostsPage />, {
        sesion,
        rutas: rutas({
          total: totales({ llamadasModelo: 127, llamadasSinTarifa: 127, mensajesWhatsapp: 0, tokensEntrada: 245202 }),
          sinTarifa: { modelos: ["claude-sonnet-5"], llamadas: 127, mensajes: 0 },
        }),
      });
      const alerta = await screen.findByRole("alert");
      expect(alerta).toHaveTextContent("Hay consumo sin tarifa cargada");
      expect(alerta).toHaveTextContent("127 llamada(s) al modelo (claude-sonnet-5)");
      expect(screen.getAllByText("Sin tarifa").length).toBeGreaterThan(0);
      // «Otras integraciones»: ahí sí es un cero real (no hay nada sin tarifa que ocultar).
      expect(screen.getAllByText("US$ 0,00").length).toBeGreaterThan(0);
    });

    it("una parte sin tarifa muestra lo conocido y cuántos faltan", async () => {
      renderPantalla(<CostsPage />, {
        sesion,
        rutas: rutas({ total: totales({ costoModeloUsd: 0.12, costoTotalUsd: 0.12, llamadasModelo: 100, llamadasSinTarifa: 40 }), sinTarifa: { modelos: ["x"], llamadas: 40, mensajes: 0 } }),
      });
      expect(await screen.findAllByText("US$ 0,12 + 40 sin tarifa")).not.toHaveLength(0);
    });

    it("sin faltantes no hay alerta", async () => {
      renderPantalla(<CostsPage />, { sesion, rutas: rutas() });
      await screen.findByText("Costo total");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });

  it("aparte muestra lo que gastó el Chat de pruebas, sin sumarlo", async () => {
    renderPantalla(<CostsPage />, { sesion, rutas: rutas({ pruebas: totales({ costoModeloUsd: 0.5, llamadasModelo: 9 }) }) });
    expect(await screen.findByText(/el Chat de pruebas gastó US\$ 0,50 \(9 llamadas\)/)).toBeInTheDocument();
  });

  describe("por clínica", () => {
    it("muestra el total en dólares y en la moneda local cuando hay tipo de cambio; si no, lo explica", async () => {
      renderPantalla(<CostsPage />, { sesion, rutas: rutas() });
      const norte = (await screen.findByRole("button", { name: "Clínica Norte" })).closest("tr")!;
      expect(within(norte).getByText("US$ 12,00")).toBeInTheDocument();
      expect(within(norte).getByText("MXN 204,00")).toBeInTheDocument();
      expect(within(screen.getByRole("button", { name: "Clínica Sur" }).closest("tr")!).getByText("sin cambio para ARS")).toBeInTheDocument();
      expect(within(screen.getByRole("button", { name: "Clínica Nueva" }).closest("tr")!).getByText("sin país")).toBeInTheDocument();
    });

    it("elegir una clínica (desde la tabla) filtra, pide el detalle por conversación y oculta la tabla comparativa", async () => {
      const { api, user } = renderPantalla(<CostsPage />, {
        sesion,
        rutas: rutas({}, { "GET /platform/costs/summary": (p: Pedido) => resumen(p.query.get("clinicId") ? { porClinica: [NORTE] } : {}) }),
      });
      await user.click(await screen.findByRole("button", { name: "Clínica Norte" }));
      await waitFor(() => expect(api.de("GET /platform/costs/summary").at(-1)!.query.get("clinicId")).toBe("c1"));
      await waitFor(() => expect(api.de("GET /platform/costs/conversations").at(-1)?.query.get("clinicId")).toBe("c1"));
      expect(await screen.findByRole("tab", { name: "Por conversación" })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: "Resumen de la clínica" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Por clínica" })).not.toBeInTheDocument();
      // El total de esa clínica sale del resumen filtrado (en dólares: el KPI «Costo total»).
      expect(screen.getByText("Costo total").parentElement).toHaveTextContent("US$ 15,00");
    });

    it("el desplegable de clínica hace lo mismo y «Todas» vuelve al global", async () => {
      const { api, user } = renderPantalla(<CostsPage />, { sesion, rutas: rutas() });
      await screen.findByText("Costo total");
      await user.selectOptions(screen.getByLabelText("Clínica"), "c2");
      await waitFor(() => expect(api.de("GET /platform/costs/summary").at(-1)!.query.get("clinicId")).toBe("c2"));
      await user.selectOptions(screen.getByLabelText("Clínica"), "");
      await waitFor(() => expect(api.de("GET /platform/costs/summary").at(-1)!.query.get("clinicId")).toBeNull());
    });

    it("cambiar las fechas vuelve a pedir con el rango nuevo", async () => {
      const { api, user } = renderPantalla(<CostsPage />, { sesion, rutas: rutas() });
      await screen.findByText("Costo total");
      const desde = screen.getByLabelText("Desde");
      await user.clear(desde);
      await user.type(desde, "01/06/2030");
      await waitFor(() => expect(api.de("GET /platform/costs/summary").at(-1)!.query.get("desde")).toBe("2030-06-01"));
    });
  });

  it("los mensajes de servicio del mes dicen si hay cupo cargado", async () => {
    renderPantalla(<CostsPage />, { sesion, rutas: rutas() });
    await screen.findByText("Costo total");
    expect(screen.getByText("Mensajes de servicio del mes (2030-06)")).toBeInTheDocument();
    const filas = screen.getAllByRole("row");
    const norte = filas.find((f) => within(f).queryByText("1000") || within(f).queryByText("1.000"))!;
    expect(norte).toBeTruthy();
    const sur = filas.find((f) => within(f).queryByText("sin cupo cargado"))!;
    expect(within(sur).getByText("Clínica Sur")).toBeInTheDocument();
  });

  describe("inventario", () => {
    it("distingue lo gratis, lo que tiene tarifa y lo que no, y lista lo que no se registra", async () => {
      const { user } = renderPantalla(<CostsPage />, { sesion, rutas: rutas() });
      await user.click(await screen.findByRole("tab", { name: "Inventario" }));
      expect(within((await screen.findByText("Anthropic")).closest("tr")!).getByText("Con tarifa")).toBeInTheDocument();
      expect(within(screen.getByText("Google Calendar").closest("tr")!).getByText("Gratis")).toBeInTheDocument();
      const places = screen.getByText("Google Places").closest("tr")!;
      expect(within(places).getByText("Sin tarifa")).toBeInTheDocument();
      // Con eventos y sin tarifa no se inventa un costo en cero.
      expect(within(places).getByText("—")).toBeInTheDocument();
      expect(screen.getByText("La lectura de bloqueos de Calendar (cada 15 minutos)")).toBeInTheDocument();
    });
  });

  describe("por conversación", () => {
    it("muestra el código corto de la ficha (nunca el nombre ni el teléfono) y marca las de prueba", async () => {
      const fila = { ...totales({ llamadasModelo: 4, costoTotalUsd: 0.4, tokensEntrada: 1000, tokensSalida: 200 }), dia: "2030-06-17", conversacion: "ab12cd", prueba: false };
      const { user } = renderPantalla(<CostsPage />, {
        sesion,
        rutas: rutas({}, {
          "GET /platform/costs/summary": (p: Pedido) => resumen(p.query.get("clinicId") ? { porClinica: [NORTE] } : {}),
          "GET /platform/costs/conversations": { filas: [fila, { ...fila, conversacion: null }, { ...fila, conversacion: "zz99", prueba: true }] },
        }),
      });
      await user.click(await screen.findByRole("button", { name: "Clínica Norte" }));
      await user.click(await screen.findByRole("tab", { name: "Por conversación" }));
      expect(await screen.findByText("…ab12cd")).toBeInTheDocument();
      expect(screen.getByText("Avisos internos")).toBeInTheDocument();
      expect(within(screen.getByText("…zz99").closest("tr")!).getByText("prueba")).toBeInTheDocument();
    });
  });

  describe("tarifas", () => {
    async function irATarifas(user: ReturnType<typeof renderPantalla>["user"]) {
      await user.click(await screen.findByRole("tab", { name: "Tarifas" }));
    }

    it("lista las tarifas y los tipos de cambio cargados", async () => {
      const { user } = renderPantalla(<CostsPage />, { sesion, rutas: rutas() });
      await irATarifas(user);
      const tarifa = (await screen.findByText("claude-sonnet-5:input")).closest("tr")!;
      expect(within(tarifa).getByText("USD por millón de tokens")).toBeInTheDocument();
      expect(within(screen.getByText("MXN", { selector: "td" }).closest("tr")!).getByText("17")).toBeInTheDocument();
    });

    it("sin tarifas avisa que ningún costo se calcula", async () => {
      const { user } = renderPantalla(<CostsPage />, { sesion, rutas: rutas({}, { "GET /platform/costs/rates": { tarifas: [], cambios: [] } }) });
      await irATarifas(user);
      expect(await screen.findByText(/Todavía no hay tarifas: ningún costo se calcula/)).toBeInTheDocument();
      expect(screen.getByText(/Sin tipos de cambio: los costos se muestran solo en USD/)).toBeInTheDocument();
    });

    it("guardar una tarifa manda el precio como número y deja el formulario listo para la siguiente", async () => {
      const { api, user } = renderPantalla(<CostsPage />, { sesion, rutas: rutas({}, { "PUT /platform/costs/rates": {} }) });
      await irATarifas(user);
      await user.type(await screen.findByLabelText("Ítem"), "whatsapp:utility:MX");
      await user.type(screen.getByLabelText("Precio (USD)"), "0.0085");
      await user.click(screen.getByRole("button", { name: "Guardar tarifa" }));
      expect(await screen.findByText("Tarifa guardada.")).toBeInTheDocument();
      expect(api.de("PUT /platform/costs/rates")[0].cuerpo).toEqual({
        provider: "whatsapp",
        item: "whatsapp:utility:MX",
        unit: "usd_por_mensaje",
        priceUsd: 0.0085,
        effectiveFrom: "2030-06-17",
        note: "",
      });
      expect(screen.getByLabelText("Ítem")).toHaveValue("");
      expect(screen.getByLabelText("Proveedor")).toHaveValue("whatsapp");
    });

    it("muestra el rechazo del servidor", async () => {
      const { user } = renderPantalla(<CostsPage />, {
        sesion,
        rutas: rutas({}, { "PUT /platform/costs/rates": { status: 400, body: { error: "Ítem desconocido" } } }),
      });
      await irATarifas(user);
      await user.type(await screen.findByLabelText("Ítem"), "xx");
      await user.type(screen.getByLabelText("Precio (USD)"), "1");
      await user.click(screen.getByRole("button", { name: "Guardar tarifa" }));
      expect(await screen.findByText("Ítem desconocido")).toBeInTheDocument();
    });

    it("borrar una tarifa la quita", async () => {
      const { api, user } = renderPantalla(<CostsPage />, { sesion, rutas: rutas({}, { "DELETE /platform/costs/rates/t1": { status: 204 } }) });
      await irATarifas(user);
      await user.click(within((await screen.findByText("claude-sonnet-5:input")).closest("tr")!).getByRole("button", { name: "Borrar" }));
      await waitFor(() => expect(api.de("DELETE /platform/costs/rates/t1")).toHaveLength(1));
    });

    it("el tipo de cambio pasa la moneda a mayúsculas y manda el número", async () => {
      const { api, user } = renderPantalla(<CostsPage />, { sesion, rutas: rutas({}, { "PUT /platform/costs/fx-rates": {} }) });
      await irATarifas(user);
      await user.type(await screen.findByLabelText("Moneda"), "ars");
      await user.type(screen.getByLabelText("Unidades por 1 USD"), "1000.5");
      await user.click(screen.getByRole("button", { name: "Guardar tipo de cambio" }));
      expect(await screen.findByText("Tipo de cambio guardado.")).toBeInTheDocument();
      expect(api.de("PUT /platform/costs/fx-rates")[0].cuerpo).toEqual({ currency: "ARS", unitsPerUsd: 1000.5, effectiveFrom: "2030-06-17" });
    });

    it("borrar un tipo de cambio", async () => {
      const { api, user } = renderPantalla(<CostsPage />, { sesion, rutas: rutas({}, { "DELETE /platform/costs/fx-rates/f1": { status: 204 } }) });
      await irATarifas(user);
      await user.click(within((await screen.findByText("MXN", { selector: "td" })).closest("tr")!).getByRole("button", { name: "Borrar" }));
      await waitFor(() => expect(api.de("DELETE /platform/costs/fx-rates/f1")).toHaveLength(1));
    });
  });
});
