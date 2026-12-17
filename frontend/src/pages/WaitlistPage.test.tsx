// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { WaitlistPage } from "./WaitlistPage";
import { renderPantalla, usuario } from "../test/render";
import type { Pedido } from "../test/fake-api";
import type { EsperaFila } from "../lib/waitlist";

const BASE = "/dashboard/clinics/c1";

const OPCIONES = {
  servicios: [{ id: "s1", name: "Limpieza" }, { id: "s2", name: "Ortodoncia" }],
  profesionales: [{ id: "pr1", name: "Dra. Gómez" }, { id: "pr2", name: "Dr. Ruiz" }],
};

function espera(over: Partial<EsperaFila> = {}): EsperaFila {
  return {
    id: "w1",
    patientId: "p1",
    patientName: "Ana Torres",
    patientPhone: "5215500000001",
    serviceName: "Limpieza",
    professionalId: null,
    professionalName: null,
    validFrom: "2030-06-17",
    validUntil: "2030-08-16",
    weekdays: [],
    timeFrom: null,
    timeTo: null,
    note: null,
    forAppointmentAt: null,
    closeReason: null,
    status: "activa",
    source: "panel",
    createdAt: "2030-06-17T10:00:00.000Z",
    pendingOffers: 0,
    totalOffers: 0,
    ...over,
  };
}

const gestiona = usuario({ permissions: ["espera.ver", "espera.gestionar"] });
const soloVer = usuario({ permissions: ["espera.ver"] });

function rutas(esperas: EsperaFila[] = [espera()], over: Record<string, unknown> = {}, avisosAutomaticos = true) {
  return {
    [`GET ${BASE}/waitlist`]: { esperas, avisosAutomaticos },
    [`GET ${BASE}/agenda-options`]: OPCIONES,
    ...over,
  } as never;
}

