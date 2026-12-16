// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { ConversationsPage } from "./ConversationsPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

const PACIENTES = [
  { id: "p1", name: "Ana Torres", phone: "5215500000001", stage: "turno_agendado", updatedAt: "2030-06-17T15:00:00.000Z" },
  { id: "p2", name: null, phone: "5215500000002", stage: "interesado", updatedAt: "2030-06-16T10:00:00.000Z" },
];
const MENSAJES = [
  { id: "m1", role: "patient", content: "Hola, quiero una cita", createdAt: "2030-06-17T14:00:00.000Z" },
  { id: "m2", role: "assistant", content: "Con gusto, ¿qué día le queda mejor?", createdAt: "2030-06-17T14:01:00.000Z" },
];

const sesion = usuario({ permissions: ["conversaciones.ver"] });

describe("Conversaciones", () => {
  it("lista a los pacientes con su etapa y última actividad", async () => {
    renderPantalla(<ConversationsPage />, { sesion, rutas: { [`GET ${BASE}/conversations`]: PACIENTES } });
    const fila = (await screen.findByText("Ana Torres")).closest("tr")!;
    expect(within(fila).getByText("5215500000001")).toBeInTheDocument();
    // Sin nombre se muestra un guion.
    expect(within(screen.getByText("5215500000002").closest("tr")!).getByText("—")).toBeInTheDocument();
  });

  it("sin conversaciones lo dice", async () => {
    renderPantalla(<ConversationsPage />, { sesion, rutas: { [`GET ${BASE}/conversations`]: [] } });
    expect(await screen.findByText("Sin conversaciones todavía")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<ConversationsPage />, {
      sesion,
      rutas: { [`GET ${BASE}/conversations`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : PACIENTES) },
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Ana Torres")).toBeInTheDocument();
  });

  describe("abrir una conversación", () => {
    it("pide los mensajes de ESE teléfono (escapado) y los muestra en orden con quién habló", async () => {
      const { api, user } = renderPantalla(<ConversationsPage />, {
        sesion,
        rutas: {
          [`GET ${BASE}/conversations`]: PACIENTES,
          [`GET ${BASE}/conversations/:telefono`]: MENSAJES,
        },
      });
      await user.click((await screen.findByText("Ana Torres")).closest("tr")!);
      const panel = await screen.findByRole("dialog");
      expect(await within(panel).findByText("Hola, quiero una cita")).toBeInTheDocument();
      expect(within(panel).getByText("Con gusto, ¿qué día le queda mejor?")).toBeInTheDocument();
      expect(within(panel).getByText("Ana Torres")).toBeInTheDocument();
      expect(api.de(`GET ${BASE}/conversations/:telefono`)[0].params.telefono).toBe("5215500000001");
    });

    it("un paciente sin nombre se titula con su teléfono", async () => {
      const { user } = renderPantalla(<ConversationsPage />, {
        sesion,
        rutas: { [`GET ${BASE}/conversations`]: PACIENTES, [`GET ${BASE}/conversations/:telefono`]: [] },
      });
      await user.click((await screen.findByText("5215500000002")).closest("tr")!);
      const panel = await screen.findByRole("dialog");
      expect(within(panel).getByText("5215500000002")).toBeInTheDocument();
      expect(await within(panel).findByText("Sin mensajes.")).toBeInTheDocument();
    });

    it("si no se puede cargar la conversación lo dice dentro del panel", async () => {
      const { user } = renderPantalla(<ConversationsPage />, {
        sesion,
        rutas: {
          [`GET ${BASE}/conversations`]: PACIENTES,
          [`GET ${BASE}/conversations/:telefono`]: { status: 403, body: { error: "No tienes acceso a esta conversación" } },
        },
      });
      await user.click((await screen.findByText("Ana Torres")).closest("tr")!);
      expect(await within(await screen.findByRole("dialog")).findByText("No tienes acceso a esta conversación")).toBeInTheDocument();
    });

    it("la lista sigue disponible detrás del panel y se puede cerrar", async () => {
      const { user } = renderPantalla(<ConversationsPage />, {
        sesion,
        rutas: { [`GET ${BASE}/conversations`]: PACIENTES, [`GET ${BASE}/conversations/:telefono`]: MENSAJES },
      });
      await user.click((await screen.findByText("Ana Torres")).closest("tr")!);
      await screen.findByRole("dialog");
      await user.keyboard("{Escape}");
      await screen.findByText("Ana Torres");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });
});
