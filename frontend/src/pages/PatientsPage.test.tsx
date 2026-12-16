// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { useLocation } from "react-router-dom";
import { PatientsPage } from "./PatientsPage";
import { renderPantalla, usuario } from "../test/render";
import type { PacienteFila } from "../lib/patients";

const BASE = "/dashboard/clinics/c1";

function paciente(over: Partial<PacienteFila> & { id: string }): PacienteFila {
  return {
    phone: "5215500000000",
    name: null,
    firstName: "",
    lastName: "",
    stage: "interesado",
    suggestedNextVisitDate: null,
    suggestedNextVisitNote: null,
    outreachOptOut: false,
    authorizedPhones: [],
    email: null,
    instagramHandle: null,
    facebookProfile: null,
    outreachSentAt: null,
    nextAppointmentAt: null,
    lastVisitAt: null,
    activePackages: 0,
    ...over,
  };
}

const MARIA = paciente({
  id: "p1",
  name: "María López",
  phone: "5215511112222",
  noShows: 2,
  activePackages: 1,
  suggestedNextVisitDate: "2030-03-15",
  suggestedNextVisitNote: "Control de ortodoncia",
  outreachSentAt: "2030-03-01T10:00:00.000Z",
});
const SOLO_TELEFONO = paciente({ id: "p2", name: null, phone: "5215533334444", outreachOptOut: true, suggestedNextVisitDate: "2030-04-01" });

const verEditar = usuario({ permissions: ["pacientes.ver", "pacientes.editar"] });
const soloVer = usuario({ permissions: ["pacientes.ver"] });

/** Muestra la URL actual: así se comprueba a dónde navegó la pantalla. */
function Ubicacion() {
  return <output data-testid="ubicacion">{useLocation().pathname}</output>;
}

function lista(pacientes: PacienteFila[], total = pacientes.length) {
  return { pacientes, total };
}

