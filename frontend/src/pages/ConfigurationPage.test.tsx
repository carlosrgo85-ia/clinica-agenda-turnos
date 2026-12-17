// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { ConfigurationPage } from "./ConfigurationPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

const PAISES = [{ id: "MX", name: "México" }, { id: "AR", name: "Argentina" }];

function salud(over: Record<string, unknown> = {}) {
  return { clinicName: "Clínica Demo", ok: false, country: null, paisesSoportados: PAISES, issues: [], ...over };
}

const SIN_HORARIO = {
  code: "sin_horario_de_atencion",
  severidad: "bloqueante",
  mensaje: "No hay horario de atención cargado.",
  accion: "Cárgalo en Horarios.",
};
const FERIADOS = {
  code: "feriados_sin_cargar",
  severidad: "advertencia",
  mensaje: "Faltan cargar los feriados.",
  accion: "Revísalos en Feriados.",
};

const edita = usuario({ permissions: ["configuracion.ver", "configuracion.editar"] });
const soloVer = usuario({ permissions: ["configuracion.ver"] });

describe("Configuración", () => {
  it("si todo está bien lo dice con el nombre de la clínica", async () => {
    renderPantalla(<ConfigurationPage />, { sesion: soloVer, rutas: { [`GET ${BASE}/config-health`]: salud({ ok: true, country: "MX" }) } });
    expect(await screen.findByText("La configuración de Clínica Demo está completa.")).toBeInTheDocument();
  });

  it("la tarjeta de la membresía aparece solo con el permiso de membresía", async () => {
    const membresia = {
      cobrable: true, pasarelaConfigurada: true, suscrita: true, estado: "al_corriente", tarjeta: null, pagadoHasta: null, primerFalloEn: null, proximoCorteEnDias: null,
      monto: { importe: 800, moneda: "MXN", periodo: "mensual" },
    };
    const rutas = { [`GET ${BASE}/config-health`]: salud({ ok: true }), [`GET ${BASE}/billing`]: membresia } as never;
    const con = renderPantalla(<ConfigurationPage />, { sesion: usuario({ permissions: ["configuracion.ver", "membresia.ver"] }), rutas });
    expect(await screen.findByRole("heading", { name: "Membresía de Pontic" })).toBeInTheDocument();
    expect(con.api.de(`GET ${BASE}/billing`)).toHaveLength(1);
  });

  it("sin el permiso de membresía no se muestra ni se consulta", async () => {
    const { api } = renderPantalla(<ConfigurationPage />, { sesion: soloVer, rutas: { [`GET ${BASE}/config-health`]: salud({ ok: true }) } });
    await screen.findByText(/está completa/);
    expect(screen.queryByRole("heading", { name: "Membresía de Pontic" })).not.toBeInTheDocument();
    expect(api.de(`GET ${BASE}/billing`)).toHaveLength(0);
  });

  it("cada pendiente se muestra con su gravedad, qué pasa y a dónde ir a resolverlo", async () => {
    renderPantalla(<ConfigurationPage />, {
      sesion: soloVer,
      rutas: {
        [`GET ${BASE}/config-health`]: salud({
          issues: [SIN_HORARIO, FERIADOS, { code: "calendario_revocado", severidad: "bloqueante", mensaje: "Un calendario perdió el acceso.", accion: "Reconéctalo." }],
        }),
      },
    });
    const horario = (await screen.findByText("No hay horario de atención cargado.")).closest(".card")!;
    expect(within(horario as HTMLElement).getByText("Acción requerida")).toBeInTheDocument();
    expect(within(horario as HTMLElement).getByText("Cárgalo en Horarios.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ir a Horarios" })).toHaveAttribute("href", "/working-hours");

    const feriados = screen.getByText("Faltan cargar los feriados.").closest(".card")! as HTMLElement;
    expect(within(feriados).getByText("Pendiente")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ir a Feriados" })).toHaveAttribute("href", "/holidays");
    expect(screen.getByRole("link", { name: "Reconectar en Calendarios" })).toHaveAttribute("href", "/calendars");
  });

  it("un pendiente sin pantalla propia (el país) no ofrece un enlace", async () => {
    renderPantalla(<ConfigurationPage />, {
      sesion: soloVer,
      rutas: { [`GET ${BASE}/config-health`]: salud({ issues: [{ code: "sin_pais_configurado", severidad: "advertencia", mensaje: "Falta el país.", accion: "Elígelo arriba." }] }) },
    });
    await screen.findByText("Falta el país.");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<ConfigurationPage />, {
      sesion: soloVer,
      rutas: { [`GET ${BASE}/config-health`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : salud({ ok: true })) },
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText(/está completa/)).toBeInTheDocument();
  });

  describe("país de la clínica", () => {
    it("quien solo puede ver lee el país sin poder cambiarlo", async () => {
      renderPantalla(<ConfigurationPage />, { sesion: soloVer, rutas: { [`GET ${BASE}/config-health`]: salud({ country: "MX" }) } });
      expect(await screen.findByText("México")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Guardar" })).not.toBeInTheDocument();
    });

    it("sin país configurado dice «Sin configurar»", async () => {
      renderPantalla(<ConfigurationPage />, { sesion: soloVer, rutas: { [`GET ${BASE}/config-health`]: salud() } });
      expect(await screen.findByText("Sin configurar")).toBeInTheDocument();
    });

    it("quien edita elige el país y guarda; «Guardar» espera a que haya uno", async () => {
      const { api, user } = renderPantalla(<ConfigurationPage />, {
        sesion: edita,
        rutas: { [`GET ${BASE}/config-health`]: salud(), [`PUT ${BASE}/country`]: {} },
      });
      const guardar = await screen.findByRole("button", { name: "Guardar" });
      expect(guardar).toBeDisabled();
      await user.click(screen.getByRole("combobox"));
      await user.click(await screen.findByRole("option", { name: "Argentina" }));
      await user.click(guardar);
      expect(await screen.findByText("País guardado.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/country`)[0].cuerpo).toEqual({ country: "AR" });
    });

    it("el país ya cargado viene elegido", async () => {
      renderPantalla(<ConfigurationPage />, { sesion: edita, rutas: { [`GET ${BASE}/config-health`]: salud({ country: "MX" }) } });
      expect(await screen.findByRole("button", { name: "Guardar" })).toBeEnabled();
    });

    it("si el servidor lo rechaza muestra el motivo", async () => {
      const { user } = renderPantalla(<ConfigurationPage />, {
        sesion: edita,
        rutas: { [`GET ${BASE}/config-health`]: salud({ country: "MX" }), [`PUT ${BASE}/country`]: { status: 400, body: { error: "País no soportado" } } },
      });
      await user.click(await screen.findByRole("button", { name: "Guardar" }));
      expect(await screen.findByText("País no soportado")).toBeInTheDocument();
    });
  });
});
