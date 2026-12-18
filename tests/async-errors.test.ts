import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { apiErrorHandler, installAsyncErrorHandling } from "../src/middleware/async-errors";

/**
 * Express 4 no atrapa las promesas rechazadas de un handler `async`: en producción (2026-12-18) un correo duplicado en el alta de una
 * clínica mató el proceso web entero. Estas pruebas fijan que ahora una excepción en una ruta es una respuesta, no un servidor caído.
 */

let server: Server;
let base = "";
const sinManejar: unknown[] = [];
const alRechazar = (r: unknown) => sinManejar.push(r);

beforeAll(async () => {
  installAsyncErrorHandling();
  process.on("unhandledRejection", alRechazar);
  const app = express();
  app.use(express.json());
  app.get("/ok", async (_req, res) => {
    res.json({ ok: true });
  });
  app.get("/async-falla", async () => {
    throw new Error("se rompió una consulta");
  });
  app.get("/sync-falla", () => {
    throw new Error("se rompió algo");
  });
  app.get("/duplicado", async () => {
    throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "5.22.0", meta: { target: ["email"] } });
  });
  app.get("/no-existe", async () => {
    throw new Prisma.PrismaClientKnownRequestError("Record not found", { code: "P2025", clientVersion: "5.22.0" });
  });
  app.get("/con-valores", async () => {
    throw new Error("Invalid `prisma.user.create()` con email=paciente-secreto@correo.com");
  });
  app.post("/cuerpo", (req, res) => {
    res.json(req.body);
  });
  app.use(apiErrorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  process.off("unhandledRejection", alRechazar);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const pedir = async (ruta: string, init?: RequestInit) => {
  const r = await fetch(`${base}${ruta}`, init);
  return { status: r.status, json: await r.json().catch(() => null) };
};

describe("una excepción en una ruta async ya no tumba el servidor", () => {
  it("una ruta que anda sigue andando", async () => {
    expect(await pedir("/ok")).toEqual({ status: 200, json: { ok: true } });
  });

  it("una ruta async que falla contesta 500 y no deja una promesa sin manejar", async () => {
    const antes = sinManejar.length;
    const r = await pedir("/async-falla");
    expect(r).toEqual({ status: 500, json: { error: "Error interno del servidor." } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sinManejar.length).toBe(antes);
    // Y el servidor sigue contestando.
    expect((await pedir("/ok")).status).toBe(200);
  });

  it("una ruta síncrona que falla también contesta 500", async () => {
    expect((await pedir("/sync-falla")).status).toBe(500);
  });

  it("un duplicado de la base es un 409 y un registro inexistente un 404, no un 500", async () => {
    expect(await pedir("/duplicado")).toEqual({ status: 409, json: { error: "Ya existe un registro con esos datos.", code: "duplicado" } });
    expect((await pedir("/no-existe")).status).toBe(404);
  });

  it("nunca devuelve el mensaje del error (puede traer datos de personas)", async () => {
    const r = await pedir("/con-valores");
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.json)).not.toContain("paciente-secreto");
  });

  it("un cuerpo JSON mal formado es un 400, no un 500", async () => {
    const r = await pedir("/cuerpo", { method: "POST", headers: { "content-type": "application/json" }, body: "{no es json" });
    expect(r.status).toBe(400);
  });

  it("un 500 deja un evento en Monitoreo con la ruta y el tipo de error, sin el mensaje", async () => {
    const desde = new Date(Date.now() - 1000);
    await pedir("/con-valores");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const eventos = await prisma.systemEvent.findMany({ where: { kind: "error_api", createdAt: { gte: desde } } });
    expect(eventos.length).toBeGreaterThan(0);
    const texto = eventos.map((e) => e.message).join("|");
    expect(texto).toContain("GET");
    expect(texto).toContain("Error");
    expect(texto).not.toContain("paciente-secreto");
    await prisma.systemEvent.deleteMany({ where: { kind: "error_api", createdAt: { gte: desde } } });
  });
});
