import { Prisma } from "@prisma/client";
import { prisma } from "../db/client";
import { CLINIC_ADMIN_PERMISSION_IDS } from "../config/permissions";
import { findPlanPrice } from "../repositories/plan-prices.repository";

/**
 * Grupos de clínicas (2026-12-15): un dueño con varias clínicas.
 *
 * Es un vínculo técnico (acceso, selector de sede) y una regla pública de precio. NO es una
 * entidad de facturación: cada clínica conserva su contrato y su membresía, y el monto con
 * descuento se COPIA a la clínica (mismo criterio que el precio de lista, ver `membership.ts`).
 * Los datos de las clínicas siguen aislados: el grupo no mezcla pacientes ni conversaciones.
 */

export const MAX_GROUP_DISCOUNT_PCT = 90;

export function isValidGroupName(name: unknown): name is string {
  return typeof name === "string" && name.trim().length >= 2 && name.trim().length <= 80;
}

/** Entero de 0 a 90, o null (sin descuento). `undefined` = no se mandó. */
export function parseDiscountPct(value: unknown): { ok: true; value: number | null } | { ok: false } {
  if (value === null || value === "") return { ok: true, value: null };
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_GROUP_DISCOUNT_PCT) {
    return { ok: false };
  }
  return { ok: true, value: value === 0 ? null : value };
}

/** Monto con el descuento, redondeado a centavos. Pura: la prueba no necesita base. */
export function applyGroupDiscount(listAmount: Prisma.Decimal, pct: number): Prisma.Decimal {
  const factor = new Prisma.Decimal(100 - pct).div(100);
  return listAmount.mul(factor).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

/** La clínica "principal" del grupo es la más antigua: paga el precio normal. Las demás, el descuento. */
export function isAdditionalClinic(clinic: { id: string; createdAt: Date }, groupClinics: { id: string; createdAt: Date }[]): boolean {
  const ordenadas = [...groupClinics].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)
  );
  return ordenadas.length > 0 && ordenadas[0].id !== clinic.id;
}

export type GroupPriceSuggestion =
  | { aplica: false; motivo: "sin_grupo" | "sin_descuento" | "clinica_principal" | "sin_plan" | "sin_pais" | "sin_periodicidad" | "sin_precio_de_lista" }
  | {
      aplica: true;
      porcentaje: number;
      planId: string;
      billingPeriod: "mensual" | "anual";
      precioDeLista: string;
      montoSugerido: string;
      moneda: string;
      motivo: string;
    };

/**
 * Qué precio le corresponde a una clínica por pertenecer a un grupo. **Solo sugiere**: lo
 * aplica quien administra con `PUT /platform/clinics/:id/membership` (modalidad `especial`,
 * con este motivo), así queda el historial de siempre y nada cambia solo.
 */
export async function suggestGroupPrice(clinicId: string): Promise<GroupPriceSuggestion | null> {
  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: {
      id: true,
      createdAt: true,
      planId: true,
      country: true,
      membershipBillingPeriod: true,
      group: { select: { id: true, name: true, additionalClinicDiscountPct: true, clinics: { select: { id: true, createdAt: true } } } },
    },
  });
  if (!clinic) return null;
  const group = clinic.group;
  if (!group) return { aplica: false, motivo: "sin_grupo" };
  const pct = group.additionalClinicDiscountPct ?? 0;
  if (pct <= 0) return { aplica: false, motivo: "sin_descuento" };
  if (!isAdditionalClinic(clinic, group.clinics)) return { aplica: false, motivo: "clinica_principal" };
  if (!clinic.planId) return { aplica: false, motivo: "sin_plan" };
  if (!clinic.country) return { aplica: false, motivo: "sin_pais" };
  if (!clinic.membershipBillingPeriod) return { aplica: false, motivo: "sin_periodicidad" };

  const [price, country] = await Promise.all([
    findPlanPrice({ planId: clinic.planId, countryId: clinic.country, billingPeriod: clinic.membershipBillingPeriod }),
    prisma.country.findUnique({ where: { id: clinic.country }, select: { currency: true } }),
  ]);
  if (!price || !country) return { aplica: false, motivo: "sin_precio_de_lista" };

  return {
    aplica: true,
    porcentaje: pct,
    planId: clinic.planId,
    billingPeriod: clinic.membershipBillingPeriod,
    precioDeLista: price.amount.toFixed(2),
    montoSugerido: applyGroupDiscount(price.amount, pct).toFixed(2),
    moneda: country.currency,
    motivo: `Descuento de grupo «${group.name}»: ${pct} % sobre el precio de lista`,
  };
}

