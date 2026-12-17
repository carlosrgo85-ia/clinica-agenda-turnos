// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { EscalationsPage } from "./EscalationsPage";
import { renderPantalla, usuario } from "../test/render";
import type { Pedido } from "../test/fake-api";

const BASE = "/dashboard/clinics/c1";

const URGENCIA = {
  id: "e1",
  patientName: "Ana Torres",
  patientPhone: "5215500000001",
  motivo: "urgencia",
  mensaje: "Me duele mucho una muela",
  creadaEn: "2030-06-17T15:00:00.000Z",
  atendidaEn: null,
  atendidaPor: null,
  avisadaPorMail: true,
};
const SIN_AVISO = { ...URGENCIA, id: "e2", patientName: null, patientPhone: "5215500000002", motivo: "otro", mensaje: "Quiero hablar con alguien", avisadaPorMail: false };
const ATENDIDA = { ...URGENCIA, id: "e3", patientName: "Beto Ruiz", motivo: "consulta_de_tercero", atendidaEn: "2030-06-17T16:00:00.000Z", atendidaPor: "Dra. Gómez" };

const gestiona = usuario({ permissions: ["derivaciones.ver", "derivaciones.gestionar"] });
const soloVer = usuario({ permissions: ["derivaciones.ver"] });

function respuesta(derivaciones: unknown[]) {
  return { derivaciones, pendientes: derivaciones.length };
}

describe("Por atender", () => {
  it("lista las derivaciones con su motivo, quién escribió y qué dijo", async () => {
    renderPantalla(<EscalationsPage />, {
      sesion: soloVer,
      rutas: { [`GET ${BASE}/escalations`]: respuesta([URGENCIA, SIN_AVISO]) },
    });
    const fila = (await screen.findByText("Ana Torres")).closest("tr")!;
    expect(within(fila).getByText("Urgencia")).toBeInTheDocument();
    expect(within(fila).getByText("5215500000001")).toBeInTheDocument();
    expect(within(fila).getByText("Me duele mucho una muela")).toBeInTheDocument();
    expect(within(fila).getByText("Pendiente")).toBeInTheDocument();
    // Sin nombre se dice «Sin nombre».
    expect(screen.getByText("Sin nombre")).toBeInTheDocument();
  });

  it("resalta la que nadie recibió por mail", async () => {
    renderPantalla(<EscalationsPage />, {
      sesion: soloVer,
      rutas: { [`GET ${BASE}/escalations`]: respuesta([URGENCIA, SIN_AVISO]) },
    });
    await screen.findByText("Ana Torres");
    // Solo la que no se avisó lleva la advertencia.
    expect(screen.getAllByText("No se pudo avisar por mail")).toHaveLength(1);
    const filaSinAviso = screen.getByText("Quiero hablar con alguien").closest("tr")!;
    expect(within(filaSinAviso).getByText("No se pudo avisar por mail")).toBeInTheDocument();
  });

  it("por defecto pide solo las pendientes; con la casilla pide también las atendidas", async () => {
    const { api, user } = renderPantalla(<EscalationsPage />, {
      sesion: soloVer,
      rutas: { [`GET ${BASE}/escalations`]: (p: Pedido) => respuesta(p.query.get("incluirResueltas") === "true" ? [URGENCIA, ATENDIDA] : [URGENCIA]) },
    });
    await screen.findByText("Ana Torres");
    expect(api.de(`GET ${BASE}/escalations`)[0].query.get("incluirResueltas")).toBe("false");
    expect(screen.queryByText("Beto Ruiz")).not.toBeInTheDocument();

    await user.click(screen.getByLabelText("Mostrar también las ya atendidas"));
    const fila = (await screen.findByText("Beto Ruiz")).closest("tr")!;
    expect(within(fila).getByText("Información de otra persona")).toBeInTheDocument();
    expect(within(fila).getByText("Atendida por Dra. Gómez")).toBeInTheDocument();
  });

  it("sin nada pendiente lo dice, y distingue cuando también se miran las atendidas", async () => {
    const { user } = renderPantalla(<EscalationsPage />, {
      sesion: soloVer,
      rutas: { [`GET ${BASE}/escalations`]: respuesta([]) },
    });
    expect(await screen.findByText("No hay nada por atender")).toBeInTheDocument();
    await user.click(screen.getByLabelText("Mostrar también las ya atendidas"));
    expect(await screen.findByText("No hay nada registrado")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<EscalationsPage />, {
      sesion: soloVer,
      rutas: { [`GET ${BASE}/escalations`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : respuesta([URGENCIA])) },
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Ana Torres")).toBeInTheDocument();
  });

  describe("marcar atendida", () => {
    it("quien solo puede ver no tiene el botón", async () => {
      renderPantalla(<EscalationsPage />, { sesion: soloVer, rutas: { [`GET ${BASE}/escalations`]: respuesta([URGENCIA]) } });
      await screen.findByText("Ana Torres");
      expect(screen.queryByRole("button", { name: "Marcar atendida" })).not.toBeInTheDocument();
    });

    it("«Marcar atendida» avisa y vuelve a cargar la lista", async () => {
      let atendida = false;
      const { api, user } = renderPantalla(<EscalationsPage />, {
        sesion: gestiona,
        rutas: {
          [`GET ${BASE}/escalations`]: () => respuesta(atendida ? [] : [URGENCIA]),
          [`PUT ${BASE}/escalations/e1/resolve`]: () => {
            atendida = true;
            return {};
          },
        },
      });
      await user.click(await screen.findByRole("button", { name: "Marcar atendida" }));
      expect(await screen.findByText("Marcado como atendido.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/escalations/e1/resolve`)).toHaveLength(1);
      expect(await screen.findByText("No hay nada por atender")).toBeInTheDocument();
    });

    it("una atendida se puede reabrir", async () => {
      const { api, user } = renderPantalla(<EscalationsPage />, {
        sesion: gestiona,
        rutas: {
          [`GET ${BASE}/escalations`]: respuesta([ATENDIDA]),
          [`PUT ${BASE}/escalations/e3/reopen`]: {},
        },
      });
      await user.click(await screen.findByLabelText("Mostrar también las ya atendidas"));
      await user.click(await screen.findByRole("button", { name: "Reabrir" }));
      expect(await screen.findByText("Se reabrió el caso.")).toBeInTheDocument();
      await waitFor(() => expect(api.de(`PUT ${BASE}/escalations/e3/reopen`)).toHaveLength(1));
    });

    it("si falla muestra el motivo", async () => {
      const { user } = renderPantalla(<EscalationsPage />, {
        sesion: gestiona,
        rutas: {
          [`GET ${BASE}/escalations`]: respuesta([URGENCIA]),
          [`PUT ${BASE}/escalations/e1/resolve`]: { status: 404, body: { error: "La derivación ya no existe" } },
        },
      });
      await user.click(await screen.findByRole("button", { name: "Marcar atendida" }));
      expect(await screen.findByText("La derivación ya no existe")).toBeInTheDocument();
    });
  });
});
