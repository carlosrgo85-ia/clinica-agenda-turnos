/**
 * Wrapper de fetch para toda la API. La sesión viaja en una cookie
 * httpOnly (no en un header), así que alcanza con `credentials:"include"`
 * — nunca hay que manipular tokens desde el JS del frontend.
 */
export class ApiError extends Error {
  status: number;
  /** El cuerpo completo de la respuesta, para los datos que no son el mensaje. */
  body: Record<string, unknown>;
  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/**
 * Quién avisa que la sesión venció. Una respuesta 401 de la API (fuera de `/auth/…`, donde un 401 es «contraseña incorrecta» o «todavía
 * no entró») significa que la cookie de sesión ya no vale: `AuthProvider` registra acá lo que hay que hacer (volver al inicio de sesión).
 */
let alVencerLaSesion: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) {
  alVencerLaSesion = fn;
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...options,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...options.headers },
  });

  if (res.status === 401 && !path.startsWith("/auth/")) alVencerLaSesion?.();

  if (res.status === 204) return undefined as T;

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, body.error ?? `Error ${res.status}`, body);
  }
  return body as T;
}

export const api = {
  get: <T>(path: string) => apiFetch<T>(path),
  post: <T>(path: string, data?: unknown) =>
    apiFetch<T>(path, { method: "POST", body: data !== undefined ? JSON.stringify(data) : undefined }),
  put: <T>(path: string, data?: unknown) =>
    apiFetch<T>(path, { method: "PUT", body: data !== undefined ? JSON.stringify(data) : undefined }),
  patch: <T>(path: string, data?: unknown) =>
    apiFetch<T>(path, { method: "PATCH", body: data !== undefined ? JSON.stringify(data) : undefined }),
  delete: <T>(path: string) => apiFetch<T>(path, { method: "DELETE" }),
};
