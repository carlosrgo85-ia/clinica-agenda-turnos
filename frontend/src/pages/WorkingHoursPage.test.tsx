// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { WorkingHoursPage } from "./WorkingHoursPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

// 09:00–13:00 y 14:00–18:00 el lunes (con corte de mediodía), y miércoles 09:00–12:00.
const CLINICA = [
  { weekday: "lunes", startMinute: 540, endMinute: 780 },
  { weekday: "lunes", startMinute: 840, endMinute: 1080 },
  { weekday: "miercoles", startMinute: 540, endMinute: 720 },
];

function horarios(over: Record<string, unknown> = {}) {
  return {
    faltaCargarHorario: false,
    clinica: { tramos: CLINICA },
    profesionales: [
      { id: "pr1", name: "Dra. Gómez", heredado: true, tramos: [] },
      { id: "pr2", name: "Dr. Ruiz", heredado: false, tramos: [{ weekday: "martes", startMinute: 600, endMinute: 900 }] },
    ],
    ...over,
  };
}

const EXCEPCIONES = {
  excepciones: [
    { dateKey: "2030-12-25", professionalId: null, alcance: "clinica", reason: "Navidad", cerradoTodoElDia: true, tramos: [] },
    { dateKey: "2030-12-31", professionalId: "pr1", alcance: "profesional", reason: "Media jornada", cerradoTodoElDia: false, tramos: [{ desde: "09:00", hasta: "13:00" }] },
  ],
};

const edita = usuario({ permissions: ["horarios.ver", "horarios.editar"] });
const soloVer = usuario({ permissions: ["horarios.ver"] });

function rutas(over: Record<string, unknown> = {}) {
  return {
    [`GET ${BASE}/working-hours`]: horarios(),
    [`GET ${BASE}/schedule-exceptions`]: EXCEPCIONES,
    ...over,
  } as never;
}

/** El bloque de un día del editor semanal (la fila con su nombre). */
function fila(dia: string) {
  return screen.getAllByText(dia, { selector: "span" })[0].parentElement!;
}

