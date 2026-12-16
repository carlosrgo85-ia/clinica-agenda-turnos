// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { AuditPage } from "./AuditPage";
import { renderPantalla, usuario } from "../test/render";
import type { Pedido } from "../test/fake-api";

function registro(over: Record<string, unknown> = {}) {
  return {
    id: "a1",
    occurredAt: "2030-06-17T15:00:00.000Z",
    userEmail: "ana@clinica.test",
    userName: "Ana Pérez",
    clinicId: "c1",
    origin: "panel",
    origenEtiqueta: "Panel",
    action: "appointment.cancel",
    etiqueta: "Canceló una cita",
    method: "PUT",
    route: "/dashboard/clinics/:clinicId/appointments/:id/cancel",
    resourceType: "appointment",
    resourceId: "cita-1",
    outcome: "ok",
    statusCode: 200,
    ip: "10.0.0.5",
    details: { motivo: "paciente" },
    ...over,
  };
}

const sesion = usuario({ clinicId: null, permissions: ["auditoria.ver"] });

function rutas(registros: unknown[] = [registro()], siguiente: string | null = null) {
  return { "GET /platform/audit": { registros, siguiente } } as never;
}

describe("Auditoría", () => {
  it("lista quién hizo qué, cuándo, con qué resultado y desde qué IP", async () => {
    renderPantalla(<AuditPage />, { sesion, rutas: rutas() });
    const fila = (await screen.findByText("Canceló una cita")).closest("tr")!;
    expect(within(fila).getByText("Ana Pérez")).toBeInTheDocument();
    expect(within(fila).getByText("ana@clinica.test")).toBeInTheDocument();
    expect(within(fila).getByText(/appointment.cancel · appointment cita-1/)).toBeInTheDocument();
    expect(within(fila).getByText("motivo: paciente")).toBeInTheDocument();
    expect(within(fila).getByText("Correcto")).toBeInTheDocument();
    expect(within(fila).getByText("10.0.0.5")).toBeInTheDocument();
  });

  it("lo que hizo el asistente o un proceso se lee como tal, no como «sin sesión»", async () => {
    renderPantalla(<AuditPage />, {
      sesion,
      rutas: rutas([
        registro({ id: "a2", userEmail: null, userName: null, origin: "whatsapp", origenEtiqueta: "Asistente (WhatsApp)", etiqueta: "Creó la ficha" }),
        registro({ id: "a3", userEmail: null, userName: null, origin: "sistema", origenEtiqueta: "Sistema", etiqueta: "Mandó un recordatorio" }),
        registro({ id: "a4", userEmail: null, userName: null, origin: "panel", etiqueta: "Intento sin entrar", outcome: "denegado", statusCode: 401 }),
      ]),
    });
    await screen.findByText("Creó la ficha");
    expect(within(screen.getByText("Creó la ficha").closest("tr")!).getByText("Asistente (WhatsApp)")).toBeInTheDocument();
    expect(within(screen.getByText("Mandó un recordatorio").closest("tr")!).getByText("Sistema")).toBeInTheDocument();
    const denegado = screen.getByText("Intento sin entrar").closest("tr")!;
    expect(within(denegado).getByText("Sin sesión")).toBeInTheDocument();
    expect(within(denegado).getByText("Denegado")).toBeInTheDocument();
    expect(within(denegado).getByText("401")).toBeInTheDocument();
  });

  it("una operación hecha por una persona vía el asistente dice «vía …»", async () => {
    renderPantalla(<AuditPage />, { sesion, rutas: rutas([registro({ origin: "whatsapp", origenEtiqueta: "Asistente (WhatsApp)" })]) });
    expect(await screen.findByText("vía Asistente (WhatsApp)")).toBeInTheDocument();
  });

  it("sin registros lo dice", async () => {
    renderPantalla(<AuditPage />, { sesion, rutas: rutas([]) });
    expect(await screen.findByText("Sin registros")).toBeInTheDocument();
  });

  it("si la API falla muestra el error", async () => {
    renderPantalla(<AuditPage />, { sesion, rutas: { "GET /platform/audit": { status: 403, body: { error: "Solo para administradores de plataforma" } } } as never });
    expect(await screen.findByText("Solo para administradores de plataforma")).toBeInTheDocument();
  });

  describe("filtros", () => {
    it("al entrar pide 50 sin filtros", async () => {
      const { api } = renderPantalla(<AuditPage />, { sesion, rutas: rutas() });
      await screen.findByText("Canceló una cita");
      expect(Object.fromEntries(api.de("GET /platform/audit")[0].query)).toEqual({ limit: "50" });
    });

    it("usuario, acción, resultado y origen viajan en la consulta (con pausa y recortados)", async () => {
      const { api, user } = renderPantalla(<AuditPage />, { sesion, rutas: rutas() });
      await screen.findByText("Canceló una cita");
      const antes = api.de("GET /platform/audit").length;
      await user.type(screen.getByLabelText("Usuario (email)"), "  ana@clinica.test ");
      await user.type(screen.getByLabelText("Acción"), "login");
      await user.selectOptions(screen.getByLabelText("Resultado"), "denegado");
      await user.selectOptions(screen.getByLabelText("Origen"), "whatsapp");
      await waitFor(() => {
        const q = api.de("GET /platform/audit").at(-1)!.query;
        expect(Object.fromEntries(q)).toEqual({ limit: "50", usuario: "ana@clinica.test", accion: "login", resultado: "denegado", origen: "whatsapp" });
      });
      // No pide en cada tecla: muchas teclas, pocas consultas.
      expect(api.de("GET /platform/audit").length - antes).toBeLessThan(8);
    });

    it("las fechas viajan en formato ISO", async () => {
      const { api, user } = renderPantalla(<AuditPage />, { sesion, rutas: rutas() });
      await screen.findByText("Canceló una cita");
      await user.type(screen.getByLabelText("Desde"), "01/06/2030");
      await user.type(screen.getByLabelText("Hasta"), "30/06/2030");
      await waitFor(() => {
        const q = api.de("GET /platform/audit").at(-1)!.query;
        expect(q.get("desde")).toBe("2030-06-01");
        expect(q.get("hasta")).toBe("2030-06-30");
      });
    });
  });

  describe("ver más", () => {
    it("sin más páginas no ofrece el botón", async () => {
      renderPantalla(<AuditPage />, { sesion, rutas: rutas([registro()], null) });
      await screen.findByText("Canceló una cita");
      expect(screen.queryByRole("button", { name: "Ver más" })).not.toBeInTheDocument();
    });

    it("pide la página siguiente con el cursor y la suma a la lista", async () => {
      const { api, user } = renderPantalla(<AuditPage />, {
        sesion,
        rutas: { "GET /platform/audit": (p: Pedido) => (p.query.get("before") === "cursor-1" ? { registros: [registro({ id: "a9", etiqueta: "Entró al sistema" })], siguiente: null } : { registros: [registro()], siguiente: "cursor-1" }) } as never,
      });
      await user.click(await screen.findByRole("button", { name: "Ver más" }));
      expect(await screen.findByText("Entró al sistema")).toBeInTheDocument();
      expect(screen.getByText("Canceló una cita")).toBeInTheDocument();
      expect(api.de("GET /platform/audit").at(-1)!.query.get("before")).toBe("cursor-1");
      expect(screen.queryByRole("button", { name: "Ver más" })).not.toBeInTheDocument();
    });
  });
});
