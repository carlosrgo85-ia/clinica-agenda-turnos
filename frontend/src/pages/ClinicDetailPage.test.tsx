// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { ClinicDetailPage } from "./ClinicDetailPage";
import { renderPantalla, usuario } from "../test/render";
import { Ubicacion } from "../test/ubicacion";

function clinica(over: Record<string, unknown> = {}) {
  return {
    id: "c1",
    name: "Clínica Norte",
    email: "norte@clinica.test",
    active: true,
    country: "MX",
    timezone: "America/Mexico_City",
    contactPhone: null,
    website: null,
    address: "Av. Reforma 100",
    addressNotes: null,
    googleBusinessUrl: null,
    privacyNoticeUrl: null,
    services: "Limpieza, ortodoncia",
    whatsappPhoneNumberId: "111222333",
    whatsappWabaId: "waba-1",
    facebookUrl: null,
    instagramUrl: null,
    tiktokUrl: null,
    billingLegalName: null,
    billingTaxId: null,
    billingAddress: null,
    billingPostalCode: null,
    billingEmail: null,
    urgencyNotifyEmail: null,
    urgencyNotifyPhone: null,
    minLeadMinutes: 60,
    serviceNoun: "servicio",
    assistantName: null,
    nextVisitOutreachEnabled: false,
    waitlistOffersEnabled: true,
    leadFollowUpMaxAttempts: 2,
    leadFollowUpAfterMinutes: 90,
    leadFollowUpIntervalMinutes: 120,
    campaignFollowUpEnabled: false,
    noShowAutoContact: false,
    assistantDisclosedInProfile: false,
    nextVisitOutreachLeadDays: 14,
    reactivationMonths: 6,
    maxDormantPerDay: 15,
    plan: { name: "Plus", features: ["contacto_proxima_cita", "seguimiento_campanas", "seguimiento_interesados"] },
    _count: { users: 3, professionals: 2, workingHours: 5 },
    ...over,
  };
}

const PAISES = [{ id: "MX", name: "México", currency: "MXN", active: true, timezones: ["America/Mexico_City", "America/Tijuana"] }];
const PLANES = [{ id: "plan_base", name: "Base" }, { id: "plan_plus", name: "Plus" }];

function membresia(over: Record<string, unknown> = {}) {
  return {
    planId: "plan_plus",
    pricing: null,
    amount: null,
    currency: null,
    billingPeriod: null,
    reason: null,
    pricedAt: null,
    listPrice: null,
    listPriceStatus: "no_cargado",
    comparacion: { estado: "sin_referencia" },
    listaCambiadaDespues: false,
    currencyMismatch: null,
    historial: [],
    ...over,
  };
}

function cobro(over: Record<string, unknown> = {}) {
  return {
    cobrable: true,
    pasarelaConfigurada: true,
    suscrita: false,
    estado: "al_corriente",
    proveedor: "stripe",
    tarjeta: { marca: "visa", ultimos4: "4242", vence: "03/2027" },
    pagadoHasta: "2026-12-31T00:00:00.000Z",
    primerFalloEn: null,
    fallos: 0,
    suspendidaEn: null,
    inactivadaEn: null,
    proximoCorteEnDias: null,
    monto: { importe: 800, moneda: "MXN", periodo: "mensual" },
    eventos: [{ id: "e1", tipo: "pago_exitoso", en: "2026-12-01T10:00:00.000Z", importe: 800, moneda: "MXN" }],
    ...over,
  };
}

const edita = usuario({ clinicId: null, permissions: ["clinicas.ver", "clinicas.editar"] });
const soloVer = usuario({ clinicId: null, permissions: ["clinicas.ver"] });

function rutas(extra: Record<string, unknown> = {}, c: Record<string, unknown> = {}) {
  return {
    "GET /platform/clinics/c1": clinica(c),
    "GET /platform/plans": PLANES,
    "GET /platform/countries": PAISES,
    "GET /platform/clinics/c1/membership": membresia(),
    "GET /platform/plans/:plan/prices": { filas: [] },
    "GET /platform/titles": [{ id: "t1", name: "Dra.", active: true }, { id: "t2", name: "Lic.", active: true }, { id: "t3", name: "Viejo", active: false }],
    "GET /platform/clinics/c1/titles": { habilitados: ["t1"] },
    "GET /platform/clinics/c1/billing": cobro(),
    "GET /platform/clinics/c1/voice-status": { enabled: false, speechConfigured: false, speechProblem: null, planIncludes: false, planName: "Plus", missing: ["Google Speech no está configurado en el servidor"] },
    ...extra,
  } as never;
}

function pantalla() {
  return (
    <>
      <Routes>
        <Route path="/platform/clinics/:id" element={<ClinicDetailPage />} />
      </Routes>
      <Ubicacion />
    </>
  );
}

function abrir(sesion = edita, extra: Record<string, unknown> = {}, c: Record<string, unknown> = {}) {
  return renderPantalla(pantalla(), { sesion, ruta: "/platform/clinics/c1", rutas: rutas(extra, c) });
}

async function guardarDatos(user: ReturnType<typeof renderPantalla>["user"]) {
  await user.click(await screen.findByRole("button", { name: "Guardar cambios" }));
}

