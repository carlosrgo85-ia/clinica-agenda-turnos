import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { env } from "../config/env";

const BCRYPT_ROUNDS = 12;

export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_ROUNDS);
}

export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export interface SessionPayload {
  userId: string;
  clinicId: string | null;
}

/**
 * «12h», «30m», «2d», «45s» o un número de segundos → milisegundos. Es lo que acepta `JWT_EXPIRES_IN` (el formato de `jsonwebtoken`,
 * sin sus rarezas). Un valor que no se entiende cae en 12 horas en vez de dejar una sesión eterna o de cero.
 */
export function parseDurationMs(valor: string): number {
  const m = /^\s*(\d+)\s*([smhd]?)\s*$/i.exec(valor);
  if (!m) return 12 * 3_600_000;
  const n = Number(m[1]);
  const unidad = { "": 1000, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2].toLowerCase() as "" | "s" | "m" | "h" | "d"];
  return n * unidad;
}

const DEFAULT_ABSOLUTE_MS = 12 * 3_600_000;
let avisado: string | null = null;

/**
 * Tope absoluto de una sesión (`JWT_EXPIRES_IN`) en milisegundos. **Un tope menor que el plazo de inactividad es un error de
 * configuración y se ignora**: el caso real fue `JWT_EXPIRES_IN=9` (sin la «h»), que son 9 SEGUNDOS: todo el mundo quedaba afuera con
 * la primera acción después de entrar, sin ningún aviso. Cae en 12 horas y deja un aviso en el log (una vez por valor).
 */
export const sessionAbsoluteMs = () => {
  const ms = parseDurationMs(env.jwtExpiresIn);
  if (ms >= sessionIdleMs()) return ms;
  if (avisado !== env.jwtExpiresIn) {
    avisado = env.jwtExpiresIn;
    console.warn(
      `JWT_EXPIRES_IN="${env.jwtExpiresIn}" son ${Math.round(ms / 1000)} segundos, menos que el plazo de inactividad: se ignora y se usan 12 horas. ` +
        `Falta la unidad (por ejemplo «12h»; un número solo son segundos).`
    );
  }
  return DEFAULT_ABSOLUTE_MS;
};
export const sessionIdleMs = () => {
  const min = env.sessionIdleMinutes;
  // Un valor inválido o absurdo (0, negativo, no numérico) se ignora: sin un mínimo, nadie podría usar la aplicación.
  return Number.isFinite(min) && min >= 1 ? Math.min(min, 24 * 60) * 60_000 : 30 * 60_000;
};

/**
 * Firma el token de sesión. **Vence por inactividad** (`sessionIdleMs`) y **nunca después del tope absoluto** contado desde que se inició la
 * sesión (`startedAt`, en segundos; el token lo lleva como `sst`). Al iniciar sesión `startedAt` no se pasa: es ahora. Para renovar una
 * sesión ya abierta se pasa el `startedAt` de la original, así el tope no se estira con el uso.
 */
export function signSession(payload: SessionPayload, opciones: { startedAt?: number; now?: number } = {}): string {
  const ahora = opciones.now ?? Date.now();
  const startedAt = opciones.startedAt ?? Math.floor(ahora / 1000);
  const hastaElTope = startedAt * 1000 + sessionAbsoluteMs() - ahora;
  const segundos = Math.max(1, Math.floor(Math.min(sessionIdleMs(), hastaElTope) / 1000));
  // `iat` explícito: el vencimiento se cuenta desde `now`, no desde el reloj de la llamada (así se puede probar con horas pasadas).
  return jwt.sign({ ...payload, sst: startedAt, iat: Math.floor(ahora / 1000) }, env.jwtSecret, { expiresIn: segundos });
}

export interface SessionDetails extends SessionPayload {
  /** Cuándo se inició la sesión original (segundos desde la época). Un token anterior a la inactividad no lo trae: se usa cuándo se emitió. */
  startedAt: number;
  /** Cuándo se emitió ESTE token (segundos). */
  issuedAt: number;
}

/** Como `verifySession`, con los tiempos que hacen falta para renovar. */
export function verifySessionDetails(token: string): SessionDetails | null {
  try {
    const decoded = jwt.verify(token, env.jwtSecret);
    if (typeof decoded === "string") return null;
    if (typeof decoded.userId !== "string") return null;
    const issuedAt = typeof decoded.iat === "number" ? decoded.iat : Math.floor(Date.now() / 1000);
    return {
      userId: decoded.userId,
      clinicId: (decoded.clinicId as string | null) ?? null,
      issuedAt,
      startedAt: typeof decoded.sst === "number" ? decoded.sst : issuedAt,
    };
  } catch {
    return null;
  }
}

/**
 * ¿Hay que renovar el token de una sesión que se está usando? Solo si ya pasó una cuarta parte del plazo de inactividad desde que se emitió
 * (así no se manda una cookie nueva en cada pedido) y todavía queda tope absoluto por delante. Devuelve el token nuevo o null.
 */
export function renewedSessionToken(detalles: SessionDetails, now: number = Date.now()): string | null {
  if (now - detalles.issuedAt * 1000 < sessionIdleMs() / 4) return null;
  if (detalles.startedAt * 1000 + sessionAbsoluteMs() <= now) return null;
  return signSession({ userId: detalles.userId, clinicId: detalles.clinicId }, { startedAt: detalles.startedAt, now });
}

/** Devuelve el payload si el JWT es válido y no venció; si no, null. */
export function verifySession(token: string): SessionPayload | null {
  try {
    const decoded = jwt.verify(token, env.jwtSecret);
    if (typeof decoded === "string") return null;
    if (typeof decoded.userId !== "string") return null;
    return { userId: decoded.userId, clinicId: (decoded.clinicId as string | null) ?? null };
  } catch {
    return null;
  }
}

export const SESSION_COOKIE_NAME = "session";

/**
 * Sin `maxAge`: es una cookie de sesión del navegador, se borra al cerrarlo. El vencimiento real lo impone el JWT (inactividad y tope
 * absoluto, ver `signSession`) — así no hay dos valores de expiración que mantener sincronizados a mano.
 */
export function setSessionCookie(res: import("express").Response, token: string) {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
  });
}

/**
 * Token de invitación ("elegí tu contraseña") o de recuperación
 * ("olvidé mi contraseña"): se genera al azar y se guarda SOLO el hash en
 * `PasswordResetToken.tokenHash` (mismo criterio que un password) — el
 * valor en texto plano únicamente viaja en el link del email, nunca a la
 * base.
 */
export function generateResetToken(): { token: string; tokenHash: string } {
  const token = crypto.randomBytes(32).toString("base64url");
  return { token, tokenHash: hashResetToken(token) };
}

export function hashResetToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}
