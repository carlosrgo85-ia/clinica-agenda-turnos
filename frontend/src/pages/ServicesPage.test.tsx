// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { ServicesPage } from "./ServicesPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

const GOMEZ = { id: "pr1", name: "Dra. Gómez" };
const RUIZ = { id: "pr2", name: "Dr. Ruiz" };

function servicio(over: Record<string, unknown> = {}) {
  return {
    id: "s1",
    name: "Limpieza",
    durationMinutes: 30,
    requiredResourceType: null,
    active: true,
    priceNote: null,
    firstVisit: false,
    turnos: 0,
    profesionales: [{ ...GOMEZ, active: true }],
    ...over,
  };
}

function catalogo(servicios: unknown[], over: Record<string, unknown> = {}) {
  return {
    profesionalesDisponibles: [GOMEZ, RUIZ],
    servicios,
    textoDelPrompt: "Texto libre viejo",
    descripcion: "Limpieza (30 min)",
    usaCatalogo: true,
    ...over,
  };
}

const edita = usuario({ permissions: ["servicios.ver", "servicios.editar"] });
const soloVer = usuario({ permissions: ["servicios.ver"] });

function rutas(servicios: unknown[] = [servicio()], over: Record<string, unknown> = {}, tipos: string[] = ["laser"]) {
  return {
    [`GET ${BASE}/services`]: catalogo(servicios),
    [`GET ${BASE}/resource-types`]: { tipos },
    ...over,
  } as never;
}

