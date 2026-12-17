import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import cookieParser from "cookie-parser";
import express from "express";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/db/client";
import { platformRouter } from "../src/routes/platform";
import { hashPassword, SESSION_COOKIE_NAME, signSession } from "../src/services/auth";
import { ensureGroupAdminRole } from "../src/services/clinic-groups";
import { listPlatformAdminEmails } from "../src/repositories/platform-secrets.repository";

const enviados = vi.hoisted(() => ({ lista: [] as { toEmail: string }[], falla: false }));
vi.mock("../src/services/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/email")>()),
  sendAccountInvitationEmail: async (p: { toEmail: string }) => {
    if (enviados.falla) throw new Error("SMTP caído");
    enviados.lista.push(p);
  },
}));

/** Usuarios del grupo desde plataforma: estado de la invitación, reenviarla y activar/desactivar. Contra el Postgres local. */

let server: Server;
let base = "";
const groupIds: string[] = [];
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
beforeEach(() => {
  enviados.lista.length = 0;
  enviados.falla = false;
});
afterEach(async () => {
  await prisma.passwordResetToken.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.clinicGroup.deleteMany({ where: { id: { in: groupIds } } });
  groupIds.length = 0;
  userIds.length = 0;
});

const sufijo = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function superAdmin(): Promise<string> {
  const rol = await prisma.role.findFirst({ where: { clinicId: null, name: "Super Admin" } });
  if (!rol) throw new Error("Falta el rol Super Admin: correr `npm run db:seed`");
  const u = await prisma.user.create({
    data: { clinicId: null, email: `super-${sufijo()}@gu.test`, name: "Super", passwordHash: await hashPassword("Contrasena-De-Prueba-123"), roles: { create: [{ roleId: rol.id }] } },
  });
  userIds.push(u.id);
  return `${SESSION_COOKIE_NAME}=${signSession({ userId: u.id, clinicId: null })}`;
}

async function grupo() {
  const g = await prisma.clinicGroup.create({ data: { name: `Grupo ${sufijo()}` } });
  groupIds.push(g.id);
  return g;
}

async function usuarioDeGrupo(groupId: string, conContrasena: boolean) {
  const rol = await ensureGroupAdminRole();
  const u = await prisma.user.create({
    data: {
      groupId,
      email: `dueno-${sufijo()}@gu.test`,
      name: "Dueño",
      passwordHash: conContrasena ? await hashPassword("Contrasena-De-Prueba-123") : null,
      roles: { create: [{ roleId: rol.id }] },
    },
  });
  userIds.push(u.id);
  return u;
}

async function llamar(metodo: string, ruta: string, cookie: string, body?: unknown) {
  const r = await fetch(`${base}/platform${ruta}`, {
    method: metodo,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

describe("usuarios del grupo: estado de la invitación", () => {
  it("el listado dice quién tiene la invitación pendiente y nunca devuelve el hash", async () => {
    const cookie = await superAdmin();
    const g = await grupo();
    const pendiente = await usuarioDeGrupo(g.id, false);
    const activo = await usuarioDeGrupo(g.id, true);
    const r = await llamar("GET", "/groups", cookie);
    const fila = r.json.find((x: { id: string }) => x.id === g.id);
    const por = (id: string) => fila.users.find((u: { id: string }) => u.id === id);
    expect(por(pendiente.id).invitacionPendiente).toBe(true);
    expect(por(activo.id).invitacionPendiente).toBe(false);
    expect(JSON.stringify(r.json)).not.toContain("passwordHash");
    expect(JSON.stringify(r.json)).not.toContain("$2");
  });
});

describe("reenviar la invitación", () => {
  it("manda el correo con un link nuevo a quien todavía no eligió su contraseña", async () => {
    const cookie = await superAdmin();
    const g = await grupo();
    const u = await usuarioDeGrupo(g.id, false);
    const r = await llamar("POST", `/groups/${g.id}/users/${u.id}/invitation`, cookie);
    expect(r.status).toBe(204);
    expect(enviados.lista.map((e) => e.toEmail)).toEqual([u.email]);
    expect(await prisma.passwordResetToken.count({ where: { userId: u.id, usedAt: null } })).toBe(1);
  });

  it("rechaza si ya eligió su contraseña o está desactivado, sin mandar nada", async () => {
    const cookie = await superAdmin();
    const g = await grupo();
    const conClave = await usuarioDeGrupo(g.id, true);
    expect((await llamar("POST", `/groups/${g.id}/users/${conClave.id}/invitation`, cookie)).status).toBe(409);
    const baja = await usuarioDeGrupo(g.id, false);
    await prisma.user.update({ where: { id: baja.id }, data: { active: false } });
    expect((await llamar("POST", `/groups/${g.id}/users/${baja.id}/invitation`, cookie)).status).toBe(409);
    expect(enviados.lista).toHaveLength(0);
  });

  it("un usuario de otro grupo (o inexistente) no existe para este grupo", async () => {
    const cookie = await superAdmin();
    const g1 = await grupo();
    const g2 = await grupo();
    const ajeno = await usuarioDeGrupo(g2.id, false);
    expect((await llamar("POST", `/groups/${g1.id}/users/${ajeno.id}/invitation`, cookie)).status).toBe(404);
    expect((await llamar("POST", `/groups/${g1.id}/users/no-existe/invitation`, cookie)).status).toBe(404);
    expect(enviados.lista).toHaveLength(0);
  });

  it("si el correo no sale responde 502 y no tumba el servidor", async () => {
    const cookie = await superAdmin();
    const g = await grupo();
    const u = await usuarioDeGrupo(g.id, false);
    enviados.falla = true;
    const r = await llamar("POST", `/groups/${g.id}/users/${u.id}/invitation`, cookie);
    expect(r.status).toBe(502);
    expect(r.json.error).toMatch(/No se pudo enviar el correo/);
  });
});

describe("activar y desactivar", () => {
  it("desactiva y reactiva (con `active` en falso, `authenticate` rechaza su sesión)", async () => {
    const cookie = await superAdmin();
    const g = await grupo();
    const u = await usuarioDeGrupo(g.id, true);
    expect((await llamar("PUT", `/groups/${g.id}/users/${u.id}`, cookie, { active: false })).status).toBe(204);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).active).toBe(false);
    expect((await llamar("PUT", `/groups/${g.id}/users/${u.id}`, cookie, { active: true })).status).toBe(204);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).active).toBe(true);
  });

  it("exige un booleano y no toca a usuarios de otro grupo ni de clínica", async () => {
    const cookie = await superAdmin();
    const g1 = await grupo();
    const g2 = await grupo();
    const u = await usuarioDeGrupo(g1.id, true);
    expect((await llamar("PUT", `/groups/${g1.id}/users/${u.id}`, cookie, { active: "no" })).status).toBe(400);
    expect((await llamar("PUT", `/groups/${g2.id}/users/${u.id}`, cookie, { active: false })).status).toBe(404);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).active).toBe(true);
  });
});

describe("avisos de plataforma", () => {
  it("un usuario de grupo (clinicId null) NO recibe los avisos de los administradores de la plataforma", async () => {
    const g = await grupo();
    const deGrupo = await usuarioDeGrupo(g.id, true);
    await superAdmin();
    const correos = await listPlatformAdminEmails();
    expect(correos).not.toContain(deGrupo.email);
    expect(correos.length).toBeGreaterThan(0);
  });
});
