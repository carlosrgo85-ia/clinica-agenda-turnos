// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { CountriesPage } from "./CountriesPage";
import { renderPantalla, usuario } from "../test/render";

const PAISES = [
  { id: "MX", name: "México", currency: "MXN", timezones: ["America/Mexico_City", "America/Tijuana"], active: true, reglas: 3 },
  { id: "AR", name: "Argentina", currency: "ARS", timezones: [], active: false, reglas: 0 },
];

const REGLAS = [
  { id: "r1", countryId: "MX", name: "Año Nuevo", kind: "fixed", month: 1, day: 1, weekday: null, ordinal: null, offsetDays: null },
  { id: "r2", countryId: "MX", name: "Día de la Constitución", kind: "nthWeekday", month: 2, day: null, weekday: 1, ordinal: 1, offsetDays: null },
  { id: "r3", countryId: "MX", name: "Memorial", kind: "nthWeekday", month: 5, day: null, weekday: 1, ordinal: -1, offsetDays: null },
  { id: "r4", countryId: "MX", name: "Viernes Santo", kind: "easter", month: null, day: null, weekday: null, ordinal: null, offsetDays: -2 },
  { id: "r5", countryId: "MX", name: "Pascua", kind: "easter", month: null, day: null, weekday: null, ordinal: null, offsetDays: 0 },
];

const edita = usuario({ clinicId: null, permissions: ["paises.ver", "paises.editar"] });
const soloVer = usuario({ clinicId: null, permissions: ["paises.ver"] });

function rutas(extra: Record<string, unknown> = {}) {
  return { "GET /platform/countries": PAISES, "GET /platform/countries/MX/holiday-rules": REGLAS, ...extra } as never;
}

