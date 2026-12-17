// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { RolesPage } from "./RolesPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";
const PERMISOS = [
  { id: "usuarios.ver", description: "Ver usuarios", group: "Usuarios" },
  { id: "usuarios.crear", description: "Crear usuarios", group: "Usuarios" },
  { id: "citas.ver", description: "Ver citas", group: "Citas" },
];
const ROLES = [
  { id: "r1", name: "Admin de clínica", description: null, isSystem: true, permissions: PERMISOS.map((permission) => ({ permission })) },
  { id: "r2", name: "Recepción", description: "Atiende el mostrador", isSystem: false, permissions: [{ permission: PERMISOS[2] }] },
];
const sesion = usuario({ permissions: ["roles.ver", "roles.crear", "roles.editar"] });

function rutas(over: Record<string, unknown> = {}) {
  return { [`GET ${BASE}/roles`]: ROLES, [`GET ${BASE}/permissions`]: PERMISOS, ...over } as never;
}

describe("Roles", () => {
  it("lista los roles con cuántos permisos tienen, y marca el de sistema", async () => {
    renderPantalla(<RolesPage />, { sesion, rutas: rutas() });
    const admin = (await screen.findByText("Admin de clínica")).closest("tr")!;
    expect(within(admin).getByText("Sistema")).toBeInTheDocument();
    expect(within(admin).getByText("3")).toBeInTheDocument();
    // El de sistema no se puede borrar.
    expect(within(admin).queryByRole("button", { name: "Borrar" })).not.toBeInTheDocument();

    const recepcion = screen.getByText("Recepción").closest("tr")!;
    expect(within(recepcion).getByText("1")).toBeInTheDocument();
    expect(within(recepcion).getByRole("button", { name: "Borrar" })).toBeInTheDocument();
  });

  it("el formulario agrupa los permisos por tema", async () => {
    renderPantalla(<RolesPage />, { sesion, rutas: rutas() });
    await screen.findByText("Recepción");
    expect(screen.getByRole("heading", { name: "Usuarios" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Citas" })).toBeInTheDocument();
    expect(screen.getByLabelText("Ver usuarios")).not.toBeChecked();
  });

  it("sin roles invita a crear el primero", async () => {
    renderPantalla(<RolesPage />, { sesion, rutas: rutas({ [`GET ${BASE}/roles`]: [] }) });
    expect(await screen.findByText("Todavía no hay roles")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<RolesPage />, {
      sesion,
      rutas: rutas({ [`GET ${BASE}/roles`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : ROLES) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Recepción")).toBeInTheDocument();
  });

  describe("crear un rol", () => {
    it("manda nombre, descripción y los permisos marcados, y limpia el formulario", async () => {
      const { api, user } = renderPantalla(<RolesPage />, {
        sesion,
        rutas: rutas({ [`POST ${BASE}/roles`]: { id: "r3" } }),
      });
      await screen.findByText("Recepción");
      await user.type(screen.getByLabelText("Nombre"), "Auditor");
      await user.type(screen.getByLabelText("Descripción"), "Solo mira");
      await user.click(screen.getByLabelText("Ver usuarios"));
      await user.click(screen.getByLabelText("Ver citas"));
      await user.click(screen.getByRole("button", { name: "Crear rol" }));

      expect(await screen.findByText('Rol "Auditor" creado.')).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/roles`)[0].cuerpo).toEqual({
        name: "Auditor",
        description: "Solo mira",
        permissionIds: ["usuarios.ver", "citas.ver"],
      });
      await waitFor(() => expect(screen.getByLabelText("Nombre")).toHaveValue(""));
      expect(screen.getByLabelText("Ver usuarios")).not.toBeChecked();
    });

    it("sin descripción no la manda", async () => {
      const { api, user } = renderPantalla(<RolesPage />, { sesion, rutas: rutas({ [`POST ${BASE}/roles`]: { id: "r3" } }) });
      await screen.findByText("Recepción");
      await user.type(screen.getByLabelText("Nombre"), "Auditor");
      await user.click(screen.getByRole("button", { name: "Crear rol" }));
      await screen.findByText('Rol "Auditor" creado.');
      expect(api.de(`POST ${BASE}/roles`)[0].cuerpo).toEqual({ name: "Auditor", permissionIds: [] });
    });

    it("muestra el rechazo del servidor y conserva lo escrito", async () => {
      const { user } = renderPantalla(<RolesPage />, {
        sesion,
        rutas: rutas({ [`POST ${BASE}/roles`]: { status: 409, body: { error: "Ya existe un rol con ese nombre" } } }),
      });
      await screen.findByText("Recepción");
      await user.type(screen.getByLabelText("Nombre"), "Recepción");
      await user.click(screen.getByRole("button", { name: "Crear rol" }));
      expect((await screen.findAllByText("Ya existe un rol con ese nombre")).length).toBeGreaterThan(0);
      expect(screen.getByLabelText("Nombre")).toHaveValue("Recepción");
    });
  });

  describe("borrar un rol", () => {
    it("pide confirmación y recién entonces borra", async () => {
      const { api, user } = renderPantalla(<RolesPage />, { sesion, rutas: rutas({ [`DELETE ${BASE}/roles/r2`]: { status: 204 } }) });
      const fila = (await screen.findByText("Recepción")).closest("tr")!;
      await user.click(within(fila).getByRole("button", { name: "Borrar" }));
      expect(await screen.findByText('¿Borrar el rol "Recepción"?')).toBeInTheDocument();
      expect(api.de(`DELETE ${BASE}/roles/r2`)).toHaveLength(0);
      await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Borrar" }));
      expect(await screen.findByText('Rol "Recepción" borrado.')).toBeInTheDocument();
      expect(api.de(`DELETE ${BASE}/roles/r2`)).toHaveLength(1);
    });

    it("cancelar no manda nada", async () => {
      const { api, user } = renderPantalla(<RolesPage />, { sesion, rutas: rutas() });
      const fila = (await screen.findByText("Recepción")).closest("tr")!;
      await user.click(within(fila).getByRole("button", { name: "Borrar" }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancelar" }));
      expect(api.llamadas.filter((l) => l.metodo === "DELETE")).toEqual([]);
    });

    it("si el servidor no deja borrarlo (rol en uso) muestra el motivo", async () => {
      const { user } = renderPantalla(<RolesPage />, {
        sesion,
        rutas: rutas({ [`DELETE ${BASE}/roles/r2`]: { status: 409, body: { error: "Hay usuarios con este rol" } } }),
      });
      const fila = (await screen.findByText("Recepción")).closest("tr")!;
      await user.click(within(fila).getByRole("button", { name: "Borrar" }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Borrar" }));
      expect(await screen.findByText("Hay usuarios con este rol")).toBeInTheDocument();
    });
  });
});