describe("Servicios", () => {
  it("lista el catálogo con duración, equipo, quiénes lo realizan y cuántas citas tiene", async () => {
    renderPantalla(<ServicesPage />, {
      sesion: soloVer,
      rutas: rutas([
        servicio({ firstVisit: true, requiredResourceType: "laser", turnos: 4, profesionales: [{ ...GOMEZ, active: true }, { ...RUIZ, active: true }] }),
      ]),
    });
    const fila = (await screen.findByText("Limpieza")).closest("tr")!;
    expect(within(fila).getByText("Primera vez")).toBeInTheDocument();
    expect(within(fila).getByText("30 min")).toBeInTheDocument();
    expect(within(fila).getByText("laser")).toBeInTheDocument();
    expect(within(fila).getByText("Dra. Gómez")).toBeInTheDocument();
    expect(within(fila).getByText("Dr. Ruiz")).toBeInTheDocument();
    expect(within(fila).getByText("Activo")).toBeInTheDocument();
    expect(within(fila).getByText("4")).toBeInTheDocument();
  });

  it("un servicio activo que nadie realiza lo dice con todas las letras; uno inactivo, no", async () => {
    renderPantalla(<ServicesPage />, {
      sesion: soloVer,
      rutas: rutas([
        servicio({ id: "s1", name: "Limpieza", profesionales: [] }),
        servicio({ id: "s2", name: "Blanqueamiento", active: false, profesionales: [] }),
        // Un profesional dado de baja no cuenta como quien lo realiza.
        servicio({ id: "s3", name: "Ortodoncia", profesionales: [{ ...RUIZ, active: false }] }),
      ]),
    });
    await screen.findByText("Limpieza");
    expect(within(screen.getByText("Limpieza").closest("tr")!).getByText("Nadie: no se puede agendar")).toBeInTheDocument();
    expect(within(screen.getByText("Blanqueamiento").closest("tr")!).queryByText("Nadie: no se puede agendar")).not.toBeInTheDocument();
    expect(within(screen.getByText("Ortodoncia").closest("tr")!).getByText("Nadie: no se puede agendar")).toBeInTheDocument();
  });

  it("muestra qué está leyendo el asistente", async () => {
    renderPantalla(<ServicesPage />, { sesion: soloVer, rutas: rutas() });
    expect(await screen.findByText("Está usando el catálogo de arriba.")).toBeInTheDocument();
    expect(screen.getByText("Limpieza (30 min)")).toBeInTheDocument();
    expect(screen.getByText("Texto libre viejo")).toBeInTheDocument();
  });

  it("sin servicios: quien edita ve cómo se comporta el asistente; quien solo ve, a quién pedírselo", async () => {
    const a = renderPantalla(<ServicesPage />, { sesion: edita, rutas: rutas([]) });
    expect(await screen.findByText(/el asistente usa el texto libre de la clínica/)).toBeInTheDocument();
    a.unmount();
    renderPantalla(<ServicesPage />, { sesion: soloVer, rutas: rutas([]) });
    expect(await screen.findByText(/Pedile a un administrador/)).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<ServicesPage />, {
      sesion: soloVer,
      rutas: rutas([], { [`GET ${BASE}/services`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : catalogo([servicio()])) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Limpieza")).toBeInTheDocument();
  });

  it("quien solo puede ver no tiene formulario ni botones", async () => {
    renderPantalla(<ServicesPage />, { sesion: soloVer, rutas: rutas() });
    await screen.findByText("Limpieza");
    expect(screen.queryByRole("heading", { name: "Nuevo servicio" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Borrar" })).not.toBeInTheDocument();
  });

  describe("crear un servicio", () => {
    it("no deja agregar sin nombre", async () => {
      renderPantalla(<ServicesPage />, { sesion: edita, rutas: rutas() });
      await screen.findByText("Limpieza");
      expect(screen.getByRole("button", { name: "Agregar servicio" })).toBeDisabled();
    });

    it("manda nombre, duración (número), equipo, precio, primera vez y quiénes lo realizan", async () => {
      const { api, user } = renderPantalla(<ServicesPage />, {
        sesion: edita,
        rutas: rutas([servicio()], { [`POST ${BASE}/services`]: { id: "s9" } }),
      });
      await screen.findByText("Limpieza");
      await user.type(screen.getByLabelText("Nombre"), "Diagnóstico inicial");
      await user.clear(screen.getByLabelText("Duración (minutos)"));
      await user.type(screen.getByLabelText("Duración (minutos)"), "45");
      await user.type(screen.getByLabelText(/Precio que informa/), "  $500  ");
      await user.click(screen.getByLabelText("Equipo requerido"));
      await user.click(await screen.findByRole("option", { name: "laser" }));
      await user.click(screen.getByLabelText("Dr. Ruiz"));
      await user.click(screen.getByLabelText(/Es el diagnóstico de primera vez/));
      await user.click(screen.getByRole("button", { name: "Agregar servicio" }));

      expect(await screen.findByText('Servicio "Diagnóstico inicial" creado.')).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/services`)[0].cuerpo).toEqual({
        name: "Diagnóstico inicial",
        durationMinutes: 45,
        requiredResourceType: "laser",
        active: true,
        priceNote: "$500",
        firstVisit: true,
        professionalIds: ["pr2"],
      });
      // El formulario queda limpio.
      expect(screen.getByLabelText("Nombre")).toHaveValue("");
      expect(screen.getByLabelText("Duración (minutos)")).toHaveValue(30);
    });

    it("sin equipo ni precio manda null (no una cadena vacía)", async () => {
      const { api, user } = renderPantalla(<ServicesPage />, { sesion: edita, rutas: rutas([servicio()], { [`POST ${BASE}/services`]: { id: "s9" } }) });
      await screen.findByText("Limpieza");
      await user.type(screen.getByLabelText("Nombre"), "Consulta");
      await user.click(screen.getByRole("button", { name: "Agregar servicio" }));
      await screen.findByText('Servicio "Consulta" creado.');
      expect(api.de(`POST ${BASE}/services`)[0].cuerpo).toMatchObject({ requiredResourceType: null, priceNote: null, professionalIds: [] });
    });

    it("sin equipos cargados explica por qué no se puede pedir uno", async () => {
      renderPantalla(<ServicesPage />, { sesion: edita, rutas: rutas([servicio()], {}, []) });
      expect(await screen.findByText(/no tiene equipos cargados/)).toBeInTheDocument();
      expect(screen.queryByLabelText("Equipo requerido")).not.toBeInTheDocument();
    });

    it("muestra el rechazo del servidor y conserva lo escrito", async () => {
      const { user } = renderPantalla(<ServicesPage />, {
        sesion: edita,
        rutas: rutas([servicio()], { [`POST ${BASE}/services`]: { status: 409, body: { error: "Ya existe un servicio con ese nombre" } } }),
      });
      await screen.findByText("Limpieza");
      await user.type(screen.getByLabelText("Nombre"), "Limpieza");
      await user.click(screen.getByRole("button", { name: "Agregar servicio" }));
      expect((await screen.findAllByText("Ya existe un servicio con ese nombre")).length).toBeGreaterThan(0);
      expect(screen.getByLabelText("Nombre")).toHaveValue("Limpieza");
    });
  });

  describe("editar", () => {
    it("trae lo guardado al formulario, y guardar manda un PUT con los cambios", async () => {
      const { api, user } = renderPantalla(<ServicesPage />, {
        sesion: edita,
        rutas: rutas([servicio({ durationMinutes: 40, priceNote: "$300", profesionales: [{ ...GOMEZ, active: true }] })], {
          [`PUT ${BASE}/services/s1`]: {},
        }),
      });
      const fila = (await screen.findByText("Limpieza")).closest("tr")!;
      await user.click(within(fila).getByRole("button", { name: "Editar" }));

      expect(screen.getByRole("heading", { name: "Editar servicio" })).toBeInTheDocument();
      expect(screen.getByLabelText("Nombre")).toHaveValue("Limpieza");
      expect(screen.getByLabelText("Duración (minutos)")).toHaveValue(40);
      expect(screen.getByLabelText(/Precio que informa/)).toHaveValue("$300");
      expect(screen.getByLabelText("Dra. Gómez")).toBeChecked();
      expect(screen.getByLabelText("Dr. Ruiz")).not.toBeChecked();

      await user.click(screen.getByLabelText("Activo (se ofrece a los pacientes)"));
      await user.click(screen.getByRole("button", { name: "Guardar cambios" }));
      expect(await screen.findByText('Servicio "Limpieza" actualizado.')).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/services/s1`)[0].cuerpo).toMatchObject({ active: false, durationMinutes: 40, professionalIds: ["pr1"] });
      expect(screen.getByRole("heading", { name: "Nuevo servicio" })).toBeInTheDocument();
    });

    it("«Cancelar edición» vuelve al formulario en blanco sin mandar nada", async () => {
      const { api, user } = renderPantalla(<ServicesPage />, { sesion: edita, rutas: rutas() });
      await user.click(within((await screen.findByText("Limpieza")).closest("tr")!).getByRole("button", { name: "Editar" }));
      await user.click(screen.getByRole("button", { name: "Cancelar edición" }));
      expect(screen.getByRole("heading", { name: "Nuevo servicio" })).toBeInTheDocument();
      expect(screen.getByLabelText("Nombre")).toHaveValue("");
      expect(api.llamadas.filter((l) => l.metodo === "PUT")).toEqual([]);
    });
  });

  describe("borrar", () => {
    it("pide confirmación y recién entonces borra", async () => {
      const { api, user } = renderPantalla(<ServicesPage />, {
        sesion: edita,
        rutas: rutas([servicio()], { [`DELETE ${BASE}/services/s1`]: { status: 204 } }),
      });
      await user.click(within((await screen.findByText("Limpieza")).closest("tr")!).getByRole("button", { name: "Borrar" }));
      expect(await screen.findByText(/El asistente deja de ofrecerlo/)).toBeInTheDocument();
      expect(api.de(`DELETE ${BASE}/services/s1`)).toHaveLength(0);
      await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Borrar" }));
      expect(await screen.findByText('Servicio "Limpieza" borrado.')).toBeInTheDocument();
    });

    it("con citas avisa que no se puede borrar y sugiere desactivarlo", async () => {
      const { user } = renderPantalla(<ServicesPage />, { sesion: edita, rutas: rutas([servicio({ turnos: 3 })]) });
      await user.click(within((await screen.findByText("Limpieza")).closest("tr")!).getByRole("button", { name: "Borrar" }));
      expect(await screen.findByText(/ya tiene 3 cita\(s\), así que no se puede borrar/)).toBeInTheDocument();
    });

    it("si el servidor lo rechaza muestra su motivo", async () => {
      const { user } = renderPantalla(<ServicesPage />, {
        sesion: edita,
        rutas: rutas([servicio({ turnos: 3 })], { [`DELETE ${BASE}/services/s1`]: { status: 409, body: { error: "Tiene citas: desactívalo en su lugar" } } }),
      });
      await user.click(within((await screen.findByText("Limpieza")).closest("tr")!).getByRole("button", { name: "Borrar" }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Borrar" }));
      expect(await screen.findByText("Tiene citas: desactívalo en su lugar")).toBeInTheDocument();
    });
  });
});
