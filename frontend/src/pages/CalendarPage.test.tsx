// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { CalendarPage } from "./CalendarPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

// Un lunes. Solo se congela la fecha: los temporizadores reales siguen andando.
beforeEach(() => {
  // Lo que la Agenda recuerda (profesionales elegidos, ocultar cerrados) no puede filtrarse de una prueba a otra.
  window.localStorage.clear();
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
    // Elegir a uno de los dos: se destilda el otro.
    await user.click(await screen.findByRole("checkbox", { name: "Dr. Ruiz" }));
    await waitFor(() => expect(screen.queryByText("Dr. Ruiz", { selector: ".calendar-grid__col-title" })).not.toBeInTheDocument());
    expect(screen.getByText(/Ana Torres/)).toBeInTheDocument();
  });

  describe("muchos profesionales: elegir varios, recordarlo y ocultar a quien no atiende", () => {
    const LUNA = { id: "pr3", name: "Dra. Luna" };
    const MORA = { id: "pr4", name: "Dr. Mora" };
    const cerrado = (professionalId: string) => ({ professionalId, dateKey: "2030-06-17", tramos: [], cerrado: true, motivo: null });
    const abierto = (professionalId: string) => ({ professionalId, dateKey: "2030-06-17", tramos: [{ startMinute: 540, endMinute: 1080 }], cerrado: false, motivo: null });
    const cuatro = (over: Record<string, unknown> = {}) =>
      rutas({ [`GET ${BASE}/calendar`]: calendario({ profesionales: [GOMEZ, RUIZ, LUNA, MORA], disponibilidad: [abierto("pr1"), abierto("pr2"), cerrado("pr3"), cerrado("pr4")], ...over }) });
    const titulos = () => [...document.querySelectorAll(".calendar-grid__col-title")].map((e) => e.textContent);

    it("elegir varios deja solo esas columnas, el botón lo dice y la elección se recuerda al volver", async () => {
      const { user, unmount } = renderPantalla(<CalendarPage />, { sesion: soloLectura, rutas: cuatro() });
      await screen.findByText("Dra. Gómez");
      await user.click(screen.getByLabelText("Profesional"));
      await user.click(await screen.findByRole("checkbox", { name: "Dra. Luna" })); // estaban todos: se quita Luna
      await user.click(screen.getByRole("checkbox", { name: "Dr. Mora" })); // y Mora
      await waitFor(() => expect(titulos()).toEqual(["Dra. Gómez", "Dr. Ruiz"]));
      expect(screen.getByLabelText("Profesional")).toHaveTextContent("2 de 4 profesionales");
      expect(JSON.parse(window.localStorage.getItem("agenda.profesionales.c1")!)).toEqual(["pr1", "pr2"]);

      unmount();
      renderPantalla(<CalendarPage />, { sesion: soloLectura, rutas: cuatro() });
      await screen.findByText("Dra. Gómez");
      expect(titulos()).toEqual(["Dra. Gómez", "Dr. Ruiz"]);
    });

    it("«Mostrar todos» vuelve a verlos a todos, y elegirlos a todos equivale a no filtrar", async () => {
      window.localStorage.setItem("agenda.profesionales.c1", JSON.stringify(["pr1"]));
      const { user } = renderPantalla(<CalendarPage />, { sesion: soloLectura, rutas: cuatro({ disponibilidad: [] }) });
      await waitFor(() => expect(titulos()).toEqual(["Dra. Gómez"]));
      await user.click(screen.getByLabelText("Profesional"));
      await user.click(await screen.findByRole("button", { name: "Mostrar todos" }));
      await waitFor(() => expect(titulos()).toHaveLength(4));
      expect(JSON.parse(window.localStorage.getItem("agenda.profesionales.c1")!)).toEqual([]);
    });

    it("un profesional que ya no existe en la elección guardada no deja la Agenda vacía", async () => {
      window.localStorage.setItem("agenda.profesionales.c1", JSON.stringify(["dado-de-baja"]));
      renderPantalla(<CalendarPage />, { sesion: soloLectura, rutas: cuatro({ disponibilidad: [] }) });
      await screen.findByText("Dra. Gómez");
      expect(titulos()).toHaveLength(4);
    });

    it("oculta a quien no atiende ese día (y lo avisa), salvo a quien tiene una cita", async () => {
      const citaDeLuna = { ...CITA, id: "a9", professionalId: "pr3", patient: { id: "p9", name: "Rosa Díaz", phone: "5215500000009" } };
      renderPantalla(<CalendarPage />, { sesion: soloLectura, rutas: cuatro({ citas: [CITA, citaDeLuna] }) });
      await screen.findByText("Dra. Gómez");
      // Mora no atiende y no tiene nada: se oculta. Luna no atiende pero tiene una cita guardada: se ve.
      expect(titulos()).toEqual(["Dra. Gómez", "Dr. Ruiz", "Dra. Luna"]);
      expect(screen.getByText(/Se oculta 1 profesional que no atiende este día/)).toBeInTheDocument();
    });

    it("«Mostrarlos» y la casilla muestran a todos y se recuerdan; con uno elegido a mano no se oculta a nadie", async () => {
      const { user } = renderPantalla(<CalendarPage />, { sesion: soloLectura, rutas: cuatro() });
      await screen.findByText("Dra. Gómez");
      expect(titulos()).toEqual(["Dra. Gómez", "Dr. Ruiz"]);
      await user.click(screen.getByRole("button", { name: "Mostrarlos" }));
      await waitFor(() => expect(titulos()).toHaveLength(4));
      expect(window.localStorage.getItem("agenda.ocultarCerrados.c1")).toBe("no");
      expect(screen.getByRole("checkbox", { name: /Ocultar a quien no atiende hoy/ })).not.toBeChecked();

      // Quien eligió a alguien en particular lo quiere ver aunque no atienda.
      await user.click(screen.getByRole("checkbox", { name: /Ocultar a quien no atiende hoy/ }));
      await waitFor(() => expect(titulos()).toEqual(["Dra. Gómez", "Dr. Ruiz"]));
      await user.click(screen.getByLabelText("Profesional"));
      await user.click(await screen.findByRole("checkbox", { name: "Dra. Gómez" }));
      await user.click(screen.getByRole("checkbox", { name: "Dr. Ruiz" }));
      await user.click(screen.getByRole("checkbox", { name: "Dr. Mora" }));
      await waitFor(() => expect(titulos()).toEqual(["Dra. Luna"]));
    });

    it("si todos están cerrados (un feriado) se muestran todos y no se avisa de ocultos", async () => {
      renderPantalla(<CalendarPage />, {
        sesion: soloLectura,
        rutas: cuatro({ citas: [], disponibilidad: [cerrado("pr1"), cerrado("pr2"), cerrado("pr3"), cerrado("pr4")] }),
      });
      await screen.findByText("Dra. Gómez");
      expect(titulos()).toHaveLength(4);
      expect(screen.queryByText(/profesional(es)? que no atiende/)).not.toBeInTheDocument();
    });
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