describe("Pacientes", () => {
  it("lista a los pacientes con lo que le sirve a quien atiende", async () => {
    renderPantalla(<PatientsPage />, {
      sesion: soloVer,
      rutas: { [`GET ${BASE}/patients`]: lista([MARIA, SOLO_TELEFONO]) },
    });
    const fila = (await screen.findByText("María López")).closest("tr")!;
    expect(within(fila).getByText("5215511112222")).toBeInTheDocument();
    expect(within(fila).getByText("2 faltas")).toBeInTheDocument();
    expect(within(fila).getByText("1 paquete activo")).toBeInTheDocument();
    expect(within(fila).getByText(/15\/03\/2030/)).toBeInTheDocument();
    expect(within(fila).getByText("Control de ortodoncia")).toBeInTheDocument();
    expect(within(fila).getByText("Ya se le escribió")).toBeInTheDocument();
    expect(screen.getByText("2 pacientes")).toBeInTheDocument();

    // Sin nombre se muestra el teléfono, y «No contactar» se ve en la sugerencia.
    const filaSinNombre = screen.getAllByText("5215533334444")[0].closest("tr")!;
    expect(within(filaSinNombre).getByText("No contactar")).toBeInTheDocument();
  });

  it("cada paciente enlaza a su ficha", async () => {
    renderPantalla(<PatientsPage />, { sesion: soloVer, rutas: { [`GET ${BASE}/patients`]: lista([MARIA]) } });
    expect(await screen.findByRole("link", { name: "María López" })).toHaveAttribute("href", "/patients/p1");
  });

  it("«Sin notificaciones» pesa más que «No contactar» y que «Ya se le escribió»", async () => {
    renderPantalla(<PatientsPage />, {
      sesion: soloVer,
      rutas: { [`GET ${BASE}/patients`]: lista([{ ...MARIA, notificationsOff: true, outreachOptOut: true }]) },
    });
    await screen.findByText("María López");
    expect(screen.getByText("Sin notificaciones")).toBeInTheDocument();
    expect(screen.queryByText("No contactar")).not.toBeInTheDocument();
    expect(screen.queryByText("Ya se le escribió")).not.toBeInTheDocument();
  });

  it("sin pacientes explica cómo se cargan; con una búsqueda sin resultados, lo dice", async () => {
    const { user } = renderPantalla(<PatientsPage />, {
      sesion: soloVer,
      rutas: { [`GET ${BASE}/patients`]: lista([]) },
    });
    expect(await screen.findByText(/Todavía no hay pacientes/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Buscar"), "zzz");
    expect(await screen.findByText("Ningún paciente coincide con la búsqueda.")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<PatientsPage />, {
      sesion: soloVer,
      rutas: { [`GET ${BASE}/patients`]: () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : lista([MARIA])) },
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("María López")).toBeInTheDocument();
  });

  describe("filtros y páginas", () => {
    it("buscar manda el texto (recortado) y vuelve a la primera página", async () => {
      const { api, user } = renderPantalla(<PatientsPage />, {
        sesion: soloVer,
        rutas: { [`GET ${BASE}/patients`]: lista([MARIA], 120) },
      });
      await screen.findByText("María López");
      // Pasa a la página 2 y busca: tiene que volver a la 1.
      await user.click(screen.getByRole("button", { name: "Siguiente" }));
      await waitFor(() => expect(api.de(`GET ${BASE}/patients`).at(-1)?.query.get("offset")).toBe("50"));
      await user.type(screen.getByLabelText("Buscar"), "  Lopez ");
      await waitFor(() => expect(api.de(`GET ${BASE}/patients`).at(-1)?.query.get("q")).toBe("Lopez"));
      expect(api.de(`GET ${BASE}/patients`).at(-1)?.query.get("offset")).toBe("0");
    });

    it("no pide en cada tecla: espera a que la persona deje de escribir", async () => {
      const { api, user } = renderPantalla(<PatientsPage />, {
        sesion: soloVer,
        rutas: { [`GET ${BASE}/patients`]: lista([MARIA]) },
      });
      await screen.findByText("María López");
      const antes = api.de(`GET ${BASE}/patients`).length;
      await user.type(screen.getByLabelText("Buscar"), "maria");
      await waitFor(() => expect(api.de(`GET ${BASE}/patients`).at(-1)?.query.get("q")).toBe("maria"));
      // Cinco teclas, una sola consulta más.
      expect(api.de(`GET ${BASE}/patients`).length - antes).toBe(1);
    });

    it("«Solo con próxima cita sugerida» pide withSuggestion y explica el orden", async () => {
      const { api, user } = renderPantalla(<PatientsPage />, {
        sesion: soloVer,
        rutas: { [`GET ${BASE}/patients`]: lista([MARIA]) },
      });
      await screen.findByText("María López");
      await user.click(screen.getByLabelText("Solo con próxima cita sugerida"));
      await waitFor(() => expect(api.de(`GET ${BASE}/patients`).at(-1)?.query.get("withSuggestion")).toBe("true"));
      expect(await screen.findByText(/a quién hay que darle cita/)).toBeInTheDocument();
    });

    it("con más de 50 pacientes pagina de a 50 y deshabilita los extremos", async () => {
      const { api, user } = renderPantalla(<PatientsPage />, {
        sesion: soloVer,
        rutas: { [`GET ${BASE}/patients`]: lista([MARIA], 120) },
      });
      await screen.findByText("María López");
      expect(screen.getByText("1 de 3")).toBeInTheDocument();
      expect(screen.getByText("120 pacientes")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();

      await user.click(screen.getByRole("button", { name: "Siguiente" }));
      await screen.findByText("2 de 3");
      // La consulta sale con una pausa (no pide en cada tecla ni en cada clic): se espera a que salga.
      await waitFor(() => expect(api.de(`GET ${BASE}/patients`).at(-1)?.query.get("offset")).toBe("50"));
      expect(api.de(`GET ${BASE}/patients`).at(-1)?.query.get("limit")).toBe("50");

      await user.click(screen.getByRole("button", { name: "Siguiente" }));
      await screen.findByText("3 de 3");
      expect(screen.getByRole("button", { name: "Siguiente" })).toBeDisabled();
    });
  });

  describe("nuevo paciente", () => {
    it("quien solo puede ver no tiene el botón", async () => {
      renderPantalla(<PatientsPage />, { sesion: soloVer, rutas: { [`GET ${BASE}/patients`]: lista([MARIA]) } });
      await screen.findByText("María López");
      expect(screen.queryByRole("button", { name: "Nuevo paciente" })).not.toBeInTheDocument();
    });

    it("no deja cargar sin nombre o con un WhatsApp demasiado corto", async () => {
      const { user } = renderPantalla(<PatientsPage />, {
        sesion: verEditar,
        rutas: { [`GET ${BASE}/patients`]: lista([MARIA]) },
      });
      await user.click(await screen.findByRole("button", { name: "Nuevo paciente" }));
      const cargar = screen.getByRole("button", { name: "Cargar paciente" });
      expect(cargar).toBeDisabled();
      await user.type(screen.getByLabelText("Nombre"), "Nora");
      await user.type(screen.getByLabelText("WhatsApp"), "12345");
      expect(cargar).toBeDisabled();
      await user.type(screen.getByLabelText("WhatsApp"), "67890");
      expect(cargar).toBeEnabled();
    });

    it("manda los datos (los opcionales vacíos no viajan) y abre la ficha del paciente creado", async () => {
      const { api, user } = renderPantalla(
        <>
          <PatientsPage />
          <Ubicacion />
        </>,
        {
          sesion: verEditar,
          rutas: {
            [`GET ${BASE}/patients`]: lista([MARIA]),
            [`POST ${BASE}/patients`]: { id: "p9" },
          },
        }
      );
      await user.click(await screen.findByRole("button", { name: "Nuevo paciente" }));
      await user.type(screen.getByLabelText("Nombre"), " Nora ");
      await user.type(screen.getByLabelText("Apellido"), "Gil");
      await user.type(screen.getByLabelText("WhatsApp"), "5215512345678");
      await user.type(screen.getByLabelText(/Correo electrónico/), "nora@correo.com");
      await user.click(screen.getByRole("button", { name: "Cargar paciente" }));

      expect(await screen.findByText("Paciente cargado.")).toBeInTheDocument();
      expect(api.de(`POST ${BASE}/patients`)[0].cuerpo).toEqual({
        firstName: "Nora",
        lastName: "Gil",
        phone: "5215512345678",
        email: "nora@correo.com",
      });
      await waitFor(() => expect(screen.getByTestId("ubicacion")).toHaveTextContent("/patients/p9"));
    });

    it("muestra por qué el servidor lo rechazó y no navega", async () => {
      const { user } = renderPantalla(
        <>
          <PatientsPage />
          <Ubicacion />
        </>,
        {
          sesion: verEditar,
          rutas: {
            [`GET ${BASE}/patients`]: lista([MARIA]),
            [`POST ${BASE}/patients`]: { status: 400, body: { error: "El número de WhatsApp no existe en ese país." } },
          },
        }
      );
      await user.click(await screen.findByRole("button", { name: "Nuevo paciente" }));
      await user.type(screen.getByLabelText("Nombre"), "Nora");
      await user.type(screen.getByLabelText("WhatsApp"), "5215500000000");
      await user.click(screen.getByRole("button", { name: "Cargar paciente" }));

      expect(await screen.findByText("El número de WhatsApp no existe en ese país.")).toBeInTheDocument();
      expect(screen.getByTestId("ubicacion")).toHaveTextContent("/");
      expect(screen.getByLabelText("Nombre")).toHaveValue("Nora");
    });

    it("cancelar cierra el formulario sin mandar nada", async () => {
      const { api, user } = renderPantalla(<PatientsPage />, {
        sesion: verEditar,
        rutas: { [`GET ${BASE}/patients`]: lista([MARIA]) },
      });
      await user.click(await screen.findByRole("button", { name: "Nuevo paciente" }));
      await user.click(screen.getByRole("button", { name: "Cancelar" }));
      expect(screen.getByRole("button", { name: "Nuevo paciente" })).toBeInTheDocument();
      expect(api.llamadas.filter((l) => l.metodo === "POST")).toEqual([]);
    });
  });
});
