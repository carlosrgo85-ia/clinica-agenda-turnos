// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { NewClinicPage } from "./NewClinicPage";
import { renderPantalla, usuario } from "../test/render";
import { Ubicacion } from "../test/ubicacion";

const PAISES = [
  { id: "MX", name: "México", active: true, timezones: ["America/Mexico_City", "America/Tijuana"] },
  { id: "AR", name: "Argentina", active: true, timezones: ["America/Argentina/Buenos_Aires"] },
  { id: "XX", name: "País apagado", active: false, timezones: [] },
];

const crea = usuario({ clinicId: null, permissions: ["clinicas.ver", "clinicas.crear"] });

function rutas(extra: Record<string, unknown> = {}) {
  return { "GET /platform/countries": PAISES, ...extra } as never;
}

function pantalla() {
  return (
    <>
      <NewClinicPage />
      <Ubicacion />
    </>
  );
}

/** Llena lo obligatorio (menos el horario), que es lo que deja pasar a las validaciones propias de la pantalla. */
async function llenarObligatorio(user: ReturnType<typeof renderPantalla>["user"]) {
  await user.type(await screen.findByLabelText("Nombre"), "Clínica Nueva");
  await user.type(screen.getByLabelText("Email"), "hola@nueva.test");
  await user.type(screen.getByLabelText("WhatsApp phone number ID"), "123456789");
  await user.type(screen.getByLabelText("WhatsApp token"), "EAAtoken");
  await user.type(screen.getByLabelText(/Servicios \(texto para el prompt\)/), "Limpieza");
}

async function confirmarHorario(user: ReturnType<typeof renderPantalla>["user"]) {
  const lunes = screen.getAllByText("Lunes", { selector: "span" })[0].parentElement!;
  await user.click(within(lunes).getByRole("button", { name: /Agregar tramo/ }));
  await user.click(screen.getByRole("button", { name: "Usar este horario" }));
}