describe("Lista de espera", () => {
  it("lista a quienes esperan con lo que les sirve y de dónde vino la anotación", async () => {
    renderPantalla(<WaitlistPage />, {
      sesion: soloVer,
      rutas: rutas([
        espera({
          professionalId: "pr1",
          professionalName: "Dra. Gómez",
          weekdays: [1, 3],
          timeFrom: "15:00",
          timeTo: "19:00",
          forAppointmentAt: "2030-07-10T14:00:00.000Z",
          note: "Prefiere por la tarde",
          source: "asistente",
          totalOffers: 3,
          pendingOffers: 1,
        }),
      ]),
    });
    const fila = (await screen.findByRole("link", { name: "Ana Torres" })).closest("tr")!;
    expect(screen.getByRole("link", { name: "Ana Torres" })).toHaveAttribute("href", "/patients/p1");
    expect(within(fila).getByText("Con Dra. Gómez")).toBeInTheDocument();
    expect(within(fila).getByText(/17\/06\/2030 al 16\/08\/2030/)).toBeInTheDocument();
    expect(within(fila).getByText("Lun, Mié · 15:00 a 19:00")).toBeInTheDocument();
    expect(within(fila).getByText(/Quiere adelantar su cita del/)).toBeInTheDocument();
    expect(within(fila).getByText("Prefiere por la tarde")).toBeInTheDocument();
    expect(within(fila).getByText("Esperando")).toBeInTheDocument();
    expect(within(fila).getByText("Por WhatsApp")).toBeInTheDocument();
    expect(within(fila).getByText("3 (1 sin responder)")).toBeInTheDocument();
  });

  it("sin profesional, días ni hora dice «cualquiera»", async () => {
    renderPantalla(<WaitlistPage />, { sesion: soloVer, rutas: rutas() });
    const fila = (await screen.findByRole("link", { name: "Ana Torres" })).closest("tr")!;
    expect(within(fila).getByText("Cualquier profesional")).toBeInTheDocument();
    expect(within(fila).getByText("Cualquier día · Cualquier hora")).toBeInTheDocument();
    expect(within(fila).getByText("Cargada en el panel")).toBeInTheDocument();
  });

  it("avisa cuando los avisos automáticos están apagados", async () => {
    renderPantalla(<WaitlistPage />, { sesion: soloVer, rutas: rutas([espera()], {}, false) });
    expect(await screen.findByText(/avisos automáticos están apagados/)).toBeInTheDocument();
  });

  it("sin nadie lo dice", async () => {
    renderPantalla(<WaitlistPage />, { sesion: soloVer, rutas: rutas([]) });
    expect(await screen.findByText("No hay nadie en la lista de espera")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<WaitlistPage />, {
      sesion: soloVer,
      rutas: rutas([], { [`GET ${BASE}/waitlist`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : { esperas: [espera()], avisosAutomaticos: true }) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByRole("link", { name: "Ana Torres" })).toBeInTheDocument();
  });

  describe("filtros", () => {
    it("por defecto pide solo las activas; con la casilla, también las que terminaron (con su motivo)", async () => {
      const { api, user } = renderPantalla(<WaitlistPage />, {
        sesion: soloVer,
        rutas: rutas([], {
          [`GET ${BASE}/waitlist`]: (p: Pedido) => ({
            esperas: p.query.get("status") === "todas" ? [espera(), espera({ id: "w2", patientName: "Beto Ruiz", status: "vencida", closeReason: "vigencia" })] : [espera()],
            avisosAutomaticos: true,
          }),
        }),
      });
      await screen.findByRole("link", { name: "Ana Torres" });
      expect(api.de(`GET ${BASE}/waitlist`)[0].query.get("status")).toBe("activa");
      expect(screen.queryByText("Beto Ruiz")).not.toBeInTheDocument();

      await user.click(screen.getByLabelText("Incluir las que ya terminaron"));
      const fila = (await screen.findByRole("link", { name: "Beto Ruiz" })).closest("tr")!;
      expect(within(fila).getByText("Vencida")).toBeInTheDocument();
      expect(within(fila).getByText("Pasó la fecha hasta la que le servía")).toBeInTheDocument();
      // Una terminada no se edita ni se quita.
      expect(within(fila).queryByRole("button")).not.toBeInTheDocument();
    });

    it("buscar, servicio y profesional viajan como filtros (con pausa al escribir)", async () => {
      const { api, user } = renderPantalla(<WaitlistPage />, { sesion: soloVer, rutas: rutas() });
      await screen.findByRole("link", { name: "Ana Torres" });
      await user.type(screen.getByLabelText("Buscar"), "Ana");
      await user.selectOptions(screen.getByLabelText("Servicio"), "Ortodoncia");
      await user.selectOptions(screen.getByLabelText("Profesional"), "pr2");
      await waitFor(() => {
        const q = api.de(`GET ${BASE}/waitlist`).at(-1)!.query;
        expect(Object.fromEntries(q)).toEqual({ status: "activa", q: "Ana", service: "Ortodoncia", professionalId: "pr2" });
      });
    });
  });

  describe("permisos", () => {
    it("quien solo puede ver no anota, edita ni quita", async () => {
      renderPantalla(<WaitlistPage />, { sesion: soloVer, rutas: rutas() });
      await screen.findByRole("link", { name: "Ana Torres" });
      expect(screen.queryByRole("button", { name: "Anotar a alguien" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Quitar" })).not.toBeInTheDocument();
    });
  });

  describe("quitar", () => {
    it("quita a la persona y vuelve a cargar", async () => {
      let quitada = false;
      const { api, user } = renderPantalla(<WaitlistPage />, {
        sesion: gestiona,
        rutas: rutas([], {
          [`GET ${BASE}/waitlist`]: () => ({ esperas: quitada ? [] : [espera()], avisosAutomaticos: true }),
          [`DELETE ${BASE}/waitlist/w1`]: () => {
            quitada = true;
            return { status: 204 };
          },
        }),
      });
      await user.click(await screen.findByRole("button", { name: "Quitar" }));
      expect(await screen.findByText("Quitada de la lista de espera.")).toBeInTheDocument();
      expect(api.de(`DELETE ${BASE}/waitlist/w1`)).toHaveLength(1);
      expect(await screen.findByText("No hay nadie en la lista de espera")).toBeInTheDocument();
    });

    it("si falla muestra el motivo", async () => {
      const { user } = renderPantalla(<WaitlistPage />, {
        sesion: gestiona,
        rutas: rutas([espera()], { [`DELETE ${BASE}/waitlist/w1`]: { status: 404, body: { error: "Ya no está en la lista" } } }),
      });
      await user.click(await screen.findByRole("button", { name: "Quitar" }));
      expect(await screen.findByText("Ya no está en la lista")).toBeInTheDocument();
    });
  });

  describe("anotar a alguien", () => {
    async function abrirFormulario(user: ReturnType<typeof renderPantalla>["user"]) {
      await user.click(await screen.findByRole("button", { name: "Anotar a alguien" }));
      return screen.findByRole("heading", { name: "Anotar a alguien en la lista de espera" });
    }

    it("busca al paciente, pide el servicio y manda la anotación", async () => {
      const { api, user } = renderPantalla(<WaitlistPage />, {
        sesion: gestiona,
        rutas: rutas([espera()], {
          [`GET ${BASE}/patients/search`]: { pacientes: [{ id: "p7", name: "Nora Gil", phone: "5215511112222" }] },
          [`POST ${BASE}/waitlist`]: { id: "w9" },
        }),
      });
      await abrirFormulario(user);
      const anotar = screen.getByRole("button", { name: "Anotar" });
      expect(anotar).toBeDisabled();

      await user.type(screen.getByLabelText("Paciente"), "Nora");
      await user.click(await screen.findByRole("button", { name: /Nora Gil/ }));
      expect(anotar).toBeDisabled(); // falta el servicio
      await user.selectOptions(screen.getByLabelText("Servicio", { selector: "#espera-svc" }), "Ortodoncia");
      await user.click(screen.getByLabelText("Lun"));
      await user.click(screen.getByLabelText("Mié"));
      await user.type(screen.getByLabelText("Nota (opcional)"), " Prefiere tarde ");
      expect(anotar).toBeEnabled();
      await user.click(anotar);

      expect(await screen.findByText("Anotado en la lista de espera.")).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/waitlist`)[0].cuerpo).toEqual({
        patientId: "p7",
        serviceName: "Ortodoncia",
        professionalId: null,
        validUntil: null,
        weekdays: [1, 3],
        timeFrom: null,
        timeTo: null,
        note: "Prefiere tarde",
      });
      // El formulario se cierra y se vuelve a ofrecer el botón.
      expect(await screen.findByRole("button", { name: "Anotar a alguien" })).toBeInTheDocument();
    });

    it("la franja horaria son los dos campos o ninguno", async () => {
      const { user } = renderPantalla(<WaitlistPage />, {
        sesion: gestiona,
        rutas: rutas([espera()], { [`GET ${BASE}/patients/search`]: { pacientes: [{ id: "p7", name: "Nora Gil", phone: "5215511112222" }] } }),
      });
      await abrirFormulario(user);
      await user.type(screen.getByLabelText("Paciente"), "Nora");
      await user.click(await screen.findByRole("button", { name: /Nora Gil/ }));
      await user.selectOptions(screen.getByLabelText("Servicio", { selector: "#espera-svc" }), "Limpieza");
      await user.type(screen.getByLabelText("Desde las"), "15:00");
      expect(screen.getByText(/Completa la hora de inicio y la de fin/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Anotar" })).toBeDisabled();
      await user.type(screen.getByLabelText("Hasta las"), "19:00");
      expect(screen.getByRole("button", { name: "Anotar" })).toBeEnabled();
    });

    it("muestra el rechazo del servidor sin cerrar el formulario", async () => {
      const { user } = renderPantalla(<WaitlistPage />, {
        sesion: gestiona,
        rutas: rutas([espera()], {
          [`GET ${BASE}/patients/search`]: { pacientes: [{ id: "p7", name: "Nora Gil", phone: "5215511112222" }] },
          [`POST ${BASE}/waitlist`]: { status: 409, body: { error: "Ya tiene 5 esperas activas" } },
        }),
      });
      await abrirFormulario(user);
      await user.type(screen.getByLabelText("Paciente"), "Nora");
      await user.click(await screen.findByRole("button", { name: /Nora Gil/ }));
      await user.selectOptions(screen.getByLabelText("Servicio", { selector: "#espera-svc" }), "Limpieza");
      await user.click(screen.getByRole("button", { name: "Anotar" }));
      expect(await screen.findByText("Ya tiene 5 esperas activas")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Anotar a alguien en la lista de espera" })).toBeInTheDocument();
    });

    it("cancelar cierra el formulario sin mandar nada", async () => {
      const { api, user } = renderPantalla(<WaitlistPage />, { sesion: gestiona, rutas: rutas() });
      await abrirFormulario(user);
      await user.click(screen.getByRole("button", { name: "Cancelar" }));
      expect(await screen.findByRole("button", { name: "Anotar a alguien" })).toBeInTheDocument();
      expect(api.llamadas.filter((l) => l.metodo === "POST")).toEqual([]);
    });
  });

  describe("editar una espera", () => {
    it("trae lo guardado, no deja cambiar a la persona y manda los cambios con la vigencia original", async () => {
      const { api, user } = renderPantalla(<WaitlistPage />, {
        sesion: gestiona,
        rutas: rutas([espera({ weekdays: [2], timeFrom: "09:00", timeTo: "12:00", note: "Mañanas" })], { [`PUT ${BASE}/waitlist/w1`]: {} }),
      });
      await user.click(await screen.findByRole("button", { name: "Editar" }));
      const formulario = (await screen.findByRole("heading", { name: "Editar la espera" })).closest("form")!;
      // La persona figura (también está en la tabla) y no se puede cambiar.
      expect(within(formulario).getByText("Ana Torres")).toBeInTheDocument();
      expect(within(formulario).queryByRole("button", { name: "Cambiar" })).not.toBeInTheDocument();
      expect(screen.getByLabelText("Mar")).toBeChecked();
      expect(screen.getByLabelText("Nota (opcional)")).toHaveValue("Mañanas");

      await user.selectOptions(screen.getByLabelText("Profesional", { selector: "#espera-pro" }), "pr2");
      await user.click(screen.getByRole("button", { name: "Guardar cambios" }));

      expect(await screen.findByText("Espera actualizada.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/waitlist/w1`)[0].cuerpo).toEqual({
        serviceName: "Limpieza",
        professionalId: "pr2",
        validFrom: "2030-06-17",
        validUntil: "2030-08-16",
        weekdays: [2],
        timeFrom: "09:00",
        timeTo: "12:00",
        note: "Mañanas",
      });
    });

    it("una franja «hasta las 24:00» se conserva si no se toca", async () => {
      const { api, user } = renderPantalla(<WaitlistPage />, {
        sesion: gestiona,
        rutas: rutas([espera({ timeFrom: "18:00", timeTo: "24:00" })], { [`PUT ${BASE}/waitlist/w1`]: {} }),
      });
      await user.click(await screen.findByRole("button", { name: "Editar" }));
      await screen.findByRole("heading", { name: "Editar la espera" });
      await user.click(screen.getByRole("button", { name: "Guardar cambios" }));
      await screen.findByText("Espera actualizada.");
      expect(api.de(`PUT ${BASE}/waitlist/w1`)[0].cuerpo).toMatchObject({ timeFrom: "18:00", timeTo: "24:00" });
    });
  });
});
