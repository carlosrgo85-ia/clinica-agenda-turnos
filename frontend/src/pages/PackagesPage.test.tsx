// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { PackagesPage } from "./PackagesPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

function paquete(over: Record<string, unknown> = {}) {
  return {
    id: "k1",
    patientId: "p1",
    name: "Láser piernas",
    serviceName: "Láser",
    serviceId: "s1",
    totalSessions: 6,
    usedSessions: 2,
    purchasedAt: "2030-05-01T10:00:00.000Z",
    active: true,
    notes: null,
    patient: { name: "María López", phone: "5215511112222" },
    capacity: { total: 6, used: 2, reserved: 1, available: 3 },
    ...over,
  };
}

function plantilla(over: Record<string, unknown> = {}) {
  return { id: "t1", name: "Láser piernas", serviceId: "s1", serviceName: "Láser", totalSessions: 6, active: true, notes: null, asignados: 2, ...over };
}

const SERVICIOS = [{ id: "s1", name: "Láser" }, { id: "s2", name: "Facial" }];

const gestiona = usuario({ permissions: ["paquetes.ver", "paquetes.gestionar"] });
const soloVer = usuario({ permissions: ["paquetes.ver"] });

function rutas(paquetes: unknown[] = [paquete()], plantillas: unknown[] = [plantilla()], over: Record<string, unknown> = {}) {
  return {
    [`GET ${BASE}/packages`]: paquetes,
    [`GET ${BASE}/package-templates`]: plantillas,
    [`GET ${BASE}/agenda-options`]: { servicios: SERVICIOS },
    ...over,
  } as never;
}

