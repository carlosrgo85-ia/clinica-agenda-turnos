import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import cookieParser from "cookie-parser";
import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { platformRouter } from "../src/routes/platform";
import { hashPassword, SESSION_COOKIE_NAME, signSession } from "../src/services/auth";
import { encryptToken } from "../src/services/crypto";

/**
 * El identificador del número de WhatsApp de una clínica se edita desde plataforma: hace falta cuando la clínica pasa del
 * número de pruebas de Meta a su número real (otro WABA, otro identificador). Contra el Postgres local.
 */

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
  await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
  clinicIds.length = 0;
  userIds.length = 0;
});

async function clinica(phoneNumberId: string) {
  const c = await prisma.clinic.create({
    data: {
      name: `Clínica número ${Date.now()}-${Math.random()}`,
      whatsappPhoneNumberId: phoneNumberId,
      whatsappTokenEncrypted: encryptToken("test"),
      email: "t@x.test",
      timezone: "UTC",
      services: "x",
    },
  });
  clinicIds.push(c.id);
  return c;
}

async function superAdmin(): Promise<string> {
  const rol = await prisma.role.findFirst({ where: { clinicId: null, name: "Super Admin" } });
  if (!rol) throw new Error("Falta el rol Super Admin: correr `npm run db:seed`");
  const user = await prisma.user.create({
    data: {
      clinicId: null,
      email: `super-${Math.random().toString(36).slice(2)}@numero.test`,
      name: "Super",
      passwordHash: await hashPassword("Contrasena-De-Prueba-123"),
      roles: { create: [{ roleId: rol.id }] },
    },
  });
  userIds.push(user.id);
  return `${SESSION_COOKIE_NAME}=${signSession({ userId: user.id, clinicId: null })}`;
}

async function put(id: string, cookie: string, body: unknown) {
  const res = await fetch(`${base}/platform/clinics/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const unico = () => String(Math.floor(1e14 + Math.random() * 9e14));

describe("cambiar el número de WhatsApp de una clínica", () => {
  it("lo guarda y el webhook reconoce a la clínica por el nuevo", async () => {
    const cookie = await superAdmin();
    const c = await clinica(unico());
    const nuevo = unico();
    const r = await put(c.id, cookie, { whatsappPhoneNumberId: ` ${nuevo} ` });
    expect(r.status).toBe(200);
    expect((await prisma.clinic.findUniqueOrThrow({ where: { id: c.id } })).whatsappPhoneNumberId).toBe(nuevo);
  });

  it("rechaza lo que no es un identificador numérico, y no escribe nada", async () => {
    const cookie = await superAdmin();
    const original = unico();
    const c = await clinica(original);
    for (const malo of ["", "abc", "12 34", "+52 55 1234 5678", 12345, null]) {
      const r = await put(c.id, cookie, { whatsappPhoneNumberId: malo });
      expect(r.status, String(malo)).toBe(400);
    }
    expect((await prisma.clinic.findUniqueOrThrow({ where: { id: c.id } })).whatsappPhoneNumberId).toBe(original);
  });

  it("dos clínicas no pueden compartir el número (409)", async () => {
    const cookie = await superAdmin();
    const ocupado = unico();
    await clinica(ocupado);
    const otra = await clinica(unico());
    const r = await put(otra.id, cookie, { whatsappPhoneNumberId: ocupado });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("numero_en_uso");
  });
});
