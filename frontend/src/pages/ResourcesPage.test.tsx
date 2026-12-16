// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { ResourcesPage } from "./ResourcesPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

function profesional(over: Record<string, unknown> = {}) {
  return {
    id: "pr1",
    name: "Gómez",
    titleId: "t1",
    title: "Dra.",
    active: true,
    preferredRoomId: null,
    preferredRoomName: null,
    contactEmail: null,
    whatsappPhone: null,
    notifyByEmail: false,
    notifyByWhatsapp: false,
    notifyOnCreate: true,
    notifyOnChange: true,
    notifyOnCancel: true,
    calendarColorId: null,
    visitingOnly: false,
    servicios: [{ id: "s1", name: "Limpieza", active: true }],
    turnosFuturos: 0,
    ...over,
  };
}

function recursos(over: Record<string, unknown> = {}) {
  return {
    serviciosDisponibles: [{ id: "s1", name: "Limpieza" }, { id: "s2", name: "Ortodoncia" }],
    titulos: [{ id: "t1", name: "Dra." }, { id: "t2", name: "Dr." }],
    profesionales: [profesional()],
    espacios: [{ id: "r1", name: "Consultorio 1", active: true, turnosFuturos: 2 }, { id: "r2", name: "Consultorio 2", active: false, turnosFuturos: 0 }],
    equipos: [],
    ...over,
  };
}

const edita = usuario({ permissions: ["recursos.ver", "recursos.editar"] });
const soloVer = usuario({ permissions: ["recursos.ver"] });

function rutas(over: Record<string, unknown> = {}, datos: Record<string, unknown> = {}) {
  return { [`GET ${BASE}/resources`]: recursos(datos), ...over } as never;
}