describe("Detalle de la clínica (plataforma)", () => {
  it("muestra el resumen operativo", async () => {
    abrir();
    expect(await screen.findByRole("heading", { name: "Clínica Norte", level: 1 })).toBeInTheDocument();
    expect(screen.getByText(/3 usuario\(s\) · 2 profesional\(es\) · horario cargado/)).toBeInTheDocument();
  });

  it("sin horario cargado lo dice", async () => {
    abrir(edita, {}, { _count: { users: 0, professionals: 0, workingHours: 0 } });
    expect(await screen.findByText(/sin horario cargado/)).toBeInTheDocument();
  });

  it("un usuario de una clínica no tiene acceso", async () => {
    renderPantalla(pantalla(), { sesion: usuario({ clinicId: "c1", permissions: ["clinicas.ver"] }), ruta: "/platform/clinics/c1", rutas: rutas() });
    expect(await screen.findByText(/Esta pantalla es de plataforma/)).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = abrir(edita, { "GET /platform/clinics/c1": () => (++intento === 1 ? { status: 404, body: { error: "Clínica no encontrada" } } : clinica()) });
    expect(await screen.findByText("Clínica no encontrada")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByRole("heading", { name: "Clínica Norte", level: 1 })).toBeInTheDocument();
  });

  it("«Entrar a esta clínica» lleva a la Agenda y la franja de arriba recuerda en cuál se está", async () => {
    const { user } = abrir();
    await user.click(await screen.findByRole("button", { name: "Entrar a esta clínica" }));
    expect(await screen.findByText("Estás dentro de Clínica Norte.")).toBeInTheDocument();
    expect(screen.getByTestId("ubicacion")).toHaveTextContent("/calendar");
    expect(JSON.parse(sessionStorage.getItem("viewingClinic")!)).toEqual({ id: "c1", name: "Clínica Norte" });
  });

  describe("datos de la clínica", () => {
    it("quien solo puede ver tiene los campos bloqueados y no ve «Guardar cambios»", async () => {
      abrir(soloVer);
      expect(await screen.findByLabelText("Nombre")).toBeDisabled();
      expect(screen.getByLabelText("WhatsApp token")).toBeDisabled();
      expect(screen.queryByRole("button", { name: "Guardar cambios" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Crear las que falten" })).not.toBeInTheDocument();
    });

    it("trae lo guardado, nunca el token, y guarda con un PUT sin mandar lo que no se tocó (ni el token)", async () => {
      const { api, user } = abrir(edita, { "PUT /platform/clinics/c1": {} });
      expect(await screen.findByLabelText("Nombre")).toHaveValue("Clínica Norte");
      expect(screen.getByLabelText("WhatsApp phone number ID")).toHaveValue("111222333");
      expect(screen.getByLabelText("WhatsApp token")).toHaveValue("");
      await user.clear(screen.getByLabelText("Nombre"));
      await user.type(screen.getByLabelText("Nombre"), "Clínica Norte 2");
      await guardarDatos(user);
      expect(await screen.findByText("Clínica actualizada.")).toBeInTheDocument();
      const cuerpo = api.de("PUT /platform/clinics/c1")[0].cuerpo as Record<string, unknown>;
      expect(cuerpo).toMatchObject({ name: "Clínica Norte 2", country: "MX", timezone: "America/Mexico_City", minLeadMinutes: 60, serviceNoun: "servicio", contactPhone: null });
      expect(cuerpo).not.toHaveProperty("whatsappToken");
      // El identificador del número solo viaja si se cambió: guardar otra cosa no lo revalida.
      expect(cuerpo).not.toHaveProperty("whatsappPhoneNumberId");
    });

    it("un token nuevo viaja recortado y se avisa que quedó guardado cifrado; un número cambiado también viaja", async () => {
      const { api, user } = abrir(edita, { "PUT /platform/clinics/c1": {} });
      await user.type(await screen.findByLabelText("WhatsApp token"), "  EAAnuevo  ");
      await user.clear(screen.getByLabelText("WhatsApp phone number ID"));
      await user.type(screen.getByLabelText("WhatsApp phone number ID"), "999888777");
      await guardarDatos(user);
      expect(await screen.findByText("Clínica actualizada. El token nuevo quedó guardado cifrado.")).toBeInTheDocument();
      expect(api.de("PUT /platform/clinics/c1")[0].cuerpo).toMatchObject({ whatsappToken: "EAAnuevo", whatsappPhoneNumberId: "999888777" });
    });

    it("los seguimientos de confirmación (0 a 2) viajan al guardar; con 3 el navegador frena el envío", async () => {
      const { api, user } = abrir(edita, { "PUT /platform/clinics/c1": {} });
      const campo = await screen.findByLabelText(/Seguimientos de confirmación de la cita/);
      expect(campo).toHaveValue(0);
      expect(campo).toHaveAttribute("max", "2");
      await user.clear(campo);
      await user.type(campo, "2");
      await guardarDatos(user);
      expect(await screen.findByText("Clínica actualizada.")).toBeInTheDocument();
      expect(api.de("PUT /platform/clinics/c1")[0].cuerpo).toMatchObject({ confirmationFollowUps: 2 });
    });

    it("muestra el rechazo del servidor (número ya en uso) y conserva lo escrito", async () => {
      const { user } = abrir(edita, { "PUT /platform/clinics/c1": { status: 409, body: { error: "Ese número ya lo tiene otra clínica" } } });
      await user.clear(await screen.findByLabelText("WhatsApp phone number ID"));
      await user.type(screen.getByLabelText("WhatsApp phone number ID"), "555");
      await guardarDatos(user);
      expect((await screen.findAllByText("Ese número ya lo tiene otra clínica")).length).toBeGreaterThan(0);
      expect(screen.getByLabelText("WhatsApp phone number ID")).toHaveValue("555");
    });

    describe("validaciones antes de llamar a la API", () => {
      async function intentar(campo: string | RegExp, valor: string, mensaje: RegExp) {
        const { api, user } = abrir(edita, { "PUT /platform/clinics/c1": {} });
        const input = await screen.findByLabelText(campo);
        await user.clear(input);
        if (valor) await user.type(input, valor);
        await guardarDatos(user);
        expect(await screen.findByText(mensaje)).toBeInTheDocument();
        expect(api.de("PUT /platform/clinics/c1")).toHaveLength(0);
      }

      it("anticipación mínima", () => intentar("Anticipación mínima para reservar (minutos)", "", /La anticipación mínima tiene que ser un número entero/));
      it("días de anticipación del contacto (0 a 90)", () => intentar("Días de anticipación a la fecha sugerida", "", /Los días de anticipación del contacto tienen que ser un entero entre 0 y 90/));
      it("meses de reactivación (1 a 60)", () => intentar(/Meses después de su última visita/, "", /El intervalo de reactivación tiene que ser un entero de meses, entre 1 y 60/));
      it("tope diario de muy vencidos (0 a 200)", () => intentar(/Pacientes «muy vencidos»/, "", /El tope diario de pacientes muy vencidos tiene que ser un entero entre 0 y 200/));
      it("intentos de seguimiento a interesados (0 a 5)", () => intentar(/Seguimiento a interesados que dejaron de contestar: intentos/, "", /Los intentos de seguimiento a interesados tienen que ser un entero entre 0 y 5/));
      // Con min/max declarados, el navegador (y jsdom) frena el envío antes que el código: se comprueba el límite y que no sale nada.
      async function fueraDeRango(campo: RegExp, valor: string, min: string) {
        const { api, user } = abrir(edita, { "PUT /platform/clinics/c1": {} });
        const input = await screen.findByLabelText(campo);
        expect(input).toHaveAttribute("min", min);
        await user.clear(input);
        await user.type(input, valor);
        await guardarDatos(user);
        expect(api.de("PUT /platform/clinics/c1")).toHaveLength(0);
      }
      it("espera antes del primer seguimiento (15 a 720)", () => fueraDeRango(/Minutos de espera antes del primero/, "5", "15"));
      it("espera entre seguimientos (30 a 720)", () => fueraDeRango(/Minutos de espera entre un seguimiento y el siguiente/, "10", "30"));
      it("la palabra para lo que se agenda no puede estar vacía", () => intentar("Cómo se llama lo que se agenda", "", /La palabra para lo que se agenda no puede estar vacía/));
    });

    it("las funciones del plan quedan bloqueadas si el plan de la clínica no las incluye", async () => {
      abrir(edita, {}, { plan: { name: "Base", features: [] } });
      const contacto = await screen.findByLabelText(/Escribirles a los pacientes cuando se acerca su próxima cita sugerida/);
      expect(contacto).toBeDisabled();
    });
  });

  describe("traer datos de Google", () => {
    it("sin link avisa; con link completa dirección, teléfono y sitio web sin guardar nada", async () => {
      const { api, user } = abrir(edita, {
        "POST /platform/google-business/preview": { name: "X", address: "Calle 5", phone: "5551112222", website: "https://x.test", hours: [], countryCode: "MX", timezone: "America/Tijuana" },
      });
      await user.click(await screen.findByRole("button", { name: "Traer datos de Google" }));
      expect(await screen.findByText("Pega primero el link de Google de la clínica.")).toBeInTheDocument();
      await user.type(screen.getByLabelText("Link de la clínica en Google"), "https://share.google/abc");
      await user.click(screen.getByRole("button", { name: "Traer datos de Google" }));
      expect(await screen.findByText(/Datos de Google cargados en el formulario/)).toBeInTheDocument();
      expect(screen.getByLabelText("Dirección")).toHaveValue("Calle 5");
      expect(screen.getByLabelText("Teléfono de contacto")).toHaveValue("5551112222");
      expect(api.llamadas.filter((l) => l.metodo === "PUT")).toEqual([]);
    });
  });

  describe("plantillas de WhatsApp", () => {
    it("sin el WABA cargado explica que hay que cargarlo primero", async () => {
      abrir(edita, {}, { whatsappWabaId: null });
      expect(await screen.findByText(/Carga el WABA ID aquí arriba y guarda/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Ver estado en Meta" })).not.toBeInTheDocument();
    });

    it("«Ver estado en Meta» lista cada plantilla; avisa si la categoría de Meta no es la esperada", async () => {
      const { user } = abrir(edita, {
        "GET /platform/clinics/c1/whatsapp/templates": [
          { name: "recordatorio_cita", descripcion: "24 h antes", status: "APPROVED", categoriaEnMeta: "UTILITY", categoriaEsperada: "UTILITY" },
          { name: "proximo_control", descripcion: "Contacto", status: "APPROVED", categoriaEnMeta: "UTILITY", categoriaEsperada: "MARKETING" },
          { name: "cita_cancelada", descripcion: "Aviso", status: "NO_CREADA", categoriaEnMeta: null, categoriaEsperada: "UTILITY" },
        ],
      });
      await user.click(await screen.findByRole("button", { name: "Ver estado en Meta" }));
      expect(await screen.findByText("recordatorio_cita")).toBeInTheDocument();
      expect(screen.getByText(/el catálogo espera Marketing: el costo estimado no coincidirá/)).toBeInTheDocument();
      expect(screen.getAllByText(/el catálogo espera/)).toHaveLength(1);
      expect(screen.getByText("NO_CREADA")).toBeInTheDocument();
    });

    it("«Crear las que falten» las manda a Meta, avisa que quedan pendientes y vuelve a leer el estado", async () => {
      const { api, user } = abrir(edita, {
        "POST /platform/clinics/c1/whatsapp/templates": {},
        "GET /platform/clinics/c1/whatsapp/templates": [{ name: "recordatorio_cita", descripcion: "x", status: "PENDING", categoriaEnMeta: "UTILITY", categoriaEsperada: "UTILITY" }],
      });
      await user.click(await screen.findByRole("button", { name: "Crear las que falten" }));
      expect(await screen.findByText("Plantillas enviadas a Meta. Quedan pendientes de aprobación.")).toBeInTheDocument();
      expect(await screen.findByText("PENDING", { selector: "strong" })).toBeInTheDocument();
      expect(api.de("POST /platform/clinics/c1/whatsapp/templates")).toHaveLength(1);
    });

    it("si Meta falla muestra el motivo", async () => {
      const { user } = abrir(edita, { "GET /platform/clinics/c1/whatsapp/templates": { status: 502, body: { error: "Meta no responde" } } });
      await user.click(await screen.findByRole("button", { name: "Ver estado en Meta" }));
      expect(await screen.findByText("Meta no responde")).toBeInTheDocument();
    });
  });

  describe("membresía", () => {
    it("sin precio definido conserva el plan: sacarle el precio no le apaga lo que tiene contratado", async () => {
      renderPantallaMembresia();
      expect(await screen.findByText("Sin precio definido.")).toBeInTheDocument();
      expect(screen.getByText(/Tiene el plan Plus y sus funcionalidades/)).toBeInTheDocument();
    });

    function renderPantallaMembresia(extra: Record<string, unknown> = {}) {
      return abrir(edita, extra);
    }

    it("muestra lo que paga y lo compara con la lista de hoy", async () => {
      renderPantallaMembresia({
        "GET /platform/clinics/c1/membership": membresia({
          pricing: "especial",
          amount: "900.00",
          currency: "MXN",
          billingPeriod: "mensual",
          reason: "Convenio",
          listPriceStatus: "ok",
          listPrice: { amount: "1000.00", currency: "MXN", updatedAt: "2030-06-01T10:00:00.000Z" },
          comparacion: { estado: "por_debajo", diffAmount: "100.00", diffPercent: 10 },
        }),
      });
      expect(await screen.findByText("MXN 900.00")).toBeInTheDocument();
      expect(screen.getByText(/está por debajo en 100.00 \(10%\)/)).toBeInTheDocument();
      expect(screen.getByText("Motivo: Convenio")).toBeInTheDocument();
    });

    it("explica POR QUÉ no hay precio de lista con el que comparar", async () => {
      renderPantallaMembresia({
        "GET /platform/clinics/c1/membership": membresia({ pricing: "especial", amount: "900.00", currency: "MXN", billingPeriod: "mensual", listPriceStatus: "sin_pais" }),
      });
      expect(await screen.findByText(/Sin precio de lista con el que comparar:/)).toBeInTheDocument();
    });

    it("avisa que la lista cambió después de fijarle el suyo, sin haberle tocado nada", async () => {
      renderPantallaMembresia({
        "GET /platform/clinics/c1/membership": membresia({ pricing: "especial", amount: "900.00", currency: "MXN", billingPeriod: "mensual", listaCambiadaDespues: true }),
      });
      expect(await screen.findByText(/No se le tocó nada/)).toBeInTheDocument();
    });

    it("quien solo puede ver no tiene el formulario de membresía", async () => {
      abrir(soloVer);
      await screen.findByText("Sin precio definido.");
      expect(screen.queryByLabelText("Modalidad")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Guardar membresía" })).not.toBeInTheDocument();
    });

    it("«Exonerada» pide motivo y no lleva monto ni periodicidad", async () => {
      const { api, user } = renderPantallaMembresia({ "PUT /platform/clinics/c1/membership": {} });
      await user.click(await screen.findByLabelText("Modalidad"));
      await user.click(await screen.findByRole("option", { name: "Exonerada" }));
      expect(screen.queryByLabelText("Monto")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Periodicidad")).not.toBeInTheDocument();
      await user.type(screen.getByLabelText("Motivo"), "Clínica piloto");
      await user.click(screen.getByRole("button", { name: "Guardar membresía" }));
      expect(await screen.findByText("Membresía actualizada.")).toBeInTheDocument();
      expect(api.de("PUT /platform/clinics/c1/membership")[0].cuerpo).toEqual({ pricing: "exonerada", planId: "plan_plus", reason: "Clínica piloto" });
    });

    it("«Precio especial» manda monto, periodicidad y motivo", async () => {
      const { api, user } = renderPantallaMembresia({ "PUT /platform/clinics/c1/membership": {} });
      await user.click(await screen.findByLabelText("Modalidad"));
      await user.click(await screen.findByRole("option", { name: "Precio especial" }));
      await user.type(screen.getByLabelText("Monto"), "900.00");
      await user.type(screen.getByLabelText("Motivo"), "Negociado");
      await user.click(screen.getByRole("button", { name: "Guardar membresía" }));
      await screen.findByText("Membresía actualizada.");
      expect(api.de("PUT /platform/clinics/c1/membership")[0].cuerpo).toEqual({ pricing: "especial", planId: "plan_plus", billingPeriod: "mensual", amount: "900.00", reason: "Negociado" });
    });

    it("«Precio de lista» no manda monto (el backend lo copia de la grilla)", async () => {
      const { api, user } = renderPantallaMembresia({
        "PUT /platform/clinics/c1/membership": {},
        "GET /platform/plans/:plan/prices": { filas: [{ countryId: "MX", currency: "MXN", mensual: { amount: "1000.00" }, anual: null }] },
      });
      await user.click(await screen.findByLabelText("Modalidad"));
      await user.click(await screen.findByRole("option", { name: "Precio de lista" }));
      expect(await screen.findByText(/Se va a copiar: MXN 1000.00 \(mensual\)/)).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Guardar membresía" }));
      await screen.findByText("Membresía actualizada.");
      expect(api.de("PUT /platform/clinics/c1/membership")[0].cuerpo).toEqual({ pricing: "lista", planId: "plan_plus", billingPeriod: "mensual" });
    });

    it("avisa cuando el plan elegido no tiene precio de lista para ese país", async () => {
      const { user } = renderPantallaMembresia();
      await user.click(await screen.findByLabelText("Modalidad"));
      await user.click(await screen.findByRole("option", { name: "Precio de lista" }));
      expect(await screen.findByText(/no tiene precio mensual cargado para el país de la clínica/)).toBeInTheDocument();
    });

    it("muestra el rechazo del servidor", async () => {
      const { user } = renderPantallaMembresia({ "PUT /platform/clinics/c1/membership": { status: 400, body: { error: "El motivo es obligatorio" } } });
      await user.click(await screen.findByLabelText("Modalidad"));
      await user.click(await screen.findByRole("option", { name: "Exonerada" }));
      await user.click(screen.getByRole("button", { name: "Guardar membresía" }));
      expect((await screen.findAllByText("El motivo es obligatorio")).length).toBeGreaterThan(0);
    });

    it("el historial cuenta el paso de una modalidad a otra con el monto", async () => {
      renderPantallaMembresia({
        "GET /platform/clinics/c1/membership": membresia({
          pricing: "especial",
          amount: "900.00",
          currency: "MXN",
          billingPeriod: "mensual",
          historial: [{ id: "h1", changedAt: "2030-06-01T10:00:00.000Z", fromPricing: "lista", toPricing: "especial", fromAmount: "1000.00", toAmount: "900.00", currency: "MXN", reason: "Convenio", changedBy: "Carlos" }],
        }),
      });
      expect(await screen.findByText(/precio de lista de MXN 1000.00 → precio especial de MXN 900.00/)).toBeInTheDocument();
      expect(screen.getByText("· Carlos")).toBeInTheDocument();
    });
  });

  describe("títulos de profesional", () => {
    it("muestra los habilitados marcados; uno inactivo no se puede habilitar", async () => {
      abrir();
      expect(await screen.findByLabelText("Dra.")).toBeChecked();
      expect(screen.getByLabelText("Lic.")).not.toBeChecked();
      expect(screen.queryByLabelText(/Viejo/)).not.toBeInTheDocument();
    });

    it("guarda el conjunto elegido", async () => {
      const { api, user } = abrir(edita, { "PUT /platform/clinics/c1/titles": {} });
      await user.click(await screen.findByLabelText("Lic."));
      await user.click(screen.getByRole("button", { name: "Guardar títulos" }));
      expect(await screen.findByText("Títulos habilitados actualizados.")).toBeInTheDocument();
      expect(api.de("PUT /platform/clinics/c1/titles")[0].cuerpo).toEqual({ titleIds: ["t1", "t2"] });
    });

    it("si el servidor no deja quitar uno en uso muestra el motivo y vuelve a marcar lo que realmente quedó", async () => {
      const { user } = abrir(edita, { "PUT /platform/clinics/c1/titles": { status: 409, body: { error: "2 profesionales lo usan" } } });
      await user.click(await screen.findByLabelText("Dra."));
      expect(screen.getByLabelText("Dra.")).not.toBeChecked();
      await user.click(screen.getByRole("button", { name: "Guardar títulos" }));
      expect((await screen.findAllByText("2 profesionales lo usan")).length).toBeGreaterThan(0);
      await waitFor(() => expect(screen.getByLabelText("Dra.")).toBeChecked());
    });

    it("quien solo puede ver no puede cambiarlos", async () => {
      abrir(soloVer);
      expect(await screen.findByLabelText("Dra.")).toBeDisabled();
      expect(screen.queryByRole("button", { name: "Guardar títulos" })).not.toBeInTheDocument();
    });
  });

  describe("número de WhatsApp en Meta", () => {
    const ESTADO = {
      numero: "+52 55 1111 2222",
      nombreVerificado: "Pontic",
      estadoDelNombre: "APPROVED",
      nombreNuevo: null,
      estadoDelNombreNuevo: null,
      calidad: "GREEN",
      estado: "CONNECTED",
      nivelDeMensajes: "TIER_1K",
      plataforma: "CLOUD_API",
    };

    it("«Consultar en Meta» muestra el nombre aplicado, la calidad y el nivel", async () => {
      const { user } = abrir(edita, { "GET /platform/clinics/c1/whatsapp/number-status": ESTADO });
      await user.click(await screen.findByRole("button", { name: "Consultar en Meta" }));
      expect(await screen.findByText("Pontic")).toBeInTheDocument();
      expect(screen.getByText("Aprobado")).toBeInTheDocument();
      expect(screen.getByText("GREEN")).toBeInTheDocument();
      expect(screen.getByText("TIER_1K")).toBeInTheDocument();
      expect(screen.getByText(/el cambio ya está hecho en Meta/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Volver a consultar" })).toBeInTheDocument();
    });

    it("un nombre nuevo todavía no aplicado se avisa, y en revisión no ofrece registrar", async () => {
      const { user } = abrir(edita, {
        "GET /platform/clinics/c1/whatsapp/number-status": { ...ESTADO, nombreNuevo: "RL Orthodontics", estadoDelNombreNuevo: "PENDING_REVIEW" },
      });
      await user.click(await screen.findByRole("button", { name: "Consultar en Meta" }));
      expect(await screen.findByText(/El nombre nuevo \(«RL Orthodontics»\) todavía NO está aplicado/)).toBeInTheDocument();
      expect(screen.getByText(/Meta lo tiene en revisión/)).toBeInTheDocument();
      expect(screen.queryByLabelText(/PIN de verificación/)).not.toBeInTheDocument();
    });

    it("aprobado pero sin aplicar: ofrece registrar con el PIN, que solo admite 6 dígitos", async () => {
      const confirmar = vi.spyOn(window, "confirm").mockReturnValue(true);
      const { api, user } = abrir(edita, {
        "GET /platform/clinics/c1/whatsapp/number-status": { ...ESTADO, nombreNuevo: "RL Orthodontics", estadoDelNombreNuevo: "AVAILABLE_WITHOUT_REVIEW" },
        "POST /platform/clinics/c1/whatsapp/register": {},
      });
      await user.click(await screen.findByRole("button", { name: "Consultar en Meta" }));
      const pin = await screen.findByLabelText(/PIN de verificación en dos pasos/);
      const registrar = screen.getByRole("button", { name: "Registrar y aplicar el nombre" });
      expect(registrar).toBeDisabled();
      await user.type(pin, "12a3b45678");
      expect(pin).toHaveValue("123456"); // solo dígitos, tope de 6
      expect(registrar).toBeEnabled();
      await user.click(registrar);
      expect(confirmar).toHaveBeenCalledOnce();
      expect(await screen.findByText(/Número registrado\. Meta puede tardar unos minutos/)).toBeInTheDocument();
      expect(api.de("POST /platform/clinics/c1/whatsapp/register")[0].cuerpo).toEqual({ pin: "123456" });
      expect(pin).toHaveValue("");
      confirmar.mockRestore();
    });

    it("si se cancela la confirmación no se registra nada", async () => {
      const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
      const { api, user } = abrir(edita, {
        "GET /platform/clinics/c1/whatsapp/number-status": { ...ESTADO, nombreNuevo: "RL", estadoDelNombreNuevo: "AVAILABLE_WITHOUT_REVIEW" },
        "POST /platform/clinics/c1/whatsapp/register": {},
      });
      await user.click(await screen.findByRole("button", { name: "Consultar en Meta" }));
      await user.type(await screen.findByLabelText(/PIN de verificación/), "123456");
      await user.click(screen.getByRole("button", { name: "Registrar y aplicar el nombre" }));
      expect(api.de("POST /platform/clinics/c1/whatsapp/register")).toHaveLength(0);
      confirmar.mockRestore();
    });

    it("si Meta rechaza el registro muestra el motivo (traducido por el servidor)", async () => {
      const confirmar = vi.spyOn(window, "confirm").mockReturnValue(true);
      const { user } = abrir(edita, {
        "GET /platform/clinics/c1/whatsapp/number-status": { ...ESTADO, nombreNuevo: "RL", estadoDelNombreNuevo: "DECLINED" },
        "POST /platform/clinics/c1/whatsapp/register": { status: 400, body: { error: "El PIN no es el de verificación en dos pasos del número" } },
      });
      await user.click(await screen.findByRole("button", { name: "Consultar en Meta" }));
      await user.type(await screen.findByLabelText(/PIN de verificación/), "111111");
      await user.click(screen.getByRole("button", { name: "Registrar y aplicar el nombre" }));
      expect(await screen.findByText("El PIN no es el de verificación en dos pasos del número")).toBeInTheDocument();
      confirmar.mockRestore();
    });

    it("si la consulta a Meta falla lo dice", async () => {
      const { user } = abrir(edita, { "GET /platform/clinics/c1/whatsapp/number-status": { status: 502, body: { error: "Meta no responde" } } });
      await user.click(await screen.findByRole("button", { name: "Consultar en Meta" }));
      expect(await screen.findByText("Meta no responde")).toBeInTheDocument();
    });
  });

  describe("cobro de la membresía", () => {
    it("muestra el estado y un resumen de una línea: monto + IVA, tarjeta (solo marca y últimos 4), pagado hasta y quién cobra", async () => {
      abrir();
      expect(await screen.findByText("Al corriente")).toBeInTheDocument();
      expect(screen.getByText(/800 MXN\/mes \+ IVA · Visa 4242 \(vence 03\/2027\) · pagado hasta .* · cobra Stripe/)).toBeInTheDocument();
      expect(screen.getByText(/Pago recibido/)).toBeInTheDocument();
      // Al corriente no hace falta explicar nada más.
      expect(screen.queryByText(/Todo sigue funcionando/)).not.toBeInTheDocument();
    });

    it("«Pagado hasta» va solo con la fecha, sin la hora", async () => {
      abrir(edita, { "GET /platform/clinics/c1/billing": cobro({ pagadoHasta: "2027-01-17T22:25:53.000Z" }) });
      const linea = await screen.findByText(/pagado hasta/);
      expect(linea.textContent).toMatch(/pagado hasta \d{2}\/\d{2}\/2027(?! \d)/);
      expect(linea.textContent).not.toMatch(/pagado hasta \d{2}\/\d{2}\/2027,? \d{1,2}:\d{2}/);
    });

    it("una clínica con el pago fallido explica qué pasa, desde cuándo y cuántos días faltan", async () => {
      abrir(edita, {
        "GET /platform/clinics/c1/billing": cobro({ estado: "pago_fallido", primerFalloEn: "2026-12-10T10:00:00.000Z", fallos: 2, proximoCorteEnDias: 4 }),
      });
      expect(await screen.findByText("Pago fallido (en reintentos)")).toBeInTheDocument();
      expect(screen.getByText(/2 intento\(s\)/)).toBeInTheDocument();
      expect(screen.getByText(/Próximo paso en 4 día\(s\)/)).toBeInTheDocument();
    });

    it("suspendida e inactiva dicen qué dejó de funcionar", async () => {
      abrir(edita, { "GET /platform/clinics/c1/billing": cobro({ estado: "suspendida", proximoCorteEnDias: 3 }) });
      expect(await screen.findByText(/No salen recordatorios, seguimientos ni avisos de la clínica; el asistente sigue contestando/)).toBeInTheDocument();
    });

    it("una clínica exonerada o sin precio no entra al ciclo", async () => {
      abrir(edita, { "GET /platform/clinics/c1/billing": cobro({ cobrable: false, estado: "sin_cobro" }) });
      expect(await screen.findByText(/no tiene un precio que cobrar/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Registrar un pago" })).not.toBeInTheDocument();
    });

    it("registrar un pago a mano manda el importe y recarga el estado", async () => {
      const { api, user } = abrir(edita, { "POST /platform/clinics/c1/billing/payment": { estado: "al_corriente" } });
      // El registro a mano está plegado: es lo raro, y no ocupa lugar si no se necesita.
      expect(screen.queryByLabelText("Importe (opcional)")).not.toBeInTheDocument();
      await user.click(await screen.findByRole("button", { name: /Registrar un pago a mano/ }));
      await user.type(await screen.findByLabelText("Importe (opcional)"), "800");
      await user.click(screen.getByRole("button", { name: "Registrar un pago" }));
      expect(await screen.findByText("Pago registrado.")).toBeInTheDocument();
      expect(api.de("POST /platform/clinics/c1/billing/payment")[0].cuerpo).toEqual({ paidThrough: null, amount: 800 });
      expect(api.de("GET /platform/clinics/c1/billing").length).toBeGreaterThan(1);
    });

    it("quien solo puede ver no tiene el botón de registrar un pago", async () => {
      abrir(soloVer);
      await screen.findByText("Al corriente");
      expect(screen.queryByRole("button", { name: "Registrar un pago" })).not.toBeInTheDocument();
    });

    it("sin suscripción ofrece generar el enlace de pago y lo muestra para copiarlo", async () => {
      const { api, user } = abrir(edita, { "POST /platform/clinics/c1/billing/checkout-link": { url: "https://checkout.stripe.com/c/pay/abc" } });
      await user.click(await screen.findByRole("button", { name: "Generar enlace de pago" }));
      expect(await screen.findByDisplayValue("https://checkout.stripe.com/c/pay/abc")).toHaveAttribute("readonly");
      expect(screen.getByText(/al registrar su tarjeta se cobra el primer período/)).toBeInTheDocument();
      expect(api.de("POST /platform/clinics/c1/billing/checkout-link")).toHaveLength(1);
      expect(screen.queryByRole("button", { name: "Enlace para cambiar la tarjeta" })).not.toBeInTheDocument();
    });

    it("ya suscrita ofrece el enlace del portal para cambiar la tarjeta, no uno de pago nuevo", async () => {
      const { api, user } = abrir(edita, {
        "GET /platform/clinics/c1/billing": cobro({ suscrita: true }),
        "POST /platform/clinics/c1/billing/portal-link": { url: "https://billing.stripe.com/p/session/xyz" },
      });
      expect(screen.queryByRole("button", { name: "Generar enlace de pago" })).not.toBeInTheDocument();
      await user.click(await screen.findByRole("button", { name: "Enlace para cambiar la tarjeta" }));
      expect(await screen.findByDisplayValue("https://billing.stripe.com/p/session/xyz")).toBeInTheDocument();
      expect(api.de("POST /platform/clinics/c1/billing/portal-link")).toHaveLength(1);
    });

    it("sin Stripe configurado lo dice y no ofrece enlaces", async () => {
      abrir(edita, { "GET /platform/clinics/c1/billing": cobro({ pasarelaConfigurada: false }) });
      expect(await screen.findByText(/Stripe todavía no está configurado en el servidor/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Generar enlace de pago" })).not.toBeInTheDocument();
    });

    it("si Stripe rechaza generar el enlace muestra el motivo", async () => {
      const { user } = abrir(edita, { "POST /platform/clinics/c1/billing/checkout-link": { status: 503, body: { error: "Stripe no está configurado en el servidor (falta STRIPE_SECRET_KEY)." } } });
      await user.click(await screen.findByRole("button", { name: "Generar enlace de pago" }));
      expect(await screen.findByText(/falta STRIPE_SECRET_KEY/)).toBeInTheDocument();
    });

    it("quien solo puede ver no tiene botones de enlaces", async () => {
      abrir(soloVer);
      await screen.findByText("Al corriente");
      expect(screen.queryByRole("button", { name: "Generar enlace de pago" })).not.toBeInTheDocument();
    });

    describe("historial completo", () => {
      const evento = (i: number, tipo = "pago_exitoso") => ({ id: `h${i}`, tipo, en: `2026-12-${String(10 + i).padStart(2, "0")}T10:00:00.000Z`, importe: null, moneda: null });

      it("el resumen muestra pocos hechos y el historial completo se abre aparte", async () => {
        const { api, user } = abrir(edita, {
          "GET /platform/clinics/c1/billing/events": () => ({ eventos: [evento(5), evento(4)], siguiente: null }),
        });
        await screen.findByText("Al corriente");
        expect(api.de("GET /platform/clinics/c1/billing/events")).toHaveLength(0); // no se pide hasta abrirlo
        await user.click(screen.getByRole("button", { name: "Ver historial completo" }));
        const dialogo = await screen.findByRole("dialog", { name: "Historial de cobro" });
        expect(await within(dialogo).findAllByText(/Pago recibido/)).toHaveLength(2);
        expect(api.de("GET /platform/clinics/c1/billing/events")[0].query.get("limit")).toBe("20");
        expect(api.de("GET /platform/clinics/c1/billing/events")[0].query.get("avisos")).toBeNull();
      });

      it("«Cargar más» sigue desde el cursor y agrega a lo que ya se ve", async () => {
        const paginas: Record<string, unknown> = {
          "": { eventos: [evento(5), evento(4)], siguiente: "CURSOR1" },
          CURSOR1: { eventos: [evento(3)], siguiente: null },
        };
        const { api, user } = abrir(edita, {
          "GET /platform/clinics/c1/billing/events": (p: { query: URLSearchParams }) => paginas[p.query.get("before") ?? ""],
        });
        await user.click(await screen.findByRole("button", { name: "Ver historial completo" }));
        const dialogo = await screen.findByRole("dialog", { name: "Historial de cobro" });
        expect(await within(dialogo).findAllByText(/Pago recibido/)).toHaveLength(2);
        await user.click(within(dialogo).getByRole("button", { name: "Cargar más" }));
        expect(await within(dialogo).findAllByText(/Pago recibido/)).toHaveLength(3);
        expect(within(dialogo).queryByRole("button", { name: "Cargar más" })).not.toBeInTheDocument();
        expect(api.de("GET /platform/clinics/c1/billing/events")[1].query.get("before")).toBe("CURSOR1");
      });

      it("los avisos enviados salen solo si se pide, y al pedirlos se vuelve a empezar", async () => {
        const { api, user } = abrir(edita, {
          "GET /platform/clinics/c1/billing/events": (p: { query: URLSearchParams }) =>
            p.query.get("avisos") === "1"
              ? { eventos: [evento(2, "aviso"), evento(1)], siguiente: null }
              : { eventos: [evento(1)], siguiente: null },
        });
        await user.click(await screen.findByRole("button", { name: "Ver historial completo" }));
        const dialogo = await screen.findByRole("dialog", { name: "Historial de cobro" });
        await within(dialogo).findByText(/Pago recibido/);
        expect(within(dialogo).queryByText(/Aviso enviado/)).not.toBeInTheDocument();
        await user.click(within(dialogo).getByRole("checkbox", { name: "Incluir los avisos enviados" }));
        expect(await within(dialogo).findByText(/Aviso enviado/)).toBeInTheDocument();
        expect(api.de("GET /platform/clinics/c1/billing/events").at(-1)!.query.get("avisos")).toBe("1");
      });

      it("si el historial falla muestra el error", async () => {
        const { user } = abrir(edita, { "GET /platform/clinics/c1/billing/events": { status: 500, body: { error: "Base caída" } } });
        await user.click(await screen.findByRole("button", { name: "Ver historial completo" }));
        expect(await within(await screen.findByRole("dialog", { name: "Historial de cobro" })).findByText("Base caída")).toBeInTheDocument();
      });
    });

    it("si la API falla lo muestra", async () => {
      abrir(edita, { "GET /platform/clinics/c1/billing": { status: 500, body: { error: "Base caída" } } });
      expect(await screen.findByText("Base caída")).toBeInTheDocument();
    });
  });

  describe("notas de voz", () => {
    it("inactiva dice qué falta", async () => {
      abrir();
      expect(await screen.findByText("Google Speech no está configurado en el servidor")).toBeInTheDocument();
      expect(screen.getByText("Inactiva.")).toBeInTheDocument();
    });

    it("activa lo dice con el plan", async () => {
      abrir(edita, { "GET /platform/clinics/c1/voice-status": { enabled: true, speechConfigured: true, speechProblem: null, planIncludes: true, planName: "Plus", missing: [] } });
      expect(await screen.findByText("Activa.")).toBeInTheDocument();
      expect(screen.getByText(/se transcriben a texto \(plan «Plus»\)/)).toBeInTheDocument();
    });

    it("«Volver a comprobar» vuelve a preguntar", async () => {
      const { api, user } = abrir();
      await screen.findByText("Inactiva.");
      await user.click(screen.getByRole("button", { name: "Volver a comprobar" }));
      await waitFor(() => expect(api.de("GET /platform/clinics/c1/voice-status")).toHaveLength(2));
    });
  });
});
