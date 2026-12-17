// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { PlansPage } from "./PlansPage";
import { renderPantalla, usuario } from "../test/render";

const CATALOGO = [
  { id: "recordatorio_2h", description: "Recordatorio 2 horas antes" },
  { id: "seguimiento_post_visita", description: "Seguimiento post-consulta" },
];

const PLANES = [
  { id: "plan_base", name: "Base", description: null, isSystem: true, features: [], clinicas: 3, precios: { cargados: 1, paisesActivos: 2 } },
  { id: "plan_plus", name: "Plus", description: "Todo incluido", isSystem: false, features: ["recordatorio_2h", "seguimiento_post_visita"], clinicas: 0, precios: { cargados: 0, paisesActivos: 2 } },
  { id: "plan_uso", name: "Con clínicas", description: null, isSystem: false, features: ["recordatorio_2h"], clinicas: 2, precios: { cargados: 2, paisesActivos: 2 } },
];

const PRECIOS = {
  filas: [
    { countryId: "MX", countryName: "México", currency: "MXN", countryActive: true, clinicas: 2, mensual: { amount: "1000.00", updatedAt: "2030-06-01T10:00:00.000Z" }, anual: null },
    { countryId: "AR", countryName: "Argentina", currency: "ARS", countryActive: false, clinicas: 1, mensual: null, anual: { amount: "9000.00", updatedAt: "2030-06-01T10:00:00.000Z" } },
  ],
};

const edita = usuario({ clinicId: null, permissions: ["planes.ver", "planes.editar"] });
const soloVer = usuario({ clinicId: null, permissions: ["planes.ver"] });

function rutas(extra: Record<string, unknown> = {}) {
  return { "GET /platform/plans": PLANES, "GET /platform/plan-features": CATALOGO, ...extra } as never;
}

