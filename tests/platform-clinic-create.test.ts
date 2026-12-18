import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import cookieParser from "cookie-parser";
import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { apiErrorHandler, installAsyncErrorHandling } from "../src/middleware/async-errors";
import { platformRouter } from "../src/routes/platform";
import { hashPassword, SESSION_COOKIE_NAME, signSession } from "../src/services/auth";
import { encryptToken } from "../src/services/crypto";

/** El alta de una clínica con datos que la base exige únicos: tiene que ser un 409 y no dejar nada a medias (ni tumbar el servidor). */

let server: Server;
let base = "";
const clinicIds: string[] = [];
const userIds: string[] = [];
const sufijo = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  installAsyncErrorHandling();
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use("/platform", platformRouter);
  app.use(apiErrorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
afterEach(async () => {
  const creadas = await prisma.clinic.findMany({ where: { name: { startsWith: "Alta duplicados" } }, select: { id: true } });
  const ids = [...clinicIds, ...creadas.map((c) => c.id)];
  const us = await prisma.user.findMany({ where: { OR: [{ id: { in: userIds } }, { clinicId: { in: ids } }] }, select: { id: true } });
  await prisma.passwordResetToken.deleteMany({ where: { userId: { in: us.map((u) => u.id) } } });
  await prisma.userRole.deleteMany({ where: { userId: { in: us.map((u) => u.id) } } });
  await prisma.user.deleteMany({ where: { id: { in: us.map((u) => u.id) } } });
  const roles = await prisma.role.findMany({ where: { clinicId: { in: ids } }, select: { id: true } });
  await prisma.rolePermission.deleteMany({ where: { roleId: { in: roles.map((r) => r.id) } } });
  await prisma.role.deleteMany({ where: { id: { in: roles.map((r) => r.id) } } });
  await prisma.workingHours.deleteMany({ where: { clinicId: { in: ids } } });
  await prisma.clinic.deleteMany({ where: { id: { in: ids } } });
  clinicIds.length = 0;
  userIds.length = 0;
});

async function superAdmin(): Promise<string> {
  const rol = await prisma.role.findFirst({ where: { clinicId: null, name: "Super Admin" } });
  if (!rol) throw new Error("Falta el rol Super Admin: correr `npm run db:seed`");
  const u = await prisma.user.create({
    data: { clinicId: null, email: `super-${sufijo()}@alta.test`, name: "Super", passwordHash: await hashPassword("Contrasena-De-Prueba-123"), roles: { create: [{ roleId: rol.id }] } },
  });
  userIds.push(u.id);
  return `${SESSION_COOKIE_NAME}=${signSession({ userId: u.id, clinicId: null })}`;
}

const numeroUnico = () => String(Math.floor(1e14 + Math.random() * 9e14));
const cuerpo = (over: Record<string, unknown> = {}) => ({
  name: `Alta duplicados ${sufijo()}`,
  email: "clinica@alta.test",
  whatsappPhoneNumberId: numeroUnico(),
  whatsappToken: "EA" + "x".repeat(60),
  services: "Consulta",
  timezone: "America/Mexico_City",
  workingHours: [{ weekday: "lunes", startMinute: 540, endMinute: 1080 }],
  adminEmail: `admin-${sufijo()}@alta.test`,
  adminName: "Admin",
  ...over,
});

async function crear(cookie: string, body: unknown) {
  const r = await fetch(`${base}/platform/clinics`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
}

describe("alta de una clínica con datos duplicados", () => {
  it("el alta normal funciona (crea la clínica y su administrador, con el correo en minúsculas)", async () => {
    const cookie = await superAdmin();
    const body = cuerpo({ adminEmail: `  Admin-${sufijo()}@ALTA.test ` });
    const r = await crear(cookie, body);
    expect(r.status).toBe(201);
    expect(r.json.admin.email).toBe(String(body.adminEmail).trim().toLowerCase());
    clinicIds.push(r.json.clinic.id);
  });

  it("un correo de administrador que ya existe es un 409, no crea la clínica y el servidor sigue en pie", async () => {
    const cookie = await superAdmin();
    const existente = `ya-existe-${sufijo()}@alta.test`;
    const u = await prisma.user.create({ data: { clinicId: null, email: existente, name: "Ya existía" } });
    userIds.push(u.id);
    const body = cuerpo({ adminEmail: existente });
    const r = await crear(cookie, body);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("email_admin_en_uso");
    expect(await prisma.clinic.count({ where: { name: body.name } })).toBe(0);
    // Sigue contestando.
    expect((await crear(cookie, cuerpo())).status).toBe(201);
  });

  it("el correo duplicado se detecta aunque cambien las mayúsculas o los espacios", async () => {
    const cookie = await superAdmin();
    const existente = `mayus-${sufijo()}@alta.test`;
    const u = await prisma.user.create({ data: { clinicId: null, email: existente, name: "Ya existía" } });
    userIds.push(u.id);
    const r = await crear(cookie, cuerpo({ adminEmail: `  ${existente.toUpperCase()} ` }));
    expect(r.status).toBe(409);
  });

  it("un número de WhatsApp que ya tiene otra clínica es un 409 y no crea nada", async () => {
    const cookie = await superAdmin();
    const numero = numeroUnico();
    const primera = await crear(cookie, cuerpo({ whatsappPhoneNumberId: numero }));
    expect(primera.status).toBe(201);
    clinicIds.push(primera.json.clinic.id);
    const body = cuerpo({ whatsappPhoneNumberId: numero });
    const r = await crear(cookie, body);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("numero_en_uso");
    expect(await prisma.clinic.count({ where: { name: body.name } })).toBe(0);
  });

  it("sin administrador el alta sigue funcionando", async () => {
    const cookie = await superAdmin();
    const r = await crear(cookie, cuerpo({ adminEmail: undefined, adminName: undefined }));
    expect(r.status).toBe(201);
    expect(r.json.admin).toBeNull();
  });
});
