// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { PlatformGroupsPage } from "./PlatformGroupsPage";
import { renderPantalla, usuario } from "../test/render";
import { Ubicacion } from "../test/ubicacion";

const GRUPO = {
  id: "g1",
  name: "GrupoRL",
  additionalClinicDiscountPct: 30,
  clinics: [
    { id: "c1", name: "Sede Norte", active: true },
    { id: "c2", name: "Sede Sur", active: false },
  ],
  users: [
    { id: "u1", email: "dueno@rl.com", name: "Dueño RL", active: true, invitacionPendiente: false },
    { id: "u2", email: "baja@rl.com", name: "Ex Socio", active: false, invitacionPendiente: false },
    { id: "u3", email: "nuevo@rl.com", name: "Socio Nuevo", active: true, invitacionPendiente: true },
  ],
};
const CLINICAS = [
  { id: "c1", name: "Sede Norte", groupId: "g1" },
  { id: "c2", name: "Sede Sur", groupId: "g1" },
  { id: "c3", name: "Sede Libre", groupId: null },
];

const edita = usuario({ clinicId: null, permissions: ["clinicas.ver", "clinicas.editar", "clinicas.crear"] });
const soloVer = usuario({ clinicId: null, permissions: ["clinicas.ver"] });

function rutas(extra: Record<string, unknown> = {}) {
  return { "GET /platform/groups": [GRUPO], "GET /platform/clinics": CLINICAS, ...extra } as never;
}