describe("Recursos", () => {
  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<ResourcesPage />, {
      sesion: soloVer,
      rutas: { [`GET ${BASE}/resources`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : recursos()) } as never,
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Dra. Gómez")).toBeInTheDocument();
  });

  describe("profesionales", () => {
    it("lista con su título, servicios, avisos y citas por delante", async () => {
      renderPantalla(<ResourcesPage />, {
        sesion: soloVer,
        rutas: rutas({}, {
          profesionales: [profesional({ notifyByEmail: true, notifyByWhatsapp: true, turnosFuturos: 5, visitingOnly: true, preferredRoomId: "r1", preferredRoomName: "Consultorio 1" })],
        }),
      });
      const fila = (await screen.findByText("Dra. Gómez")).closest("tr")!;
      expect(within(fila).getByText("Visitante")).toBeInTheDocument();
      expect(within(fila).getByText("Limpieza")).toBeInTheDocument();
      expect(within(fila).getByText("Email")).toBeInTheDocument();
      expect(within(fila).getByText("WhatsApp")).toBeInTheDocument();
      expect(within(fila).getByText("5")).toBeInTheDocument();
      expect(within(fila).getByText("Consultorio 1")).toBeInTheDocument();
    });

    it("con más de 4 servicios muestra los primeros y un «+N más»", async () => {
      const muchos = ["A", "B", "C", "D", "E", "F"].map((n, i) => ({ id: `s${i}`, name: `Servicio ${n}`, active: true }));
      renderPantalla(<ResourcesPage />, { sesion: soloVer, rutas: rutas({}, { profesionales: [profesional({ servicios: muchos })] }) });
      const fila = (await screen.findByText("Dra. Gómez")).closest("tr")!;
      expect(within(fila).getByText("Servicio D")).toBeInTheDocument();
      expect(within(fila).queryByText("Servicio E")).not.toBeInTheDocument();
      expect(within(fila).getByText("+2 más")).toBeInTheDocument();
    });

    it("sin servicios (con catálogo) lo dice: no se le agenda nada", async () => {
      renderPantalla(<ResourcesPage />, { sesion: soloVer, rutas: rutas({}, { profesionales: [profesional({ servicios: [] })] }) });
      expect(await screen.findByText("Ninguno: no se le agenda nada")).toBeInTheDocument();
    });

    it("sin profesionales explica que no se puede agendar", async () => {
      renderPantalla(<ResourcesPage />, { sesion: soloVer, rutas: rutas({}, { profesionales: [] }) });
      expect(await screen.findByText("Todavía no hay profesionales")).toBeInTheDocument();
    });

    it("sin títulos habilitados avisa que se cargan sin título", async () => {
      renderPantalla(<ResourcesPage />, { sesion: soloVer, rutas: rutas({}, { titulos: [] }) });
      expect(await screen.findByText(/todavía no tiene títulos habilitados/)).toBeInTheDocument();
    });

    it("quien solo puede ver no agrega, edita ni cambia nada", async () => {
      renderPantalla(<ResourcesPage />, { sesion: soloVer, rutas: rutas() });
      const fila = (await screen.findByText("Dra. Gómez")).closest("tr")!;
      expect(screen.queryByRole("button", { name: "Agregar profesional" })).not.toBeInTheDocument();
      expect(within(fila).queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
      expect(within(fila).getByRole("switch")).toBeDisabled();
    });

    it("el interruptor «Activo» desactiva y avisa", async () => {
      const { api, user } = renderPantalla(<ResourcesPage />, {
        sesion: edita,
        rutas: rutas({ [`PUT ${BASE}/professionals/pr1`]: {} }),
      });
      const fila = (await screen.findByText("Dra. Gómez")).closest("tr")!;
      await user.click(within(fila).getByRole("switch"));
      expect(await screen.findByText('"Gómez" desactivado.')).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/professionals/pr1`)[0].cuerpo).toEqual({ active: false });
    });

    it("cambiar el espacio habitual desde la tabla manda solo ese campo", async () => {
      const { api, user } = renderPantalla(<ResourcesPage />, {
        sesion: edita,
        rutas: rutas({ [`PUT ${BASE}/professionals/pr1`]: {} }),
      });
      const fila = (await screen.findByText("Dra. Gómez")).closest("tr")!;
      await user.click(within(fila).getByLabelText("Espacio habitual"));
      // Solo se ofrecen los espacios activos.
      expect(screen.queryByRole("option", { name: "Consultorio 2" })).not.toBeInTheDocument();
      await user.click(await screen.findByRole("option", { name: "Consultorio 1" }));
      expect(await screen.findByText("Espacio habitual actualizado.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/professionals/pr1`)[0].cuerpo).toEqual({ preferredRoomId: "r1" });
    });

    describe("agregar", () => {
      it("pide al menos un servicio cuando hay catálogo", async () => {
        const { api, user } = renderPantalla(<ResourcesPage />, { sesion: edita, rutas: rutas() });
        await user.click(await screen.findByRole("button", { name: "Agregar profesional" }));
        const dialogo = await screen.findByRole("dialog");
        await user.type(within(dialogo).getByLabelText("Nombre"), "Ruiz");
        await user.click(within(dialogo).getByRole("button", { name: "Agregar" }));
        expect(await within(dialogo).findByText(/necesita al menos un servicio/)).toBeInTheDocument();
        expect(api.llamadas.filter((l) => l.metodo === "POST")).toEqual([]);
      });

      it("manda el nombre, los servicios marcados y los avisos", async () => {
        const { api, user } = renderPantalla(<ResourcesPage />, {
          sesion: edita,
          rutas: rutas({ [`POST ${BASE}/professionals`]: { id: "pr9" } }),
        });
        await user.click(await screen.findByRole("button", { name: "Agregar profesional" }));
        const dialogo = await screen.findByRole("dialog");
        await user.type(within(dialogo).getByLabelText("Nombre"), "  Ruiz ");
        await user.click(within(dialogo).getByLabelText("Ortodoncia"));
        await user.type(within(dialogo).getByLabelText("Email"), "ruiz@clinica.test");
        await user.click(within(dialogo).getByLabelText("Avisarle por email"));
        await user.click(within(dialogo).getByRole("button", { name: "Agregar" }));

        expect(await screen.findByText('"Ruiz" agregado.')).toBeInTheDocument();
        expect(api.de(`POST ${BASE}/professionals`)[0].cuerpo).toMatchObject({
          name: "Ruiz",
          serviceIds: ["s2"],
          contactEmail: "ruiz@clinica.test",
          notifyByEmail: true,
          notifyByWhatsapp: false,
          visitingOnly: false,
          titleId: null,
          preferredRoomId: null,
        });
      });

      it("sin nombre no manda nada", async () => {
        const { api, user } = renderPantalla(<ResourcesPage />, { sesion: edita, rutas: rutas() });
        await user.click(await screen.findByRole("button", { name: "Agregar profesional" }));
        const dialogo = await screen.findByRole("dialog");
        await user.click(within(dialogo).getByLabelText("Ortodoncia"));
        await user.click(within(dialogo).getByRole("button", { name: "Agregar" }));
        expect(api.llamadas.filter((l) => l.metodo === "POST")).toEqual([]);
      });

      it("sin catálogo de servicios no pide ninguno", async () => {
        const { api, user } = renderPantalla(<ResourcesPage />, {
          sesion: edita,
          rutas: rutas({ [`POST ${BASE}/professionals`]: { id: "pr9" } }, { serviciosDisponibles: [], profesionales: [] }),
        });
        await user.click(await screen.findByRole("button", { name: "Agregar profesional" }));
        const dialogo = await screen.findByRole("dialog");
        await user.type(within(dialogo).getByLabelText("Nombre"), "Ruiz");
        await user.click(within(dialogo).getByRole("button", { name: "Agregar" }));
        expect(await screen.findByText('"Ruiz" agregado.')).toBeInTheDocument();
        expect(api.de(`POST ${BASE}/professionals`)[0].cuerpo).not.toHaveProperty("serviceIds");
      });

      it("muestra el rechazo del servidor", async () => {
        const { user } = renderPantalla(<ResourcesPage />, {
          sesion: edita,
          rutas: rutas({ [`POST ${BASE}/professionals`]: { status: 400, body: { error: "El título no está habilitado" } } }),
        });
        await user.click(await screen.findByRole("button", { name: "Agregar profesional" }));
        const dialogo = await screen.findByRole("dialog");
        await user.type(within(dialogo).getByLabelText("Nombre"), "Ruiz");
        await user.click(within(dialogo).getByLabelText("Ortodoncia"));
        await user.click(within(dialogo).getByRole("button", { name: "Agregar" }));
        expect(await screen.findByText("El título no está habilitado")).toBeInTheDocument();
      });
    });

    describe("editar", () => {
      it("trae lo guardado y guarda con un PUT", async () => {
        const { api, user } = renderPantalla(<ResourcesPage />, {
          sesion: edita,
          rutas: rutas({ [`PUT ${BASE}/professionals/pr1`]: {} }, { profesionales: [profesional({ contactEmail: "g@clinica.test", notifyByEmail: true })] }),
        });
        const fila = (await screen.findByText("Dra. Gómez")).closest("tr")!;
        await user.click(within(fila).getByRole("button", { name: "Editar" }));
        const dialogo = await screen.findByRole("dialog");
        expect(within(dialogo).getByLabelText("Nombre")).toHaveValue("Gómez");
        expect(within(dialogo).getByLabelText("Email")).toHaveValue("g@clinica.test");
        expect(within(dialogo).getByLabelText("Limpieza")).toBeChecked();
        expect(within(dialogo).getByLabelText("Ortodoncia")).not.toBeChecked();

        await user.click(within(dialogo).getByLabelText("Ortodoncia"));
        await user.click(within(dialogo).getByLabelText("Profesional visitante (no está fijo en la clínica)"));
        await user.click(within(dialogo).getByRole("button", { name: "Guardar" }));
        expect(await screen.findByText("Datos actualizados.")).toBeInTheDocument();
        expect(api.de(`PUT ${BASE}/professionals/pr1`)[0].cuerpo).toMatchObject({
          name: "Gómez",
          serviceIds: ["s1", "s2"],
          visitingOnly: true,
          notifyByEmail: true,
        });
      });

      it("no deja dejar a un profesional sin servicios", async () => {
        const { api, user } = renderPantalla(<ResourcesPage />, { sesion: edita, rutas: rutas() });
        await user.click(within((await screen.findByText("Dra. Gómez")).closest("tr")!).getByRole("button", { name: "Editar" }));
        const dialogo = await screen.findByRole("dialog");
        await user.click(within(dialogo).getByLabelText("Limpieza"));
        await user.click(within(dialogo).getByRole("button", { name: "Guardar" }));
        expect(await within(dialogo).findByText(/necesita al menos un servicio/)).toBeInTheDocument();
        expect(api.llamadas.filter((l) => l.metodo === "PUT")).toEqual([]);
      });
    });
  });

  describe("espacios", () => {
    async function irAEspacios(user: ReturnType<typeof renderPantalla>["user"]) {
      await user.click(await screen.findByRole("tab", { name: "Espacios" }));
    }

    it("lista los espacios con sus citas por delante y su estado", async () => {
      const { user } = renderPantalla(<ResourcesPage />, { sesion: soloVer, rutas: rutas() });
      await irAEspacios(user);
      const c1 = (await screen.findByText("Consultorio 1")).closest("tr")!;
      expect(within(c1).getByText("2")).toBeInTheDocument();
      expect(within(c1).getByRole("switch")).toBeChecked();
      expect(within(screen.getByText("Consultorio 2").closest("tr")!).getByRole("switch")).not.toBeChecked();
    });

    it("sin espacios advierte que no se podrá agendar", async () => {
      const { user } = renderPantalla(<ResourcesPage />, { sesion: soloVer, rutas: rutas({}, { espacios: [] }) });
      await irAEspacios(user);
      expect(await screen.findByText("Todavía no hay espacios")).toBeInTheDocument();
    });

    it("agregar manda el nombre recortado y limpia el campo; sin nombre no manda nada", async () => {
      const { api, user } = renderPantalla(<ResourcesPage />, {
        sesion: edita,
        rutas: rutas({ [`POST ${BASE}/rooms`]: { id: "r9" } }),
      });
      await irAEspacios(user);
      await user.click(await screen.findByRole("button", { name: "Agregar" }));
      expect(api.de(`POST ${BASE}/rooms`)).toHaveLength(0);
      await user.type(screen.getByLabelText("Nombre"), "  Consultorio 3 ");
      await user.click(screen.getByRole("button", { name: "Agregar" }));
      expect(await screen.findByText('"Consultorio 3" agregado.')).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/rooms`)[0].cuerpo).toEqual({ name: "Consultorio 3" });
      await waitFor(() => expect(screen.getByLabelText("Nombre")).toHaveValue(""));
    });

    it("el interruptor activa y desactiva", async () => {
      const { api, user } = renderPantalla(<ResourcesPage />, {
        sesion: edita,
        rutas: rutas({ [`PUT ${BASE}/rooms/r2`]: {} }),
      });
      await irAEspacios(user);
      await user.click(within((await screen.findByText("Consultorio 2")).closest("tr")!).getByRole("switch"));
      expect(await screen.findByText('"Consultorio 2" activado.')).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/rooms/r2`)[0].cuerpo).toEqual({ active: true });
    });

    it("quien solo puede ver no tiene el formulario y los interruptores están bloqueados", async () => {
      const { user } = renderPantalla(<ResourcesPage />, { sesion: soloVer, rutas: rutas() });
      await irAEspacios(user);
      await screen.findByText("Consultorio 1");
      expect(screen.queryByPlaceholderText("Ej. Consultorio 3")).not.toBeInTheDocument();
      expect(within(screen.getByText("Consultorio 1").closest("tr")!).getByRole("switch")).toBeDisabled();
    });
  });

  describe("equipos críticos", () => {
    const EQUIPOS = [
      { id: "e1", name: "Láser 1", type: "laser", active: true, inactiveReason: null, turnosFuturos: 3 },
      { id: "e2", name: "Motor", type: "motor", active: false, inactiveReason: "En reparación", turnosFuturos: 0 },
    ];
    async function irAEquipos(user: ReturnType<typeof renderPantalla>["user"]) {
      await user.click(await screen.findByRole("tab", { name: "Equipos críticos" }));
    }

    it("lista los equipos; uno fuera de servicio muestra su motivo", async () => {
      const { user } = renderPantalla(<ResourcesPage />, { sesion: soloVer, rutas: rutas({}, { equipos: EQUIPOS }) });
      await irAEquipos(user);
      const laser = (await screen.findByText("Láser 1")).closest("tr")!;
      expect(within(laser).getByText("laser")).toBeInTheDocument();
      expect(within(laser).getByText("3")).toBeInTheDocument();
      const motor = screen.getByText("Motor").closest("tr")!;
      expect(within(motor).getByText("Fuera de servicio")).toBeInTheDocument();
      expect(within(motor).getByText("En reparación")).toBeInTheDocument();
    });

    it("sin equipos lo dice", async () => {
      const { user } = renderPantalla(<ResourcesPage />, { sesion: soloVer, rutas: rutas() });
      await irAEquipos(user);
      expect(await screen.findByText("Todavía no hay equipos críticos")).toBeInTheDocument();
    });

    it("agregar pide nombre y tipo", async () => {
      const { api, user } = renderPantalla(<ResourcesPage />, {
        sesion: edita,
        rutas: rutas({ [`POST ${BASE}/resources`]: { id: "e9" } }),
      });
      await irAEquipos(user);
      await user.type(await screen.findByLabelText("Nombre"), "Láser 2");
      await user.click(screen.getByRole("button", { name: "Agregar" }));
      expect(api.de(`POST ${BASE}/resources`)).toHaveLength(0); // falta el tipo
      await user.type(screen.getByLabelText("Tipo"), " laser ");
      await user.click(screen.getByRole("button", { name: "Agregar" }));
      expect(await screen.findByText('"Láser 2" agregado.')).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/resources`)[0].cuerpo).toEqual({ name: "Láser 2", type: "laser" });
    });

    it("dar de baja pide el motivo y avisa que los servicios que lo usan dejan de poder agendarse", async () => {
      const { api, user } = renderPantalla(<ResourcesPage />, {
        sesion: edita,
        rutas: rutas({ [`PUT ${BASE}/resources/e1`]: {} }, { equipos: EQUIPOS }),
      });
      await irAEquipos(user);
      await user.click(within((await screen.findByText("Láser 1")).closest("tr")!).getByRole("switch"));

      const dialogo = await screen.findByRole("dialog");
      expect(within(dialogo).getByText(/ningún servicio que lo requiera se va a/)).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/resources/e1`)).toHaveLength(0);
      await user.type(within(dialogo).getByLabelText("Motivo"), "Motor dañado");
      await user.click(within(dialogo).getByRole("button", { name: "Dar de baja" }));

      expect(await screen.findByText('"Láser 1" quedó fuera de servicio.')).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/resources/e1`)[0].cuerpo).toEqual({ active: false, inactiveReason: "Motor dañado" });
    });

    it("cancelar la baja no manda nada", async () => {
      const { api, user } = renderPantalla(<ResourcesPage />, { sesion: edita, rutas: rutas({}, { equipos: EQUIPOS }) });
      await irAEquipos(user);
      await user.click(within((await screen.findByText("Láser 1")).closest("tr")!).getByRole("switch"));
      await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancelar" }));
      expect(api.llamadas.filter((l) => l.metodo === "PUT")).toEqual([]);
    });

    it("reactivar es directo, sin pedir motivo", async () => {
      const { api, user } = renderPantalla(<ResourcesPage />, {
        sesion: edita,
        rutas: rutas({ [`PUT ${BASE}/resources/e2`]: {} }, { equipos: EQUIPOS }),
      });
      await irAEquipos(user);
      await user.click(within((await screen.findByText("Motor")).closest("tr")!).getByRole("switch"));
      expect(await screen.findByText('"Motor" volvió a estar en servicio.')).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/resources/e2`)[0].cuerpo).toEqual({ active: true });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });
});