describe("Crear clínica", () => {
  it("quien no puede crear clínicas lo ve dicho", async () => {
    renderPantalla(<NewClinicPage />, { sesion: usuario({ clinicId: null, permissions: ["clinicas.ver"] }), rutas: rutas() });
    expect(await screen.findByText("No tienes permiso para crear clínicas.")).toBeInTheDocument();
  });

  it("un usuario de una clínica no tiene acceso", async () => {
    renderPantalla(<NewClinicPage />, { sesion: usuario({ clinicId: "c1", permissions: ["clinicas.crear"] }), rutas: rutas() });
    expect(await screen.findByText(/Esta pantalla es de plataforma/)).toBeInTheDocument();
  });

  it("si no cargan los países muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<NewClinicPage />, {
      sesion: crea,
      rutas: rutas({ "GET /platform/countries": () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : PAISES) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByRole("heading", { name: "Crear clínica" })).toBeInTheDocument();
  });

  it("el país ofrece solo los activos y la zona horaria sale del país elegido", async () => {
    const { user } = renderPantalla(<NewClinicPage />, { sesion: crea, rutas: rutas() });
    await user.click(await screen.findByLabelText("País"));
    expect(screen.queryByRole("option", { name: "País apagado" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("option", { name: "México" }));
    await user.click(screen.getByLabelText("Zona horaria"));
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual(["America/Mexico_City", "America/Tijuana"]);
  });

  it("cambiar de país borra la zona horaria elegida (no se puede dejar una de otro país)", async () => {
    const { user } = renderPantalla(<NewClinicPage />, { sesion: crea, rutas: rutas() });
    await user.click(await screen.findByLabelText("País"));
    await user.click(await screen.findByRole("option", { name: "México" }));
    await user.click(screen.getByLabelText("Zona horaria"));
    await user.click(await screen.findByRole("option", { name: "America/Tijuana" }));
    expect(screen.getByLabelText("Zona horaria")).toHaveTextContent("America/Tijuana");
    await user.click(screen.getByLabelText("País"));
    await user.click(await screen.findByRole("option", { name: "Argentina" }));
    expect(screen.getByLabelText("Zona horaria")).not.toHaveTextContent("America/Tijuana");
  });

  describe("el horario es obligatorio", () => {
    it("sin horario confirmado no se manda nada y el mensaje dice qué falta", async () => {
      const { api, user } = renderPantalla(<NewClinicPage />, { sesion: crea, rutas: rutas() });
      await llenarObligatorio(user);
      expect(screen.getByText("Todavía no confirmaste ningún horario.")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Crear clínica" }));
      expect(await screen.findByText(/Falta el horario de atención/)).toBeInTheDocument();
      expect(api.de("POST /platform/clinics")).toHaveLength(0);
    });

    it("«Usar este horario» confirma y lo muestra en palabras", async () => {
      const { user } = renderPantalla(<NewClinicPage />, { sesion: crea, rutas: rutas() });
      await screen.findByLabelText("Nombre");
      await confirmarHorario(user);
      expect(await screen.findByText("Horario listo para crear la clínica.")).toBeInTheDocument();
      expect(screen.getByText("Lunes:")).toBeInTheDocument();
      expect(screen.queryByText("Todavía no confirmaste ningún horario.")).not.toBeInTheDocument();
    });
  });

  describe("anticipación mínima", () => {
    it("nada fuera de 0 a 10080 ni con decimales llega a la API: lo frena el navegador o la propia pantalla", async () => {
      const { api, user } = renderPantalla(<NewClinicPage />, { sesion: crea, rutas: rutas() });
      await llenarObligatorio(user);
      await confirmarHorario(user);
      const campo = screen.getByLabelText(/Anticipación mínima/);
      expect(campo).toHaveAttribute("min", "0");
      expect(campo).toHaveAttribute("max", "10080");
      expect(campo).toHaveAttribute("step", "1");
      for (const malo of ["10081", "1.5", "-1"]) {
        await user.clear(campo);
        await user.type(campo, malo);
        await user.click(screen.getByRole("button", { name: "Crear clínica" }));
      }
      // Vacío sí pasa el navegador: lo frena la pantalla, con un mensaje.
      await user.clear(campo);
      await user.click(screen.getByRole("button", { name: "Crear clínica" }));
      expect(await screen.findByText(/La anticipación mínima tiene que ser un número entero/)).toBeInTheDocument();
      expect(api.de("POST /platform/clinics")).toHaveLength(0);
    });

    it("el valor por defecto es 60 y 0 (sin mínimo) es válido", async () => {
      const { api, user } = renderPantalla(<NewClinicPage />, { sesion: crea, rutas: rutas({ "POST /platform/clinics": { clinic: { id: "c9" } } }) });
      expect(await screen.findByLabelText(/Anticipación mínima/)).toHaveValue(60);
      await llenarObligatorio(user);
      await confirmarHorario(user);
      await user.clear(screen.getByLabelText(/Anticipación mínima/));
      await user.type(screen.getByLabelText(/Anticipación mínima/), "0");
      await user.click(screen.getByRole("button", { name: "Crear clínica" }));
      await screen.findByText('Clínica "Clínica Nueva" creada.');
      expect(api.de("POST /platform/clinics")[0].cuerpo).toMatchObject({ minLeadMinutes: 0 });
    });
  });

  describe("crear", () => {
    it("manda los datos con el horario, no manda los opcionales vacíos y lleva al detalle de la clínica", async () => {
      const { api, user } = renderPantalla(pantalla(), { sesion: crea, rutas: rutas({ "POST /platform/clinics": { clinic: { id: "c9" } } }) });
      await llenarObligatorio(user);
      await user.type(screen.getByLabelText("WhatsApp WABA ID"), "waba-1");
      await user.type(screen.getByLabelText("Email del primer admin (opcional)"), "admin@nueva.test");
      await user.type(screen.getByLabelText("Nombre del primer admin"), "Admin Nuevo");
      await user.click(screen.getByLabelText("País"));
      await user.click(await screen.findByRole("option", { name: "México" }));
      await user.click(screen.getByLabelText("Zona horaria"));
      await user.click(await screen.findByRole("option", { name: "America/Mexico_City" }));
      await confirmarHorario(user);
      await user.click(screen.getByRole("button", { name: "Crear clínica" }));

      expect(await screen.findByText('Clínica "Clínica Nueva" creada.')).toBeInTheDocument();
      expect(api.de("POST /platform/clinics")[0].cuerpo).toEqual({
        name: "Clínica Nueva",
        email: "hola@nueva.test",
        whatsappPhoneNumberId: "123456789",
        whatsappWabaId: "waba-1",
        whatsappToken: "EAAtoken",
        timezone: "America/Mexico_City",
        country: "MX",
        workingHours: [{ weekday: "lunes", startMinute: 540, endMinute: 1080 }],
        services: "Limpieza",
        minLeadMinutes: 60,
        adminEmail: "admin@nueva.test",
        adminName: "Admin Nuevo",
      });
      await waitFor(() => expect(screen.getByTestId("ubicacion")).toHaveTextContent("/platform/clinics/c9"));
    });

    it("muestra el rechazo del servidor (número ya en uso) sin navegar", async () => {
      const { user } = renderPantalla(pantalla(), {
        sesion: crea,
        rutas: rutas({ "POST /platform/clinics": { status: 409, body: { error: "Ese número de WhatsApp ya lo tiene otra clínica" } } }),
      });
      await llenarObligatorio(user);
      await confirmarHorario(user);
      await user.click(screen.getByRole("button", { name: "Crear clínica" }));
      expect((await screen.findAllByText("Ese número de WhatsApp ya lo tiene otra clínica")).length).toBeGreaterThan(0);
      expect(screen.getByTestId("ubicacion")).toHaveTextContent("/");
      expect(screen.getByLabelText("Nombre")).toHaveValue("Clínica Nueva");
    });
  });

  describe("traer datos de Google", () => {
    const SUGERENCIA = {
      name: "Dental Sonrisa",
      address: "Av. Reforma 100",
      phone: "5555551234",
      website: "https://sonrisa.test",
      hours: [{ weekday: "martes", startMinute: 600, endMinute: 900 }],
      countryCode: "MX",
      timezone: "America/Tijuana",
    };

    it("sin link avisa y no llama a Google", async () => {
      const { api, user } = renderPantalla(<NewClinicPage />, { sesion: crea, rutas: rutas({ "POST /platform/google-business/preview": SUGERENCIA }) });
      await user.click(await screen.findByRole("button", { name: "Traer datos de Google" }));
      expect(await screen.findByText("Pega primero el link de Google de la clínica.")).toBeInTheDocument();
      expect(api.de("POST /platform/google-business/preview")).toHaveLength(0);
    });

    it("completa el formulario, prellena el horario y el país si está cargado", async () => {
      const { api, user } = renderPantalla(<NewClinicPage />, { sesion: crea, rutas: rutas({ "POST /platform/google-business/preview": SUGERENCIA }) });
      await user.type(await screen.findByLabelText(/Link de la clínica en Google/), "  https://share.google/abc ");
      await user.click(screen.getByRole("button", { name: "Traer datos de Google" }));
      expect(await screen.findByText(/Datos de Google cargados en el formulario/)).toBeInTheDocument();
      expect(api.de("POST /platform/google-business/preview")[0].cuerpo).toEqual({ url: "https://share.google/abc" });
      expect(screen.getByLabelText("Nombre")).toHaveValue("Dental Sonrisa");
      expect(screen.getByLabelText("Dirección")).toHaveValue("Av. Reforma 100");
      expect(screen.getByLabelText("Teléfono de contacto")).toHaveValue("5555551234");
      expect(screen.getByLabelText("País")).toHaveTextContent("México");
      expect(screen.getByLabelText("Zona horaria")).toHaveTextContent("America/Tijuana");
      // El horario de Google llega al editor y ya cuenta como el de la clínica (se puede ajustar antes de crear).
      expect(within(screen.getAllByText("Martes", { selector: "span" })[0].parentElement!).getByDisplayValue("10:00")).toBeInTheDocument();
      expect(screen.getByText("Martes:")).toBeInTheDocument();
      expect(screen.queryByText("Todavía no confirmaste ningún horario.")).not.toBeInTheDocument();
    });

    it("un país que no está cargado en la plataforma no se elige (rompería el selector y el alta)", async () => {
      const { user } = renderPantalla(<NewClinicPage />, {
        sesion: crea,
        rutas: rutas({ "POST /platform/google-business/preview": { ...SUGERENCIA, countryCode: "BR", timezone: "America/Sao_Paulo" } }),
      });
      await user.type(await screen.findByLabelText(/Link de la clínica en Google/), "https://share.google/abc");
      await user.click(screen.getByRole("button", { name: "Traer datos de Google" }));
      await screen.findByText(/Datos de Google cargados/);
      expect(screen.getByLabelText("País")).not.toHaveTextContent("Brasil");
      expect(screen.getByLabelText("Zona horaria")).not.toHaveTextContent("Sao_Paulo");
      expect(screen.getByLabelText("Nombre")).toHaveValue("Dental Sonrisa");
    });

    it("si Google no encuentra el negocio muestra el motivo", async () => {
      const { user } = renderPantalla(<NewClinicPage />, {
        sesion: crea,
        rutas: rutas({ "POST /platform/google-business/preview": { status: 404, body: { error: "No se encontró el negocio" } } }),
      });
      await user.type(await screen.findByLabelText(/Link de la clínica en Google/), "https://share.google/xxx");
      await user.click(screen.getByRole("button", { name: "Traer datos de Google" }));
      expect(await screen.findByText("No se encontró el negocio")).toBeInTheDocument();
    });
  });
});
