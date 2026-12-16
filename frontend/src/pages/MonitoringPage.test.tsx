// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import { MonitoringPage } from "./MonitoringPage";
import { renderPantalla, usuario } from "../test/render";
import type { Pedido } from "../test/fake-api";

afterEach(() => {
  vi.useRealTimers();
});

function foto(over: Record<string, unknown> = {}) {
  return {
    generadoEn: "2030-06-17T15:00:00.000Z",
    worker: { vivo: true, ultimaSeñal: "2030-06-17T14:59:00.000Z" },
    tareas: [
      { name: "inbound-sweeper", label: "Rescate de mensajes", schedule: "cada minuto", estado: "ok", ultimaCorrida: "2030-06-17T14:59:00.000Z", ultimoError: null, ultimoErrorEn: null },
      { name: "daily-report", label: "Reporte diario", schedule: "18:00", estado: "con_error", ultimaCorrida: "2030-06-16T18:00:00.000Z", ultimoError: "SMTP caído", ultimoErrorEn: "2030-06-16T18:00:05.000Z" },
      { name: "calendar-sync", label: "Sincronizar calendarios", schedule: "cada 15 min", estado: "atrasado", ultimaCorrida: "2030-06-17T10:00:00.000Z", ultimoError: null, ultimoErrorEn: null },
      { name: "config-alerts", label: "Avisos de configuración", schedule: "09:00", estado: "nunca_corrio", ultimaCorrida: null, ultimoError: null, ultimoErrorEn: null },
    ],
    cola: { pendientes: 2, abandonados: 0, masViejoEn: "2030-06-17T14:58:00.000Z" },
    derivacionesSinAvisar: { cantidad: 0, masViejaEn: null },
    eventos24h: [],
    agente24h: { llamadas: 120, errores: 0, sinInterpretar: 0, latenciaMediaMs: 8200, latenciaMaximaMs: 31000, tokensEntrada: 1234567, tokensSalida: 45000, mensajes: 80 },
    clinicas: [
      { id: "c1", name: "Clínica Norte", ultimoMensajeDePacienteEn: "2030-06-17T14:30:00.000Z", eventos24h: 0 },
      { id: "c2", name: "Clínica Sur", ultimoMensajeDePacienteEn: null, eventos24h: 3 },
    ],
    ...over,
  };
}

const EVENTOS = {
  eventos: [
    { id: "e1", createdAt: "2030-06-17T14:00:00.000Z", kind: "whatsapp_envio", label: "Falló un envío de WhatsApp", severity: "error", clinicId: "c2", message: "Plantilla no aprobada" },
    { id: "e2", createdAt: "2030-06-17T13:00:00.000Z", kind: "servicio_sin_match", label: "Servicio pedido sin match en el catálogo", severity: "warning", clinicId: null, message: "masaje" },
  ],
  siguiente: null,
};

const sesion = usuario({ clinicId: null, permissions: ["monitoreo.ver"] });

function rutas(f: Record<string, unknown> = {}, eventos: unknown = EVENTOS) {
  return { "GET /platform/monitoring": foto(f), "GET /platform/monitoring/events": eventos } as never;
}

