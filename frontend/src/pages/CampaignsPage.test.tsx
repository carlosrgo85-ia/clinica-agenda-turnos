// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { CampaignsPage } from "./CampaignsPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

const STATS = { contacts: 10, newContacts: 6, converted: 4, open: 3, closedNoReply: 2, followUpsSent: 5, appointments: 4, viaAd: 2, viaText: 7, viaAssistant: 1 };

function campana(over: Record<string, unknown> = {}) {
  return {
    id: "k1",
    name: "Limpieza de verano",
    channel: "Instagram",
    description: "20 % de descuento",
    active: true,
    startsOn: null,
    endsOn: null,
    serviceId: "s1",
    service: { id: "s1", name: "Limpieza", active: true },
    extraProfessionals: [],
    triggers: [{ kind: "texto", value: "promo de verano" }],
    followUpMaxAttempts: 2,
    followUpAfterHours: 24,
    followUpIntervalHours: 48,
    estado: "vigente",
    estadisticas: STATS,
    ...over,
  };
}

const OPCIONES = {
  servicios: [
    { id: "s1", name: "Limpieza", profesionalIds: ["pr1"] },
    { id: "s2", name: "Implantes", profesionalIds: [] },
  ],
  profesionales: [{ id: "pr1", name: "Dra. Gómez" }, { id: "pr2", name: "Dr. Ruiz" }],
};

function datos(campanas: unknown[] = [campana()], over: Record<string, unknown> = {}) {
  return { seguimientoHabilitado: true, seguimientoEnPlan: true, campanas, opciones: OPCIONES, ...over };
}

const CONTACTO = {
  id: "l1",
  campaignId: "k1",
  campaignName: "Limpieza de verano",
  patientName: "Ana Torres",
  patientPhone: "5215500000001",
  status: "abierto",
  closedReason: null,
  triggerKind: "texto",
  isNewContact: true,
  firstMessageAt: "2030-06-17T10:00:00.000Z",
  lastInboundAt: "2030-06-17T10:05:00.000Z",
  convertedAt: null,
  followUpCount: 0,
  lastFollowUpAt: null,
};

const edita = usuario({ permissions: ["campanas.ver", "campanas.editar"] });
const soloVer = usuario({ permissions: ["campanas.ver"] });

function rutas(campanas: unknown[] = [campana()], over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return {
    [`GET ${BASE}/campaigns`]: datos(campanas, over),
    [`GET ${BASE}/campaigns/leads`]: [CONTACTO],
    ...extra,
  } as never;
}

