import http from "node:http";
import express from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/db/client";
import { env } from "../src/config/env";
import { authenticate } from "../src/middleware/authenticate";
import { hashPassword, parseDurationMs, renewedSessionToken, SESSION_COOKIE_NAME, sessionAbsoluteMs, sessionIdleMs, signSession, verifySessionDetails } from "../src/services/auth";

/**
 * La sesión vence por INACTIVIDAD (cada pedido la renueva) y nunca pasa del tope absoluto contado desde el inicio.
 * Los pedidos automáticos de la pantalla (`X-Actividad: automatica`) no cuentan como actividad.
 */

const MIN = 60_000;
const decode = (t: string) => jwt.decode(t) as { exp: number; iat: number; sst: number };

describe("duración de la sesión: reglas", () => {
  it("parseDurationMs entiende s, m, h, d y números; lo que no entiende cae en 12 horas", () => {
    expect(parseDurationMs("45s")).toBe(45_000);
    expect(parseDurationMs("30m")).toBe(30 * MIN);
    expect(parseDurationMs("12h")).toBe(12 * 3_600_000);
    expect(parseDurationMs("2d")).toBe(2 * 86_400_000);
    expect(parseDurationMs("90")).toBe(90_000);
    expect(parseDurationMs("mucho")).toBe(12 * 3_600_000);
  });

  it("un JWT_EXPIRES_IN sin unidad (el «9» que eran 9 segundos) se ignora: la sesión no se corta a los segundos", () => {
    const original = env.jwtExpiresIn;
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (const malo of ["9", "9s", "5m", "0", "29m"]) {
        env.jwtExpiresIn = malo;
        expect(sessionAbsoluteMs(), malo).toBe(12 * 3_600_000);
        const t = decode(signSession({ userId: "u1", clinicId: null }));
        expect(t.exp - t.iat, malo).toBe(30 * 60); // dura lo que dura la inactividad, no 9 segundos
      }
      expect(aviso).toHaveBeenCalled();
      expect(String(aviso.mock.calls[0][0])).toMatch(/JWT_EXPIRES_IN="9".*9 segundos/);
    } finally {
      env.jwtExpiresIn = original;
      aviso.mockRestore();
    }
  });

  it("un tope válido se respeta: 9h son 9 horas, y 30m justo el plazo de inactividad", () => {
    const original = env.jwtExpiresIn;
    try {
      env.jwtExpiresIn = "9h";
      expect(sessionAbsoluteMs()).toBe(9 * 3_600_000);
      env.jwtExpiresIn = "30m";
      expect(sessionAbsoluteMs()).toBe(30 * MIN);
    } finally {
      env.jwtExpiresIn = original;
    }
  });

  it("un token nuevo vence por inactividad (30 min por defecto), no a las 12 horas", () => {
    expect(sessionIdleMs()).toBe(30 * MIN);
    const t = decode(signSession({ userId: "u1", clinicId: null }));
    expect(t.exp - t.iat).toBe(30 * 60);
    expect(t.sst).toBe(t.iat);
  });

  it("cerca del tope absoluto el token dura solo lo que queda, no el plazo de inactividad", () => {
    const ahora = Date.now();
    const empezo = Math.floor((ahora - (sessionAbsoluteMs() - 10 * MIN)) / 1000); // le quedan 10 minutos de tope
    const t = decode(signSession({ userId: "u1", clinicId: null }, { startedAt: empezo, now: ahora }));
    expect(t.exp - t.iat).toBeGreaterThanOrEqual(10 * 60 - 1);
    expect(t.exp - t.iat).toBeLessThanOrEqual(10 * 60);
  });

  it("renovar conserva cuándo empezó la sesión: el tope no se estira con el uso", () => {
    const ahora = Date.now();
    const viejo = signSession({ userId: "u1", clinicId: "c1" }, { now: ahora - 10 * MIN });
    const nuevo = renewedSessionToken(verifySessionDetails(viejo)!, ahora)!;
    expect(nuevo).toBeTruthy();
    expect(decode(nuevo).sst).toBe(decode(viejo).sst);
    expect(decode(nuevo).iat).toBeGreaterThan(decode(viejo).iat);
  });

  it("no se renueva en cada pedido (solo pasado un cuarto del plazo) ni después del tope absoluto", () => {
    const ahora = Date.now();
    expect(renewedSessionToken(verifySessionDetails(signSession({ userId: "u1", clinicId: null }, { now: ahora - 2 * MIN }))!, ahora)).toBeNull();
    const pasadoElTope = { userId: "u1", clinicId: null, issuedAt: Math.floor(ahora / 1000) - 600, startedAt: Math.floor((ahora - sessionAbsoluteMs() - MIN) / 1000) };
    expect(renewedSessionToken(pasadoElTope, ahora)).toBeNull();
  });
});

