import type { NextFunction, Request, Response } from "express";
import type { PermissionKey } from "../config/permissions";
import type { AuthenticatedUser } from "./authenticate";

/**
 * Plataforma = ni clínica ni grupo. **`clinicId` null solo NO alcanza**: un usuario de grupo
 * también lo tiene null, y tratarlo como plataforma le daría acceso a todas las clínicas.
 */
export function isPlatformUser(user: Pick<AuthenticatedUser, "clinicId" | "groupId">): boolean {
  return user.clinicId === null && !user.groupId;
}

/** ¿Este usuario puede entrar a esa clínica? Plataforma: todas; de clínica: la suya; de grupo: las del grupo. */
export function canAccessClinic(user: AuthenticatedUser, clinicId: string): boolean {
  if (isPlatformUser(user)) return true;
  if (user.clinicId !== null) return user.clinicId === clinicId;
  return user.groupClinicIds?.has(clinicId) ?? false;
}

/**
 * La misma regla que `requirePermission`, para rutas donde el `clinicId` no
 * viene en `req.params` (el flujo de OAuth lo recibe por query o por el
 * `state`). Un super-admin (`clinicId: null`) accede a cualquier clínica.
 */
export function userCanAccessClinic(
  user: AuthenticatedUser,
  clinicId: string,
  permission: PermissionKey
): boolean {
  if (!canAccessClinic(user, clinicId)) return false;
  return user.permissions.has(permission);
}

/**
 * Requiere que `req.user` (cargado por `authenticate`) tenga el permiso
 * dado. Si la ruta tiene un `:clinicId` en los params, además exige que el
 * usuario pertenezca a esa clínica — un super-admin (`clinicId: null`)
 * pasa siempre. Esto es la puerta de autorización antes de llegar a los
 * repositorios, que igual siguen filtrando por `clinicId` como defensa en
 * profundidad (mismo patrón que el resto del código).
 */
export function requirePermission(permission: PermissionKey) {
  const guard = (req: Request, res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) {
      res.status(401).json({ error: "No autenticado" });
      return;
    }

    const { clinicId } = req.params;
    if (clinicId && !canAccessClinic(user, clinicId)) {
      res.status(403).json({ error: "No tienes acceso a esta clínica" });
      return;
    }

    if (!user.permissions.has(permission)) {
      res.status(403).json({ error: "No tienes permiso para esta acción" });
      return;
    }

    next();
  };
  // El nombre de la función dice qué permiso exige: así un test puede recorrer todas las rutas y
  // comprobar que ninguna quedó sin esta puerta (`tests/route-guards.test.ts`).
  Object.defineProperty(guard, "name", { value: `requirePermission:${permission}` });
  return guard;
}

/** Solo para rutas de plataforma: exige que el usuario NO tenga clínica asociada. */
export function requireSuperAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: "No autenticado" });
    return;
  }
  if (!isPlatformUser(req.user)) {
    res.status(403).json({ error: "Solo para administradores de plataforma" });
    return;
  }
  next();
}
