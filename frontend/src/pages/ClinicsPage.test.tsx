// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { ClinicsPage } from "./ClinicsPage";
import { renderPantalla, usuario } from "../test/render";

const CLINICAS = [
  { id: "c1", name: "Clínica Norte", email: "n@x.test", active: true, country: "MX", plan: { id: "p1", name: "Plus" } },
  { id: "c2", name: "Clínica Sur", email: "s@x.test", active: false, country: null, plan: null },
];

const admin = usuario({ clinicId: null, permissions: ["clinicas.ver", "clinicas.crear", "clinicas.editar"] });
const soloVer = usuario({ clinicId: null, permissions: ["clinicas.ver"] });

describe("Clínicas (plataforma)", () => {
  it("lista cada clínica con su país, plan y estado; lo que falta se dice", async () => {
    renderPantalla(<ClinicsPage />, { sesion: admin, rutas: { "GET /platform/clinics": CLINICAS } });
    const norte = (await screen.findByText("Clínica Norte")).closest("tr")!;
    expect(within(norte).getByText("MX")).toBeInTheDocument();
    expect(within(norte).getByText("Plus")).toBeInTheDocument();
    expect(within(norte).getByRole("switch")).toBeChecked();
    expect(within(norte).getByRole("link", { name: /Ver detalle/ })).toHaveAttribute("href", "/platform/clinics/c1");
    const sur = screen.getByText("Clínica Sur").closest("tr")!;
    expect(within(sur).getByText("sin configurar")).toBeInTheDocument();
    expect(within(sur).getByText("sin plan")).toBeInTheDocument();
    expect(within(sur).getByRole("switch")).not.toBeChecked();
  });

  it("un usuario de una clínica no tiene acceso a esta pantalla", async () => {
    renderPantalla(<ClinicsPage />, { sesion: usuario({ clinicId: "c1", permissions: ["clinicas.ver"] }), rutas: { "GET /platform/clinics": CLINICAS } });
    expect(await screen.findByText(/Esta pantalla es de plataforma/)).toBeInTheDocument();
  });

  it("sin clínicas invita a crear la primera (a quien puede)", async () => {
    const a = renderPantalla(<ClinicsPage />, { sesion: admin, rutas: { "GET /platform/clinics": [] } });
    expect(await screen.findByText(/Crea la primera con el botón/)).toBeInTheDocument();
    a.unmount();
    renderPantalla(<ClinicsPage />, { sesion: soloVer, rutas: { "GET /platform/clinics": [] } });
    expect(await screen.findByText("Todavía no se cargó ninguna.")).toBeInTheDocument();
  });

  it("si la API falla muestra el error y permite reintentar", async () => {
    let intento = 0;
    const { user } = renderPantalla(<ClinicsPage />, {
      sesion: admin,
      rutas: { "GET /platform/clinics": () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : CLINICAS) },
    });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Clínica Norte")).toBeInTheDocument();
  });

  describe("permisos", () => {
    it("crear clínica y el interruptor dependen de sus permisos", async () => {
      renderPantalla(<ClinicsPage />, { sesion: soloVer, rutas: { "GET /platform/clinics": CLINICAS } });
      await screen.findByText("Clínica Norte");
      expect(screen.queryByRole("link", { name: /Crear clínica/ })).not.toBeInTheDocument();
      for (const s of screen.getAllByRole("switch")) expect(s).toBeDisabled();
    });

    it("quien puede crear ve el enlace al alta", async () => {
      renderPantalla(<ClinicsPage />, { sesion: admin, rutas: { "GET /platform/clinics": CLINICAS } });
      expect(await screen.findByRole("link", { name: /Crear clínica/ })).toHaveAttribute("href", "/platform/clinics/new");
    });
  });

  describe("activar y desactivar", () => {
    it("desactivar manda active: false y lo avisa", async () => {
      const { api, user } = renderPantalla(<ClinicsPage />, { sesion: admin, rutas: { "GET /platform/clinics": CLINICAS, "PUT /platform/clinics/c1": {} } });
      await user.click(within((await screen.findByText("Clínica Norte")).closest("tr")!).getByRole("switch"));
      expect(await screen.findByText('Clínica "Clínica Norte" desactivada.')).toBeInTheDocument();
      expect(api.de("PUT /platform/clinics/c1")[0].cuerpo).toEqual({ active: false });
    });

    it("activar una desactivada", async () => {
      const { api, user } = renderPantalla(<ClinicsPage />, { sesion: admin, rutas: { "GET /platform/clinics": CLINICAS, "PUT /platform/clinics/c2": {} } });
      await user.click(within((await screen.findByText("Clínica Sur")).closest("tr")!).getByRole("switch"));
      expect(await screen.findByText('Clínica "Clínica Sur" activada.')).toBeInTheDocument();
      expect(api.de("PUT /platform/clinics/c2")[0].cuerpo).toEqual({ active: true });
    });

    it("si el servidor lo rechaza muestra el motivo", async () => {
      const { user } = renderPantalla(<ClinicsPage />, {
        sesion: admin,
        rutas: { "GET /platform/clinics": CLINICAS, "PUT /platform/clinics/c1": { status: 403, body: { error: "No tienes permiso" } } },
      });
      await user.click(within((await screen.findByText("Clínica Norte")).closest("tr")!).getByRole("switch"));
      expect(await screen.findByText("No tienes permiso")).toBeInTheDocument();
    });
  });
});