describe("Países (plataforma)", () => {
  it("lista cada país con su moneda, zonas horarias y cuántos feriados tiene", async () => {
    renderPantalla(<CountriesPage />, { sesion: soloVer, rutas: rutas() });
    const mx = (await screen.findByText("México")).closest("tr")!;
    expect(within(mx).getByText("MXN")).toBeInTheDocument();
    expect(within(mx).getByText("America/Mexico_City, America/Tijuana")).toBeInTheDocument();
    expect(within(mx).getByText("3")).toBeInTheDocument();
    expect(within(mx).getByRole("switch")).toBeChecked();
    const ar = screen.getByText("Argentina").closest("tr")!;
    expect(within(ar).getByText("—")).toBeInTheDocument();
    expect(within(ar).getByRole("switch")).not.toBeChecked();
  });

  it("un usuario de una clínica no tiene acceso", async () => {
    renderPantalla(<CountriesPage />, { sesion: usuario({ clinicId: "c1", permissions: ["paises.ver"] }), rutas: rutas() });
    expect(await screen.findByText(/Esta pantalla es de plataforma/)).toBeInTheDocument();
  });

  it("sin países invita a crear el primero", async () => {
    renderPantalla(<CountriesPage />, { sesion: soloVer, rutas: rutas({ "GET /platform/countries": [] }) });
    expect(await screen.findByText("Todavía no hay países cargados")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<CountriesPage />, {
      sesion: soloVer,
      rutas: rutas({ "GET /platform/countries": () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : PAISES) }),
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("México")).toBeInTheDocument();
  });

  it("quien solo puede ver no tiene formulario, y moneda, zonas e interruptor son de solo lectura", async () => {
    renderPantalla(<CountriesPage />, { sesion: soloVer, rutas: rutas() });
    await screen.findByText("México");
    expect(screen.queryByRole("heading", { name: "Nuevo país" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    for (const s of screen.getAllByRole("switch")) expect(s).toBeDisabled();
  });

  describe("crear un país", () => {
    it("pasa el código y la moneda a mayúsculas y separa las zonas por coma", async () => {
      const { api, user } = renderPantalla(<CountriesPage />, { sesion: edita, rutas: rutas({ "POST /platform/countries": { id: "VE" } }) });
      await screen.findByText("México");
      await user.type(screen.getByLabelText("Código ISO (2 letras)"), "ve");
      await user.type(screen.getByLabelText("Nombre"), "Venezuela");
      await user.type(screen.getByLabelText(/Moneda/), "ves");
      await user.type(screen.getByLabelText(/Zonas horarias/), "America/Caracas, America/Maracaibo ,");
      await user.click(screen.getByRole("button", { name: "Crear país" }));
      expect(await screen.findByText('País "Venezuela" creado.')).toBeInTheDocument();
      expect(api.de("POST /platform/countries")[0].cuerpo).toEqual({
        id: "VE",
        name: "Venezuela",
        currency: "VES",
        timezones: ["America/Caracas", "America/Maracaibo"],
      });
      expect(screen.getByLabelText("Nombre")).toHaveValue("");
    });

    it("el código no pasa de 2 letras y la moneda de 3", async () => {
      const { user } = renderPantalla(<CountriesPage />, { sesion: edita, rutas: rutas() });
      await screen.findByText("México");
      expect(screen.getByLabelText("Código ISO (2 letras)")).toHaveAttribute("maxlength", "2");
      expect(screen.getByLabelText(/Moneda/)).toHaveAttribute("maxlength", "3");
      await user.type(screen.getByLabelText("Código ISO (2 letras)"), "abc");
      expect(screen.getByLabelText("Código ISO (2 letras)")).toHaveValue("AB");
    });

    it("muestra el rechazo del servidor", async () => {
      const { user } = renderPantalla(<CountriesPage />, {
        sesion: edita,
        rutas: rutas({ "POST /platform/countries": { status: 409, body: { error: "Ese país ya existe" } } }),
      });
      await screen.findByText("México");
      await user.type(screen.getByLabelText("Código ISO (2 letras)"), "MX");
      await user.type(screen.getByLabelText("Nombre"), "México");
      await user.type(screen.getByLabelText(/Moneda/), "MXN");
      await user.click(screen.getByRole("button", { name: "Crear país" }));
      expect((await screen.findAllByText("Ese país ya existe")).length).toBeGreaterThan(0);
    });
  });

  describe("editar un país", () => {
    it("activar y desactivar", async () => {
      const { api, user } = renderPantalla(<CountriesPage />, { sesion: edita, rutas: rutas({ "PUT /platform/countries/AR": {}, "PUT /platform/countries/MX": {} }) });
      await user.click(within((await screen.findByText("Argentina")).closest("tr")!).getByRole("switch"));
      expect(await screen.findByText('País "Argentina" activado.')).toBeInTheDocument();
      expect(api.de("PUT /platform/countries/AR")[0].cuerpo).toEqual({ active: true });
      await user.click(within(screen.getByText("México").closest("tr")!).getByRole("switch"));
      expect(await screen.findByText('País "México" desactivado.')).toBeInTheDocument();
    });

    it("la moneda se guarda en mayúsculas y «Guardar» espera a que cambie", async () => {
      const { api, user } = renderPantalla(<CountriesPage />, { sesion: edita, rutas: rutas({ "PUT /platform/countries/AR": {} }) });
      const fila = (await screen.findByText("Argentina")).closest("tr")!;
      const moneda = within(fila).getByDisplayValue("ARS");
      const guardar = within(moneda.parentElement!).getByRole("button", { name: "Guardar" });
      expect(guardar).toBeDisabled();
      await user.clear(moneda);
      await user.type(moneda, "usd");
      expect(guardar).toBeEnabled();
      await user.click(guardar);
      expect(await screen.findByText('Moneda de "Argentina" actualizada.')).toBeInTheDocument();
      expect(api.de("PUT /platform/countries/AR")[0].cuerpo).toEqual({ currency: "USD" });
    });

    it("las zonas horarias se separan por coma", async () => {
      const { api, user } = renderPantalla(<CountriesPage />, { sesion: edita, rutas: rutas({ "PUT /platform/countries/AR": {} }) });
      const fila = (await screen.findByText("Argentina")).closest("tr")!;
      const zonas = within(fila).getAllByRole("textbox")[1];
      await user.type(zonas, "America/Argentina/Buenos_Aires, America/Argentina/Cordoba");
      await user.click(within(zonas.parentElement!).getByRole("button", { name: "Guardar" }));
      expect(await screen.findByText('Zonas horarias de "Argentina" actualizadas.')).toBeInTheDocument();
      expect(api.de("PUT /platform/countries/AR")[0].cuerpo).toEqual({ timezones: ["America/Argentina/Buenos_Aires", "America/Argentina/Cordoba"] });
    });

    it("si el servidor rechaza la moneda muestra el motivo", async () => {
      const { user } = renderPantalla(<CountriesPage />, {
        sesion: edita,
        rutas: rutas({ "PUT /platform/countries/AR": { status: 400, body: { error: "Moneda inválida" } } }),
      });
      const fila = (await screen.findByText("Argentina")).closest("tr")!;
      const moneda = within(fila).getByDisplayValue("ARS");
      await user.clear(moneda);
      await user.type(moneda, "XX");
      await user.click(within(moneda.parentElement!).getByRole("button", { name: "Guardar" }));
      expect(await screen.findByText("Moneda inválida")).toBeInTheDocument();
    });
  });

  describe("feriados del país", () => {
    async function abrir(user: ReturnType<typeof renderPantalla>["user"], pais = "México") {
      await user.click(within((await screen.findByText(pais)).closest("tr")!).getByRole("button", { name: "Ver feriados" }));
      return screen.findByRole("dialog");
    }

    it("describe cada regla en palabras: fecha fija, enésimo día, último día del mes y relativa a Pascua", async () => {
      const { user } = renderPantalla(<CountriesPage />, { sesion: soloVer, rutas: rutas() });
      const dialogo = await abrir(user);
      expect(await within(dialogo).findByText("1 de enero")).toBeInTheDocument();
      expect(within(dialogo).getByText("1er lunes de febrero")).toBeInTheDocument();
      expect(within(dialogo).getByText("último lunes de mayo")).toBeInTheDocument();
      expect(within(dialogo).getByText("2 días antes de Pascua")).toBeInTheDocument();
      expect(within(dialogo).getByText("Domingo de Pascua")).toBeInTheDocument();
    });

    it("sin reglas lo dice", async () => {
      const { user } = renderPantalla(<CountriesPage />, { sesion: soloVer, rutas: rutas({ "GET /platform/countries/AR/holiday-rules": [] }) });
      const dialogo = await abrir(user, "Argentina");
      expect(await within(dialogo).findByText(/todavía no tiene reglas de feriados/)).toBeInTheDocument();
    });

    it("quien solo puede ver no edita ni borra ni agrega", async () => {
      const { user } = renderPantalla(<CountriesPage />, { sesion: soloVer, rutas: rutas() });
      const dialogo = await abrir(user);
      await within(dialogo).findByText("1 de enero");
      expect(within(dialogo).queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
      expect(within(dialogo).queryByRole("button", { name: "Borrar" })).not.toBeInTheDocument();
      expect(within(dialogo).queryByRole("heading", { name: "Nuevo feriado" })).not.toBeInTheDocument();
    });

    it("agrega una fecha fija con día y mes", async () => {
      const { api, user } = renderPantalla(<CountriesPage />, { sesion: edita, rutas: rutas({ "POST /platform/countries/MX/holiday-rules": { id: "r9" } }) });
      const dialogo = await abrir(user);
      await within(dialogo).findByText("1 de enero");
      await user.type(within(dialogo).getByLabelText("Nombre"), "Día del Trabajo");
      await user.clear(within(dialogo).getByLabelText("Día"));
      await user.type(within(dialogo).getByLabelText("Día"), "1");
      await user.click(within(dialogo).getByLabelText("Mes"));
      await user.click(await screen.findByRole("option", { name: "mayo" }));
      await user.click(within(dialogo).getByRole("button", { name: "Agregar feriado" }));
      expect(await screen.findByText('Feriado "Día del Trabajo" creado.')).toBeInTheDocument();
      expect(api.de("POST /platform/countries/MX/holiday-rules")[0].cuerpo).toEqual({ name: "Día del Trabajo", kind: "fixed", month: 5, day: 1 });
    });

    it("«el último» día de la semana del mes viaja con ordinal −1", async () => {
      const { api, user } = renderPantalla(<CountriesPage />, { sesion: edita, rutas: rutas({ "POST /platform/countries/MX/holiday-rules": { id: "r9" } }) });
      const dialogo = await abrir(user);
      await within(dialogo).findByText("1 de enero");
      await user.type(within(dialogo).getByLabelText("Nombre"), "Memorial Day");
      await user.click(within(dialogo).getAllByRole("combobox")[0]);
      await user.click(await screen.findByRole("option", { name: "Enésimo día de la semana del mes" }));
      await user.click(within(dialogo).getByLabelText("Ordinal"));
      await user.click(await screen.findByRole("option", { name: "último" }));
      await user.click(within(dialogo).getByLabelText("Mes"));
      await user.click(await screen.findByRole("option", { name: "mayo" }));
      await user.click(within(dialogo).getByRole("button", { name: "Agregar feriado" }));
      await screen.findByText('Feriado "Memorial Day" creado.');
      expect(api.de("POST /platform/countries/MX/holiday-rules")[0].cuerpo).toEqual({ name: "Memorial Day", kind: "nthWeekday", month: 5, weekday: 1, ordinal: -1 });
    });

    it("una regla relativa a la Pascua manda solo los días de diferencia", async () => {
      const { api, user } = renderPantalla(<CountriesPage />, { sesion: edita, rutas: rutas({ "POST /platform/countries/MX/holiday-rules": { id: "r9" } }) });
      const dialogo = await abrir(user);
      await within(dialogo).findByText("1 de enero");
      await user.type(within(dialogo).getByLabelText("Nombre"), "Jueves Santo");
      await user.click(within(dialogo).getAllByRole("combobox")[0]);
      await user.click(await screen.findByRole("option", { name: "Relativa a la Pascua" }));
      const dias = within(dialogo).getByLabelText(/Días respecto al Domingo de Pascua/);
      await user.clear(dias);
      await user.type(dias, "-3");
      await user.click(within(dialogo).getByRole("button", { name: "Agregar feriado" }));
      await screen.findByText('Feriado "Jueves Santo" creado.');
      expect(api.de("POST /platform/countries/MX/holiday-rules")[0].cuerpo).toEqual({ name: "Jueves Santo", kind: "easter", offsetDays: -3 });
    });

    it("editar trae la regla al formulario y guarda con PUT", async () => {
      const { api, user } = renderPantalla(<CountriesPage />, { sesion: edita, rutas: rutas({ "PUT /platform/countries/MX/holiday-rules/r1": {} }) });
      const dialogo = await abrir(user);
      await user.click(within((await within(dialogo).findByText("Año Nuevo")).closest("tr")!).getByRole("button", { name: "Editar" }));
      expect(within(dialogo).getByRole("heading", { name: "Editar feriado" })).toBeInTheDocument();
      expect(within(dialogo).getByLabelText("Nombre")).toHaveValue("Año Nuevo");
      await user.clear(within(dialogo).getByLabelText("Nombre"));
      await user.type(within(dialogo).getByLabelText("Nombre"), "Año Nuevo 2");
      await user.click(within(dialogo).getByRole("button", { name: "Guardar cambios" }));
      expect(await screen.findByText('Feriado "Año Nuevo 2" actualizado.')).toBeInTheDocument();
      expect(api.de("PUT /platform/countries/MX/holiday-rules/r1")[0].cuerpo).toMatchObject({ name: "Año Nuevo 2", kind: "fixed", month: 1, day: 1 });
    });

    it("borrar pide confirmación y avisa que deja de sugerirse", async () => {
      const { api, user } = renderPantalla(<CountriesPage />, { sesion: edita, rutas: rutas({ "DELETE /platform/countries/MX/holiday-rules/r1": { status: 204 } }) });
      const dialogo = await abrir(user);
      await user.click(within((await within(dialogo).findByText("Año Nuevo")).closest("tr")!).getByRole("button", { name: "Borrar" }));
      const aviso = await screen.findByRole("alertdialog");
      expect(within(aviso).getByText(/Deja de sugerirse a las clínicas de México/)).toBeInTheDocument();
      expect(api.llamadas.filter((l) => l.metodo === "DELETE")).toHaveLength(0);
      await user.click(within(aviso).getByRole("button", { name: "Borrar" }));
      expect(await screen.findByText('Feriado "Año Nuevo" borrado.')).toBeInTheDocument();
    });

    it("muestra el rechazo del servidor al guardar una regla", async () => {
      const { user } = renderPantalla(<CountriesPage />, {
        sesion: edita,
        rutas: rutas({ "POST /platform/countries/MX/holiday-rules": { status: 400, body: { error: "Ese día no existe en ese mes" } } }),
      });
      const dialogo = await abrir(user);
      await within(dialogo).findByText("1 de enero");
      await user.type(within(dialogo).getByLabelText("Nombre"), "Raro");
      await user.click(within(dialogo).getByRole("button", { name: "Agregar feriado" }));
      expect((await screen.findAllByText("Ese día no existe en ese mes")).length).toBeGreaterThan(0);
    });
  });
});
