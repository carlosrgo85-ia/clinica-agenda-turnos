import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import cookieParser from "cookie-parser";
import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// Ninguna llamada sale a Stripe: los enlaces se simulan (el adaptador se prueba aparte).
const stripeSim = vi.hoisted(() => ({ checkout: null as null | (() => Promise<unknown>), portal: null as null | (() => Promise<unknown>), configurada: true }));
vi.mock("../src/services/billing-providers/stripe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/billing-providers/stripe")>()),
  createCheckoutLink: () => stripeSim.checkout!(),
  createPortalLink: () => stripeSim.portal!(),
  isStripeConfigured: () => stripeSim.configurada,
}));

import { prisma } from "../src/db/client";
import { dashboardRouter } from "../src/routes/dashboard";
import { hashPassword, SESSION_COOKIE_NAME, signSession } from "../src/services/auth";
import { encryptToken } from "../src/services/crypto";
import { ensureClinicAdminRole } from "../src/repositories/roles.repository";
import { PERMISSIONS } from "../src/config/permissions";

/** La membresía de Pontic vista desde la propia clínica: ver cómo va el pago y registrar o cambiar la tarjeta. */

let server: Server;
let base = "";
const clinicIds: string[] = [];
const userIds: string[] = [];
const roleIds: string[] = [];

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use("/dashboard", dashboardRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
afterEach(async () => {
  await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.rolePermission.deleteMany({ where: { roleId: { in: roleIds } } });
  await prisma.role.deleteMany({ where: { id: { in: roleIds } } });
  await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
  clinicIds.length = 0;
  userIds.length = 0;
  roleIds.length = 0;
});

const sufijo = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function clinica() {
  const c = await prisma.clinic.create({
    data: {
      name: `Clínica ${sufijo()}`,
      whatsappPhoneNumberId: String(Math.floor(1e14 + Math.random() * 9e14)),
      whatsappTokenEncrypted: encryptToken("t"),
      email: "c@clinica.test",
      timezone: "UTC",
      services: "x",
      membershipPricing: "especial",
      membershipCost: 800,
      membershipCurrency: "MXN",
      membershipBillingPeriod: "mensual",
      membershipReason: "pruebas",
    },
  });
  clinicIds.push(c.id);
  return c;
}

/** Un usuario de la clínica: el administrador (trae los permisos de membresía) o uno con los permisos que se indiquen. */
async function usuario(clinicId: string, permisos: "admin" | string[]): Promise<string> {
  let roleId: string;
  if (permisos === "admin") {
    roleId = (await ensureClinicAdminRole(clinicId)).id;
  } else {
    const rol = await prisma.role.create({ data: { clinicId, name: `Rol ${sufijo()}`, permissions: { create: permisos.map((permissionId) => ({ permissionId })) } } });
    roleIds.push(rol.id);
    roleId = rol.id;
  }
  const u = await prisma.user.create({
    data: { clinicId, email: `u-${sufijo()}@clinica.test`, name: "U", passwordHash: await hashPassword("Contrasena-De-Prueba-123"), roles: { create: [{ roleId }] } },
  });
  userIds.push(u.id);
  return `${SESSION_COOKIE_NAME}=${signSession({ userId: u.id, clinicId })}`;
}

async function llamar(metodo: string, ruta: string, cookie: string) {
  const r = await fetch(`${base}/dashboard${ruta}`, { method: metodo, headers: { cookie } });
  return { status: r.status, json: await r.json().catch(() => null) };
}

describe("ver cómo va el pago de la membresía", () => {
  it("el administrador de la clínica ve su estado, el monto y la tarjeta (solo marca, 4 dígitos y vencimiento)", async () => {
    const c = await clinica();
    const cookie = await usuario(c.id, "admin");
    await prisma.clinicBilling.create({
      data: { clinicId: c.id, state: "pago_fallido", provider: "stripe", providerCustomerId: "cus_SECRETO", providerSubscriptionId: "sub_SECRETO", cardBrand: "visa", cardLast4: "4242", cardExpMonth: 3, cardExpYear: 2027, firstFailureAt: new Date(), failureCount: 1 },
    });
    const r = await llamar("GET", `/clinics/${c.id}/billing`, cookie);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      cobrable: true,
      suscrita: true,
      estado: "pago_fallido",
      proximoCorteEnDias: 7,
      tarjeta: { marca: "visa", ultimos4: "4242", vence: "03/2027" },
      monto: { importe: 800, moneda: "MXN", periodo: "mensual" },
    });
  });

  it("no devuelve identificadores de la pasarela, ni el proveedor, ni el historial de eventos", async () => {
    const c = await clinica();
    const cookie = await usuario(c.id, "admin");
    await prisma.clinicBilling.create({ data: { clinicId: c.id, state: "al_corriente", provider: "stripe", providerCustomerId: "cus_SECRETO", providerSubscriptionId: "sub_SECRETO" } });
    const r = await llamar("GET", `/clinics/${c.id}/billing`, cookie);
    const texto = JSON.stringify(r.json);
    expect(texto).not.toContain("SECRETO");
    expect(r.json).not.toHaveProperty("eventos");
    expect(r.json).not.toHaveProperty("proveedor");
  });

  it("sin permiso de membresía responde 403", async () => {
    const c = await clinica();
    const cookie = await usuario(c.id, [PERMISSIONS.CONFIGURACION_VER]);
    expect((await llamar("GET", `/clinics/${c.id}/billing`, cookie)).status).toBe(403);
  });

  it("quien solo puede ver no puede generar enlaces", async () => {
    const c = await clinica();
    const cookie = await usuario(c.id, [PERMISSIONS.MEMBRESIA_VER]);
    expect((await llamar("GET", `/clinics/${c.id}/billing`, cookie)).status).toBe(200);
    stripeSim.checkout = async () => ({ ok: true, url: "https://checkout.stripe.com/x" });
    stripeSim.portal = async () => ({ ok: true, url: "https://billing.stripe.com/x" });
    expect((await llamar("POST", `/clinics/${c.id}/billing/checkout`, cookie)).status).toBe(403);
    expect((await llamar("POST", `/clinics/${c.id}/billing/portal`, cookie)).status).toBe(403);
  });

  it("una clínica NO ve ni toca la membresía de otra", async () => {
    const mia = await clinica();
    const ajena = await clinica();
    const cookie = await usuario(mia.id, "admin");
    stripeSim.checkout = async () => ({ ok: true, url: "https://checkout.stripe.com/x" });
    expect((await llamar("GET", `/clinics/${ajena.id}/billing`, cookie)).status).toBe(403);
    expect((await llamar("POST", `/clinics/${ajena.id}/billing/checkout`, cookie)).status).toBe(403);
    expect((await llamar("POST", `/clinics/${ajena.id}/billing/portal`, cookie)).status).toBe(403);
  });
});

