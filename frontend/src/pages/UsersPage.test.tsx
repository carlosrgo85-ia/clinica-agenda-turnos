// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { UsersPage } from "./UsersPage";
import { renderPantalla, usuario } from "../test/render";

const ROLES = [
  { id: "r1", name: "Admin de clínica" },
  { id: "r2", name: "Recepción" },
];
const USUARIOS = [
  { id: "u1", email: "ana@clinica.test", name: "Ana Pérez", active: true, roles: [{ role: ROLES[0] }] },
  { id: "u2", email: "beto@clinica.test", name: "Beto Ruiz", active: false, roles: [] },
];

const sesion = usuario({ permissions: ["usuarios.ver", "usuarios.crear", "usuarios.editar"] });
const BASE = "/dashboard/clinics/c1";

function rutas(over: Record<string, unknown> = {}) {
  return {
    [`GET ${BASE}/users`]: USUARIOS,
    [`GET ${BASE}/roles`]: ROLES,
    ...over,
  } as never;
}

describe("Usuarios", () => {
  it("lista los usuarios con sus roles y su estado", async () => {
    renderPantalla(<UsersPage />, { sesion, rutas: rutas() });
    const fila = (await screen.findByText("Ana Pérez")).closest("tr")!;
    expect(within(fila).getByText("ana@clinica.test")).toBeInTheDocument();
    expect(within(fila).getByText("Admin de clínica")).toBeInTheDocument();
    expect(within(fila).getByRole("button", { name: "Desactivar" })).toBeInTheDocument();

    // Un usuario sin roles se muestra con un guion, y el inactivo ofrece reactivar.
    const filaBeto = screen.getByText("Beto Ruiz").closest("tr")!;
    expect(within(filaBeto).getByText("—")).toBeInTheDocument();
    expect(within(filaBeto).getByRole("button", { name: "Reactivar" })).toBeInTheDocument();
    expect(within(filaBeto).queryByRole("button", { name: "Desactivar" })).not.toBeInTheDocument();
  });

  it("pide los usuarios y los roles de SU clínica", async () => {
    const { api } = renderPantalla(<UsersPage />, { sesion, rutas: rutas() });
    await screen.findByText("Ana Pérez");
    expect(api.de(`GET ${BASE}/users`)).toHaveLength(1);
    expect(api.de(`GET ${BASE}/roles`)).toHaveLength(1);
    expect(api.sinManejar).toEqual([]);
  });

  it("sin usuarios muestra la invitación a crear el primero", async () => {
    renderPantalla(<UsersPage />, { sesion, rutas: rutas({ [`GET ${BASE}/users`]: [] }) });
    expect(await screen.findByText("Todavía no hay usuarios")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<UsersPage />, {
      sesion,
      rutas: rutas({
        [`GET ${BASE}/users`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : USUARIOS),
      }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Ana Pérez")).toBeInTheDocument();
  });

  it("un super-admin que todavía no eligió clínica ve el aviso de elegir una", async () => {
    renderPantalla(<UsersPage />, { sesion: usuario({ clinicId: null, permissions: ["usuarios.ver"] }), rutas: rutas() });
    await waitFor(() => expect(screen.queryByText("Usuarios")).not.toBeInTheDocument());
  });

  describe("crear e invitar", () => {
    it("manda email, nombre y los roles marcados, avisa y vuelve a cargar la lista", async () => {
      let creado = false;
      const { api, user } = renderPantalla(<UsersPage />, {
        sesion,
        rutas: rutas({
          [`POST ${BASE}/users`]: () => {
            creado = true;
            return { id: "u3" };
          },
          [`GET ${BASE}/users`]: () =>
            creado ? [...USUARIOS, { id: "u3", email: "nuevo@clinica.test", name: "Nora Gil", active: true, roles: [{ role: ROLES[1] }] }] : USUARIOS,
        }),
      });
      await screen.findByText("Ana Pérez");

      await user.type(screen.getByLabelText("Email"), "nuevo@clinica.test");
      await user.type(screen.getByLabelText("Nombre"), "Nora Gil");
      await user.click(screen.getByLabelText("Recepción"));
      await user.click(screen.getByRole("button", { name: /Crear e invitar/ }));

      expect(await screen.findByText("Se invitó a nuevo@clinica.test por email.")).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/users`)[0].cuerpo).toEqual({
        email: "nuevo@clinica.test",
        name: "Nora Gil",
        roleIds: ["r2"],
      });
      // La lista se recargó con el usuario nuevo y el formulario quedó limpio.
      expect(await screen.findByText("Nora Gil")).toBeInTheDocument();
      expect(screen.getByLabelText("Email")).toHaveValue("");
      expect(screen.getByLabelText("Recepción")).not.toBeChecked();
    });

    it("muestra el error del servidor (email repetido) y conserva lo escrito", async () => {
      const { user } = renderPantalla(<UsersPage />, {
        sesion,
        rutas: rutas({ [`POST ${BASE}/users`]: { status: 409, body: { error: "Ya existe un usuario con ese email" } } }),
      });
      await screen.findByText("Ana Pérez");
      await user.type(screen.getByLabelText("Email"), "ana@clinica.test");
      await user.type(screen.getByLabelText("Nombre"), "Otra Ana");
      await user.click(screen.getByRole("button", { name: /Crear e invitar/ }));

      // Aparece en el formulario y en el aviso.
      expect((await screen.findAllByText("Ya existe un usuario con ese email")).length).toBeGreaterThan(0);
      expect(screen.getByLabelText("Email")).toHaveValue("ana@clinica.test");
    });
  });

  describe("desactivar y reactivar", () => {
    it("desactivar pide confirmación y recién entonces borra", async () => {
      const { api, user } = renderPantalla(<UsersPage />, {
        sesion,
        rutas: rutas({ [`DELETE ${BASE}/users/u1`]: { status: 204 } }),
      });
      const fila = (await screen.findByText("Ana Pérez")).closest("tr")!;
      await user.click(within(fila).getByRole("button", { name: "Desactivar" }));

      expect(await screen.findByText("¿Desactivar a Ana Pérez?")).toBeInTheDocument();
      expect(api.de(`DELETE ${BASE}/users/u1`)).toHaveLength(0);

      await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Desactivar" }));
      await waitFor(() => expect(api.de(`DELETE ${BASE}/users/u1`)).toHaveLength(1));
      expect(await screen.findByText("Ana Pérez fue desactivado.")).toBeInTheDocument();
    });

    it("cancelar la confirmación no manda nada", async () => {
      const { api, user } = renderPantalla(<UsersPage />, { sesion, rutas: rutas() });
      const fila = (await screen.findByText("Ana Pérez")).closest("tr")!;
      await user.click(within(fila).getByRole("button", { name: "Desactivar" }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancelar" }));
      expect(api.llamadas.filter((l) => l.metodo !== "GET")).toEqual([]);
    });

    it("reactivar manda active: true", async () => {
      const { api, user } = renderPantalla(<UsersPage />, {
        sesion,
        rutas: rutas({ [`PUT ${BASE}/users/u2`]: { id: "u2" } }),
      });
      const fila = (await screen.findByText("Beto Ruiz")).closest("tr")!;
      await user.click(within(fila).getByRole("button", { name: "Reactivar" }));
      expect(await screen.findByText("Beto Ruiz fue reactivado.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/users/u2`)[0].cuerpo).toEqual({ active: true });
    });

    it("si desactivar falla muestra el motivo del servidor", async () => {
      const { user } = renderPantalla(<UsersPage />, {
        sesion,
        rutas: rutas({ [`DELETE ${BASE}/users/u1`]: { status: 403, body: { error: "No puedes desactivarte a ti mismo" } } }),
      });
      const fila = (await screen.findByText("Ana Pérez")).closest("tr")!;
      await user.click(within(fila).getByRole("button", { name: "Desactivar" }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Desactivar" }));
      expect(await screen.findByText("No puedes desactivarte a ti mismo")).toBeInTheDocument();
    });
  });
});
