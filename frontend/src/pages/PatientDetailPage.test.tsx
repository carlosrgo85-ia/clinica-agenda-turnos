// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { PatientDetailPage } from "./PatientDetailPage";
import { renderPantalla, usuario } from "../test/render";

const BASE = "/dashboard/clinics/c1";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2030-06-17T12:00:00.000Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

function paciente(over: Record<string, unknown> = {}) {
  return {
    id: "p1",
    phone: "5215511112222",
    name: "María López",
    firstName: "María",
    lastName: "López",
    stage: "turno_agendado",
    suggestedNextVisitDate: null,
    suggestedNextVisitNote: null,
    outreachOptOut: false,
    notificationsOff: false,
    authorizedPhones: [],
    email: null,
    birthDate: null,
    instagramHandle: null,
    facebookProfile: null,
    outreachSentAt: null,
    nextAppointmentAt: null,
    lastVisitAt: null,
    activePackages: 0,
    observations: null,
    createdAt: "2030-01-10T10:00:00.000Z",
    ...over,
  };
}

function ficha(over: { paciente?: Record<string, unknown>; [k: string]: unknown } = {}) {
  const { paciente: p, ...resto } = over;
  return { paciente: paciente(p), comentarios: [], citas: [], paquetes: [], ...resto };
}

const edita = usuario({ permissions: ["pacientes.ver", "pacientes.editar"] });
const soloVer = usuario({ permissions: ["pacientes.ver"] });
const conPaquetes = usuario({ permissions: ["pacientes.ver", "pacientes.editar", "paquetes.ver", "paquetes.gestionar"] });

function pantalla() {
  return (
    <Routes>
      <Route path="/patients/:patientId" element={<PatientDetailPage />} />
    </Routes>
  );
}

function abrir(sesion: ReturnType<typeof usuario>, detalle: unknown = ficha(), extra: Record<string, unknown> = {}) {
  return renderPantalla(pantalla(), {
    sesion,
    ruta: "/patients/p1",
    rutas: {
      [`GET ${BASE}/patients/p1`]: detalle,
      [`GET ${BASE}/package-templates`]: [],
      ...extra,
    } as never,
  });
}

