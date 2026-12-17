// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { AppointmentsPage } from "./AppointmentsPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

const FILTROS = {
  estados: ["confirmado", "cancelado", "atendido", "no_asistio"],
  servicios: ["Limpieza", "Ortodoncia"],
  profesionales: [
    { id: "pr1", name: "Dra. Gómez" },
    { id: "pr2", name: "Dr. Ruiz" },
  ],
  espacios: [{ id: "r1", name: "Sala 1" }],
};

function cita(over: Record<string, unknown> = {}) {
  return {
    id: "a1",
    service: "Limpieza",
    startTime: "2030-06-17T10:00:00.000Z",
    endTime: "2030-06-17T10:30:00.000Z",
    status: "confirmado",
    depositPaid: false,
    patient: { name: "Ana Torres", phone: "5215500000001" },
    professional: { name: "Dra. Gómez" },
    room: { name: "Sala 1" },
    resource: null,
    ...over,
  };
}

const sesion = usuario({ permissions: ["citas.ver"] });

function rutas(resultados: unknown = [cita()]): Record<string, unknown> {
  return {
    [`GET ${BASE}/appointments/filters`]: FILTROS,
    [`GET ${BASE}/appointments/search`]: resultados,
    // El panel de paquetes pendientes se oculta solo (la sesión no tiene `paquetes.ver`).
    [`GET ${BASE}/packages/pending`]: { hoy: [], atrasadas: [] },
  };
}