describe("Paquetes de sesiones", () => {
  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<PackagesPage />, {
      sesion: soloVer,
      rutas: rutas([], [], { [`GET ${BASE}/packages`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : [paquete()]) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Láser piernas")).toBeInTheDocument();
  });

  describe("asignados a pacientes", () => {
    it("lista cada paquete con las sesiones usadas, agendadas y libres", async () => {
      renderPantalla(<PackagesPage />, { sesion: soloVer, rutas: rutas() });
      const fila = (await screen.findByText("María López")).closest("tr")!;
      expect(screen.getByRole("link", { name: "María López" })).toHaveAttribute("href", "/patients/p1");
      expect(within(fila).getByText("Láser piernas")).toBeInTheDocument();
      expect(within(fila).getByText(/2 de 6 usadas · 1 agendada · 3 libres/)).toBeInTheDocument();
      expect(within(fila).getByText("Activo")).toBeInTheDocument();
    });

    it("por defecto solo muestra los que tienen sesiones; con la casilla, también los terminados (agotado o desactivado)", async () => {
      const agotado = paquete({ id: "k2", patient: { name: "Beto Ruiz", phone: "5215522223333" }, usedSessions: 6, active: false, capacity: { total: 6, used: 6, reserved: 0, available: 0 } });
      const apagado = paquete({ id: "k3", patient: { name: "Carla Paz", phone: "5215533334444" }, active: false });
      const { user } = renderPantalla(<PackagesPage />, { sesion: soloVer, rutas: rutas([paquete(), agotado, apagado]) });
      await screen.findByText("María López");
      expect(screen.queryByText("Beto Ruiz")).not.toBeInTheDocument();

      await user.click(screen.getByLabelText("Solo con sesiones disponibles"));
      expect(within((await screen.findByText("Beto Ruiz")).closest("tr")!).getByText("Agotado")).toBeInTheDocument();
      expect(within(screen.getByText("Carla Paz").closest("tr")!).getByText("Desactivado")).toBeInTheDocument();
    });

    it("el filtro busca por paciente, teléfono o paquete", async () => {
      const otro = paquete({ id: "k2", name: "Facial", serviceName: "Facial", patient: { name: "Beto Ruiz", phone: "5215522223333" } });
      const { user } = renderPantalla(<PackagesPage />, { sesion: soloVer, rutas: rutas([paquete(), otro]) });
      await screen.findByText("María López");
      await user.type(screen.getByLabelText("Buscar paquete"), "5215522");
      expect(screen.queryByText("María López")).not.toBeInTheDocument();
      expect(screen.getByText("Beto Ruiz")).toBeInTheDocument();
      await user.clear(screen.getByLabelText("Buscar paquete"));
      await user.type(screen.getByLabelText("Buscar paquete"), "zzz");
      expect(await screen.findByText("Ningún paquete coincide con el filtro.")).toBeInTheDocument();
    });

    it("sin ninguno lo dice", async () => {
      renderPantalla(<PackagesPage />, { sesion: soloVer, rutas: rutas([]) });
      expect(await screen.findByText("Todavía no se asignó ningún paquete a un paciente.")).toBeInTheDocument();
    });

    it("quien solo puede ver no asigna, edita ni desactiva", async () => {
      renderPantalla(<PackagesPage />, { sesion: soloVer, rutas: rutas() });
      await screen.findByText("María López");
      expect(screen.queryByRole("heading", { name: "Asignar un paquete a un paciente" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Desactivar" })).not.toBeInTheDocument();
    });

    describe("desactivar y reactivar", () => {
      it("desactivar manda active: false", async () => {
        const { api, user } = renderPantalla(<PackagesPage />, { sesion: gestiona, rutas: rutas([paquete()], [plantilla()], { [`PUT ${BASE}/packages/k1`]: {} }) });
        await user.click(await screen.findByRole("button", { name: "Desactivar" }));
        expect(await screen.findByText("Paquete desactivado.")).toBeInTheDocument();
        expect(api.de(`PUT ${BASE}/packages/k1`)[0].cuerpo).toEqual({ active: false });
      });

      it("uno agotado no se puede reactivar", async () => {
        const agotado = paquete({ usedSessions: 6, active: false, capacity: { total: 6, used: 6, reserved: 0, available: 0 } });
        const { user } = renderPantalla(<PackagesPage />, { sesion: gestiona, rutas: rutas([agotado]) });
        await user.click(await screen.findByLabelText("Solo con sesiones disponibles"));
        const fila = (await screen.findByText("María López")).closest("tr")!;
        expect(within(fila).queryByRole("button", { name: "Reactivar" })).not.toBeInTheDocument();
      });

      it("uno desactivado con sesiones se reactiva", async () => {
        const { api, user } = renderPantalla(<PackagesPage />, {
          sesion: gestiona,
          rutas: rutas([paquete({ active: false })], [plantilla()], { [`PUT ${BASE}/packages/k1`]: {} }),
        });
        await user.click(await screen.findByLabelText("Solo con sesiones disponibles"));
        await user.click(await screen.findByRole("button", { name: "Reactivar" }));
        expect(await screen.findByText("Paquete reactivado.")).toBeInTheDocument();
        expect(api.de(`PUT ${BASE}/packages/k1`)[0].cuerpo).toEqual({ active: true });
      });
    });

    describe("editar el paquete de un paciente", () => {
      it("no deja bajar las sesiones por debajo de las usadas más las agendadas", async () => {
        const { api, user } = renderPantalla(<PackagesPage />, { sesion: gestiona, rutas: rutas() });
        await user.click(await screen.findByRole("button", { name: "Editar" }));
        const dialogo = await screen.findByRole("dialog");
        expect(within(dialogo).getByText(/Mínimo 3: las ya usadas más las agendadas/)).toBeInTheDocument();
        const sesiones = within(dialogo).getByLabelText("Sesiones de este paquete");
        await user.clear(sesiones);
        await user.type(sesiones, "2");
        expect(within(dialogo).getByRole("button", { name: "Guardar" })).toBeDisabled();
        await user.clear(sesiones);
        await user.type(sesiones, "8");
        expect(within(dialogo).getByRole("button", { name: "Guardar" })).toBeEnabled();
        expect(api.llamadas.filter((l) => l.metodo === "PUT")).toEqual([]);
      });

      it("guarda el total y las notas (vacías como null)", async () => {
        const { api, user } = renderPantalla(<PackagesPage />, { sesion: gestiona, rutas: rutas([paquete({ notes: "Nota vieja" })], [plantilla()], { [`PUT ${BASE}/packages/k1`]: {} }) });
        await user.click(await screen.findByRole("button", { name: "Editar" }));
        const dialogo = await screen.findByRole("dialog");
        await user.clear(within(dialogo).getByLabelText("Sesiones de este paquete"));
        await user.type(within(dialogo).getByLabelText("Sesiones de este paquete"), "10");
        await user.clear(within(dialogo).getByLabelText("Notas"));
        await user.click(within(dialogo).getByRole("button", { name: "Guardar" }));
        expect(await screen.findByText("Paquete actualizado.")).toBeInTheDocument();
        expect(api.de(`PUT ${BASE}/packages/k1`)[0].cuerpo).toEqual({ totalSessions: 10, notes: null });
      });

      it("muestra el rechazo del servidor", async () => {
        const { user } = renderPantalla(<PackagesPage />, {
          sesion: gestiona,
          rutas: rutas([paquete()], [plantilla()], { [`PUT ${BASE}/packages/k1`]: { status: 409, body: { error: "Hay citas agendadas sin confirmar" } } }),
        });
        await user.click(await screen.findByRole("button", { name: "Editar" }));
        await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Guardar" }));
        expect(await screen.findByText("Hay citas agendadas sin confirmar")).toBeInTheDocument();
      });
    });

    describe("asignar un paquete", () => {
      it("sin paquetes activos en el catálogo remite a armarlo", async () => {
        renderPantalla(<PackagesPage />, { sesion: gestiona, rutas: rutas([paquete()], [plantilla({ active: false })]) });
        expect(await screen.findByText(/Primero arma el paquete en la pestaña/)).toBeInTheDocument();
      });

      it("busca al paciente, elige del catálogo y asigna con el id de la plantilla", async () => {
        const { api, user } = renderPantalla(<PackagesPage />, {
          sesion: gestiona,
          rutas: rutas([paquete()], [plantilla()], {
            [`GET ${BASE}/patients/search`]: { pacientes: [{ id: "p7", name: "Nora Gil", phone: "5215599990000" }] },
            [`POST ${BASE}/packages`]: { id: "k9" },
          }),
        });
        await screen.findByText("María López");
        const asignar = screen.getByRole("button", { name: "Asignar paquete" });
        expect(asignar).toBeDisabled();
        await user.type(screen.getByLabelText("Paciente"), "Nora");
        await user.click(await screen.findByRole("button", { name: /Nora Gil/ }));
        expect(asignar).toBeDisabled(); // falta elegir el paquete
        await user.selectOptions(screen.getByLabelText("Paquete del catálogo"), "t1");
        await user.click(asignar);
        expect(await screen.findByText("Paquete asignado.")).toBeInTheDocument();
        expect(api.de(`POST ${BASE}/packages`)[0].cuerpo).toEqual({ patientId: "p7", templateId: "t1" });
      });

      it("muestra el rechazo del servidor sin limpiar el formulario", async () => {
        const { user } = renderPantalla(<PackagesPage />, {
          sesion: gestiona,
          rutas: rutas([paquete()], [plantilla()], {
            [`GET ${BASE}/patients/search`]: { pacientes: [{ id: "p7", name: "Nora Gil", phone: "5215599990000" }] },
            [`POST ${BASE}/packages`]: { status: 400, body: { error: "El paquete ya no está disponible" } },
          }),
        });
        await screen.findByText("María López");
        await user.type(screen.getByLabelText("Paciente"), "Nora");
        await user.click(await screen.findByRole("button", { name: /Nora Gil/ }));
        await user.selectOptions(screen.getByLabelText("Paquete del catálogo"), "t1");
        await user.click(screen.getByRole("button", { name: "Asignar paquete" }));
        expect(await screen.findByText("El paquete ya no está disponible")).toBeInTheDocument();
        expect(screen.getByText("Nora Gil")).toBeInTheDocument();
      });
    });
  });

  describe("catálogo", () => {
    async function irAlCatalogo(user: ReturnType<typeof renderPantalla>["user"]) {
      await user.click(await screen.findByRole("tab", { name: /Catálogo/ }));
    }

    it("la pestaña cuenta solo los paquetes activos", async () => {
      renderPantalla(<PackagesPage />, { sesion: soloVer, rutas: rutas([], [plantilla(), plantilla({ id: "t2", name: "Facial", active: false })]) });
      expect(await screen.findByRole("tab", { name: "Catálogo (1)" })).toBeInTheDocument();
    });

    it("lista cada paquete con su servicio, sesiones y a cuántos pacientes se asignó", async () => {
      const { user } = renderPantalla(<PackagesPage />, { sesion: soloVer, rutas: rutas([], [plantilla({ asignados: 1 }), plantilla({ id: "t2", name: "Facial", active: false, asignados: 3 })]) });
      await irAlCatalogo(user);
      const fila = (await screen.findByText("Láser piernas")).closest("tr")!;
      expect(within(fila).getByText("1 paciente")).toBeInTheDocument();
      expect(within(screen.getByText("Facial").closest("tr")!).getByText("3 pacientes")).toBeInTheDocument();
      expect(within(screen.getByText("Facial").closest("tr")!).getByText("Desactivado")).toBeInTheDocument();
    });

    it("catálogo vacío lo dice", async () => {
      const { user } = renderPantalla(<PackagesPage />, { sesion: soloVer, rutas: rutas([], []) });
      await irAlCatalogo(user);
      expect(await screen.findByText("Catálogo vacío")).toBeInTheDocument();
    });

    it("un paquete nuevo necesita nombre y servicio; manda el servicio por id", async () => {
      const { api, user } = renderPantalla(<PackagesPage />, {
        sesion: gestiona,
        rutas: rutas([], [], { [`POST ${BASE}/package-templates`]: { id: "t9" } }),
      });
      await irAlCatalogo(user);
      const agregar = await screen.findByRole("button", { name: "Agregar al catálogo" });
      expect(agregar).toBeDisabled();
      await user.type(screen.getByLabelText("Nombre del paquete"), "  Facial x4 ");
      expect(agregar).toBeDisabled(); // falta el servicio
      await user.selectOptions(screen.getByLabelText("Servicio"), "s2");
      await user.clear(screen.getByLabelText("Sesiones"));
      await user.type(screen.getByLabelText("Sesiones"), "4");
      await user.click(agregar);
      expect(await screen.findByText("Paquete agregado al catálogo.")).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/package-templates`)[0].cuerpo).toEqual({ name: "Facial x4", serviceId: "s2", totalSessions: 4, notes: null });
    });

    it("sin servicios en la clínica avisa que hay que cargarlos primero", async () => {
      const { user } = renderPantalla(<PackagesPage />, {
        sesion: gestiona,
        rutas: rutas([], [], { [`GET ${BASE}/agenda-options`]: { servicios: [] } }),
      });
      await irAlCatalogo(user);
      expect(await screen.findByText(/La clínica no tiene servicios cargados/)).toBeInTheDocument();
      expect(screen.getByLabelText("Servicio")).toBeDisabled();
    });

    it("las sesiones tienen que ser un entero de 1 a 200", async () => {
      const { user } = renderPantalla(<PackagesPage />, { sesion: gestiona, rutas: rutas([], []) });
      await irAlCatalogo(user);
      await user.type(await screen.findByLabelText("Nombre del paquete"), "Facial");
      await user.selectOptions(screen.getByLabelText("Servicio"), "s2");
      const agregar = screen.getByRole("button", { name: "Agregar al catálogo" });
      expect(agregar).toBeEnabled();
      for (const malo of ["0", "201", "2.5"]) {
        await user.clear(screen.getByLabelText("Sesiones"));
        await user.type(screen.getByLabelText("Sesiones"), malo);
        expect(agregar, `con ${malo} sesiones`).toBeDisabled();
      }
    });

    it("editar trae lo guardado, avisa que los ya asignados no cambian y guarda con PUT", async () => {
      const { api, user } = renderPantalla(<PackagesPage />, {
        sesion: gestiona,
        rutas: rutas([], [plantilla({ asignados: 5 })], { [`PUT ${BASE}/package-templates/t1`]: {} }),
      });
      await irAlCatalogo(user);
      await user.click(await screen.findByRole("button", { name: "Editar" }));
      const dialogo = await screen.findByRole("dialog");
      expect(within(dialogo).getByLabelText("Nombre del paquete")).toHaveValue("Láser piernas");
      expect(within(dialogo).getByText(/Los 5 pacientes que ya lo tienen no cambian/)).toBeInTheDocument();
      await user.clear(within(dialogo).getByLabelText("Sesiones"));
      await user.type(within(dialogo).getByLabelText("Sesiones"), "8");
      await user.click(within(dialogo).getByRole("button", { name: "Guardar" }));
      expect(await screen.findByText("Paquete actualizado en el catálogo.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/package-templates/t1`)[0].cuerpo).toEqual({ name: "Láser piernas", serviceId: "s1", totalSessions: 8, notes: null });
    });

    it("desactivar un paquete del catálogo avisa que ya no se puede asignar", async () => {
      const { api, user } = renderPantalla(<PackagesPage />, {
        sesion: gestiona,
        rutas: rutas([], [plantilla()], { [`PUT ${BASE}/package-templates/t1`]: {} }),
      });
      await irAlCatalogo(user);
      await user.click(await screen.findByRole("button", { name: "Desactivar" }));
      expect(await screen.findByText("Paquete desactivado: ya no se puede asignar.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/package-templates/t1`)[0].cuerpo).toEqual({ active: false });
    });

    it("quien solo puede ver no tiene formulario ni botones", async () => {
      const { user } = renderPantalla(<PackagesPage />, { sesion: soloVer, rutas: rutas([], [plantilla()]) });
      await irAlCatalogo(user);
      await screen.findByText("Láser piernas");
      expect(screen.queryByRole("heading", { name: "Nuevo paquete del catálogo" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
    });
  });
});