describe("Planes", () => {
  it("lista cada plan con cuántas funcionalidades tiene, cuántos precios cargó y cuántas clínicas lo usan", async () => {
    renderPantalla(<PlansPage />, { sesion: soloVer, rutas: rutas() });
    const base = (await screen.findByText("Base")).closest("tr")!;
    expect(within(base).getByText("Sistema")).toBeInTheDocument();
    expect(within(base).getByText("1 de 2 país(es)")).toBeInTheDocument();
    expect(within(base).getByText("3")).toBeInTheDocument();
    expect(within(screen.getByText("Plus").closest("tr")!).getByText("0 de 2 país(es)")).toBeInTheDocument();
  });

  it("un usuario de una clínica no tiene acceso", async () => {
    renderPantalla(<PlansPage />, { sesion: usuario({ clinicId: "c1", permissions: ["planes.ver"] }), rutas: rutas() });
    expect(await screen.findByText(/Esta pantalla es de plataforma/)).toBeInTheDocument();
  });

  it("sin planes invita a crear el primero", async () => {
    renderPantalla(<PlansPage />, { sesion: soloVer, rutas: rutas({ "GET /platform/plans": [] }) });
    expect(await screen.findByText("Todavía no hay planes")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<PlansPage />, {
      sesion: soloVer,
      rutas: rutas({ "GET /platform/plans": () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : PLANES) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Base")).toBeInTheDocument();
  });

  describe("permisos", () => {
    it("quien solo puede ver no tiene formulario, ni editar ni borrar, pero sí ve los precios", async () => {
      renderPantalla(<PlansPage />, { sesion: soloVer, rutas: rutas() });
      await screen.findByText("Base");
      expect(screen.queryByRole("heading", { name: "Nuevo plan" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Borrar" })).not.toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: "Precios" })).toHaveLength(3);
    });

    it("un plan de sistema no se puede borrar", async () => {
      renderPantalla(<PlansPage />, { sesion: edita, rutas: rutas() });
      const base = (await screen.findByText("Base")).closest("tr")!;
      expect(within(base).queryByRole("button", { name: "Borrar" })).not.toBeInTheDocument();
      expect(within(screen.getByText("Plus").closest("tr")!).getByRole("button", { name: "Borrar" })).toBeInTheDocument();
    });
  });

  describe("crear y editar", () => {
    it("crea con las funcionalidades marcadas (la descripción vacía no viaja)", async () => {
      const { api, user } = renderPantalla(<PlansPage />, { sesion: edita, rutas: rutas({ "POST /platform/plans": { id: "plan_nuevo" } }) });
      await screen.findByText("Base");
      await user.type(screen.getByLabelText("Nombre"), "Premium");
      await user.click(screen.getByLabelText("Seguimiento post-consulta"));
      await user.click(screen.getByRole("button", { name: "Crear plan" }));
      expect(await screen.findByText('Plan "Premium" creado.')).toBeInTheDocument();
      expect(api.de("POST /platform/plans")[0].cuerpo).toEqual({ name: "Premium", features: ["seguimiento_post_visita"] });
      expect(screen.getByLabelText("Nombre")).toHaveValue("");
    });

    it("editar trae lo guardado y manda un PUT con la descripción vacía como null", async () => {
      const { api, user } = renderPantalla(<PlansPage />, { sesion: edita, rutas: rutas({ "PUT /platform/plans/plan_plus": {} }) });
      await user.click(within((await screen.findByText("Plus")).closest("tr")!).getByRole("button", { name: "Editar" }));
      expect(screen.getByRole("heading", { name: "Editar plan" })).toBeInTheDocument();
      expect(screen.getByLabelText("Nombre")).toHaveValue("Plus");
      expect(screen.getByLabelText("Descripción")).toHaveValue("Todo incluido");
      expect(screen.getByLabelText("Recordatorio 2 horas antes")).toBeChecked();
      await user.clear(screen.getByLabelText("Descripción"));
      await user.click(screen.getByLabelText("Recordatorio 2 horas antes"));
      await user.click(screen.getByRole("button", { name: "Guardar cambios" }));
      expect(await screen.findByText('Plan "Plus" actualizado.')).toBeInTheDocument();
      expect(api.de("PUT /platform/plans/plan_plus")[0].cuerpo).toEqual({ name: "Plus", description: null, features: ["seguimiento_post_visita"] });
    });

    it("«Cancelar edición» vuelve al formulario de alta sin mandar nada", async () => {
      const { api, user } = renderPantalla(<PlansPage />, { sesion: edita, rutas: rutas() });
      await user.click(within((await screen.findByText("Plus")).closest("tr")!).getByRole("button", { name: "Editar" }));
      await user.click(screen.getByRole("button", { name: "Cancelar edición" }));
      expect(screen.getByRole("heading", { name: "Nuevo plan" })).toBeInTheDocument();
      expect(api.llamadas.filter((l) => l.metodo !== "GET")).toEqual([]);
    });

    it("muestra el rechazo del servidor y conserva lo escrito", async () => {
      const { user } = renderPantalla(<PlansPage />, {
        sesion: edita,
        rutas: rutas({ "POST /platform/plans": { status: 409, body: { error: "Ya existe un plan con ese nombre" } } }),
      });
      await screen.findByText("Base");
      await user.type(screen.getByLabelText("Nombre"), "Base");
      await user.click(screen.getByRole("button", { name: "Crear plan" }));
      expect((await screen.findAllByText("Ya existe un plan con ese nombre")).length).toBeGreaterThan(0);
      expect(screen.getByLabelText("Nombre")).toHaveValue("Base");
    });
  });

  describe("borrar", () => {
    it("pide confirmación y borra uno sin clínicas", async () => {
      const { api, user } = renderPantalla(<PlansPage />, { sesion: edita, rutas: rutas({ "DELETE /platform/plans/plan_plus": { status: 204 } }) });
      await user.click(within((await screen.findByText("Plus")).closest("tr")!).getByRole("button", { name: "Borrar" }));
      expect(await screen.findByText('¿Borrar el plan "Plus"?')).toBeInTheDocument();
      expect(api.llamadas.filter((l) => l.metodo === "DELETE")).toHaveLength(0);
      await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Borrar" }));
      expect(await screen.findByText('Plan "Plus" borrado.')).toBeInTheDocument();
    });

    it("uno que usan clínicas lo avisa y deja el botón de confirmar bloqueado", async () => {
      const { api, user } = renderPantalla(<PlansPage />, { sesion: edita, rutas: rutas() });
      await user.click(within((await screen.findByText("Con clínicas")).closest("tr")!).getByRole("button", { name: "Borrar" }));
      const aviso = await screen.findByRole("alertdialog");
      expect(within(aviso).getByText(/No se puede: 2 clínica\(s\) lo están usando/)).toBeInTheDocument();
      expect(within(aviso).getByRole("button", { name: "Borrar" })).toBeDisabled();
      expect(api.llamadas.filter((l) => l.metodo === "DELETE")).toHaveLength(0);
    });
  });

  describe("precios de lista", () => {
    async function abrirPrecios(user: ReturnType<typeof renderPantalla>["user"], plan = "Base") {
      await user.click(within((await screen.findByText(plan)).closest("tr")!).getByRole("button", { name: "Precios" }));
      return screen.findByRole("dialog");
    }

    it("deja claro que cambiar el precio de lista no le cambia nada a las clínicas que ya están", async () => {
      const { user } = renderPantalla(<PlansPage />, { sesion: edita, rutas: rutas({ "GET /platform/plans/plan_base/prices": PRECIOS }) });
      const dialogo = await abrirPrecios(user);
      expect(within(dialogo).getByText(/no le cambia el precio a ninguna clínica que ya esté/)).toBeInTheDocument();
    });

    it("muestra un país por fila con sus dos periodicidades; un país desactivado se marca", async () => {
      const { user } = renderPantalla(<PlansPage />, { sesion: soloVer, rutas: rutas({ "GET /platform/plans/plan_base/prices": PRECIOS }) });
      const dialogo = await abrirPrecios(user);
      expect(await within(dialogo).findByLabelText("Precio mensual en México")).toHaveValue("1000.00");
      expect(within(dialogo).getByLabelText("Precio anual en México")).toHaveValue("");
      expect(within(dialogo).getByLabelText("Precio anual en Argentina")).toHaveValue("9000.00");
      expect(within(dialogo).getByText("País desactivado")).toBeInTheDocument();
      // Solo lectura: sin botones de guardar.
      expect(within(dialogo).queryByRole("button", { name: "Guardar" })).not.toBeInTheDocument();
      expect(within(dialogo).getByLabelText("Precio mensual en México")).toBeDisabled();
    });

    it("sin países activos lo explica", async () => {
      const { user } = renderPantalla(<PlansPage />, { sesion: edita, rutas: rutas({ "GET /platform/plans/plan_base/prices": { filas: [] } }) });
      const dialogo = await abrirPrecios(user);
      expect(await within(dialogo).findByText(/No hay países activos/)).toBeInTheDocument();
    });

    it("guardar un precio nuevo manda solo la celda que cambió y avisa que las clínicas siguen con el suyo", async () => {
      const { api, user } = renderPantalla(<PlansPage />, {
        sesion: edita,
        rutas: rutas({ "GET /platform/plans/plan_base/prices": PRECIOS, "PUT /platform/plans/plan_base/prices/:pais/:periodo": {} }),
      });
      const dialogo = await abrirPrecios(user);
      const anual = await within(dialogo).findByLabelText("Precio anual en México");
      await user.type(anual, "10000");
      await user.click(within(within(dialogo).getByLabelText("Precio mensual en México").closest("tr")!).getByRole("button", { name: "Guardar" }));
      expect(await screen.findByText(/Las clínicas que ya estaban siguen con el suyo/)).toBeInTheDocument();
      const puts = api.llamadas.filter((l) => l.metodo === "PUT");
      expect(puts).toHaveLength(1);
      expect(puts[0].ruta).toBe("/platform/plans/plan_base/prices/MX/anual");
      expect(puts[0].cuerpo).toEqual({ amount: "10000" });
    });

    it("vaciar una celda BORRA el precio (no lo guarda en cero) y avisa si hay clínicas que lo usaban de referencia", async () => {
      const { api, user } = renderPantalla(<PlansPage />, {
        sesion: edita,
        rutas: rutas({ "GET /platform/plans/plan_base/prices": PRECIOS, "DELETE /platform/plans/plan_base/prices/:pais/:periodo": { clinicasSinReferencia: 2 } }),
      });
      const dialogo = await abrirPrecios(user);
      await user.clear(await within(dialogo).findByLabelText("Precio mensual en México"));
      await user.click(within(within(dialogo).getByLabelText("Precio mensual en México").closest("tr")!).getByRole("button", { name: "Guardar" }));
      expect(await screen.findByText(/2 clínica\(s\) siguen pagando el suyo, ahora sin referencia/)).toBeInTheDocument();
      expect(api.llamadas.filter((l) => l.metodo === "DELETE")[0].ruta).toBe("/platform/plans/plan_base/prices/MX/mensual");
      expect(api.llamadas.filter((l) => l.metodo === "PUT")).toEqual([]);
    });

    it("sin cambios en la fila no manda nada y lo dice", async () => {
      const { api, user } = renderPantalla(<PlansPage />, { sesion: edita, rutas: rutas({ "GET /platform/plans/plan_base/prices": PRECIOS }) });
      const dialogo = await abrirPrecios(user);
      const mensual = await within(dialogo).findByLabelText("Precio mensual en México");
      await user.click(within(mensual.closest("tr")!).getByRole("button", { name: "Guardar" }));
      expect(await screen.findByText("No había cambios en esa fila.")).toBeInTheDocument();
      expect(api.llamadas.filter((l) => l.metodo !== "GET")).toEqual([]);
    });

    it("si el servidor rechaza el precio muestra el motivo y recarga lo que quedó", async () => {
      const { api, user } = renderPantalla(<PlansPage />, {
        sesion: edita,
        rutas: rutas({ "GET /platform/plans/plan_base/prices": PRECIOS, "PUT /platform/plans/plan_base/prices/:pais/:periodo": { status: 400, body: { error: "El monto tiene que ser mayor a cero" } } }),
      });
      const dialogo = await abrirPrecios(user);
      const antes = api.de("GET /platform/plans/plan_base/prices").length;
      await user.type(await within(dialogo).findByLabelText("Precio anual en México"), "0");
      await user.click(within(within(dialogo).getByLabelText("Precio mensual en México").closest("tr")!).getByRole("button", { name: "Guardar" }));
      expect(await screen.findByText("El monto tiene que ser mayor a cero")).toBeInTheDocument();
      await waitFor(() => expect(api.de("GET /platform/plans/plan_base/prices").length).toBeGreaterThan(antes));
    });

    it("al guardar recarga la tabla de planes (cambió «precios cargados»)", async () => {
      const { api, user } = renderPantalla(<PlansPage />, {
        sesion: edita,
        rutas: rutas({ "GET /platform/plans/plan_base/prices": PRECIOS, "PUT /platform/plans/plan_base/prices/:pais/:periodo": {} }),
      });
      const dialogo = await abrirPrecios(user);
      const antes = api.de("GET /platform/plans").length;
      await user.type(await within(dialogo).findByLabelText("Precio anual en México"), "10000");
      await user.click(within(within(dialogo).getByLabelText("Precio mensual en México").closest("tr")!).getByRole("button", { name: "Guardar" }));
      await screen.findByText(/siguen con el suyo/);
      await waitFor(() => expect(api.de("GET /platform/plans").length).toBeGreaterThan(antes));
    });
  });
});