describe("la renovación por HTTP", () => {
  let server: http.Server;
  let base = "";
  let userId = "";

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { email: `idle-${Math.random().toString(36).slice(2)}@sesion.test`, name: "Idle", passwordHash: await hashPassword("x-x-x-x-x-x-x") },
    });
    userId = user.id;
    const app = express();
    app.use(cookieParser());
    app.get("/ping", authenticate, (_req, res) => res.json({ ok: true }));
    await new Promise<void>((r) => (server = app.listen(0, r)));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await prisma.user.delete({ where: { id: userId } });
  });

  const pegar = (token: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/ping`, { headers: { cookie: `${SESSION_COOKIE_NAME}=${token}`, ...headers } });
  const cookieNueva = (res: Response) => /session=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1] ?? null;
  const emitidoHace = (min: number, extra: { startedAt?: number } = {}) => signSession({ userId, clinicId: null }, { now: Date.now() - min * MIN, ...extra });

  it("un pedido con la sesión «gastada» (más de un cuarto del plazo) trae una cookie renovada con el mismo inicio", async () => {
    const viejo = emitidoHace(10);
    const res = await pegar(viejo);
    expect(res.status).toBe(200);
    const nueva = cookieNueva(res);
    expect(nueva).not.toBeNull();
    expect(decode(nueva!).sst).toBe(decode(viejo).sst);
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
  });

  it("un pedido reciente no manda cookie nueva", async () => {
    const res = await pegar(emitidoHace(1));
    expect(res.status).toBe(200);
    expect(cookieNueva(res)).toBeNull();
  });

  it("un pedido automático (X-Actividad: automatica) NO renueva", async () => {
    const res = await pegar(emitidoHace(10), { "X-Actividad": "automatica" });
    expect(res.status).toBe(200);
    expect(cookieNueva(res)).toBeNull();
  });

  it("pasado el plazo de inactividad (31 min sin actividad) la sesión venció: 401", async () => {
    const res = await pegar(emitidoHace(31));
    expect(res.status).toBe(401);
  });

  it("un token anterior a este cambio (sin `sst`, de 12 h) sigue valiendo y se convierte en una sesión que vence por inactividad", async () => {
    const hace = Math.floor((Date.now() - 10 * MIN) / 1000);
    const legado = jwt.sign({ userId, clinicId: null, iat: hace }, env.jwtSecret, { expiresIn: 12 * 3600 });
    const res = await pegar(legado);
    expect(res.status).toBe(200);
    const nueva = cookieNueva(res)!;
    expect(decode(nueva).sst).toBe(hace);
    expect(decode(nueva).exp - decode(nueva).iat).toBe(30 * 60);
  });

  it("cerca del tope absoluto la renovación dura solo lo que queda de tope, no los 30 minutos de inactividad", async () => {
    // La sesión empezó hace casi 12 h: faltan ~5 min para el tope. Aunque se use, el token nuevo vence en ~5 min.
    const empezo = Math.floor((Date.now() - (sessionAbsoluteMs() - 5 * MIN)) / 1000);
    const res = await pegar(emitidoHace(10, { startedAt: empezo }));
    expect(res.status).toBe(200);
    const nueva = cookieNueva(res)!;
    expect(decode(nueva).exp - decode(nueva).iat).toBeGreaterThanOrEqual(5 * 60 - 3);
    expect(decode(nueva).exp - decode(nueva).iat).toBeLessThanOrEqual(5 * 60 + 1);
    expect(decode(nueva).sst).toBe(empezo);
  });
});
