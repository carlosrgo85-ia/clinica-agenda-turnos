import { Prisma } from "@prisma/client";
import type { ErrorRequestHandler } from "express";
import { recordSystemEvent, SYSTEM_EVENT_KINDS } from "../services/system-events";

/**
 * **Express 4 no atrapa las promesas rechazadas de un handler `async`**: una excepción dentro de una ruta (un correo duplicado, una
 * consulta que falla) no llega a ningún manejador y, en Node ≥ 15, MATA EL PROCESO. Así se cayó el servidor web en producción
 * (2026-12-18): dar de alta una clínica con el correo de un usuario que ya existía tiró todo el servicio, y la clínica quedó a medias.
 *
 * `installAsyncErrorHandling()` hace lo mismo que el paquete `express-async-errors`: si un handler devuelve una promesa que se
 * rechaza, el error pasa a `next(err)` y lo contesta `apiErrorHandler` (una respuesta 500 en vez de un servidor caído). Hay que
 * llamarla UNA vez, antes de definir las rutas, y `apiErrorHandler` va al final de todo.
 */
export function installAsyncErrorHandling(): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Layer = require("express/lib/router/layer");
  if (Layer.prototype.__asyncErrorsInstalled) return;
  Layer.prototype.__asyncErrorsInstalled = true;
  Layer.prototype.handle_request = function handleRequest(req: unknown, res: unknown, next: (e?: unknown) => void) {
    const fn = this.handle as (...args: unknown[]) => unknown;
    if (fn.length > 3) return next(); // un manejador de errores, no de pedidos
    try {
      const resultado = fn(req, res, next);
      if (resultado && typeof (resultado as Promise<unknown>).catch === "function") (resultado as Promise<unknown>).catch(next);
    } catch (err) {
      next(err);
    }
  };
}

/**
 * El último manejador de errores de la API. **No devuelve ni registra datos**: ni el cuerpo del pedido ni el mensaje del error (un error
 * de Prisma puede traer valores). Un duplicado es un 409, un cuerpo mal formado un 400, y lo demás un 500 genérico que además deja un
 * evento en Monitoreo con la ruta y el tipo de error.
 */
export const apiErrorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);

  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
    res.status(409).json({ error: "Ya existe un registro con esos datos.", code: "duplicado" });
    return;
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
    res.status(404).json({ error: "No se encontró el registro." });
    return;
  }
  // Errores del lector de JSON (`body-parser`): el cliente mandó algo que no se puede leer.
  const status = typeof err?.status === "number" ? err.status : typeof err?.statusCode === "number" ? err.statusCode : null;
  if (status !== null && status >= 400 && status < 500) {
    res.status(status).json({ error: status === 413 ? "El cuerpo del pedido es demasiado grande." : "El pedido no se puede leer." });
    return;
  }

  const ruta = `${req.method} ${req.baseUrl}${req.route?.path ?? ""}`;
  const tipo = err instanceof Error ? err.constructor.name : typeof err;
  const codigo = err && typeof err === "object" && "code" in err ? ` ${String((err as { code: unknown }).code)}` : "";
  console.error(`Error sin manejar en ${ruta}:`, err);
  void recordSystemEvent({ kind: SYSTEM_EVENT_KINDS.ERROR_API, clinicId: null, message: `${ruta}: ${tipo}${codigo}` });
  res.status(500).json({ error: "Error interno del servidor." });
};

/**
 * Red de seguridad de lo que ocurre FUERA de un pedido (una promesa suelta, un callback): se registra y el servidor sigue en pie. Los
 * pedidos los cubre `installAsyncErrorHandling()`, y cada cron se protege solo.
 */
export function installProcessSafetyNet(): void {
  process.on("unhandledRejection", (reason) => {
    const tipo = reason instanceof Error ? reason.constructor.name : typeof reason;
    console.error("Promesa rechazada sin manejar:", reason);
    void recordSystemEvent({ kind: SYSTEM_EVENT_KINDS.ERROR_API, clinicId: null, message: `promesa sin manejar: ${tipo}` });
  });
}
