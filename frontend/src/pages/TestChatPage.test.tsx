// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { TestChatPage } from "./TestChatPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

const sesion = usuario({ permissions: ["chat_pruebas.usar"] });

function conversacion(over: Record<string, unknown> = {}) {
  return { mensajes: [], citas: [], campana: null, ...over };
}

function decision(over: Record<string, unknown> = {}) {
  return {
    intent: "agendar",
    servicio: "Limpieza",
    fecha: "2030-06-20",
    hora: "10:00",
    profesional: null,
    pacienteDelTurno: null,
    pideHorarios: true,
    confirmo: false,
    derivar: false,
    motivoDerivar: null,
    pidioUbicacion: false,
    turnoAModificar: null,
    motivoCancelacion: null,
    esQueja: false,
    campanaMencionada: null,
    ...over,
  };
}

const CITA = { id: "t1", patient: "Prueba", service: "Limpieza", professional: "Dra. Gómez", room: "Sala 1", cuando: "20/06/2030 10:00", status: "confirmado" };

function rutas(inicial: unknown = conversacion(), extra: Record<string, unknown> = {}) {
  return { [`GET ${BASE}/test-chat`]: inicial, ...extra } as never;
}

describe("Chat de pruebas", () => {
  it("explica qué es real y qué no antes de escribir", async () => {
    renderPantalla(<TestChatPage />, { sesion, rutas: rutas() });
    expect(await screen.findByText("Es el asistente de verdad, pero nada sale a la calle.")).toBeInTheDocument();
    expect(screen.getByText(/Escribe como lo haría un paciente/)).toBeInTheDocument();
  });

  it("retoma la conversación de prueba que ya había, con las citas y la campaña reconocida", async () => {
    renderPantalla(<TestChatPage />, {
      sesion,
      rutas: rutas(conversacion({
        mensajes: [
          { role: "patient", content: "Hola, quiero una cita", at: "2030-06-17T10:00:00.000Z" },
          { role: "assistant", content: "Con gusto, ¿qué día?", at: "2030-06-17T10:00:05.000Z" },
        ],
        citas: [CITA],
        campana: { id: "k1", name: "Limpieza de verano" },
      })),
    });
    expect(await screen.findByText("Hola, quiero una cita")).toBeInTheDocument();
    expect(screen.getByText("Con gusto, ¿qué día?")).toBeInTheDocument();
    expect(screen.getByText("Limpieza de verano")).toBeInTheDocument();
    const fila = screen.getByText("Dra. Gómez").closest("tr")!;
    expect(within(fila).getByText("20/06/2030 10:00")).toBeInTheDocument();
    expect(within(fila).getByText("confirmado")).toBeInTheDocument();
  });

  it("si no se puede cargar la conversación avisa y deja empezar de cero", async () => {
    renderPantalla(<TestChatPage />, { sesion, rutas: rutas({ status: 500, body: { error: "Base caída" } }) });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    expect(await screen.findByLabelText("Mensaje")).toBeEnabled();
  });

  describe("enviar un mensaje", () => {
    it("manda el texto recortado, lo muestra, y muestra la respuesta, las notas y lo que entendió el asistente", async () => {
      const { api, user } = renderPantalla(<TestChatPage />, {
        sesion,
        rutas: rutas(conversacion(), {
          [`POST ${BASE}/test-chat`]: {
            respuestas: ["Claro, ¿qué día le queda mejor?"],
            notas: ["Al paciente real se le mandaría la presentación."],
            decisiones: [decision()],
            citas: [CITA],
          },
        }),
      });
      await user.type(await screen.findByLabelText("Mensaje"), "  Hola, quiero una limpieza ");
      await user.click(screen.getByRole("button", { name: /Enviar/ }));

      expect(await screen.findByText("Claro, ¿qué día le queda mejor?")).toBeInTheDocument();
      expect(screen.getByText("Hola, quiero una limpieza")).toBeInTheDocument();
      expect(screen.getByText("Al paciente real se le mandaría la presentación.")).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/test-chat`)[0].cuerpo).toEqual({ message: "Hola, quiero una limpieza" });
      // El campo queda limpio y aparece la cita creada.
      expect(screen.getByLabelText("Mensaje")).toHaveValue("");
      expect(await screen.findByText("Citas de esta prueba")).toBeInTheDocument();
      // Qué entendió el asistente, en frases cortas.
      expect(screen.getByText("Qué entendió el asistente")).toBeInTheDocument();
      expect(screen.getByText("Intención: Agendar")).toBeInTheDocument();
      expect(screen.getByText("Servicio: Limpieza")).toBeInTheDocument();
      expect(screen.getByText("Pidió consultar la agenda")).toBeInTheDocument();
    });

    it("Enter envía y Shift+Enter agrega un salto de línea", async () => {
      const { api, user } = renderPantalla(<TestChatPage />, {
        sesion,
        rutas: rutas(conversacion(), { [`POST ${BASE}/test-chat`]: { respuestas: ["Hola"], notas: [], decisiones: [], citas: [] } }),
      });
      const campo = await screen.findByLabelText("Mensaje");
      await user.type(campo, "uno{Shift>}{Enter}{/Shift}dos");
      expect(campo).toHaveValue("uno\ndos");
      expect(api.de(`POST ${BASE}/test-chat`)).toHaveLength(0);
      await user.keyboard("{Enter}");
      await waitFor(() => expect(api.de(`POST ${BASE}/test-chat`)).toHaveLength(1));
      expect(api.de(`POST ${BASE}/test-chat`)[0].cuerpo).toEqual({ message: "uno\ndos" });
    });

    it("no envía un mensaje vacío", async () => {
      const { api, user } = renderPantalla(<TestChatPage />, { sesion, rutas: rutas() });
      const enviar = await screen.findByRole("button", { name: /Enviar/ });
      expect(enviar).toBeDisabled();
      await user.type(screen.getByLabelText("Mensaje"), "   ");
      expect(enviar).toBeDisabled();
      expect(api.de(`POST ${BASE}/test-chat`)).toHaveLength(0);
    });

    it("mientras espera la respuesta no deja enviar otro y avisa que el asistente escribe", async () => {
      let soltar: (v: unknown) => void = () => {};
      const { api, user } = renderPantalla(<TestChatPage />, {
        sesion,
        rutas: rutas(conversacion(), { [`POST ${BASE}/test-chat`]: () => new Promise((r) => (soltar = r)) }),
      });
      await user.type(await screen.findByLabelText("Mensaje"), "Hola");
      await user.click(screen.getByRole("button", { name: /Enviar/ }));
      expect(await screen.findByText("El asistente está escribiendo…")).toBeInTheDocument();
      expect(screen.getByLabelText("Mensaje")).toBeDisabled();
      expect(screen.getByRole("button", { name: /Enviar/ })).toBeDisabled();
      expect(api.de(`POST ${BASE}/test-chat`)).toHaveLength(1);
      soltar({ respuestas: ["Hola"], notas: [], decisiones: [], citas: [] });
      await screen.findByText("Hola", { selector: "div[style*='flex-start']" }).catch(() => undefined);
      await waitFor(() => expect(screen.queryByText("El asistente está escribiendo…")).not.toBeInTheDocument());
    });

    it("si falla el turno lo dice dentro del chat (409: otro mensaje en curso)", async () => {
      const { user } = renderPantalla(<TestChatPage />, {
        sesion,
        rutas: rutas(conversacion(), { [`POST ${BASE}/test-chat`]: { status: 409, body: { error: "Ya hay un mensaje en curso" } } }),
      });
      await user.type(await screen.findByLabelText("Mensaje"), "Hola");
      await user.click(screen.getByRole("button", { name: /Enviar/ }));
      expect(await screen.findByText("⚠ Ya hay un mensaje en curso")).toBeInTheDocument();
      // Se puede volver a escribir.
      expect(screen.getByLabelText("Mensaje")).toBeEnabled();
    });

    it("cuando el mensaje trae una campaña, la muestra", async () => {
      let envio = false;
      const { user } = renderPantalla(<TestChatPage />, {
        sesion,
        rutas: rutas(conversacion(), {
          [`GET ${BASE}/test-chat`]: () => conversacion({ campana: envio ? { id: "k1", name: "Limpieza de verano" } : null }),
          [`POST ${BASE}/test-chat`]: () => {
            envio = true;
            return { respuestas: ["¡Claro!"], notas: [], decisiones: [], citas: [] };
          },
        }),
      });
      await user.type(await screen.findByLabelText("Mensaje"), "Vengo por la promo de verano");
      await user.click(screen.getByRole("button", { name: /Enviar/ }));
      expect(await screen.findByRole("status")).toHaveTextContent("Limpieza de verano");
    });
  });

  describe("reiniciar", () => {
    it("pide confirmación y recién entonces borra la conversación, las citas y la campaña", async () => {
      const { api, user } = renderPantalla(<TestChatPage />, {
        sesion,
        rutas: rutas(conversacion({ mensajes: [{ role: "patient", content: "Hola", at: "2030-06-17T10:00:00.000Z" }], citas: [CITA] }), {
          [`DELETE ${BASE}/test-chat`]: { status: 204 },
        }),
      });
      await screen.findByText("Hola");
      await user.click(screen.getByRole("button", { name: /Reiniciar/ }));
      expect(await screen.findByText("¿Reiniciar la conversación de prueba?")).toBeInTheDocument();
      expect(api.de(`DELETE ${BASE}/test-chat`)).toHaveLength(0);
      await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Reiniciar" }));
      expect(await screen.findByText("Conversación de prueba reiniciada.")).toBeInTheDocument();
      expect(screen.queryByText("Citas de esta prueba")).not.toBeInTheDocument();
      expect(screen.getByText(/Escribe como lo haría un paciente/)).toBeInTheDocument();
    });

    it("cancelar no borra nada", async () => {
      const { api, user } = renderPantalla(<TestChatPage />, { sesion, rutas: rutas() });
      await user.click(await screen.findByRole("button", { name: /Reiniciar/ }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancelar" }));
      expect(api.llamadas.filter((l) => l.metodo === "DELETE")).toEqual([]);
    });

    it("si falla muestra el motivo", async () => {
      const { user } = renderPantalla(<TestChatPage />, {
        sesion,
        rutas: rutas(conversacion(), { [`DELETE ${BASE}/test-chat`]: { status: 500, body: { error: "No se pudo borrar" } } }),
      });
      await user.click(await screen.findByRole("button", { name: /Reiniciar/ }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Reiniciar" }));
      expect(await screen.findByText("No se pudo borrar")).toBeInTheDocument();
    });
  });
});