describe("Horarios de atención", () => {
  it("muestra el horario de la clínica día por día, con el corte de mediodía como dos tramos", async () => {
    renderPantalla(<WorkingHoursPage />, { sesion: soloVer, rutas: rutas() });
    await screen.findByText("Horario de la clínica");
    const lunes = fila("Lunes");
    const horas = within(lunes).getAllByDisplayValue(/^\d\d:\d\d$/).map((i) => (i as HTMLInputElement).value);
    expect(horas).toEqual(["09:00", "13:00", "14:00", "18:00"]);
    expect(within(fila("Martes")).getByText("Cerrado")).toBeInTheDocument();
    expect(within(fila("Domingo")).getByText("Cerrado")).toBeInTheDocument();
  });

  it("avisa con fuerza cuando todavía no hay horario cargado", async () => {
    renderPantalla(<WorkingHoursPage />, {
      sesion: edita,
      rutas: rutas({ [`GET ${BASE}/working-hours`]: horarios({ faltaCargarHorario: true, clinica: { tramos: [] } }) }),
    });
    expect(await screen.findByText(/No hay horario cargado/)).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<WorkingHoursPage />, {
      sesion: edita,
      rutas: rutas({ [`GET ${BASE}/working-hours`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : horarios()) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Horario de la clínica")).toBeInTheDocument();
  });

  describe("permisos", () => {
    it("quien solo puede ver tiene los campos bloqueados y ningún botón de guardar", async () => {
      renderPantalla(<WorkingHoursPage />, { sesion: soloVer, rutas: rutas() });
      await screen.findByText("Horario de la clínica");
      for (const input of within(fila("Lunes")).getAllByDisplayValue(/^\d\d:\d\d$/)) expect(input).toBeDisabled();
      expect(screen.queryByRole("button", { name: "Guardar horario" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Agregar tramo/ })).not.toBeInTheDocument();
      // Ni alta ni baja de excepciones.
      expect(screen.queryByRole("button", { name: "Agregar" })).not.toBeInTheDocument();
      expect(await screen.findByText("Navidad")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Borrar" })).not.toBeInTheDocument();
    });
  });

  describe("guardar el horario de la clínica", () => {
    it("manda el set completo de tramos, no un diff", async () => {
      const { api, user } = renderPantalla(<WorkingHoursPage />, {
        sesion: edita,
        rutas: rutas({ [`PUT ${BASE}/working-hours`]: {} }),
      });
      await screen.findByText("Horario de la clínica");
      await user.click(screen.getAllByRole("button", { name: "Guardar horario" })[0]);
      expect(await screen.findByText("Horario de la clínica guardado.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/working-hours`)[0].cuerpo).toEqual({ tramos: CLINICA });
    });

    it("un tramo nuevo (el corte del mediodía de otro día) viaja con el resto", async () => {
      const { api, user } = renderPantalla(<WorkingHoursPage />, {
        sesion: edita,
        rutas: rutas({ [`PUT ${BASE}/working-hours`]: {} }),
      });
      await screen.findByText("Horario de la clínica");
      await user.click(within(fila("Viernes")).getByRole("button", { name: /Agregar tramo/ }));
      await user.click(screen.getAllByRole("button", { name: "Guardar horario" })[0]);
      await screen.findByText("Horario de la clínica guardado.");
      const tramos = (api.de(`PUT ${BASE}/working-hours`)[0].cuerpo as { tramos: unknown[] }).tramos;
      expect(tramos).toContainEqual({ weekday: "viernes", startMinute: 540, endMinute: 1080 });
      expect(tramos).toHaveLength(CLINICA.length + 1);
    });

    it("quitar un tramo lo saca del set", async () => {
      const { api, user } = renderPantalla(<WorkingHoursPage />, {
        sesion: edita,
        rutas: rutas({ [`PUT ${BASE}/working-hours`]: {} }),
      });
      await screen.findByText("Horario de la clínica");
      await user.click(within(fila("Miércoles")).getByRole("button", { name: "Quitar tramo" }));
      expect(within(fila("Miércoles")).getByText("Cerrado")).toBeInTheDocument();
      await user.click(screen.getAllByRole("button", { name: "Guardar horario" })[0]);
      await screen.findByText("Horario de la clínica guardado.");
      expect((api.de(`PUT ${BASE}/working-hours`)[0].cuerpo as { tramos: unknown[] }).tramos).toHaveLength(2);
    });

    it("muestra el rechazo del servidor (tramos que se pisan)", async () => {
      const { user } = renderPantalla(<WorkingHoursPage />, {
        sesion: edita,
        rutas: rutas({ [`PUT ${BASE}/working-hours`]: { status: 400, body: { error: "Los tramos del lunes se solapan" } } }),
      });
      await screen.findByText("Horario de la clínica");
      await user.click(screen.getAllByRole("button", { name: "Guardar horario" })[0]);
      expect(await screen.findByText("Los tramos del lunes se solapan")).toBeInTheDocument();
    });
  });

  describe("por profesional", () => {
    it("quien no tiene horario propio hereda el de la clínica y puede definir uno", async () => {
      const { user } = renderPantalla(<WorkingHoursPage />, { sesion: edita, rutas: rutas() });
      await screen.findByText("Por profesional");
      expect(screen.getByText("Hereda el horario de la clínica.")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Definir horario propio" }));
      expect(screen.queryByText("Hereda el horario de la clínica.")).not.toBeInTheDocument();
      // El editor propio arranca vacío: «propio» significa «este es mi horario completo».
      expect(screen.getAllByRole("button", { name: "Guardar horario" })).toHaveLength(2);
    });

    it("guardar el horario propio manda sus tramos", async () => {
      const { api, user } = renderPantalla(<WorkingHoursPage />, {
        sesion: edita,
        rutas: rutas({ [`PUT ${BASE}/professionals/pr2/working-hours`]: {} }),
      });
      await screen.findByText("Por profesional");
      await user.click(screen.getByRole("tab", { name: "Dr. Ruiz" }));
      const panel = await screen.findByRole("tabpanel");
      await user.click(within(panel).getByRole("button", { name: "Guardar horario" }));
      expect(await screen.findByText("Horario guardado.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/professionals/pr2/working-hours`)[0].cuerpo).toEqual({
        tramos: [{ weekday: "martes", startMinute: 600, endMinute: 900 }],
      });
    });

    it("«Volver a heredar» manda una lista vacía y lo avisa", async () => {
      const { api, user } = renderPantalla(<WorkingHoursPage />, {
        sesion: edita,
        rutas: rutas({ [`PUT ${BASE}/professionals/pr2/working-hours`]: {} }),
      });
      await screen.findByText("Por profesional");
      await user.click(screen.getByRole("tab", { name: "Dr. Ruiz" }));
      await user.click(await screen.findByRole("button", { name: "Volver a heredar el horario de la clínica" }));
      expect(await screen.findByText("Vuelve a heredar el horario de la clínica.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/professionals/pr2/working-hours`)[0].cuerpo).toEqual({ tramos: [] });
    });
  });

  describe("excepciones por fecha", () => {
    it("lista los feriados y jornadas especiales con su alcance y horario", async () => {
      renderPantalla(<WorkingHoursPage />, { sesion: soloVer, rutas: rutas() });
      const navidad = (await screen.findByText("Navidad")).closest("tr")!;
      expect(within(navidad).getByText("Toda la clínica")).toBeInTheDocument();
      expect(within(navidad).getByText("Cerrado todo el día")).toBeInTheDocument();
      const media = screen.getByText("Media jornada").closest("tr")!;
      expect(within(media).getByText("Dra. Gómez")).toBeInTheDocument();
      expect(within(media).getByText("09:00–13:00")).toBeInTheDocument();
    });

    it("sin excepciones lo dice", async () => {
      renderPantalla(<WorkingHoursPage />, { sesion: soloVer, rutas: rutas({ [`GET ${BASE}/schedule-exceptions`]: { excepciones: [] } }) });
      expect(await screen.findByText("Sin excepciones cargadas")).toBeInTheDocument();
    });

    it("agregar una pide fecha y motivo; manda «cerrado todo el día» como lista vacía de tramos", async () => {
      const { api, user } = renderPantalla(<WorkingHoursPage />, {
        sesion: edita,
        rutas: rutas({ [`PUT ${BASE}/schedule-exceptions`]: {} }),
      });
      await screen.findByText("Navidad");
      const agregar = screen.getByRole("button", { name: "Agregar" });
      expect(agregar).toBeDisabled();
      await user.type(screen.getByLabelText("Fecha"), "01/01/2031");
      expect(agregar).toBeDisabled(); // falta el motivo
      await user.type(screen.getByLabelText("Motivo"), "Año Nuevo");
      // Un feriado es lo más común: «Cerrado todo el día» arranca marcado.
      expect(screen.getByLabelText("Cerrado todo el día")).toBeChecked();
      await user.click(agregar);

      expect(await screen.findByText("Excepción guardada.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/schedule-exceptions`)[0].cuerpo).toEqual({
        dateKey: "2031-01-01",
        reason: "Año Nuevo",
        professionalId: null,
        tramos: [],
      });
    });

    it("una jornada especial manda su horario como un tramo", async () => {
      const { api, user } = renderPantalla(<WorkingHoursPage />, {
        sesion: edita,
        rutas: rutas({ [`PUT ${BASE}/schedule-exceptions`]: {} }),
      });
      await screen.findByText("Navidad");
      await user.type(screen.getByLabelText("Fecha"), "24/12/2030");
      await user.type(screen.getByLabelText("Motivo"), "Nochebuena");
      // Se desmarca «Cerrado todo el día» y quedan los campos de hora (09:00 a 18:00 por defecto).
      await user.click(screen.getByLabelText("Cerrado todo el día"));
      await user.click(screen.getByRole("button", { name: "Agregar" }));
      await screen.findByText("Excepción guardada.");
      const cuerpo = api.de(`PUT ${BASE}/schedule-exceptions`)[0].cuerpo as { tramos: unknown[]; dateKey: string };
      expect(cuerpo.dateKey).toBe("2030-12-24");
      expect(cuerpo.tramos).toEqual([{ startMinute: 540, endMinute: 1080 }]);
    });

    it("borrar pide confirmación y manda el profesional si la excepción es de uno", async () => {
      const { api, user } = renderPantalla(<WorkingHoursPage />, {
        sesion: edita,
        rutas: rutas({ [`DELETE ${BASE}/schedule-exceptions/:fecha`]: { status: 204 } }),
      });
      const media = (await screen.findByText("Media jornada")).closest("tr")!;
      await user.click(within(media).getByRole("button", { name: "Borrar" }));
      expect(await screen.findByText("¿Borrar la excepción del 2030-12-31?")).toBeInTheDocument();
      expect(api.llamadas.filter((l) => l.metodo === "DELETE")).toHaveLength(0);
      await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Borrar" }));
      expect(await screen.findByText("Excepción borrada.")).toBeInTheDocument();
      await waitFor(() => expect(api.llamadas.filter((l) => l.metodo === "DELETE")).toHaveLength(1));
      expect(api.llamadas.find((l) => l.metodo === "DELETE")!.ruta).toBe(`${BASE}/schedule-exceptions/2030-12-31`);
    });
  });
});