describe("Campañas", () => {
  it("lista cada campaña con su servicio, cuántos llegaron, agendaron y siguen en seguimiento", async () => {
    renderPantalla(<CampaignsPage />, { sesion: soloVer, rutas: rutas() });
    const fila = (await screen.findByText("Limpieza de verano")).closest("tr")!;
    expect(within(fila).getByText(/Instagram · 1 formato/)).toBeInTheDocument();
    expect(within(fila).getByText("Vigente")).toBeInTheDocument();
    expect(within(fila).getByText("Limpieza")).toBeInTheDocument();
    expect(within(fila).getByText("10")).toBeInTheDocument();
    expect(within(fila).getByText("6 nuevos")).toBeInTheDocument();
    expect(within(fila).getByText("40 %")).toBeInTheDocument(); // 4 de 10 agendaron
    expect(within(fila).getByText("3")).toBeInTheDocument();
  });

  it("marca lo que impide que funcione: sin formatos nadie la reconoce, sin servicio no se puede atender", async () => {
    renderPantalla(<CampaignsPage />, {
      sesion: soloVer,
      rutas: rutas([
        campana({ id: "k2", name: "Sin formatos", triggers: [] }),
        campana({ id: "k3", name: "Sin servicio", serviceId: null, service: null }),
        campana({ id: "k4", name: "Apagada", active: false, estado: "inactiva", service: null, triggers: [] }),
      ]),
    });
    await screen.findByText("Sin formatos");
    expect(within(screen.getByText("Sin formatos").closest("tr")!).getByText("Sin formatos: nadie la va a reconocer")).toBeInTheDocument();
    expect(within(screen.getByText("Sin servicio").closest("tr")!).getByText("Falta el servicio")).toBeInTheDocument();
    // Una desactivada no avisa de lo que le falta: no está en juego.
    const apagada = screen.getByText("Apagada").closest("tr")!;
    expect(within(apagada).getByText("Desactivada")).toBeInTheDocument();
    expect(within(apagada).queryByText("Falta el servicio")).not.toBeInTheDocument();
    expect(within(apagada).queryByText(/Sin formatos/)).not.toBeInTheDocument();
  });

  it("sin campañas invita a crear la primera", async () => {
    renderPantalla(<CampaignsPage />, { sesion: soloVer, rutas: rutas([]) });
    expect(await screen.findByText("Todavía no hay campañas")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<CampaignsPage />, {
      sesion: soloVer,
      rutas: rutas([], {}, { [`GET ${BASE}/campaigns`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : datos()) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Limpieza de verano")).toBeInTheDocument();
  });

  describe("el seguimiento automático", () => {
    it("fuera del plan lo dice (los contactos se cuentan pero no se les escribe)", async () => {
      renderPantalla(<CampaignsPage />, { sesion: soloVer, rutas: rutas([campana()], { seguimientoHabilitado: false, seguimientoEnPlan: false }) });
      expect(await screen.findByText(/no está incluido en el plan/)).toBeInTheDocument();
    });

    it("en el plan pero apagado, explica que lo habilita la plataforma", async () => {
      renderPantalla(<CampaignsPage />, { sesion: soloVer, rutas: rutas([campana()], { seguimientoHabilitado: false, seguimientoEnPlan: true }) });
      expect(await screen.findByText(/lo habilita el administrador de la plataforma/i)).toBeInTheDocument();
    });

    it("habilitado no muestra ningún aviso", async () => {
      renderPantalla(<CampaignsPage />, { sesion: soloVer, rutas: rutas() });
      await screen.findByText("Limpieza de verano");
      expect(screen.queryByRole("note")).not.toBeInTheDocument();
    });
  });

  describe("permisos", () => {
    it("quien solo puede ver no crea, edita ni activa", async () => {
      renderPantalla(<CampaignsPage />, { sesion: soloVer, rutas: rutas() });
      await screen.findByText("Limpieza de verano");
      expect(screen.queryByRole("button", { name: /Nueva campaña/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Desactivar" })).not.toBeInTheDocument();
    });
  });

  describe("activar y desactivar", () => {
    it("manda el estado contrario", async () => {
      const { api, user } = renderPantalla(<CampaignsPage />, { sesion: edita, rutas: rutas([campana()], {}, { [`PUT ${BASE}/campaigns/k1`]: {} }) });
      await user.click(await screen.findByRole("button", { name: "Desactivar" }));
      expect(await screen.findByText("Campaña desactivada.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/campaigns/k1`)[0].cuerpo).toEqual({ active: false });
    });

    it("si el servidor no deja activarla (le falta el servicio) muestra el motivo", async () => {
      const { user } = renderPantalla(<CampaignsPage />, {
        sesion: edita,
        rutas: rutas([campana({ active: false, estado: "inactiva" })], {}, { [`PUT ${BASE}/campaigns/k1`]: { status: 400, body: { error: "Elige el servicio antes de activarla" } } }),
      });
      await user.click(await screen.findByRole("button", { name: "Activar" }));
      expect(await screen.findByText("Elige el servicio antes de activarla")).toBeInTheDocument();
    });
  });

  describe("probar un mensaje", () => {
    it("dice qué campaña y qué formato lo reconocería", async () => {
      const { api, user } = renderPantalla(<CampaignsPage />, {
        sesion: soloVer,
        rutas: rutas([campana()], {}, { [`GET ${BASE}/campaigns/match`]: { reconocida: { id: "k1", name: "Limpieza de verano" }, formato: { kind: "texto", value: "promo de verano" } } }),
      });
      await user.type(await screen.findByLabelText(/¿Se reconocería este mensaje/), "Hola, vi la PROMO de verano");
      await user.click(screen.getByRole("button", { name: "Probar" }));
      expect(await screen.findByText("Se reconoce")).toBeInTheDocument();
      expect(screen.getByText(/«promo de verano»/)).toBeInTheDocument();
      expect(api.de(`GET ${BASE}/campaigns/match`)[0].query.get("texto")).toBe("Hola, vi la PROMO de verano");
    });

    it("avisa cuando ninguna campaña lo reconocería", async () => {
      const { user } = renderPantalla(<CampaignsPage />, {
        sesion: soloVer,
        rutas: rutas([campana()], {}, { [`GET ${BASE}/campaigns/match`]: { reconocida: null, formato: null } }),
      });
      await user.type(await screen.findByLabelText(/¿Se reconocería este mensaje/), "Hola");
      await user.click(screen.getByRole("button", { name: "Probar" }));
      expect(await screen.findByText("No se reconoce")).toBeInTheDocument();
    });

    it("«Probar» espera a que haya texto y se limpia el resultado al cambiarlo", async () => {
      const { user } = renderPantalla(<CampaignsPage />, {
        sesion: soloVer,
        rutas: rutas([campana()], {}, { [`GET ${BASE}/campaigns/match`]: { reconocida: null, formato: null } }),
      });
      const probar = await screen.findByRole("button", { name: "Probar" });
      expect(probar).toBeDisabled();
      await user.type(screen.getByLabelText(/¿Se reconocería este mensaje/), "Hola");
      await user.click(probar);
      await screen.findByText("No se reconoce");
      await user.type(screen.getByLabelText(/¿Se reconocería este mensaje/), "!");
      expect(screen.queryByText("No se reconoce")).not.toBeInTheDocument();
    });
  });

  describe("contactos y seguimiento", () => {
    async function irAContactos(user: ReturnType<typeof renderPantalla>["user"]) {
      await user.click(await screen.findByRole("tab", { name: "Contactos y seguimiento" }));
    }

    it("lista a quienes escribieron, por dónde llegaron y su estado", async () => {
      const { user } = renderPantalla(<CampaignsPage />, { sesion: soloVer, rutas: rutas() });
      await irAContactos(user);
      const fila = (await screen.findByText("Ana Torres")).closest("tr")!;
      expect(within(fila).getByText(/5215500000001 · contacto nuevo/)).toBeInTheDocument();
      expect(within(fila).getByText("Frase en el mensaje")).toBeInTheDocument();
    });

    it("distingue cómo se reconoció: anuncio de Meta o el asistente", async () => {
      const { user } = renderPantalla(<CampaignsPage />, {
        sesion: soloVer,
        rutas: rutas([campana()], {}, {
          [`GET ${BASE}/campaigns/leads`]: [
            { ...CONTACTO, id: "l2", patientName: null, triggerKind: "anuncio", isNewContact: false },
            { ...CONTACTO, id: "l3", patientName: "Beto Ruiz", triggerKind: "asistente" },
          ],
        }),
      });
      await irAContactos(user);
      expect(await screen.findByText("Sin nombre todavía")).toBeInTheDocument();
      expect(screen.getByText("Anuncio de Meta")).toBeInTheDocument();
      expect(screen.getByText("Lo reconoció el asistente")).toBeInTheDocument();
    });

    it("filtrar por campaña y por estado viaja en la consulta", async () => {
      const { api, user } = renderPantalla(<CampaignsPage />, { sesion: soloVer, rutas: rutas() });
      await irAContactos(user);
      await screen.findByText("Ana Torres");
      await user.selectOptions(screen.getByLabelText("Campaña"), "k1");
      await user.selectOptions(screen.getByLabelText("Estado"), "convertido");
      await waitFor(() => {
        const q = api.de(`GET ${BASE}/campaigns/leads`).at(-1)!.query;
        expect(Object.fromEntries(q)).toEqual({ campaignId: "k1", estado: "convertido" });
      });
    });

    it("sin contactos lo dice", async () => {
      const { user } = renderPantalla(<CampaignsPage />, { sesion: soloVer, rutas: rutas([campana()], {}, { [`GET ${BASE}/campaigns/leads`]: [] }) });
      await irAContactos(user);
      expect(await screen.findByText("Sin contactos")).toBeInTheDocument();
    });

    it("cerrar el seguimiento solo se ofrece sobre los abiertos y a quien edita", async () => {
      const { api, user } = renderPantalla(<CampaignsPage />, {
        sesion: edita,
        rutas: rutas([campana()], {}, {
          [`GET ${BASE}/campaigns/leads`]: [CONTACTO, { ...CONTACTO, id: "l2", patientName: "Beto Ruiz", status: "convertido" }],
          [`POST ${BASE}/campaigns/leads/l1/close`]: {},
        }),
      });
      await irAContactos(user);
      const abierto = (await screen.findByText("Ana Torres")).closest("tr")!;
      expect(within(screen.getByText("Beto Ruiz").closest("tr")!).queryByRole("button", { name: "Cerrar seguimiento" })).not.toBeInTheDocument();
      await user.click(within(abierto).getByRole("button", { name: "Cerrar seguimiento" }));
      expect(await screen.findByText("Seguimiento cerrado.")).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/campaigns/leads/l1/close`)).toHaveLength(1);
    });

    it("quien solo puede ver no cierra seguimientos", async () => {
      const { user } = renderPantalla(<CampaignsPage />, { sesion: soloVer, rutas: rutas() });
      await irAContactos(user);
      await screen.findByText("Ana Torres");
      expect(screen.queryByRole("button", { name: "Cerrar seguimiento" })).not.toBeInTheDocument();
    });
  });

  describe("crear una campaña", () => {
    async function abrirFormulario(user: ReturnType<typeof renderPantalla>["user"]) {
      await user.click(await screen.findByRole("button", { name: /Nueva campaña/ }));
      return screen.findByRole("dialog");
    }

    it("no deja guardar sin formato ni servicio", async () => {
      const { api, user } = renderPantalla(<CampaignsPage />, { sesion: edita, rutas: rutas() });
      const dialogo = await abrirFormulario(user);
      await user.type(within(dialogo).getByLabelText("Nombre"), "Implantes");
      expect(within(dialogo).getByRole("button", { name: "Guardar" })).toBeDisabled();
      await user.type(within(dialogo).getByLabelText("Valor del formato"), "promo implantes");
      expect(within(dialogo).getByRole("button", { name: "Guardar" })).toBeDisabled(); // falta el servicio
      await user.selectOptions(within(dialogo).getByLabelText(/Servicio de la promoción/), "s1");
      expect(within(dialogo).getByRole("button", { name: "Guardar" })).toBeEnabled();
      expect(api.llamadas.filter((l) => l.metodo === "POST")).toEqual([]);
    });

    it("avisa que una frase larga casi nunca coincide", async () => {
      const { user } = renderPantalla(<CampaignsPage />, { sesion: edita, rutas: rutas() });
      const dialogo = await abrirFormulario(user);
      await user.type(within(dialogo).getByLabelText("Valor del formato"), "hola escribo por la promoción en implantes dentales");
      expect(within(dialogo).getByText(/Una de las frases es larga/)).toBeInTheDocument();
    });

    it("un servicio sin nadie que lo atienda exige sumar un profesional; con uno sumado se puede guardar", async () => {
      const { user } = renderPantalla(<CampaignsPage />, { sesion: edita, rutas: rutas() });
      const dialogo = await abrirFormulario(user);
      await user.type(within(dialogo).getByLabelText("Nombre"), "Implantes");
      await user.type(within(dialogo).getByLabelText("Valor del formato"), "promo implantes");
      await user.selectOptions(within(dialogo).getByLabelText(/Servicio de la promoción/), "s2");
      expect(within(dialogo).getByRole("alert")).toHaveTextContent(/no tiene ningún profesional asignado/);
      expect(within(dialogo).getByRole("button", { name: "Guardar" })).toBeDisabled();
      await user.click(within(dialogo).getByLabelText("Dr. Ruiz"));
      expect(within(dialogo).queryByRole("alert")).not.toBeInTheDocument();
      expect(within(dialogo).getByRole("button", { name: "Guardar" })).toBeEnabled();
    });

    it("manda los formatos cargados, el servicio, los profesionales sumados y el tope de seguimiento", async () => {
      const { api, user } = renderPantalla(<CampaignsPage />, { sesion: edita, rutas: rutas([campana()], {}, { [`POST ${BASE}/campaigns`]: { id: "k9" } }) });
      const dialogo = await abrirFormulario(user);
      await user.type(within(dialogo).getByLabelText("Nombre"), "Implantes");
      await user.type(within(dialogo).getByLabelText("Canal (opcional)"), "Radio");
      await user.type(within(dialogo).getByLabelText("Valor del formato"), "promo implantes");
      await user.click(within(dialogo).getByRole("button", { name: /Agregar formato/ }));
      const valores = within(dialogo).getAllByLabelText("Valor del formato");
      await user.selectOptions(within(dialogo).getAllByLabelText("Tipo de formato")[1], "anuncio");
      await user.type(valores[1], "120210000000000");
      await user.click(within(dialogo).getByRole("button", { name: /Agregar formato/ })); // uno vacío: no viaja
      await user.selectOptions(within(dialogo).getByLabelText(/Servicio de la promoción/), "s1");
      await user.click(within(dialogo).getByLabelText("Dr. Ruiz"));
      await user.clear(within(dialogo).getByLabelText("Intentos (0 a 5)"));
      await user.type(within(dialogo).getByLabelText("Intentos (0 a 5)"), "3");
      await user.click(within(dialogo).getByRole("button", { name: "Guardar" }));

      expect(await screen.findByText("Campaña creada.")).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/campaigns`)[0].cuerpo).toEqual({
        name: "Implantes",
        channel: "Radio",
        description: "",
        startsOn: null,
        endsOn: null,
        serviceId: "s1",
        extraProfessionalIds: ["pr2"],
        triggers: [
          { kind: "texto", value: "promo implantes" },
          { kind: "anuncio", value: "120210000000000" },
        ],
        followUpMaxAttempts: 3,
        followUpAfterHours: 24,
        followUpIntervalHours: 48,
      });
    });

    it("muestra el rechazo del servidor (formato repetido en otra campaña)", async () => {
      const { user } = renderPantalla(<CampaignsPage />, {
        sesion: edita,
        rutas: rutas([campana()], {}, { [`POST ${BASE}/campaigns`]: { status: 409, body: { error: "Ese formato ya es de otra campaña" } } }),
      });
      const dialogo = await abrirFormulario(user);
      await user.type(within(dialogo).getByLabelText("Nombre"), "Otra");
      await user.type(within(dialogo).getByLabelText("Valor del formato"), "promo de verano");
      await user.selectOptions(within(dialogo).getByLabelText(/Servicio de la promoción/), "s1");
      await user.click(within(dialogo).getByRole("button", { name: "Guardar" }));
      expect(await within(dialogo).findByText("Ese formato ya es de otra campaña")).toBeInTheDocument();
    });

    it("sin servicios en la clínica explica que hay que crearlos primero", async () => {
      const { user } = renderPantalla(<CampaignsPage />, {
        sesion: edita,
        rutas: rutas([campana()], { opciones: { servicios: [], profesionales: [] } }),
      });
      const dialogo = await abrirFormulario(user);
      expect(within(dialogo).getByText(/no tiene servicios cargados/)).toBeInTheDocument();
    });
  });

  it("editar trae lo guardado y guarda con PUT", async () => {
    const { api, user } = renderPantalla(<CampaignsPage />, { sesion: edita, rutas: rutas([campana()], {}, { [`PUT ${BASE}/campaigns/k1`]: {} }) });
    await user.click(await screen.findByRole("button", { name: "Editar" }));
    const dialogo = await screen.findByRole("dialog");
    expect(within(dialogo).getByLabelText("Nombre")).toHaveValue("Limpieza de verano");
    expect(within(dialogo).getByLabelText("Valor del formato")).toHaveValue("promo de verano");
    expect(within(dialogo).getByLabelText(/Servicio de la promoción/)).toHaveValue("s1");
    await user.clear(within(dialogo).getByLabelText("Nombre"));
    await user.type(within(dialogo).getByLabelText("Nombre"), "Limpieza de invierno");
    await user.click(within(dialogo).getByRole("button", { name: "Guardar" }));
    expect(await screen.findByText("Campaña guardada.")).toBeInTheDocument();
    expect(api.de(`PUT ${BASE}/campaigns/k1`)[0].cuerpo).toMatchObject({ name: "Limpieza de invierno", serviceId: "s1" });
  });
});