describe("Monitoreo", () => {
  it("con todo bien dice «Todo en orden»", async () => {
    renderPantalla(<MonitoringPage />, { sesion, rutas: rutas() });
    expect(await screen.findByText("Todo en orden")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("el worker sin señal es lo primero que avisa", async () => {
    renderPantalla(<MonitoringPage />, { sesion, rutas: rutas({ worker: { vivo: false, ultimaSeñal: null } }) });
    expect(await screen.findByRole("alert")).toHaveTextContent("El worker no responde: nadie recibe recordatorios ni avisos.");
    expect(screen.queryByText("Todo en orden")).not.toBeInTheDocument();
    expect(screen.getByText("Sin señal")).toBeInTheDocument();
  });

  it("cada problema pone la pantalla en alerta: mensajes abandonados, derivaciones sin avisar, errores del modelo y respuestas sin interpretar", async () => {
    renderPantalla(<MonitoringPage />, {
      sesion,
      rutas: rutas({
        cola: { pendientes: 5, abandonados: 2, masViejoEn: "2030-06-17T10:00:00.000Z" },
        derivacionesSinAvisar: { cantidad: 1, masViejaEn: "2030-06-17T09:00:00.000Z" },
        agente24h: { llamadas: 10, errores: 3, sinInterpretar: 4, latenciaMediaMs: null, latenciaMaximaMs: null, tokensEntrada: 0, tokensSalida: 0, mensajes: 5 },
      }),
    });
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("2 mensaje(s) de pacientes llevan demasiado esperando respuesta.");
    expect(alerta).toHaveTextContent("1 derivación(es) sin avisar a la clínica.");
    expect(alerta).toHaveTextContent("3 llamada(s) al modelo de IA fallaron en las últimas 24 horas");
    expect(alerta).toHaveTextContent("4 respuesta(s) del modelo no se pudieron interpretar");
  });

  it("muestra el estado de cada tarea programada, su último error y cuándo corrió", async () => {
    renderPantalla(<MonitoringPage />, { sesion, rutas: rutas() });
    await screen.findByText("Rescate de mensajes");
    expect(within(screen.getByText("Rescate de mensajes").closest("tr")!).getByText("Al día")).toBeInTheDocument();
    const reporte = screen.getByText("Reporte diario").closest("tr")!;
    expect(within(reporte).getByText("Corrió con error")).toBeInTheDocument();
    expect(within(reporte).getByText(/SMTP caído \(/)).toBeInTheDocument();
    expect(within(screen.getByText("Sincronizar calendarios").closest("tr")!).getByText("Atrasada")).toBeInTheDocument();
    const nunca = screen.getByText("Avisos de configuración").closest("tr")!;
    expect(within(nunca).getByText("Nunca corrió")).toBeInTheDocument();
    expect(within(nunca).getAllByText("—")).toHaveLength(2);
  });

  it("muestra la cola, los errores por tipo y las cifras del asistente", async () => {
    renderPantalla(<MonitoringPage />, {
      sesion,
      rutas: rutas({
        eventos24h: [{ kind: "whatsapp_envio", label: "Falló un envío de WhatsApp", cantidad: 4 }],
        cola: { pendientes: 7, abandonados: 1, masViejoEn: "2030-06-17T10:00:00.000Z" },
      }),
    });
    expect(await screen.findByText("1 abandonados")).toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.getByText(/1\.234\.567 de entrada · 45\.000 de salida/)).toBeInTheDocument();
    expect(screen.getByText(/8200 ms de promedio · máximo 31000 ms/)).toBeInTheDocument();
    expect(screen.getByText(/Falló un envío de WhatsApp:/)).toHaveTextContent("Falló un envío de WhatsApp: 4");
  });

  it("sin errores en 24 horas dice «Ninguno»", async () => {
    renderPantalla(<MonitoringPage />, { sesion, rutas: rutas() });
    expect(await screen.findByText("Ninguno.")).toBeInTheDocument();
  });

  it("cada clínica lleva a su detalle; una que nunca recibió mensajes dice «Nunca» y una con errores se marca", async () => {
    renderPantalla(<MonitoringPage />, { sesion, rutas: rutas() });
    expect(await screen.findByRole("link", { name: "Clínica Norte" })).toHaveAttribute("href", "/platform/clinics/c1");
    const sur = screen.getByRole("link", { name: "Clínica Sur" }).closest("tr")!;
    expect(within(sur).getByText("Nunca")).toBeInTheDocument();
    expect(within(sur).getByText("3")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<MonitoringPage />, {
      sesion,
      rutas: { "GET /platform/monitoring": () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : foto()), "GET /platform/monitoring/events": EVENTOS } as never,
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Todo en orden")).toBeInTheDocument();
  });

  it("se actualiza sola cada 30 segundos", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { api } = renderPantalla(<MonitoringPage />, { sesion, rutas: rutas() });
    await screen.findByText("Todo en orden");
    expect(api.de("GET /platform/monitoring")).toHaveLength(1);
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    await waitFor(() => expect(api.de("GET /platform/monitoring")).toHaveLength(2));
  });

  it("si una actualización falla conserva lo que ya se veía y lo avisa", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let intento = 0;
    renderPantalla(<MonitoringPage />, {
      sesion,
      rutas: { "GET /platform/monitoring": () => (++intento === 1 ? foto() : { status: 500, body: { error: "Base caída" } }), "GET /platform/monitoring/events": EVENTOS } as never,
    });
    await screen.findByText("Todo en orden");
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(await screen.findByText(/La última actualización falló: se muestra lo anterior/)).toBeInTheDocument();
    expect(screen.getByText("Todo en orden")).toBeInTheDocument();
  });

  describe("eventos recientes", () => {
    it("lista el tipo, la clínica (o «Plataforma») y el detalle", async () => {
      renderPantalla(<MonitoringPage />, { sesion, rutas: rutas() });
      const falla = (await screen.findByText("Plantilla no aprobada")).closest("tr")!;
      expect(within(falla).getByText("Falló un envío de WhatsApp")).toBeInTheDocument();
      expect(within(falla).getByText("Clínica Sur")).toBeInTheDocument();
      expect(within(screen.getByText("masaje").closest("tr")!).getByText("Plataforma")).toBeInTheDocument();
    });

    it("sin eventos lo dice", async () => {
      renderPantalla(<MonitoringPage />, { sesion, rutas: rutas({}, { eventos: [], siguiente: null }) });
      expect(await screen.findByText("Sin eventos")).toBeInTheDocument();
    });

    it("filtrar por clínica y por tipo viaja en la consulta", async () => {
      const { api, user } = renderPantalla(<MonitoringPage />, { sesion, rutas: rutas() });
      await screen.findByText("Plantilla no aprobada");
      await user.selectOptions(screen.getByLabelText("Filtrar por clínica"), "c2");
      await user.selectOptions(screen.getByLabelText("Filtrar por tipo"), "whatsapp_envio");
      await waitFor(() => {
        const q = api.de("GET /platform/monitoring/events").at(-1)!.query;
        expect(Object.fromEntries(q)).toEqual({ limit: "25", clinicId: "c2", kind: "whatsapp_envio" });
      });
    });

    it("«Ver más» pide la página siguiente con el cursor y la suma", async () => {
      const { api, user } = renderPantalla(<MonitoringPage />, {
        sesion,
        rutas: { "GET /platform/monitoring": foto(), "GET /platform/monitoring/events": (p: Pedido) => (p.query.get("before") === "cur-1" ? { eventos: [{ ...EVENTOS.eventos[0], id: "e9", message: "Otro más" }], siguiente: null } : { eventos: [EVENTOS.eventos[0]], siguiente: "cur-1" }) } as never,
      });
      await user.click(await screen.findByRole("button", { name: "Ver más" }));
      expect(await screen.findByText("Otro más")).toBeInTheDocument();
      expect(screen.getByText("Plantilla no aprobada")).toBeInTheDocument();
      expect(api.de("GET /platform/monitoring/events").at(-1)!.query.get("before")).toBe("cur-1");
      expect(screen.queryByRole("button", { name: "Ver más" })).not.toBeInTheDocument();
    });
  });
});