describe("Ficha del paciente", () => {
  it("muestra el nombre, el teléfono y desde cuándo es paciente", async () => {
    abrir(soloVer);
    expect(await screen.findByRole("heading", { name: "María López" })).toBeInTheDocument();
    expect(screen.getByText(/5215511112222 · alta el 10\/01\/2030/)).toBeInTheDocument();
  });

  it("una ficha sin WhatsApp (migrada) lo dice en vez de mostrar el teléfono interno", async () => {
    abrir(edita, ficha({ paciente: { phone: "sin-whatsapp:abc", name: "Beto Ruiz", firstName: "Beto", lastName: "Ruiz" } }));
    expect(await screen.findByText(/Sin WhatsApp · alta el/)).toBeInTheDocument();
    expect(screen.queryByText(/sin-whatsapp:abc/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("WhatsApp (todavía sin número)")).toBeInTheDocument();
  });

  it("avisa lo que falta cargar y cuántas veces no asistió", async () => {
    abrir(soloVer, ficha({ paciente: { datosFaltantes: ["fecha de nacimiento", "correo"], noShows: 1 } }));
    expect(await screen.findByRole("note")).toHaveTextContent("Faltan datos de este paciente: fecha de nacimiento, correo");
    expect(screen.getByText("No asistió a 1 cita")).toBeInTheDocument();
  });

  it("si el nombre se dedujo del completo, pide revisarlo", async () => {
    abrir(edita, ficha({ paciente: { nameInferred: true, name: "Petra María Gil", firstName: "Petra", lastName: "María Gil" } }));
    expect(await screen.findByText(/se separaron automáticamente a partir de "Petra María Gil"/)).toBeInTheDocument();
    // Y se puede guardar para confirmarlos aunque no se haya tocado nada.
    expect(screen.getByRole("button", { name: "Guardar ficha" })).toBeEnabled();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = abrir(soloVer, undefined, {
      [`GET ${BASE}/patients/p1`]: () => (++intento === 1 ? { status: 404, body: { error: "Paciente no encontrado" } } : ficha()),
    });
    expect(await screen.findByText("Paciente no encontrado")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByRole("heading", { name: "María López" })).toBeInTheDocument();
  });

  describe("permisos", () => {
    it("quien solo puede ver tiene los campos bloqueados y no ve guardar ni agregar comentarios", async () => {
      abrir(soloVer, ficha({ comentarios: [{ id: "c1", authorName: "Ana", text: "Prefiere tardes", createdAt: "2030-06-01T10:00:00.000Z" }] }));
      await screen.findByRole("heading", { name: "María López" });
      expect(screen.getByLabelText("Nombre")).toBeDisabled();
      expect(screen.getByLabelText("Correo electrónico")).toBeDisabled();
      expect(screen.queryByRole("button", { name: "Guardar ficha" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Agregar comentario" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Borrar" })).not.toBeInTheDocument();
      expect(screen.getByText("Prefiere tardes")).toBeInTheDocument();
    });

    it("la sección de paquetes solo aparece con «paquetes.ver»", async () => {
      abrir(edita);
      await screen.findByRole("heading", { name: "María López" });
      expect(screen.queryByRole("heading", { name: "Paquetes" })).not.toBeInTheDocument();
    });
  });

  describe("guardar la ficha", () => {
    it("el botón espera a que haya cambios", async () => {
      const { user } = abrir(edita);
      const guardar = await screen.findByRole("button", { name: "Guardar ficha" });
      expect(guardar).toBeDisabled();
      await user.type(screen.getByLabelText("Correo electrónico"), "m@correo.com");
      expect(guardar).toBeEnabled();
    });

    it("manda todos los campos; los vacíos viajan como null (así se borran)", async () => {
      const { api, user } = abrir(edita, ficha({ paciente: { email: "viejo@correo.com", observations: "Nota vieja", authorizedPhones: ["5215500000009"] } }), {
        [`PUT ${BASE}/patients/p1`]: {},
      });
      await screen.findByRole("heading", { name: "María López" });
      await user.clear(screen.getByLabelText("Correo electrónico"));
      await user.type(screen.getByLabelText("Instagram"), "maria.l");
      await user.clear(screen.getByPlaceholderText(/Preferencias, indicaciones/));
      await user.type(screen.getByLabelText("De qué"), " Control ");
      await user.type(screen.getByLabelText("Fecha", { selector: "#ficha-fecha" }), "15/07/2030");
      await user.click(screen.getByLabelText(/Sin notificaciones de ningún tipo/));
      await user.clear(screen.getByLabelText(/Otros WhatsApp que pueden consultar/));
      await user.type(screen.getByLabelText(/Otros WhatsApp que pueden consultar/), "5215511110000; 5215522220000");
      await user.click(screen.getByRole("button", { name: "Guardar ficha" }));

      expect(await screen.findByText("Ficha guardada.")).toBeInTheDocument();
      expect(api.de(`PUT ${BASE}/patients/p1`)[0].cuerpo).toEqual({
        firstName: "María",
        lastName: "López",
        observations: null,
        suggestedNextVisitDate: "2030-07-15",
        suggestedNextVisitNote: "Control",
        outreachOptOut: false,
        notificationsOff: true,
        birthDate: null,
        email: null,
        instagram: "maria.l",
        facebook: null,
        authorizedPhones: ["5215511110000", "5215522220000"],
      });
    });

    it("el WhatsApp de una ficha sin número viaja solo si se completó, y prende las notificaciones que la migración apagó", async () => {
      const { api, user } = abrir(
        edita,
        ficha({ paciente: { phone: "sin-whatsapp:abc", notificationsOff: true } }),
        { [`PUT ${BASE}/patients/p1`]: {} }
      );
      await screen.findByRole("heading", { name: "María López" });
      const sinNotif = screen.getByLabelText(/Sin notificaciones de ningún tipo/);
      expect(sinNotif).toBeChecked();
      await user.type(screen.getByLabelText("WhatsApp (todavía sin número)"), "5215512345678");
      expect(sinNotif).not.toBeChecked();
      await user.click(screen.getByRole("button", { name: "Guardar ficha" }));
      await screen.findByText("Ficha guardada.");
      expect(api.de(`PUT ${BASE}/patients/p1`)[0].cuerpo).toMatchObject({ phone: "5215512345678", notificationsOff: false });
    });

    it("muestra el rechazo del servidor y conserva lo escrito", async () => {
      const { user } = abrir(edita, ficha(), {
        [`PUT ${BASE}/patients/p1`]: { status: 400, body: { error: "El correo parece mal escrito" } },
      });
      await user.type(await screen.findByLabelText("Correo electrónico"), "maria@gmial.con");
      await user.click(screen.getByRole("button", { name: "Guardar ficha" }));
      expect(await screen.findByText("El correo parece mal escrito")).toBeInTheDocument();
      expect(screen.getByLabelText("Correo electrónico")).toHaveValue("maria@gmial.con");
    });

    it("la edad se calcula de la fecha de nacimiento", async () => {
      abrir(soloVer, ficha({ paciente: { birthDate: "1990-12-15" } }));
      expect(await screen.findByText(/Edad: 39 años\./)).toBeInTheDocument();
    });
  });

  describe("comentarios", () => {
    const COMENTARIO = { id: "c1", authorName: "Ana", text: "Prefiere tardes", createdAt: "2030-06-01T10:00:00.000Z" };

    it("muestra quién lo escribió y cuándo", async () => {
      abrir(edita, ficha({ comentarios: [COMENTARIO] }));
      expect(await screen.findByText("Prefiere tardes")).toBeInTheDocument();
      expect(screen.getByText(/Ana · 01\/06\/2030/)).toBeInTheDocument();
    });

    it("agregar manda el texto recortado, lo limpia y recarga la ficha", async () => {
      let agregado = false;
      const { api, user } = abrir(edita, undefined, {
        [`GET ${BASE}/patients/p1`]: () => ficha({ comentarios: agregado ? [COMENTARIO] : [] }),
        [`POST ${BASE}/patients/p1/comments`]: () => {
          agregado = true;
          return { id: "c1" };
        },
      });
      const boton = await screen.findByRole("button", { name: "Agregar comentario" });
      expect(boton).toBeDisabled();
      await user.type(screen.getByLabelText("Nuevo comentario"), "  Prefiere tardes ");
      await user.click(boton);
      expect(await screen.findByText(/Ana · /)).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/patients/p1/comments`)[0].cuerpo).toEqual({ text: "Prefiere tardes" });
      expect(screen.getByLabelText("Nuevo comentario")).toHaveValue("");
    });

    it("borrar lo quita (no hay edición)", async () => {
      const { api, user } = abrir(edita, ficha({ comentarios: [COMENTARIO] }), { [`DELETE ${BASE}/patients/p1/comments/c1`]: { status: 204 } });
      await user.click(await screen.findByRole("button", { name: "Borrar" }));
      await waitFor(() => expect(api.de(`DELETE ${BASE}/patients/p1/comments/c1`)).toHaveLength(1));
      expect(screen.queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
    });

    it("sin comentarios lo dice", async () => {
      abrir(soloVer);
      expect(await screen.findByText("Todavía no hay comentarios.")).toBeInTheDocument();
    });
  });

  describe("paquetes", () => {
    const PAQUETE = {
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
    };

    it("lista los paquetes con cuántas sesiones llevan; uno agotado se marca", async () => {
      abrir(conPaquetes, ficha({ paquetes: [PAQUETE, { ...PAQUETE, id: "k2", name: "Facial", usedSessions: 4, totalSessions: 4, active: false, capacity: { total: 4, used: 4, reserved: 0, available: 0 } }] }));
      expect(await screen.findByText("Láser piernas")).toBeInTheDocument();
      expect(screen.getByText(/2 de 6 usadas · 1 agendada · 3 libres/)).toBeInTheDocument();
      expect(screen.getByText("Agotado")).toBeInTheDocument();
    });

    it("sin paquetes lo dice", async () => {
      abrir(conPaquetes);
      expect(await screen.findByText("No tiene paquetes.")).toBeInTheDocument();
    });

    it("asigna uno del catálogo con el id de la plantilla", async () => {
      const { api, user } = abrir(conPaquetes, ficha(), {
        [`GET ${BASE}/package-templates`]: [{ id: "t1", name: "Láser piernas", serviceName: "Láser", totalSessions: 6 }],
        [`POST ${BASE}/packages`]: { id: "k9" },
      });
      const asignar = await screen.findByRole("button", { name: "Asignar" });
      expect(asignar).toBeDisabled();
      await user.selectOptions(screen.getByLabelText("Asignar un paquete del catálogo"), "t1");
      await user.click(asignar);
      expect(await screen.findByText("Paquete asignado.")).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/packages`)[0].cuerpo).toEqual({ patientId: "p1", templateId: "t1" });
    });

    it("sin catálogo remite a Paquetes", async () => {
      abrir(conPaquetes);
      expect(await screen.findByText(/No hay paquetes en el catálogo para asignar/)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Paquetes" })).toHaveAttribute("href", "/packages");
    });
  });

  describe("historial de citas", () => {
    it("lista las citas con su estado y distingue la asistencia confirmada", async () => {
      abrir(soloVer, ficha({
        citas: [
          { id: "a1", startTime: "2030-06-10T15:00:00.000Z", service: "Limpieza", status: "atendido", professional: "Dra. Gómez", attendedAt: "2030-06-10T15:40:00.000Z", package: { serviceName: "Láser" } },
          { id: "a2", startTime: "2030-06-24T15:00:00.000Z", service: "Control", status: "confirmado", professional: "Dr. Ruiz", attendedAt: null, package: null },
        ],
      }));
      const fila = (await screen.findByText("Limpieza")).closest("tr")!;
      expect(within(fila).getByText("Dra. Gómez")).toBeInTheDocument();
      expect(within(fila).getByText("Asistencia confirmada")).toBeInTheDocument();
      expect(within(fila).getByText("Paquete: Láser")).toBeInTheDocument();
      const otra = screen.getByText("Control").closest("tr")!;
      expect(within(otra).queryByText("Asistencia confirmada")).not.toBeInTheDocument();
    });

    it("sin citas lo dice", async () => {
      abrir(soloVer);
      expect(await screen.findByText("Todavía no tiene citas.")).toBeInTheDocument();
    });
  });
});
