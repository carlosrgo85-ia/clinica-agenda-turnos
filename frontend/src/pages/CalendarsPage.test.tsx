// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { CalendarsPage } from "./CalendarsPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

const GOOGLE = { id: "g1", email: "clinica@gmail.com", scope: "calendar.events", revokedAt: null, createdAt: "2030-01-01T10:00:00.000Z" };

function profesional(over: Record<string, unknown> = {}) {
  return {
    id: "pr1",
    name: "Dra. Gómez",
    googleCalendarId: null,
    calendarProvider: "google",
    blockSyncEnabled: false,
    googleAccount: null,
    microsoftAccount: null,
    calendarioEfectivo: null,
    proveedorEfectivo: "google",
    credencial: "servicio",
    ...over,
  };
}

function datos(over: Record<string, unknown> = {}) {
  return {
    conectarCuentaUrl: "https://app.test/oauth/google/start?clinicId=c1",
    oauthDisponible: true,
    conectarMicrosoftUrl: "https://app.test/oauth/microsoft/start?clinicId=c1",
    microsoftDisponible: true,
    cuentasConectadas: [GOOGLE],
    cuentasMicrosoft: [],
    sharedCalendarId: null,
    sharedCalendarProvider: "google",
    sharedCalendarAccount: null,
    sharedCalendarMicrosoftAccount: null,
    modo: "por_profesional",
    profesionales: [profesional()],
    ...over,
  };
}

const edita = usuario({ permissions: ["calendarios.ver", "calendarios.editar"] });
const soloVer = usuario({ permissions: ["calendarios.ver"] });

function rutas(d: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return { [`GET ${BASE}/calendars`]: datos(d), ...extra } as never;
}

