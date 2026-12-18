import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import Stripe from "stripe";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// Las variables de Stripe se leen al cargar `env`: se fijan ANTES de importar nada.
vi.hoisted(() => {
  process.env.STRIPE_SECRET_KEY = "sk_test_unitario";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_unitario";
});

import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { createCheckoutLink, createPortalLink, handleStripeEvent, verifyWebhook } from "../src/services/billing-providers/stripe";
import { billingWebhookRouter } from "../src/routes/billing-webhook";
import { recordPaymentSucceeded } from "../src/services/billing";

/** El adaptador de Stripe con un cliente simulado: ninguna llamada sale a la red. La firma del webhook sí se verifica de verdad. */

const clinicIds: string[] = [];
afterEach(async () => {
  await prisma.billingEvent.deleteMany({ where: { clinicId: { in: clinicIds } } });
  await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
  clinicIds.length = 0;
});

const sufijo = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function clinica(over: { pricing?: "especial" | "exonerada" | null; period?: "mensual" | "anual" } = {}) {
  const pricing = over.pricing === undefined ? "especial" : over.pricing;
  const c = await prisma.clinic.create({
    data: {
      name: `Clínica stripe ${sufijo()}`,
      whatsappPhoneNumberId: String(Math.floor(1e14 + Math.random() * 9e14)),
      whatsappTokenEncrypted: encryptToken("t"),
      email: "clinica@stripe.test",
      billingEmail: "facturas@stripe.test",
      billingLegalName: "Clínica Dental SA de CV",
      timezone: "UTC",
      services: "x",
      ...(pricing === "exonerada"
        ? { membershipPricing: "exonerada" as const, membershipReason: "convenio" }
        : pricing
          ? { membershipPricing: pricing, membershipCost: 800, membershipCurrency: "MXN", membershipBillingPeriod: over.period ?? ("mensual" as const), membershipReason: "pruebas" }
          : {}),
    },
  });
  clinicIds.push(c.id);
  return c;
}

/** Un cliente de Stripe de mentira que anota lo que se le pide. */
function fakeStripe(over: { taxRates?: unknown[]; sessionUrl?: string | null; card?: unknown } = {}) {
  const llamadas = { customers: [] as unknown[], sessions: [] as unknown[], portal: [] as unknown[], taxCreate: [] as unknown[], subscriptions: [] as unknown[] };
  const client = {
    customers: {
      create: async (p: unknown) => {
        llamadas.customers.push(p);
        return { id: "cus_123" };
      },
    },
    taxRates: {
      list: async () => ({ data: over.taxRates ?? [] }),
      create: async (p: unknown) => {
        llamadas.taxCreate.push(p);
        return { id: "txr_nuevo" };
      },
    },
    checkout: {
      sessions: {
        create: async (p: unknown) => {
          llamadas.sessions.push(p);
          return { url: over.sessionUrl === undefined ? "https://checkout.stripe.com/c/pay/abc" : over.sessionUrl };
        },
      },
    },
    billingPortal: {
      sessions: {
        create: async (p: unknown) => {
          llamadas.portal.push(p);
          return { url: "https://billing.stripe.com/p/session/xyz" };
        },
      },
    },
    charges: {
      retrieve: async (id: string) => ({ id, customer: "cus_123", metadata: {}, currency: "mxn" }),
    },
    subscriptions: {
      retrieve: async (id: string, opts: unknown) => {
        llamadas.subscriptions.push({ id, opts });
        if (over.card === null) throw new Error("Stripe caído");
        return { default_payment_method: over.card ?? { card: { brand: "visa", last4: "4242", exp_month: 3, exp_year: 2027 } } };
      },
    },
  };
  return { client: client as unknown as Stripe, llamadas };
}