describe("Grupos de clínicas (plataforma)", () => {
  it("muestra las clínicas en una tabla con su rol y su precio", async () => {
    renderPantalla(<PlatformGroupsPage />, { sesion: soloVer, rutas: rutas() });
    const tabla = await screen.findByRole("table", { name: "Clínicas de GrupoRL" });
    const norte = within(tabla).getByText("Sede Norte").closest("tr")!;
    expect(within(norte).getByText("Principal")).toBeInTheDocument();
    expect(within(norte).getByText("Precio normal")).toBeInTheDocument();
    const sur = within(tabla).getByText("Sede Sur").closest("tr")!;
    expect(within(sur).getByText("Adicional")).toBeInTheDocument();
    expect(within(sur).getByText("30 % de descuento")).toBeInTheDocument();
    expect(within(sur).getByText("Inactiva")).toBeInTheDocument();
    // Cada nombre lleva al detalle de la clínica.
    expect(within(norte).getByRole("link", { name: "Sede Norte" })).toHaveAttribute("href", "/platform/clinics/c1");
  });

  it("los usuarios del grupo también van en una tabla con su estado", async () => {
    renderPantalla(<PlatformGroupsPage />, { sesion: soloVer, rutas: rutas() });
    const tabla = await screen.findByRole("table", { name: "Usuarios de GrupoRL" });
    expect(within(within(tabla).getByText("Dueño RL").closest("tr")!).getByText("Activo")).toBeInTheDocument();
    expect(within(within(tabla).getByText("Ex Socio").closest("tr")!).getByText("Inactivo")).toBeInTheDocument();
  });

  it("distingue la invitación pendiente de un usuario activo", async () => {
    renderPantalla(<PlatformGroupsPage />, { sesion: soloVer, rutas: rutas() });
    const tabla = await screen.findByRole("table", { name: "Usuarios de GrupoRL" });
    expect(within(within(tabla).getByText("Socio Nuevo").closest("tr")!).getByText("Invitación pendiente")).toBeInTheDocument();
  });

  it("sin usuarios lo dice dentro de la tabla", async () => {
    renderPantalla(<PlatformGroupsPage />, { sesion: soloVer, rutas: rutas({ "GET /platform/groups": [{ ...GRUPO, users: [] }] }) });
    const tabla = await screen.findByRole("table", { name: "Usuarios de GrupoRL" });
    expect(within(tabla).getByText(/nadie entra a todas las clínicas/)).toBeInTheDocument();
  });

  it("quien solo puede ver no tiene Sacar, Agregar ni el alta de usuario", async () => {
    renderPantalla(<PlatformGroupsPage />, { sesion: soloVer, rutas: rutas() });
    await screen.findByRole("table", { name: "Clínicas de GrupoRL" });
    expect(screen.queryByRole("button", { name: "Sacar" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Agregar" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Crear usuario del grupo" })).not.toBeInTheDocument();
  });

  describe("agregar una clínica", () => {
    it("la fila de agregar es el pie de la misma tabla y solo ofrece clínicas sin grupo", async () => {
      const { user } = renderPantalla(<PlatformGroupsPage />, { sesion: edita, rutas: rutas() });
      const tabla = await screen.findByRole("table", { name: "Clínicas de GrupoRL" });
      const filas = within(tabla).getAllByRole("row");
      expect(within(filas[filas.length - 1]).getByRole("button", { name: "Agregar" })).toBeInTheDocument();
      await user.click(within(tabla).getByRole("combobox", { name: "Clínica a agregar" }));
      expect(await screen.findByRole("option", { name: "Sede Libre" })).toBeInTheDocument();
      expect(screen.queryByRole("option", { name: "Sede Norte" })).not.toBeInTheDocument();
    });

    it("agrega la elegida y recarga la lista", async () => {
      const { api, user } = renderPantalla(<PlatformGroupsPage />, { sesion: edita, rutas: rutas({ "PUT /platform/groups/g1/clinics/c3": {} }) });
      const tabla = await screen.findByRole("table", { name: "Clínicas de GrupoRL" });
      expect(within(tabla).getByRole("button", { name: "Agregar" })).toBeDisabled();
      await user.click(within(tabla).getByRole("combobox", { name: "Clínica a agregar" }));
      await user.click(await screen.findByRole("option", { name: "Sede Libre" }));
      await user.click(within(tabla).getByRole("button", { name: "Agregar" }));
      expect(await screen.findByText("Clínica agregada.")).toBeInTheDocument();
      expect(api.de("PUT /platform/groups/g1/clinics/c3")).toHaveLength(1);
      expect(api.de("GET /platform/groups").length).toBeGreaterThan(1);
    });
  });

  describe("sacar una clínica", () => {
    it("pide confirmación, explica qué pasa y no escribe nada hasta confirmar", async () => {
      const { api, user } = renderPantalla(<PlatformGroupsPage />, { sesion: edita, rutas: rutas({ "DELETE /platform/groups/g1/clinics/c2": {} }) });
      const tabla = await screen.findByRole("table", { name: "Clínicas de GrupoRL" });
      await user.click(within(within(tabla).getByText("Sede Sur").closest("tr")!).getByRole("button", { name: "Sacar" }));

      const dialogo = await screen.findByRole("alertdialog");
      expect(within(dialogo).getByText(/perderán el acceso a esta clínica al instante/)).toBeInTheDocument();
      expect(api.de("DELETE /platform/groups/g1/clinics/c2")).toHaveLength(0);

      await user.click(within(dialogo).getByRole("button", { name: "Cancelar" }));
      expect(api.de("DELETE /platform/groups/g1/clinics/c2")).toHaveLength(0);

      await user.click(within(within(tabla).getByText("Sede Sur").closest("tr")!).getByRole("button", { name: "Sacar" }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Sacar del grupo" }));
      expect(await screen.findByText("Sede Sur salió del grupo.")).toBeInTheDocument();
      expect(api.de("DELETE /platform/groups/g1/clinics/c2")).toHaveLength(1);
    });
  });

  describe("usuarios del grupo: reenviar, desactivar y activar", () => {
    const fila = (tabla: HTMLElement, nombre: string) => within(within(tabla).getByText(nombre).closest("tr")!);

    it("reenviar la invitación solo aparece a quien la tiene pendiente y la manda", async () => {
      const { api, user } = renderPantalla(<PlatformGroupsPage />, {
        sesion: edita,
        rutas: rutas({ "POST /platform/groups/g1/users/u3/invitation": {} }),
      });
      const tabla = await screen.findByRole("table", { name: "Usuarios de GrupoRL" });
      expect(fila(tabla, "Dueño RL").queryByRole("button", { name: "Reenviar invitación" })).not.toBeInTheDocument();
      expect(fila(tabla, "Ex Socio").queryByRole("button", { name: "Reenviar invitación" })).not.toBeInTheDocument();
      await user.click(fila(tabla, "Socio Nuevo").getByRole("button", { name: "Reenviar invitación" }));
      expect(await screen.findByText("Invitación reenviada a nuevo@rl.com.")).toBeInTheDocument();
      expect(api.de("POST /platform/groups/g1/users/u3/invitation")).toHaveLength(1);
    });

    it("si el correo no sale muestra el motivo del servidor", async () => {
      const { user } = renderPantalla(<PlatformGroupsPage />, {
        sesion: edita,
        rutas: rutas({ "POST /platform/groups/g1/users/u3/invitation": { status: 502, body: { error: "No se pudo enviar el correo." } } }),
      });
      const tabla = await screen.findByRole("table", { name: "Usuarios de GrupoRL" });
      await user.click(fila(tabla, "Socio Nuevo").getByRole("button", { name: "Reenviar invitación" }));
      expect(await screen.findByText("No se pudo enviar el correo.")).toBeInTheDocument();
    });

    it("desactivar pide confirmación y no escribe nada hasta confirmar", async () => {
      const { api, user } = renderPantalla(<PlatformGroupsPage />, { sesion: edita, rutas: rutas({ "PUT /platform/groups/g1/users/u1": {} }) });
      const tabla = await screen.findByRole("table", { name: "Usuarios de GrupoRL" });
      await user.click(fila(tabla, "Dueño RL").getByRole("button", { name: "Desactivar" }));
      const dialogo = await screen.findByRole("alertdialog");
      expect(within(dialogo).getByText(/Dejará de poder entrar a todas las clínicas del grupo/)).toBeInTheDocument();
      await user.click(within(dialogo).getByRole("button", { name: "Cancelar" }));
      expect(api.de("PUT /platform/groups/g1/users/u1")).toHaveLength(0);

      await user.click(fila(tabla, "Dueño RL").getByRole("button", { name: "Desactivar" }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Desactivar" }));
      expect(await screen.findByText("Dueño RL quedó desactivado.")).toBeInTheDocument();
      expect(api.de("PUT /platform/groups/g1/users/u1")[0].cuerpo).toEqual({ active: false });
    });

    it("un usuario inactivo se reactiva directo", async () => {
      const { api, user } = renderPantalla(<PlatformGroupsPage />, { sesion: edita, rutas: rutas({ "PUT /platform/groups/g1/users/u2": {} }) });
      const tabla = await screen.findByRole("table", { name: "Usuarios de GrupoRL" });
      await user.click(fila(tabla, "Ex Socio").getByRole("button", { name: "Activar" }));
      expect(await screen.findByText("Ex Socio quedó activo.")).toBeInTheDocument();
      expect(api.de("PUT /platform/groups/g1/users/u2")[0].cuerpo).toEqual({ active: true });
    });

    it("quien solo puede ver no tiene ninguna de las tres acciones", async () => {
      renderPantalla(<PlatformGroupsPage />, { sesion: soloVer, rutas: rutas() });
      await screen.findByRole("table", { name: "Usuarios de GrupoRL" });
      for (const n of ["Reenviar invitación", "Desactivar", "Activar"]) expect(screen.queryByRole("button", { name: n })).not.toBeInTheDocument();
    });
  });

  describe("encabezado del grupo", () => {
    it("resume cuántas clínicas y usuarios hay y cuántas invitaciones faltan", async () => {
      renderPantalla(<PlatformGroupsPage />, { sesion: soloVer, rutas: rutas() });
      expect(await screen.findByText(/2 clínicas · 3 usuarios \(1 con invitación pendiente\) · 30 % de descuento/)).toBeInTheDocument();
    });

    it("«Ver resumen del grupo» entra a la sede principal y abre el resumen", async () => {
      const { user } = renderPantalla(
        <>
          <PlatformGroupsPage />
          <Ubicacion />
        </>,
        { sesion: soloVer, rutas: rutas() }
      );
      await user.click(await screen.findByRole("button", { name: "Ver resumen del grupo" }));
      expect(await screen.findByText("/group-summary")).toBeInTheDocument();
      // Entró «dentro» de la sede principal (la más antigua del grupo), no de la última.
      const guardado = Object.keys(window.sessionStorage).map((k) => window.sessionStorage.getItem(k) ?? "");
      expect(guardado.some((v) => v.includes('"id":"c1"') && v.includes("Sede Norte"))).toBe(true);
    });
  });

  describe("descuento", () => {
    it("Guardar solo se habilita cuando el valor cambió", async () => {
      const { api, user } = renderPantalla(<PlatformGroupsPage />, { sesion: edita, rutas: rutas({ "PUT /platform/groups/g1": {} }) });
      const campo = await screen.findByLabelText("Descuento de la 2.ª clínica en adelante (%)", { selector: "#pct-g1" });
      const guardar = screen.getAllByRole("button", { name: "Guardar" })[0];
      expect(guardar).toBeDisabled();
      await user.clear(campo);
      await user.type(campo, "25");
      expect(guardar).toBeEnabled();
      await user.click(guardar);
      expect(await screen.findByText("Descuento guardado.")).toBeInTheDocument();
      expect(api.de("PUT /platform/groups/g1")[0].cuerpo).toEqual({ additionalClinicDiscountPct: 25 });
    });
  });

  it("un usuario de una clínica no tiene acceso", async () => {
    renderPantalla(<PlatformGroupsPage />, { sesion: usuario({ clinicId: "c1", permissions: ["clinicas.ver"] }), rutas: rutas() });
    expect(await screen.findByText(/Esta pantalla es de plataforma/)).toBeInTheDocument();
  });
});
