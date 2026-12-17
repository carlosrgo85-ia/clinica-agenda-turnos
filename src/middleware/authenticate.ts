import type { NextFunction, Request, Response } from "express";
import type { PermissionKey } from "../config/permissions";
import { renewedSessionToken, SESSION_COOKIE_NAME, setSessionCookie, verifySessionDetails } from "../services/auth";
import { findUserWithPermissionsById } from "../repositories/users.repository";
import { prisma } from "../db/client";
import { resolvePermissions } from "../services/permissions";

/** El encabezado con que la pantalla marca un pedido automático (no es actividad de una persona). */
export const BACKGROUND_HEADER = "X-Actividad";
export const BACKGROUND_VALUE = "automatica";

export interface AuthenticatedUser {
  id: string;
  clinicId: string | null;
  /** Usuario de un grupo de clínicas: `clinicId` es null y `groupId` tiene valor. */
  groupId: string | null;
  /** Las clínicas del grupo (vacío si no es de grupo). Se carga en cada pedido: una clínica que se agrega o saca del grupo rige al instante. */
  groupClinicIds: Set<string>;
  email: string;
  name: string;
  permissions: Set<PermissionKey>;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

/**
 * Lee la cookie de sesión, valida el JWT, y carga el usuario + sus
 * permisos efectivos en `req.user`. 401 si falta o es inválida, o si el
 * usuario fue desactivado después de haber firmado el token.
 */
export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  const payload = token ? verifySessionDetails(token) : null;
  if (!payload) {
    res.status(401).json({ error: "No autenticado" });
    return;
  }

  const user = await findUserWithPermissionsById(payload.userId);
  if (!user || !user.active) {
    res.status(401).json({ error: "No autenticado" });
    return;
  }

  const groupClinicIds = new Set<string>();
  if (user.groupId) {
    const clinics = await prisma.clinic.findMany({ where: { groupId: user.groupId }, select: { id: true } });
    for (const c of clinics) groupClinicIds.add(c.id);
  }

  // La sesión se renueva con el uso (vence por inactividad), salvo los pedidos que la pantalla hace sola, sin que nadie esté ahí
  // (por ejemplo el refresco automático de Monitoreo): esos no cuentan como actividad. Nunca pasa del tope absoluto.
  if (req.get(BACKGROUND_HEADER) !== BACKGROUND_VALUE) {
    const renovado = renewedSessionToken(payload);
    if (renovado) setSessionCookie(res, renovado);
  }

  req.user = {
    id: user.id,
    clinicId: user.clinicId,
    groupId: user.groupId,
    groupClinicIds,
    email: user.email,
    name: user.name,
    permissions: resolvePermissions(user),
  };
  next();
}