describe("el enlace de pago (Checkout)", () => {
  it("arma una suscripción con el monto copiado de la clínica, sin IVA, con IVA del 16 % aparte y solo tarjeta", async () => {
    const c = await clinica();
    const { client, llamadas } = fakeStripe();
    const r = await createCheckoutLink(c.id, client);
    expect(r).toEqual({ ok: true, url: "https://checkout.stripe.com/c/pay/abc" });
    const s = llamadas.sessions[0] as Record<string, any>;
    expect(s.mode).toBe("subscription");
    expect(s.customer).toBe("cus_123");
    expect(s.allowed_payment_method_types).toEqual(["card"]);
    expect(s.payment_method_collection).toBe("always");
    expect(s.metadata).toEqual({ clinicId: c.id });
    expect(s.subscription_data).toEqual({ metadata: { clinicId: c.id } });
    const linea = s.line_items[0];
    expect(linea.price_data).toMatchObject({ currency: "mxn", unit_amount: 80000, recurring: { interval: "month" } });
    expect(linea.tax_rates).toEqual(["txr_nuevo"]);
    expect(llamadas.taxCreate[0]).toMatchObject({ display_name: "IVA", percentage: 16, inclusive: false });
  });

  it("el regreso desde Stripe apunta a Configuración (que existe), con ?cobro=ok o ?cobro=cancelado", async () => {
    const c = await clinica();
    const { client, llamadas } = fakeStripe();
    await createCheckoutLink(c.id, client);
    const s = llamadas.sessions[0] as Record<string, string>;
    expect(new URL(s.success_url).pathname).toBe("/app/configuration");
    expect(new URL(s.success_url).search).toBe("?cobro=ok");
    expect(new URL(s.cancel_url).pathname).toBe("/app/configuration");
    expect(new URL(s.cancel_url).search).toBe("?cobro=cancelado");
  });

  it("no hay período de prueba: el primer cobro es al registrar la tarjeta", async () => {
    const c = await clinica();
    const { client, llamadas } = fakeStripe();
    await createCheckoutLink(c.id, client);
    const s = llamadas.sessions[0] as Record<string, any>;
    expect(JSON.stringify(s)).not.toMatch(/trial/);
  });

  it("un plan anual se cobra por año, y reutiliza el IVA que ya existe en Stripe", async () => {
    const c = await clinica({ period: "anual" });
    const { client, llamadas } = fakeStripe({ taxRates: [{ id: "txr_viejo", display_name: "IVA", percentage: 16, inclusive: false }] });
    await createCheckoutLink(c.id, client);
    const s = llamadas.sessions[0] as Record<string, any>;
    expect(s.line_items[0].price_data.recurring.interval).toBe("year");
    expect(s.line_items[0].tax_rates).toEqual(["txr_viejo"]);
    expect(llamadas.taxCreate).toHaveLength(0);
  });

  it("crea el cliente de Stripe con los datos de facturación y lo reutiliza la próxima vez", async () => {
    const c = await clinica();
    const { client, llamadas } = fakeStripe();
    await createCheckoutLink(c.id, client);
    await createCheckoutLink(c.id, client);
    expect(llamadas.customers).toHaveLength(1);
    expect(llamadas.customers[0]).toEqual({ name: "Clínica Dental SA de CV", email: "facturas@stripe.test", metadata: { clinicId: c.id } });
    expect((await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } })).providerCustomerId).toBe("cus_123");
  });

  it("rechaza una clínica exonerada, sin precio o inexistente, y a la que ya está suscrita", async () => {
    const { client, llamadas } = fakeStripe();
    expect(await createCheckoutLink((await clinica({ pricing: "exonerada" })).id, client)).toEqual({ ok: false, reason: "no_facturable" });
    expect(await createCheckoutLink((await clinica({ pricing: null })).id, client)).toEqual({ ok: false, reason: "no_facturable" });
    expect(await createCheckoutLink("no-existe", client)).toEqual({ ok: false, reason: "clinica_no_encontrada" });
    const c = await clinica();
    await prisma.clinicBilling.create({ data: { clinicId: c.id, provider: "stripe", providerSubscriptionId: "sub_1" } });
    expect(await createCheckoutLink(c.id, client)).toEqual({ ok: false, reason: "ya_suscrita" });
    expect(llamadas.sessions).toHaveLength(0);
  });

  it("si Stripe no devuelve la dirección, falla en vez de entregar un enlace vacío", async () => {
    const c = await clinica();
    await expect(createCheckoutLink(c.id, fakeStripe({ sessionUrl: null }).client)).rejects.toThrow(/no devolvió/);
  });
});

describe("el portal para cambiar la tarjeta", () => {
  it("necesita que la clínica ya sea cliente de Stripe", async () => {
    const c = await clinica();
    const { client, llamadas } = fakeStripe();
    expect(await createPortalLink(c.id, client)).toEqual({ ok: false, reason: "sin_cliente" });
    await prisma.clinicBilling.create({ data: { clinicId: c.id, provider: "stripe", providerCustomerId: "cus_9" } });
    const r = await createPortalLink(c.id, client);
    expect(r).toEqual({ ok: true, url: "https://billing.stripe.com/p/session/xyz" });
    expect(new URL((llamadas.portal[0] as { return_url: string }).return_url).pathname).toBe("/app/configuration");
  });
});

