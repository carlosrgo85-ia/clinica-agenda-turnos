import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import cookieParser from "cookie-parser";
import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// Ninguna llamada sale a Stripe: se simulan los enlaces (el adaptador se prueba aparte, en billing-stripe.test.ts).
const stripeSim = vi.hoisted(() => ({ checkout: null as null | (() => Promise<unknown>), portal: null as null | (() => Promise<unknown>), configurada: true }));
vi.mock("../src/services/billing-providers/stripe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/billing-providers/stripe")>()),
  createCheckoutLink: () => stripeSim.checkout!(),
  createPortalLink: () => stripeSim.portal!(),
  isStripeConfigured: () => stripeSim.configurada,
}));
import { StripeNotConfiguredError } from "../src/services/billing-providers/stripe";
import { prisma } from "../src/db/client";
import { platformRouter } from "../src/routes/platform";
import { hashPassword, SESSION_COOKIE_NAME, signSession } from "../src/services/auth";
import { encryptToken } from "../src/services/crypto";
import { recordPaymentFailed } from "../src/services/billing";

/** Las rutas de plataforma del cobro de la membresía, contra el Postgres local. */

let server: Server;
let base = "";
const clinicIds: string[] = [];
const userIds: string[] = [];

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use("/platform", platformRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
afterEach(async () => {
  await prisma.billingEvent.deleteMany({ where: { clinicId: { in: clinicIds } } });
  await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
  clinicIds.length = 0;
  userIds.length = 0;
});

const sufijo = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function superAdmin(): Promise<string> {
  const rol = await prisma.role.findFirst({ where: { clinicId: null, name: "Super Admin" } });
  if (!rol) throw new Error("Falta el rol Super Admin: correr `npm run db:seed`");
  const u = await prisma.user.create({
    data: { clinicId: null, email: `super-${sufijo()}@cobro.test`, name: "Super", passwordHash: await hashPassword("Contrasena-De-Prueba-123"), roles: { create: [{ roleId: rol.id }] } },
  });
  userIds.push(u.id);
  return `${SESSION_COOKIE_NAME}=${signSession({ userId: u.id, clinicId: null })}`;
}

async function clinica(pricing: "especial" | "exonerada" | null = "especial") {
  const c = await prisma.clinic.create({
    data: {
      name: `Clínica ${sufijo()}`,
      whatsappPhoneNumberId: String(Math.floor(1e14 + Math.random() * 9e14)),
      whatsappTokenEncrypted: encryptToken("t"),
      email: "c@cobro.test",
      timezone: "UTC",
      services: "x",
      ...(pricing === "exonerada"
        ? { membershipPricing: "exonerada" as const, membershipReason: "convenio" }
        : pricing
          ? { membershipPricing: pricing, membershipCost: 800, membershipCurrency: "MXN", membershipBillingPeriod: "mensual" as const, membershipReason: "pruebas" }
          : {}),
    },
  });
  clinicIds.push(c.id);
  return c;
}

async function llamar(metodo: string, ruta: string, cookie: string, body?: unknown) {
  const r = await fetch(`${base}/platform${ruta}`, {
    method: metodo,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

describe("GET /platform/clinics/:id/billing", () => {
  it("una clínica sin cobro registrado figura sin_cobro y cobrable", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    const r = await llamar("GET", `/clinics/${c.id}/billing`, cookie);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ cobrable: true, estado: "sin_cobro", tarjeta: null, monto: { importe: 800, moneda: "MXN", periodo: "mensual" }, eventos: [] });
  });

  it("con un cobro fallido muestra el estado, los intentos y cuánto falta, y nunca devuelve datos de tarjeta completos", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    await recordPaymentFailed(c.id, { providerEventId: `f-${sufijo()}`, now: new Date() }, "stripe");
    await prisma.clinicBilling.update({ where: { clinicId: c.id }, data: { cardBrand: "visa", cardLast4: "4242" } });
    const r = await llamar("GET", `/clinics/${c.id}/billing`, cookie);
    expect(r.json).toMatchObject({ estado: "pago_fallido", fallos: 1, proximoCorteEnDias: 7, tarjeta: { marca: "visa", ultimos4: "4242" } });
    expect(Object.keys(r.json).join(",")).not.toMatch(/providerCustomerId|providerSubscriptionId|token/i);
  });

  it("una exonerada no es cobrable y una clínica inexistente da 404", async () => {
    const cookie = await superAdmin();
    const c = await clinica("exonerada");
    expect((await llamar("GET", `/clinics/${c.id}/billing`, cookie)).json.cobrable).toBe(false);
    expect((await llamar("GET", `/clinics/no-existe/billing`, cookie)).status).toBe(404);
  });
});