describe("Citas", () => {
  it("al entrar invita a buscar y no pide ninguna cita todavía", async () => {
    const { api } = renderPantalla(<AppointmentsPage />, { sesion, rutas: rutas() });
    expect(await screen.findByText("Busca una cita")).toBeInTheDocument();
    await waitFor(() => expect(api.de(`GET ${BASE}/appointments/filters`)).toHaveLength(1));
    expect(api.de(`GET ${BASE}/appointments/search`)).toHaveLength(0);
  });

  it("busca y muestra la cita con su paciente, profesional, espacio y estado", async () => {
    const { api, user } = renderPantalla(<AppointmentsPage />, { sesion, rutas: rutas() });
    await user.click(await screen.findByRole("button", { name: "Buscar" }));
    const fila = (await screen.findByText("Ana Torres")).closest("tr")!;
    expect(within(fila).getByText("5215500000001")).toBeInTheDocument();
    expect(within(fila).getByText("Limpieza")).toBeInTheDocument();
    expect(within(fila).getByText("Dra. Gómez")).toBeInTheDocument();
    expect(within(fila).getByText("Sala 1")).toBeInTheDocument();
    expect(within(fila).getByText("Confirmado")).toBeInTheDocument();
    // Sin filtros, la consulta va sin parámetros.
    expect(api.de(`GET ${BASE}/appointments/search`)[0].query.toString()).toBe("");
  });

  it("manda solo los filtros que se completaron", async () => {
    const { api, user } = renderPantalla(<AppointmentsPage />, { sesion, rutas: rutas() });
    await user.type(await screen.findByLabelText("Id, teléfono o nombre"), "  Ana ");
    await user.click(screen.getByLabelText("Servicio"));
    await user.click(await screen.findByRole("option", { name: "Ortodoncia" }));
    await user.click(screen.getByLabelText("Profesional"));
    await user.click(await screen.findByRole("option", { name: "Dr. Ruiz" }));
    await user.click(screen.getByLabelText("Estado"));
    await user.click(await screen.findByRole("option", { name: "No asistió" }));
    await user.click(screen.getByRole("button", { name: "Buscar" }));

    await waitFor(() => expect(api.de(`GET ${BASE}/appointments/search`)).toHaveLength(1));
    const q = api.de(`GET ${BASE}/appointments/search`)[0].query;
    expect(Object.fromEntries(q)).toEqual({ q: "Ana", servicio: "Ortodoncia", professionalId: "pr2", estado: "no_asistio" });
  });

  it("los desplegables salen de lo que la clínica realmente tiene", async () => {
    const { user } = renderPantalla(<AppointmentsPage />, { sesion, rutas: rutas() });
    await user.click(await screen.findByLabelText("Servicio"));
    const opciones = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(opciones).toEqual(["Todos", "Limpieza", "Ortodoncia"]);
  });

  it("si los filtros no cargan, igual se puede buscar por texto", async () => {
    const { api, user } = renderPantalla(<AppointmentsPage />, {
      sesion,
      rutas: { ...rutas(), [`GET ${BASE}/appointments/filters`]: { status: 500, body: { error: "x" } } },
    });
    await user.type(await screen.findByLabelText("Id, teléfono o nombre"), "Ana");
    await user.click(screen.getByRole("button", { name: "Buscar" }));
    expect(await screen.findByText("Ana Torres")).toBeInTheDocument();
    expect(api.de(`GET ${BASE}/appointments/search`)[0].query.get("q")).toBe("Ana");
  });

  it("sin coincidencias lo dice", async () => {
    const { user } = renderPantalla(<AppointmentsPage />, { sesion, rutas: rutas([]) });
    await user.click(await screen.findByRole("button", { name: "Buscar" }));
    expect(await screen.findByText("Sin resultados")).toBeInTheDocument();
  });

  it("si la búsqueda falla muestra el error y permite reintentarla", async () => {
    let intento = 0;
    const { user } = renderPantalla(<AppointmentsPage />, {
      sesion,
      rutas: { ...rutas(), [`GET ${BASE}/appointments/search`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : [cita()]) },
    });
    await user.click(await screen.findByRole("button", { name: "Buscar" }));
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Ana Torres")).toBeInTheDocument();
  });

  describe("lo que explica cada fila", () => {
    it("paquete, equipo, espacio habitual ocupado y asistencia confirmada", async () => {
      const { user } = renderPantalla(<AppointmentsPage />, {
        sesion,
        rutas: rutas([
          cita({
            package: { serviceName: "Láser", totalSessions: 6, usedSessions: 2 },
            resource: { name: "Láser 1", type: "laser" },
            preferredRoomUnavailable: true,
            attendedAt: "2030-06-17T10:40:00.000Z",
            status: "atendido",
            depositPaid: true,
          }),
        ]),
      });
      await user.click(await screen.findByRole("button", { name: "Buscar" }));
      const fila = (await screen.findByText("Ana Torres")).closest("tr")!;
      expect(within(fila).getByText("Paquete: 2 de 6 usadas")).toBeInTheDocument();
      expect(within(fila).getByText("Láser 1")).toBeInTheDocument();
      expect(within(fila).getByText("Su espacio habitual estaba ocupado")).toBeInTheDocument();
      expect(within(fila).getByText("Asistencia confirmada")).toBeInTheDocument();
      expect(within(fila).getByText("Sí")).toBeInTheDocument();
    });

    it("«Cita cumplida (automático)» no se confunde con una asistencia confirmada por una persona", async () => {
      const { user } = renderPantalla(<AppointmentsPage />, { sesion, rutas: rutas([cita({ status: "atendido", attendedAt: null })]) });
      await user.click(await screen.findByRole("button", { name: "Buscar" }));
      const fila = (await screen.findByText("Ana Torres")).closest("tr")!;
      expect(within(fila).getByText("Cita cumplida (automático)")).toBeInTheDocument();
      expect(within(fila).queryByText("Asistencia confirmada")).not.toBeInTheDocument();
    });

    it("un paciente sin nombre se muestra con un guion y su teléfono", async () => {
      const { user } = renderPantalla(<AppointmentsPage />, {
        sesion,
        rutas: rutas([cita({ patient: { name: null, phone: "5215599999999" } })]),
      });
      await user.click(await screen.findByRole("button", { name: "Buscar" }));
      const fila = (await screen.findByText("5215599999999")).closest("tr")!;
      expect(within(fila).getByText("—", { selector: "td:nth-child(2)" })).toBeInTheDocument();
    });
  });
});