// --- Webhook ---

const firmar = (payload: string) => new Stripe("sk_test_x").webhooks.generateTestHeaderString({ payload, secret: "whsec_unitario" });

function evento(type: string, object: Record<string, unknown>, id = `evt_${sufijo()}`) {
  return { id, type, data: { object } } as unknown as Stripe.Event;
}

const facturaPagada = (clinicId: string, over: Record<string, unknown> = {}) => ({
  customer: "cus_123",
  amount_paid: 92800,
  amount_due: 92800,
  currency: "mxn",
  parent: { subscription_details: { subscription: "sub_1", metadata: { clinicId } } },
  lines: { data: [{ period: { start: 1_780_000_000, end: 1_782_592_000 } }] },
  ...over,
});

describe("los avisos de Stripe (webhook)", () => {
  it("verifica la firma contra el cuerpo crudo: acepta la buena y rechaza la mala, la ajena y la ausente", () => {
    const cuerpo = JSON.stringify({ id: "evt_1", object: "event", type: "invoice.paid", data: { object: {} } });
    expect(verifyWebhook(cuerpo, firmar(cuerpo), new Stripe("sk_test_x")).id).toBe("evt_1");
    expect(() => verifyWebhook(cuerpo, "t=1,v1=falsa", new Stripe("sk_test_x"))).toThrow();
    expect(() => verifyWebhook(cuerpo + " ", firmar(cuerpo), new Stripe("sk_test_x"))).toThrow(); // el cuerpo cambió
    expect(() => verifyWebhook(cuerpo, undefined, new Stripe("sk_test_x"))).toThrow(/firma/i);
  });

  it("checkout completado: liga a la clínica con su cliente y su suscripción", async () => {
    const c = await clinica();
    const r = await handleStripeEvent(evento("checkout.session.completed", { mode: "subscription", customer: "cus_123", subscription: "sub_1", metadata: { clinicId: c.id } }), fakeStripe().client);
    expect(r).toEqual({ handled: true, kind: "suscripcion_creada" });
    expect(await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } })).toMatchObject({ provider: "stripe", providerCustomerId: "cus_123", providerSubscriptionId: "sub_1" });
  });

  it("pago exitoso: queda al corriente, con «pagado hasta» el fin del período y la tarjeta (marca, 4 dígitos y vencimiento)", async () => {
    const c = await clinica();
    const { client, llamadas } = fakeStripe();
    const r = await handleStripeEvent(evento("invoice.paid", facturaPagada(c.id)), client);
    expect(r).toEqual({ handled: true, kind: "pago_exitoso" });
    const b = await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } });
    expect(b).toMatchObject({ state: "al_corriente", provider: "stripe", providerSubscriptionId: "sub_1", cardBrand: "visa", cardLast4: "4242", cardExpMonth: 3, cardExpYear: 2027 });
    expect(b.paidThrough?.getTime()).toBe(1_782_592_000 * 1000);
    expect(llamadas.subscriptions[0]).toMatchObject({ id: "sub_1", opts: { expand: ["default_payment_method"] } });
    const ev = await prisma.billingEvent.findFirstOrThrow({ where: { clinicId: c.id, kind: "pago_exitoso" } });
    expect(Number(ev.amount)).toBe(928);
    expect(ev.currency).toBe("MXN");
  });

  it("si no se pueden leer los datos de la tarjeta, el pago igual se registra", async () => {
    const c = await clinica();
    const r = await handleStripeEvent(evento("invoice.paid", facturaPagada(c.id)), fakeStripe({ card: null }).client);
    expect(r).toMatchObject({ handled: true });
    const b = await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } });
    expect(b.state).toBe("al_corriente");
    expect(b.cardLast4).toBeNull();
  });

  it("una factura SUELTA (sin suscripción) cuenta como pago pero no borra la suscripción ni retrocede «pagado hasta»", async () => {
    const c = await clinica();
    await handleStripeEvent(evento("invoice.paid", facturaPagada(c.id)), fakeStripe().client);
    const antes = await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } });
    const suelta = facturaPagada(c.id, { parent: null, lines: { data: [{ period: { start: 1_700_000_000, end: 1_700_000_100 } }] } });
    expect(await handleStripeEvent(evento("invoice.paid", suelta), fakeStripe().client)).toMatchObject({ handled: true });
    const despues = await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } });
    expect(despues.providerSubscriptionId).toBe("sub_1");
    expect(despues.paidThrough?.getTime()).toBe(antes.paidThrough?.getTime());
    expect(await prisma.billingEvent.count({ where: { clinicId: c.id, kind: "pago_exitoso" } })).toBe(2);
  });

  it("un pago fuera de orden (de un período anterior) no retrocede «pagado hasta»", async () => {
    const c = await clinica();
    await handleStripeEvent(evento("invoice.paid", facturaPagada(c.id, { lines: { data: [{ period: { start: 1_782_592_000, end: 1_785_184_000 } }] } })), fakeStripe().client);
    await handleStripeEvent(evento("invoice.paid", facturaPagada(c.id, { lines: { data: [{ period: { start: 1_780_000_000, end: 1_782_592_000 } }] } })), fakeStripe().client);
    expect((await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } })).paidThrough?.getTime()).toBe(1_785_184_000 * 1000);
  });

  it("encuentra a la clínica por el cliente de Stripe cuando el evento no trae metadatos", async () => {
    const c = await clinica();
    await prisma.clinicBilling.create({ data: { clinicId: c.id, provider: "stripe", providerCustomerId: "cus_sin_meta" } });
    const f = facturaPagada(c.id, { customer: "cus_sin_meta", parent: { subscription_details: { subscription: "sub_1", metadata: {} } } });
    expect(await handleStripeEvent(evento("invoice.paid", f), fakeStripe().client)).toMatchObject({ handled: true });
  });

  it("el mismo evento llegando otra vez no se aplica dos veces", async () => {
    const c = await clinica();
    const e = evento("invoice.paid", facturaPagada(c.id), "evt_repetido");
    await handleStripeEvent(e, fakeStripe().client);
    await handleStripeEvent(e, fakeStripe().client);
    expect(await prisma.billingEvent.count({ where: { clinicId: c.id, kind: "pago_exitoso" } })).toBe(1);
  });

  it("cobro fallido: arranca el ciclo (pago fallido) y cuenta los intentos", async () => {
    const c = await clinica();
    expect(await handleStripeEvent(evento("invoice.payment_failed", facturaPagada(c.id)), fakeStripe().client)).toEqual({ handled: true, kind: "pago_fallido" });
    await handleStripeEvent(evento("invoice.payment_failed", facturaPagada(c.id)), fakeStripe().client);
    const b = await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } });
    expect(b).toMatchObject({ state: "pago_fallido", failureCount: 2, provider: "stripe" });
  });

  it("un pago exitoso después de fallar deja todo como estaba", async () => {
    const c = await clinica();
    await handleStripeEvent(evento("invoice.payment_failed", facturaPagada(c.id)), fakeStripe().client);
    await handleStripeEvent(evento("invoice.paid", facturaPagada(c.id)), fakeStripe().client);
    expect(await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } })).toMatchObject({ state: "al_corriente", failureCount: 0, firstFailureAt: null });
  });

  it("suscripción cancelada: queda el hecho y se suelta la suscripción, sin cambiar el estado", async () => {
    const c = await clinica();
    await recordPaymentSucceeded(c.id, { providerEventId: "p", provider: "stripe", providerSubscriptionId: "sub_1" });
    const r = await handleStripeEvent(evento("customer.subscription.deleted", { customer: "cus_123", metadata: { clinicId: c.id } }), fakeStripe().client);
    expect(r).toEqual({ handled: true, kind: "suscripcion_cancelada" });
    const b = await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } });
    expect(b).toMatchObject({ state: "al_corriente", providerSubscriptionId: null });
    expect(await prisma.billingEvent.count({ where: { clinicId: c.id, kind: "suscripcion_cancelada" } })).toBe(1);
  });

  it("ignora lo que no es de una clínica de Pontic o no usamos, sin lanzar", async () => {
    const { client } = fakeStripe();
    expect(await handleStripeEvent(evento("invoice.paid", facturaPagada("x", { customer: "cus_desconocido", parent: { subscription_details: { metadata: {} } } })), client)).toEqual({ handled: false, reason: "sin_clinica" });
    expect(await handleStripeEvent(evento("customer.created", {}), client)).toEqual({ handled: false, reason: "evento_no_usado" });
    expect(await handleStripeEvent(evento("checkout.session.completed", { mode: "payment", metadata: {} }), client)).toEqual({ handled: false, reason: "no_es_suscripcion" });
  });

  it("no guarda ningún dato de tarjeta fuera de marca, 4 dígitos y vencimiento", async () => {
    const c = await clinica();
    await handleStripeEvent(evento("invoice.paid", facturaPagada(c.id)), fakeStripe({ card: { card: { brand: "visa", last4: "4242", exp_month: 3, exp_year: 2027, fingerprint: "FP123SECRETO", number: "4242424242424242" } } }).client);
    const todo = JSON.stringify([await prisma.clinicBilling.findMany({ where: { clinicId: c.id } }), await prisma.billingEvent.findMany({ where: { clinicId: c.id } })]);
    expect(todo).not.toContain("4242424242424242");
    expect(todo).not.toContain("FP123SECRETO");
  });
});