describe("Calendarios", () => {
  it("lista las cuentas conectadas con su proveedor y estado", async () => {
    renderPantalla(<CalendarsPage />, { sesion: soloVer, rutas: rutas({ cuentasMicrosoft: [{ id: "m1", email: "doc@outlook.com", scope: "Calendars.ReadWrite", revokedAt: "2030-06-01T10:00:00.000Z", createdAt: "2030-01-01T10:00:00.000Z" }] }) });
    const google = (await screen.findByText("clinica@gmail.com")).closest("tr")!;
    expect(within(google).getByText("Google")).toBeInTheDocument();
    expect(within(google).getByText("Activa")).toBeInTheDocument();
    const outlook = screen.getByText("doc@outlook.com").closest("tr")!;
    expect(within(outlook).getByText("Microsoft")).toBeInTheDocument();
    expect(within(outlook).getByText("Revocada")).toBeInTheDocument();
  });

  it("una cuenta con el acceso caído se avisa con fuerza y ofrece reconectar", async () => {
    renderPantalla(<CalendarsPage />, { sesion: edita, rutas: rutas({ cuentasConectadas: [{ ...GOOGLE, revokedAt: "2030-06-01T10:00:00.000Z" }] }) });
    expect(await screen.findByRole("alert")).toHaveTextContent("Hay una cuenta con el acceso caído.");
    const reconectar = screen.getByRole("link", { name: "Reconectar" });
    expect(reconectar).toHaveAttribute("href", "https://app.test/oauth/google/start?clinicId=c1");
  });

  it("sin cuentas revocadas no hay alerta", async () => {
    renderPantalla(<CalendarsPage />, { sesion: edita, rutas: rutas() });
    await screen.findByText("clinica@gmail.com");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("si la plataforma no tiene configurada la conexión lo dice y no ofrece conectar", async () => {
    renderPantalla(<CalendarsPage />, {
      sesion: edita,
      rutas: rutas({ oauthDisponible: false, microsoftDisponible: false, conectarCuentaUrl: null, conectarMicrosoftUrl: null, cuentasConectadas: [] }),
    });
    expect(await screen.findByText(/La conexión con calendarios no está disponible por el momento/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Conectar/ })).not.toBeInTheDocument();
  });

  it("quien edita ve los dos botones de conectar; quien solo ve, ninguno", async () => {
    const a = renderPantalla(<CalendarsPage />, { sesion: edita, rutas: rutas() });
    expect(await screen.findByRole("link", { name: /Conectar Google Calendar/ })).toHaveAttribute("href", expect.stringContaining("/oauth/google/start"));
    expect(screen.getByRole("link", { name: /Conectar Microsoft 365/ })).toBeInTheDocument();
    a.unmount();
    renderPantalla(<CalendarsPage />, { sesion: soloVer, rutas: rutas() });
    await screen.findByText("clinica@gmail.com");
    expect(screen.queryByRole("link", { name: /Conectar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Desconectar" })).not.toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<CalendarsPage />, {
      sesion: edita,
      rutas: rutas({}, { [`GET ${BASE}/calendars`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : datos()) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("clinica@gmail.com")).toBeInTheDocument();
  });

  describe("desconectar una cuenta", () => {
    it("pide confirmación y borra por proveedor y cuenta", async () => {
      const { api, user } = renderPantalla(<CalendarsPage />, { sesion: edita, rutas: rutas({}, { [`DELETE ${BASE}/google-accounts/g1`]: { status: 204 } }) });
      await user.click(within((await screen.findByText("clinica@gmail.com")).closest("tr")!).getByRole("button", { name: "Desconectar" }));
      expect(await screen.findByText("¿Desconectar clinica@gmail.com?")).toBeInTheDocument();
      expect(api.llamadas.filter((l) => l.metodo === "DELETE")).toHaveLength(0);
      await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Desconectar" }));
      expect(await screen.findByText("Cuenta desconectada.")).toBeInTheDocument();
      expect(api.de(`DELETE ${BASE}/google-accounts/g1`)).toHaveLength(1);
    });

    it("una cuenta de Microsoft va por su propia ruta", async () => {
      const { api, user } = renderPantalla(<CalendarsPage />, {
        sesion: edita,
        rutas: rutas({ cuentasConectadas: [], cuentasMicrosoft: [{ id: "m1", email: "doc@outlook.com", scope: "x", revokedAt: null, createdAt: "2030-01-01T10:00:00.000Z" }] }, { [`DELETE ${BASE}/microsoft-accounts/m1`]: { status: 204 } }),
      });
      await user.click(within((await screen.findByText("doc@outlook.com")).closest("tr")!).getByRole("button", { name: "Desconectar" }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Desconectar" }));
      await screen.findByText("Cuenta desconectada.");
      expect(api.de(`DELETE ${BASE}/microsoft-accounts/m1`)).toHaveLength(1);
    });

    it("cancelar no desconecta nada", async () => {
      const { api, user } = renderPantalla(<CalendarsPage />, { sesion: edita, rutas: rutas() });
      await user.click(within((await screen.findByText("clinica@gmail.com")).closest("tr")!).getByRole("button", { name: "Desconectar" }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancelar" }));
      expect(api.llamadas.filter((l) => l.metodo === "DELETE")).toEqual([]);
    });
  });

  describe("calendario compartido", () => {
    it("desactivado por defecto; el interruptor solo muestra el selector, no guarda nada", async () => {
      const { api, user } = renderPantalla(<CalendarsPage />, { sesion: edita, rutas: rutas() });
      await screen.findByText("Desactivado");
      await user.click(screen.getAllByRole("switch")[0]);
      expect(await screen.findByText("Pendiente de guardar")).toBeInTheDocument();
      expect(screen.getByText(/Elige una cuenta y un calendario, y guarda para activarlo/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
      expect(api.llamadas.filter((l) => l.metodo === "PUT")).toEqual([]);
    });

    it("elige cuenta y calendario y recién al guardar manda el PUT con la credencial", async () => {
      const { api, user } = renderPantalla(<CalendarsPage />, {
        sesion: edita,
        rutas: rutas({}, {
          [`GET ${BASE}/google-accounts/g1/calendars`]: { calendarios: [{ id: "cal-1", summary: "Agenda de la clínica" }] },
          [`PUT ${BASE}/calendars/shared`]: {},
        }),
      });
      await screen.findByText("Desactivado");
      await user.click(screen.getAllByRole("switch")[0]);
      await user.click(screen.getByLabelText("Cuenta"));
      await user.click(await screen.findByRole("option", { name: /clinica@gmail.com · Google/ }));
      await user.click(screen.getByLabelText("Calendario de esa cuenta"));
      await user.click(await screen.findByRole("option", { name: "Agenda de la clínica" }));
      expect(api.llamadas.filter((l) => l.metodo === "PUT")).toEqual([]);
      await user.click(screen.getByRole("button", { name: "Guardar" }));
      expect(await screen.findByText("Calendario compartido guardado.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/calendars/shared`)[0].cuerpo).toEqual({ sharedCalendarId: "cal-1", provider: "google", googleAccountId: "g1" });
    });

    it("activado muestra la cuenta actual, y apagarlo manda null", async () => {
      const { api, user } = renderPantalla(<CalendarsPage />, {
        sesion: edita,
        rutas: rutas({ modo: "compartido", sharedCalendarId: "cal-1", sharedCalendarAccount: { id: "g1", email: "clinica@gmail.com" } }, {
          [`GET ${BASE}/google-accounts/g1/calendars`]: { calendarios: [{ id: "cal-1", summary: "Agenda" }] },
          [`PUT ${BASE}/calendars/shared`]: {},
        }),
      });
      expect(await screen.findByText("Activado")).toBeInTheDocument();
      expect(screen.getByText(/Cuenta actual: clinica@gmail.com · Google/)).toBeInTheDocument();
      await user.click(screen.getAllByRole("switch")[0]);
      expect(await screen.findByText("Calendario compartido desactivado.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/calendars/shared`)[0].cuerpo).toEqual({ sharedCalendarId: null });
    });

    it("quien solo puede ver no puede cambiar el modo", async () => {
      renderPantalla(<CalendarsPage />, { sesion: soloVer, rutas: rutas() });
      await screen.findByText("Desactivado");
      expect(screen.getAllByRole("switch")[0]).toBeDisabled();
    });
  });

  describe("por profesional", () => {
    it("muestra el calendario efectivo y con qué credencial se accede", async () => {
      renderPantalla(<CalendarsPage />, {
        sesion: soloVer,
        rutas: rutas({
          profesionales: [
            profesional({ id: "pr1", name: "Dra. Gómez", calendarioEfectivo: "gomez@cal", credencial: "oauth", googleAccount: { id: "g1", email: "clinica@gmail.com" } }),
            profesional({ id: "pr2", name: "Dr. Ruiz" }),
            profesional({ id: "pr3", name: "Dra. Soto", calendarProvider: "microsoft", proveedorEfectivo: "microsoft", credencial: "sin_cuenta", calendarioEfectivo: "soto@outlook" }),
          ],
        }),
      });
      const gomez = (await screen.findByText("Dra. Gómez")).closest("tr")!;
      expect(within(gomez).getByText("gomez@cal")).toBeInTheDocument();
      expect(within(gomez).getByText("Google · OAuth")).toBeInTheDocument();
      const ruiz = screen.getByText("Dr. Ruiz").closest("tr")!;
      expect(within(ruiz).getByText("sin enlazar")).toBeInTheDocument();
      expect(within(ruiz).getByText("Google · Cuenta de servicio")).toBeInTheDocument();
      expect(within(screen.getByText("Dra. Soto").closest("tr")!).getByText("Sin cuenta conectada")).toBeInTheDocument();
    });

    it("con el calendario compartido activo los de cada profesional quedan bloqueados", async () => {
      renderPantalla(<CalendarsPage />, {
        sesion: edita,
        rutas: rutas({ modo: "compartido", sharedCalendarId: "cal-1", sharedCalendarAccount: { id: "g1", email: "clinica@gmail.com" } }, { [`GET ${BASE}/google-accounts/g1/calendars`]: { calendarios: [] } }),
      });
      expect(await screen.findByText("El calendario compartido manda mientras esté activado.")).toBeInTheDocument();
      const fila = screen.getByText("Dra. Gómez").closest("tr")!;
      expect(within(fila).getByRole("switch")).toBeDisabled();
      expect(within(fila).queryByRole("button", { name: "Elegir calendario" })).not.toBeInTheDocument();
    });

    it("el interruptor de importar bloqueos manda solo ese campo", async () => {
      const { api, user } = renderPantalla(<CalendarsPage />, { sesion: edita, rutas: rutas({}, { [`PUT ${BASE}/professionals/pr1/calendar`]: {} }) });
      const fila = (await screen.findByText("Dra. Gómez")).closest("tr")!;
      await user.click(within(fila).getByRole("switch"));
      await screen.findByText("Dra. Gómez");
      await waitFor(() => expect(api.de(`PUT ${BASE}/professionals/pr1/calendar`)).toHaveLength(1));
      expect(api.de(`PUT ${BASE}/professionals/pr1/calendar`)[0].cuerpo).toEqual({ blockSyncEnabled: true });
    });

    it("elegir calendario para un profesional guarda calendario y credencial", async () => {
      const { api, user } = renderPantalla(<CalendarsPage />, {
        sesion: edita,
        rutas: rutas({}, {
          [`GET ${BASE}/google-accounts/g1/calendars`]: { calendarios: [{ id: "gomez@cal", summary: "Gómez" }] },
          [`PUT ${BASE}/professionals/pr1/calendar`]: {},
        }),
      });
      await user.click(within((await screen.findByText("Dra. Gómez")).closest("tr")!).getByRole("button", { name: "Elegir calendario" }));
      const dialogo = await screen.findByRole("dialog");
      await user.click(within(dialogo).getByLabelText("Cuenta"));
      await user.click(await screen.findByRole("option", { name: /clinica@gmail.com · Google/ }));
      await user.click(within(dialogo).getByLabelText("Calendario de esa cuenta"));
      await user.click(await screen.findByRole("option", { name: "Gómez" }));
      await user.click(within(dialogo).getByRole("button", { name: "Guardar" }));
      expect(await screen.findByText("Calendario guardado.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/professionals/pr1/calendar`)[0].cuerpo).toEqual({ googleCalendarId: "gomez@cal", provider: "google", googleAccountId: "g1" });
    });

    it("una cuenta revocada no se ofrece para elegir calendario", async () => {
      const { user } = renderPantalla(<CalendarsPage />, {
        sesion: edita,
        rutas: rutas({ cuentasConectadas: [GOOGLE, { ...GOOGLE, id: "g2", email: "vieja@gmail.com", revokedAt: "2030-06-01T10:00:00.000Z" }] }),
      });
      await user.click(within((await screen.findByText("Dra. Gómez")).closest("tr")!).getByRole("button", { name: "Elegir calendario" }));
      await user.click(within(await screen.findByRole("dialog")).getByLabelText("Cuenta"));
      expect(await screen.findByRole("option", { name: /clinica@gmail.com/ })).toBeInTheDocument();
      expect(screen.queryByRole("option", { name: /vieja@gmail.com/ })).not.toBeInTheDocument();
    });

    it("quien solo puede ver no elige calendarios", async () => {
      renderPantalla(<CalendarsPage />, { sesion: soloVer, rutas: rutas() });
      await screen.findByText("Dra. Gómez");
      expect(screen.queryByRole("button", { name: "Elegir calendario" })).not.toBeInTheDocument();
    });
  });
});