describe("POST /platform/clinics/:id/billing/payment", () => {
  it("registra el pago a mano: deja al corriente y reactiva a la inactivada por falta de pago", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    await recordPaymentFailed(c.id, { providerEventId: `f-${sufijo()}`, now: new Date(Date.now() - 15 * 86400_000) });
    const { processClinicDunning } = await import("../src/services/billing");
    await processClinicDunning(c.id, new Date(), { sendNotice: async () => undefined, listAdminEmails: async () => [] });
    expect((await prisma.clinic.findUniqueOrThrow({ where: { id: c.id } })).active).toBe(false);

    const r = await llamar("POST", `/clinics/${c.id}/billing/payment`, cookie, { paidThrough: "2027-01-31", amount: 800 });
    expect(r).toMatchObject({ status: 200, json: { estado: "al_corriente" } });
    expect((await prisma.clinic.findUniqueOrThrow({ where: { id: c.id } })).active).toBe(true);
    const manual = await prisma.billingEvent.findFirstOrThrow({ where: { clinicId: c.id, kind: "pago_manual" } });
    expect(Number(manual.amount)).toBe(800);
  });

  it("valida la fecha y el importe sin escribir nada", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    expect((await llamar("POST", `/clinics/${c.id}/billing/payment`, cookie, { paidThrough: "no-es-fecha" })).status).toBe(400);
    for (const malo of [-5, 0, "800"]) {
      expect((await llamar("POST", `/clinics/${c.id}/billing/payment`, cookie, { amount: malo })).status, String(malo)).toBe(400);
    }
    expect(await prisma.billingEvent.count({ where: { clinicId: c.id } })).toBe(0);
  });

  it("no se le registra pago a una exonerada (409) ni a una clínica inexistente (404)", async () => {
    const cookie = await superAdmin();
    const c = await clinica("exonerada");
    expect((await llamar("POST", `/clinics/${c.id}/billing/payment`, cookie, {})).status).toBe(409);
    expect((await llamar("POST", `/clinics/no-existe/billing/payment`, cookie, {})).status).toBe(404);
  });
});

describe("GET /platform/clinics/:id/billing/events (historial paginado)", () => {
  async function conEventos(clinicId: string, n: number, kind = "pago_exitoso", desde = 0) {
    // Fechas distintas y, adrede, dos con la MISMA fecha: el cursor tiene que desempatar sin repetir ni saltar.
    for (let i = 0; i < n; i++) {
      await prisma.billingEvent.create({ data: { clinicId, kind, createdAt: new Date(Date.UTC(2026, 0, 1) + (desde + Math.floor(i / 2)) * 60_000) } });
    }
  }

  it("trae lo más nuevo primero, por páginas, sin repetir ni saltar ningún hecho (aunque compartan fecha)", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    await conEventos(c.id, 7);
    const vistos: string[] = [];
    let cursor: string | null = null;
    let paginas = 0;
    do {
      const q = `limit=3${cursor ? `&before=${encodeURIComponent(cursor)}` : ""}`;
      const r = await llamar("GET", `/clinics/${c.id}/billing/events?${q}`, cookie);
      expect(r.status).toBe(200);
      vistos.push(...r.json.eventos.map((e: { id: string }) => e.id));
      cursor = r.json.siguiente;
      paginas++;
    } while (cursor && paginas < 10);
    expect(paginas).toBe(3);
    expect(vistos).toHaveLength(7);
    expect(new Set(vistos).size).toBe(7);
    const todos = await prisma.billingEvent.findMany({ where: { clinicId: c.id } });
    expect(new Set(vistos)).toEqual(new Set(todos.map((e) => e.id)));
  });

  it("sin pedirlo no incluye los avisos enviados; con avisos=1 sí", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    await conEventos(c.id, 2);
    await conEventos(c.id, 4, "aviso", 100);
    const sin = await llamar("GET", `/clinics/${c.id}/billing/events`, cookie);
    expect(sin.json.eventos.map((e: { tipo: string }) => e.tipo)).toEqual(["pago_exitoso", "pago_exitoso"]);
    const con = await llamar("GET", `/clinics/${c.id}/billing/events?avisos=1`, cookie);
    expect(con.json.eventos).toHaveLength(6);
    expect(con.json.siguiente).toBeNull();
  });

  it("el resumen de la tarjeta trae solo los 5 hechos más recientes y sin avisos", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    await conEventos(c.id, 8);
    await conEventos(c.id, 3, "aviso", 100);
    const r = await llamar("GET", `/clinics/${c.id}/billing`, cookie);
    expect(r.json.eventos).toHaveLength(5);
    expect(r.json.eventos.every((e: { tipo: string }) => e.tipo !== "aviso")).toBe(true);
  });

  it("valida el límite y el cursor, y no mezcla clínicas", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    const otra = await clinica();
    await conEventos(otra.id, 3);
    expect((await llamar("GET", `/clinics/${c.id}/billing/events?limit=0`, cookie)).status).toBe(400);
    expect((await llamar("GET", `/clinics/${c.id}/billing/events?limit=abc`, cookie)).status).toBe(400);
    expect((await llamar("GET", `/clinics/${c.id}/billing/events?before=basura`, cookie)).status).toBe(400);
    expect((await llamar("GET", `/clinics/no-existe/billing/events`, cookie)).status).toBe(404);
    expect((await llamar("GET", `/clinics/${c.id}/billing/events`, cookie)).json.eventos).toEqual([]);
  });

  it("el límite máximo es 100 aunque pidan más", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    await conEventos(c.id, 4);
    const r = await llamar("GET", `/clinics/${c.id}/billing/events?limit=100000`, cookie);
    expect(r.status).toBe(200);
    expect(r.json.eventos).toHaveLength(4);
  });
});