/** Rol de sistema de plataforma que reciben los usuarios de un grupo: los permisos de «Admin de clínica». */
export async function ensureGroupAdminRole() {
  const existing = await prisma.role.findFirst({
    where: { clinicId: null, name: "Admin de grupo" },
    include: { permissions: true },
  });
  if (existing) {
    const actuales = new Set(existing.permissions.map((p) => p.permissionId));
    const faltantes = CLINIC_ADMIN_PERMISSION_IDS.filter((id) => !actuales.has(id));
    if (faltantes.length > 0) {
      await prisma.rolePermission.createMany({
        data: faltantes.map((permissionId) => ({ roleId: existing.id, permissionId })),
        skipDuplicates: true,
      });
    }
    return existing;
  }
  return prisma.role.create({
    data: {
      clinicId: null,
      name: "Admin de grupo",
      description: "Gestiona todas las clínicas de su grupo, con los permisos de un admin de clínica.",
      isSystem: true,
      permissions: { create: CLINIC_ADMIN_PERMISSION_IDS.map((permissionId) => ({ permissionId })) },
    },
  });
}

export function listGroups() {
  return prisma.clinicGroup.findMany({
    orderBy: { name: "asc" },
    include: {
      clinics: { select: { id: true, name: true, active: true, createdAt: true }, orderBy: { createdAt: "asc" } },
      users: { select: { id: true, email: true, name: true, active: true, passwordHash: true }, orderBy: { createdAt: "asc" } },
    },
  });
}

export type GroupFailure = "nombre_invalido" | "nombre_en_uso" | "descuento_invalido" | "no_encontrado" | "clinica_no_encontrada" | "clinica_en_otro_grupo";

export async function createGroup(input: { name: unknown; discountPct?: unknown }) {
  if (!isValidGroupName(input.name)) return { ok: false as const, reason: "nombre_invalido" as GroupFailure };
  const pct = parseDiscountPct(input.discountPct ?? null);
  if (!pct.ok) return { ok: false as const, reason: "descuento_invalido" as GroupFailure };
  const name = input.name.trim();
  if (await prisma.clinicGroup.findUnique({ where: { name } })) return { ok: false as const, reason: "nombre_en_uso" as GroupFailure };
  const group = await prisma.clinicGroup.create({ data: { name, additionalClinicDiscountPct: pct.value } });
  return { ok: true as const, group };
}

export async function updateGroup(id: string, input: { name?: unknown; discountPct?: unknown }) {
  const data: Prisma.ClinicGroupUpdateInput = {};
  if (input.name !== undefined) {
    if (!isValidGroupName(input.name)) return { ok: false as const, reason: "nombre_invalido" as GroupFailure };
    const name = input.name.trim();
    const otro = await prisma.clinicGroup.findUnique({ where: { name } });
    if (otro && otro.id !== id) return { ok: false as const, reason: "nombre_en_uso" as GroupFailure };
    data.name = name;
  }
  if (input.discountPct !== undefined) {
    const pct = parseDiscountPct(input.discountPct);
    if (!pct.ok) return { ok: false as const, reason: "descuento_invalido" as GroupFailure };
    data.additionalClinicDiscountPct = pct.value;
  }
  const { count } = await prisma.clinicGroup.updateMany({ where: { id }, data: data as never });
  if (count === 0) return { ok: false as const, reason: "no_encontrado" as GroupFailure };
  return { ok: true as const };
}

/** Agrega una clínica al grupo. Una clínica está en un solo grupo: moverla de uno a otro se hace sacándola primero. */
export async function addClinicToGroup(groupId: string, clinicId: string) {
  const [group, clinic] = await Promise.all([
    prisma.clinicGroup.findUnique({ where: { id: groupId } }),
    prisma.clinic.findUnique({ where: { id: clinicId }, select: { id: true, groupId: true } }),
  ]);
  if (!group) return { ok: false as const, reason: "no_encontrado" as GroupFailure };
  if (!clinic) return { ok: false as const, reason: "clinica_no_encontrada" as GroupFailure };
  if (clinic.groupId && clinic.groupId !== groupId) return { ok: false as const, reason: "clinica_en_otro_grupo" as GroupFailure };
  await prisma.clinic.update({ where: { id: clinicId }, data: { groupId } });
  return { ok: true as const };
}

export async function removeClinicFromGroup(groupId: string, clinicId: string) {
  const { count } = await prisma.clinic.updateMany({ where: { id: clinicId, groupId }, data: { groupId: null } });
  return count > 0;
}

/** Las clínicas que ve un usuario de grupo, para el selector de sede. */
export function listGroupClinics(groupId: string) {
  return prisma.clinic.findMany({
    where: { groupId, active: true },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}

/**
 * Un usuario del grupo, acotado al grupo del pedido: el id de la URL nunca basta solo (uno de otro grupo, de una
 * clínica o de plataforma «no existe»).
 */
export function findGroupUser(groupId: string, userId: string) {
  return prisma.user.findFirst({
    where: { id: userId, groupId },
    select: { id: true, email: true, name: true, active: true, passwordHash: true },
  });
}

/** Activar o desactivar a un usuario del grupo. Desactivado, su sesión deja de valer en su siguiente pedido (`authenticate` lo revisa). */
export async function setGroupUserActive(groupId: string, userId: string, active: boolean): Promise<boolean> {
  const user = await findGroupUser(groupId, userId);
  if (!user) return false;
  await prisma.user.update({ where: { id: user.id }, data: { active } });
  return true;
}
