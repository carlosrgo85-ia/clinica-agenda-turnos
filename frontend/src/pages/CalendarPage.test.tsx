// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { CalendarPage } from "./CalendarPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

// Un lunes. Solo se congela la fecha: los temporizadores reales siguen andando.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2030-06-17T12:00:00.000Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

const GOMEZ = { id: "pr1", name: "Dra. Gómez" };
const RUIZ = { id: "pr2", name: "Dr. Ruiz" };

const CITA = {
  id: "a1",
  service: "Limpieza",
  startTime: "2030-06-17T10:00:00.000Z",
  endTime: "2030-06-17T10:30:00.000Z",
  status: "confirmado",
  professionalId: GOMEZ.id,
  patient: { id: "p1", name: "Ana Torres", phone: "5215500000001" },
  room: { id: "r1", name: "Sala 1" },
};

function calendario(over: Record<string, unknown> = {}) {
  return {
    timezone: "UTC",
    grilla: { desdeMinuto: 8 * 60, hastaMinuto: 18 * 60 },
    profesionales: [GOMEZ, RUIZ],
    citas: [CITA],
    bloqueos: [],
    disponibilidad: [],
    ...over,
  };
}

const OPCIONES = {
  servicios: [{ id: "s1", name: "Limpieza", durationMinutes: 30, firstVisit: false, professionalIds: [GOMEZ.id] }],
  profesionales: [{ ...GOMEZ, visitingOnly: false }, { ...RUIZ, visitingOnly: false }],
  espacios: [{ id: "r1", name: "Sala 1" }],
};

const soloLectura = usuario({ permissions: ["citas.ver"] });
const gestiona = usuario({ permissions: ["citas.ver", "citas.gestionar"] });

function rutas(over: Record<string, unknown> = {}) {
  return {
    [`GET ${BASE}/calendar`]: calendario(),
    [`GET ${BASE}/agenda-options`]: OPCIONES,
    ...over,
  } as never;
}

describe("Agenda", () => {
  it("la vista día tiene una columna por profesional y dibuja la cita en la suya", async () => {
    const { api } = renderPantalla(<CalendarPage />, { sesion: soloLectura, rutas: rutas() });
    expect(await screen.findByText("Dra. Gómez")).toBeInTheDocument();
    expect(screen.getByText("Dr. Ruiz")).toBeInTheDocument();
    expect(screen.getByText(/Ana Torres/)).toBeInTheDocument();
    expect(screen.getByText(/17 de junio de 2030/i)).toBeInTheDocument();
    expect(screen.getByText("1 cita")).toBeInTheDocument();
    const pedido = api.de(`GET ${BASE}/calendar`)[0];
    expect(pedido.query.get("desde")).toBe("2030-06-17");
    expect(pedido.query.get("hasta")).toBe("2030-06-17");
  });

  it("las flechas cambian de día y «Hoy» vuelve", async () => {
    const { api, user } = renderPantalla(<CalendarPage />, { sesion: soloLectura, rutas: rutas() });
    await screen.findByText("Dra. Gómez");
    await user.click(screen.getByRole("button", { name: "Siguiente" }));
    await waitFor(() => expect(api.de(`GET ${BASE}/calendar`).at(-1)?.query.get("desde")).toBe("2030-06-18"));
    await user.click(screen.getByRole("button", { name: "Anterior" }));
    await user.click(screen.getByRole("button", { name: "Anterior" }));
    await waitFor(() => expect(api.de(`GET ${BASE}/calendar`).at(-1)?.query.get("desde")).toBe("2030-06-16"));
    await user.click(screen.getByRole("button", { name: "Hoy" }));
    await waitFor(() => expect(api.de(`GET ${BASE}/calendar`).at(-1)?.query.get("desde")).toBe("2030-06-17"));
  });

  it("la vista semana pide de lunes a domingo y tiene una columna por día", async () => {
    const { api, user } = renderPantalla(<CalendarPage />, { sesion: soloLectura, rutas: rutas() });
    await screen.findByText("Dra. Gómez");
    await user.click(screen.getByLabelText("Vista"));
    await user.click(await screen.findByRole("option", { name: "Semana" }));

    await waitFor(() => {
      const ultimo = api.de(`GET ${BASE}/calendar`).at(-1)!;
      expect(ultimo.query.get("desde")).toBe("2030-06-17");
      expect(ultimo.query.get("hasta")).toBe("2030-06-23");
    });
    expect(await screen.findByText(/Lunes 17/)).toBeInTheDocument();
    expect(screen.getByText(/Domingo 23/)).toBeInTheDocument();
  });

  it("elegir un profesional deja solo su columna", async () => {
    const { user } = renderPantalla(<CalendarPage />, { sesion: soloLectura, rutas: rutas() });
    await screen.findByText("Dr. Ruiz");
    await user.click(screen.getByLabelText("Profesional"));
    await user.click(await screen.findByRole("option", { name: "Dra. Gómez" }));
    await waitFor(() => expect(screen.queryByText("Dr. Ruiz")).not.toBeInTheDocument());
    expect(screen.getByText(/Ana Torres/)).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<CalendarPage />, {
      sesion: soloLectura,
      rutas: rutas({
        [`GET ${BASE}/calendar`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : calendario()),
      }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText(/Ana Torres/)).toBeInTheDocument();
  });

  describe("permisos", () => {
    it("sin «citas.gestionar» es de solo lectura: ni botones de alta ni pide las opciones de edición", async () => {
      const { api } = renderPantalla(<CalendarPage />, { sesion: soloLectura, rutas: rutas() });
      await screen.findByText("Dra. Gómez");
      expect(screen.queryByRole("button", { name: /Nueva cita/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Bloquear horario/ })).not.toBeInTheDocument();
      expect(api.de(`GET ${BASE}/agenda-options`)).toHaveLength(0);
    });

    it("con el permiso aparecen «Nueva cita» y «Bloquear horario»; «Agregar visita» solo si hay un visitante", async () => {
      renderPantalla(<CalendarPage />, { sesion: gestiona, rutas: rutas() });
      expect(await screen.findByRole("button", { name: /Nueva cita/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Bloquear horario/ })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Agregar visita/ })).not.toBeInTheDocument();
    });

    it("con un profesional visitante ofrece «Agregar visita»", async () => {
      renderPantalla(<CalendarPage />, {
        sesion: gestiona,
        rutas: rutas({
          [`GET ${BASE}/agenda-options`]: { ...OPCIONES, profesionales: [{ ...GOMEZ, visitingOnly: true }, { ...RUIZ, visitingOnly: false }] },
        }),
      });
      expect(await screen.findByRole("button", { name: /Agregar visita/ })).toBeInTheDocument();
    });

    it("«Nueva cita» abre el diálogo de alta", async () => {
      const { user } = renderPantalla(<CalendarPage />, { sesion: gestiona, rutas: rutas() });
      await user.click(await screen.findByRole("button", { name: /Nueva cita/ }));
      const dialogo = await screen.findByRole("dialog");
      expect(within(dialogo).getByText(/Nueva cita/)).toBeInTheDocument();
    });
  });
});
