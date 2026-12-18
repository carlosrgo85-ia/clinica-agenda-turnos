// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { MembershipCard } from "./MembershipCard";
import { renderPantalla, usuario } from "../../test/render";

function vista(over: Record<string, unknown> = {}) {
  return {
    cobrable: true,
    pasarelaConfigurada: true,
    suscrita: true,
    estado: "al_corriente",
    tarjeta: { marca: "visa", ultimos4: "4242", vence: "03/2027" },
    pagadoHasta: "2026-12-31T00:00:00.000Z",
    primerFalloEn: null,
    proximoCorteEnDias: null,
    monto: { importe: 800, moneda: "MXN", periodo: "mensual" },
    ...over,
  };
}

const admin = usuario({ clinicId: "c1", permissions: ["membresia.ver", "membresia.gestionar"] });
const soloVer = usuario({ clinicId: "c1", permissions: ["membresia.ver"] });

function abrir(sesion = admin, rutas: Record<string, unknown> = {}, redirigir = vi.fn()) {
  const r = renderPantalla(<MembershipCard clinicId="c1" redirigir={redirigir} />, {
    sesion,
    rutas: { "GET /dashboard/clinics/c1/billing": vista(), ...rutas } as never,
  });
  return { ...r, redirigir };
}

describe("Membresía de Pontic (panel de la clínica)", () => {
  it("muestra el estado, el monto más IVA, la tarjeta con su vencimiento y hasta cuándo está pagado", async () => {
    abrir();
    expect(await screen.findByText("Al corriente")).toBeInTheDocument();
    expect(screen.getByText(/800 MXN \(mensual, más IVA\)/)).toBeInTheDocument();
    expect(screen.getByText(/visa terminada en 4242 \(vence 03\/2027\)/)).toBeInTheDocument();
    expect(screen.getByText("Pagado hasta")).toBeInTheDocument();
  });

  it("«Pagado hasta» va solo con la fecha, sin la hora (la hora del cobro no le sirve a la clínica)", async () => {
    abrir(admin, { "GET /dashboard/clinics/c1/billing": vista({ pagadoHasta: "2027-01-18T16:00:00.000Z" }) });
    const fila = (await screen.findByText("Pagado hasta")).nextElementSibling!;
    expect(fila.textContent).toMatch(/^\d{2}\/\d{2}\/2027$/);
    expect(fila.textContent).not.toMatch(/\d{1,2}:\d{2}/);
  });

  it("con la tarjeta ya registrada el botón es «Cambiar mi tarjeta» y lleva al portal de Stripe", async () => {
    const { api, user, redirigir } = abrir(admin, { "POST /dashboard/clinics/c1/billing/portal": { url: "https://billing.stripe.com/p/session/xyz" } });
    await user.click(await screen.findByRole("button", { name: "Cambiar mi tarjeta" }));
    expect(api.de("POST /dashboard/clinics/c1/billing/portal")).toHaveLength(1);
    expect(redirigir).toHaveBeenCalledWith("https://billing.stripe.com/p/session/xyz");
    expect(screen.queryByRole("button", { name: "Registrar mi tarjeta" })).not.toBeInTheDocument();
  });

  it("sin tarjeta el botón es «Registrar mi tarjeta» y lleva al pago de Stripe", async () => {
    const { api, user, redirigir } = abrir(admin, {
      "GET /dashboard/clinics/c1/billing": vista({ suscrita: false, estado: "sin_cobro", tarjeta: null, pagadoHasta: null }),
      "POST /dashboard/clinics/c1/billing/checkout": { url: "https://checkout.stripe.com/c/pay/abc" },
    });
    expect(await screen.findByText("Sin tarjeta registrada")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Registrar mi tarjeta" }));
    expect(api.de("POST /dashboard/clinics/c1/billing/checkout")).toHaveLength(1);
    expect(redirigir).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/abc");
  });

  it("aclara que Pontic no ve ni guarda el número de la tarjeta", async () => {
    abrir();
    expect(await screen.findByText(/Pontic no ve ni guarda el número de tu tarjeta/)).toBeInTheDocument();
  });

  it("con el pago fallido explica qué pasa y cuántos días quedan", async () => {
    abrir(admin, { "GET /dashboard/clinics/c1/billing": vista({ estado: "pago_fallido", proximoCorteEnDias: 4 }) });
    expect(await screen.findByText("No pudimos cobrar tu membresía")).toBeInTheDocument();
    expect(screen.getByText("En 4 día(s)")).toBeInTheDocument();
  });

  it("suspendida e inactiva dicen qué dejó de funcionar", async () => {
    abrir(admin, { "GET /dashboard/clinics/c1/billing": vista({ estado: "suspendida", proximoCorteEnDias: 3 }) });
    expect(await screen.findByText(/El asistente sigue contestando a quienes escriben/)).toBeInTheDocument();
  });

  it("inactiva: dice que el asistente no contesta y no muestra una cuenta regresiva", async () => {
    abrir(admin, { "GET /dashboard/clinics/c1/billing": vista({ estado: "inactiva", proximoCorteEnDias: null }) });
    expect(await screen.findByText(/El asistente no está contestando a tus pacientes/)).toBeInTheDocument();
    expect(screen.queryByText("Próximo paso")).not.toBeInTheDocument();
  });

  it("quien solo puede ver no tiene botón y se le indica a quién pedirlo", async () => {
    abrir(soloVer);
    await screen.findByText("Al corriente");
    expect(screen.queryByRole("button", { name: /tarjeta/ })).not.toBeInTheDocument();
    expect(screen.getByText(/pídeselo a quien administra tu clínica/)).toBeInTheDocument();
  });

  it("si el pago en línea no está disponible lo dice y no ofrece botones", async () => {
    abrir(admin, { "GET /dashboard/clinics/c1/billing": vista({ pasarelaConfigurada: false }) });
    expect(await screen.findByText(/El pago en línea todavía no está disponible/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /tarjeta/ })).not.toBeInTheDocument();
  });

  it("una clínica exonerada o sin precio no ve la tarjeta", async () => {
    const { api } = abrir(admin, { "GET /dashboard/clinics/c1/billing": vista({ cobrable: false }) });
    // Hay que esperar a que la consulta TERMINE: antes de eso la tarjeta tampoco se ve, y la prueba pasaría aunque estuviera rota.
    await vi.waitFor(() => expect(api.de("GET /dashboard/clinics/c1/billing")).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Membresía de Pontic")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /tarjeta/ })).not.toBeInTheDocument();
  });

  it("si Stripe no puede abrir la página de pago muestra el motivo y no redirige", async () => {
    const { user, redirigir } = abrir(admin, { "POST /dashboard/clinics/c1/billing/portal": { status: 502, body: { error: "Stripe no pudo crear el enlace. Intenta de nuevo." } } });
    await user.click(await screen.findByRole("button", { name: "Cambiar mi tarjeta" }));
    expect(await screen.findByText("Stripe no pudo crear el enlace. Intenta de nuevo.")).toBeInTheDocument();
    expect(redirigir).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Cambiar mi tarjeta" })).toBeEnabled();
  });

  it("si la API falla lo muestra", async () => {
    abrir(admin, { "GET /dashboard/clinics/c1/billing": { status: 500, body: { error: "Base caída" } } });
    expect(await screen.findByText("Base caída")).toBeInTheDocument();
  });
});