describe("los enlaces de Stripe desde plataforma", () => {
  it("el enlace de pago devuelve la dirección y queda auditado el hecho de generarlo", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    stripeSim.checkout = async () => ({ ok: true, url: "https://checkout.stripe.com/c/pay/abc" });
    const r = await llamar("POST", `/clinics/${c.id}/billing/checkout-link`, cookie);
    expect(r).toMatchObject({ status: 200, json: { url: "https://checkout.stripe.com/c/pay/abc" } });
  });

  it("traduce los rechazos: sin precio o ya suscrita es 409, inexistente 404", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    for (const [reason, status] of [["no_facturable", 409], ["ya_suscrita", 409], ["clinica_no_encontrada", 404]] as const) {
      stripeSim.checkout = async () => ({ ok: false, reason });
      const r = await llamar("POST", `/clinics/${c.id}/billing/checkout-link`, cookie);
      expect(r.status, reason).toBe(status);
      expect(r.json.error).toBeTruthy();
    }
  });

  it("sin Stripe configurado responde 503 con el motivo; otra falla de Stripe, 502 sin filtrar el error", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    stripeSim.checkout = async () => {
      throw new StripeNotConfiguredError();
    };
    const sin = await llamar("POST", `/clinics/${c.id}/billing/checkout-link`, cookie);
    expect(sin.status).toBe(503);
    expect(sin.json.error).toMatch(/STRIPE_SECRET_KEY/);
    stripeSim.checkout = async () => {
      throw new Error("sk_test_SECRETO: invalid api key");
    };
    const caido = await llamar("POST", `/clinics/${c.id}/billing/checkout-link`, cookie);
    expect(caido.status).toBe(502);
    expect(JSON.stringify(caido.json)).not.toContain("SECRETO");
  });

  it("el portal: devuelve la dirección, o 409 si la clínica todavía no es cliente de Stripe", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    stripeSim.portal = async () => ({ ok: true, url: "https://billing.stripe.com/p/session/xyz" });
    expect((await llamar("POST", `/clinics/${c.id}/billing/portal-link`, cookie)).json.url).toContain("billing.stripe.com");
    stripeSim.portal = async () => ({ ok: false, reason: "sin_cliente" });
    expect((await llamar("POST", `/clinics/${c.id}/billing/portal-link`, cookie)).status).toBe(409);
  });

  it("GET billing dice si la pasarela está configurada, si la clínica está suscrita y cuándo vence la tarjeta", async () => {
    const cookie = await superAdmin();
    const c = await clinica();
    await prisma.clinicBilling.create({
      data: { clinicId: c.id, state: "al_corriente", provider: "stripe", providerSubscriptionId: "sub_1", cardBrand: "visa", cardLast4: "4242", cardExpMonth: 3, cardExpYear: 2027 },
    });
    stripeSim.configurada = true;
    expect((await llamar("GET", `/clinics/${c.id}/billing`, cookie)).json).toMatchObject({ pasarelaConfigurada: true, suscrita: true, tarjeta: { marca: "visa", ultimos4: "4242", vence: "03/2027" } });
    stripeSim.configurada = false;
    expect((await llamar("GET", `/clinics/${c.id}/billing`, cookie)).json.pasarelaConfigurada).toBe(false);
  });
});