describe("registrar o cambiar la tarjeta", () => {
  it("«Cambiar mi tarjeta» devuelve el enlace del portal de Stripe", async () => {
    const c = await clinica();
    const cookie = await usuario(c.id, "admin");
    stripeSim.portal = async () => ({ ok: true, url: "https://billing.stripe.com/p/session/xyz" });
    const r = await llamar("POST", `/clinics/${c.id}/billing/portal`, cookie);
    expect(r).toMatchObject({ status: 200, json: { url: "https://billing.stripe.com/p/session/xyz" } });
  });

  it("«Registrar mi tarjeta» devuelve el enlace de pago", async () => {
    const c = await clinica();
    const cookie = await usuario(c.id, "admin");
    stripeSim.checkout = async () => ({ ok: true, url: "https://checkout.stripe.com/c/pay/abc" });
    expect((await llamar("POST", `/clinics/${c.id}/billing/checkout`, cookie)).json.url).toContain("checkout.stripe.com");
  });

  it("traduce los rechazos y no filtra errores de Stripe", async () => {
    const c = await clinica();
    const cookie = await usuario(c.id, "admin");
    stripeSim.portal = async () => ({ ok: false, reason: "sin_cliente" });
    expect((await llamar("POST", `/clinics/${c.id}/billing/portal`, cookie)).status).toBe(409);
    stripeSim.checkout = async () => ({ ok: false, reason: "ya_suscrita" });
    expect((await llamar("POST", `/clinics/${c.id}/billing/checkout`, cookie)).status).toBe(409);
    stripeSim.checkout = async () => {
      throw new Error("sk_test_SECRETO: invalid api key");
    };
    const caido = await llamar("POST", `/clinics/${c.id}/billing/checkout`, cookie);
    expect(caido.status).toBe(502);
    expect(JSON.stringify(caido.json)).not.toContain("SECRETO");
  });
});

describe("los permisos nuevos", () => {
  it("el rol «Admin de clínica» los trae y se pueden sacar de un rol a medida", async () => {
    const c = await clinica();
    const admin = await ensureClinicAdminRole(c.id);
    const permisos = (await prisma.rolePermission.findMany({ where: { roleId: admin.id } })).map((p) => p.permissionId);
    expect(permisos).toEqual(expect.arrayContaining([PERMISSIONS.MEMBRESIA_VER, PERMISSIONS.MEMBRESIA_GESTIONAR]));
  });
});