describe("otros avisos de Stripe que importan", () => {
  const tarjeta = (last4: string, mes = 3, anio = 2027) => ({ card: { brand: "visa", last4, exp_month: mes, exp_year: anio } });
  const conTarjeta = async (c: { id: string }) => handleStripeEvent(evento("invoice.paid", facturaPagada(c.id)), fakeStripe().client); // deja visa 4242 · 03/2027

  it("la clínica cambia la tarjeta en el portal: la que se muestra y el aviso de vencimiento pasan a ser la nueva, sin esperar al próximo pago", async () => {
    const c = await clinica();
    await conTarjeta(c);
    const r = await handleStripeEvent(evento("customer.subscription.updated", { id: "sub_1", customer: "cus_123", metadata: { clinicId: c.id } }), fakeStripe({ card: tarjeta("9999", 8, 2030) }).client);
    expect(r).toEqual({ handled: true, kind: "tarjeta_actualizada" });
    expect(await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } })).toMatchObject({ cardLast4: "9999", cardExpMonth: 8, cardExpYear: 2030 });
    expect(await prisma.billingEvent.count({ where: { clinicId: c.id, kind: "tarjeta_actualizada" } })).toBe(1);
  });

  it("customer.subscription.updated llega por muchas razones: si la tarjeta es la misma no cambia nada ni llena el historial", async () => {
    const c = await clinica();
    await conTarjeta(c);
    for (let i = 0; i < 3; i++) {
      const r = await handleStripeEvent(evento("customer.subscription.updated", { id: "sub_1", customer: "cus_123", metadata: { clinicId: c.id } }), fakeStripe({ card: tarjeta("4242") }).client);
      expect(r).toEqual({ handled: false, reason: "sin_cambios" });
    }
    expect(await prisma.billingEvent.count({ where: { clinicId: c.id, kind: "tarjeta_actualizada" } })).toBe(0);
  });

  it("el mismo aviso de cambio de tarjeta repetido no se aplica dos veces", async () => {
    const c = await clinica();
    await conTarjeta(c);
    const e = evento("customer.subscription.updated", { id: "sub_1", customer: "cus_123", metadata: { clinicId: c.id } }, "evt_tarjeta_repetido");
    await handleStripeEvent(e, fakeStripe({ card: tarjeta("1111") }).client);
    await handleStripeEvent(e, fakeStripe({ card: tarjeta("1111") }).client);
    expect(await prisma.billingEvent.count({ where: { clinicId: c.id, kind: "tarjeta_actualizada" } })).toBe(1);
  });

  it("el banco renovó la tarjeta solo (actualización automática): se vuelve a leer la tarjeta de la suscripción", async () => {
    const c = await clinica();
    await conTarjeta(c);
    const r = await handleStripeEvent(evento("payment_method.automatically_updated", { id: "pm_1", customer: "cus_123" }), fakeStripe({ card: tarjeta("4242", 11, 2031) }).client);
    expect(r).toEqual({ handled: true, kind: "tarjeta_actualizada" });
    expect(await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } })).toMatchObject({ cardLast4: "4242", cardExpMonth: 11, cardExpYear: 2031 });
  });

  it("el banco pide autenticar el cobro: queda anotado y la clínica NO cambia de estado", async () => {
    const c = await clinica();
    await conTarjeta(c);
    const r = await handleStripeEvent(evento("invoice.payment_action_required", facturaPagada(c.id)), fakeStripe().client);
    expect(r).toEqual({ handled: true, kind: "requiere_autenticacion" });
    expect(await prisma.billingEvent.count({ where: { clinicId: c.id, kind: "requiere_autenticacion" } })).toBe(1);
    expect((await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } })).state).toBe("al_corriente");
  });

  it("un reembolso queda en el historial con su importe y no cambia el estado", async () => {
    const c = await clinica();
    await conTarjeta(c);
    const r = await handleStripeEvent(evento("charge.refunded", { customer: "cus_123", metadata: { clinicId: c.id }, amount_refunded: 92800, currency: "mxn" }), fakeStripe().client);
    expect(r).toEqual({ handled: true, kind: "reembolso" });
    const ev = await prisma.billingEvent.findFirstOrThrow({ where: { clinicId: c.id, kind: "reembolso" } });
    expect(Number(ev.amount)).toBe(928);
    expect((await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } })).state).toBe("al_corriente");
  });

  it("un contracargo queda en el historial Y deja un aviso en Monitoreo para responder a tiempo", async () => {
    const c = await clinica();
    await conTarjeta(c);
    await prisma.systemEvent.deleteMany({ where: { clinicId: c.id } });
    const r = await handleStripeEvent(evento("charge.dispute.created", { charge: "ch_1", amount: 92800, currency: "mxn" }), fakeStripe().client);
    expect(r).toEqual({ handled: true, kind: "contracargo" });
    expect(await prisma.billingEvent.count({ where: { clinicId: c.id, kind: "contracargo" } })).toBe(1);
    const aviso = await prisma.systemEvent.findFirstOrThrow({ where: { clinicId: c.id, kind: "cobro_webhook" } });
    expect(aviso.message).toMatch(/Contracargo.*responder la disputa/);
    await prisma.systemEvent.deleteMany({ where: { clinicId: c.id } });
  });

  it("si no son de una clínica de Pontic se ignoran, sin lanzar", async () => {
    const { client } = fakeStripe();
    for (const [tipo, obj] of [
      ["customer.subscription.updated", { id: "sub_x", customer: "cus_nadie", metadata: {} }],
      ["payment_method.automatically_updated", { id: "pm_x", customer: "cus_nadie" }],
      ["invoice.payment_action_required", { customer: "cus_nadie", amount_due: 100, currency: "mxn", parent: null }],
      ["charge.refunded", { customer: "cus_nadie", metadata: {}, amount_refunded: 100, currency: "mxn" }],
      ["charge.dispute.created", { charge: "ch_x", amount: 100, currency: "mxn" }],
    ] as const) {
      expect(await handleStripeEvent(evento(tipo, obj as unknown as Record<string, unknown>), client), tipo).toEqual({ handled: false, reason: "sin_clinica" });
    }
  });
});

describe("la ruta pública del webhook", () => {
  let server: Server;
  let base = "";
  beforeAll(async () => {
    const app = express();
    app.use("/billing/webhook", express.raw({ type: "application/json" }));
    app.use(express.json());
    app.use("/billing/webhook", billingWebhookRouter);
    await new Promise<void>((resolve) => {
      server = app.listen(0, resolve);
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const enviar = (cuerpo: string, firma?: string) =>
    fetch(`${base}/billing/webhook/stripe`, { method: "POST", headers: { "content-type": "application/json", ...(firma ? { "stripe-signature": firma } : {}) }, body: cuerpo });

  it("sin firma o con firma falsa responde 400 y no toca nada", async () => {
    const c = await clinica();
    const cuerpo = JSON.stringify({ id: "evt_r", object: "event", type: "invoice.payment_failed", data: { object: facturaPagada(c.id) } });
    expect((await enviar(cuerpo)).status).toBe(400);
    expect((await enviar(cuerpo, "t=1,v1=falsa")).status).toBe(400);
    expect(await prisma.clinicBilling.findUnique({ where: { clinicId: c.id } })).toBeNull();
  });

  it("con la firma buena aplica el evento y contesta 200", async () => {
    const c = await clinica();
    const cuerpo = JSON.stringify({ id: `evt_${sufijo()}`, object: "event", type: "invoice.payment_failed", data: { object: facturaPagada(c.id) } });
    const r = await enviar(cuerpo, firmar(cuerpo));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ received: true, handled: true, kind: "pago_fallido" });
    expect((await prisma.clinicBilling.findUniqueOrThrow({ where: { clinicId: c.id } })).state).toBe("pago_fallido");
  });

  it("un evento que no nos importa también contesta 200 (para que Stripe no reintente)", async () => {
    const cuerpo = JSON.stringify({ id: `evt_${sufijo()}`, object: "event", type: "customer.created", data: { object: {} } });
    const r = await enviar(cuerpo, firmar(cuerpo));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ handled: false, reason: "evento_no_usado" });
  });
});
