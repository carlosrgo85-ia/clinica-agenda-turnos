import { afterEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import {
  canAccessClinic,
  isPlatformUser,
  requirePermission,
  requireSuperAdmin,
  userCanAccessClinic,
} from "../src/middleware/authorize";
import type { AuthenticatedUser } from "../src/middleware/authenticate";
import {
  addClinicToGroup,
  applyGroupDiscount,
  createGroup,
  ensureGroupAdminRole,
  isAdditionalClinic,
  listGroupClinics,
  parseDiscountPct,
  removeClinicFromGroup,
  suggestGroupPrice,
  updateGroup,
} from "../src/services/clinic-groups";

/**
 * Grupos de clínicas: un usuario de grupo tiene `clinicId` null igual que el de plataforma, y
 * confundirlos le daría acceso a TODAS las clínicas. Estas pruebas fijan esa frontera.
 */

function user(over: Partial<AuthenticatedUser>): AuthenticatedUser {
  return {
    id: "u1",
    clinicId: null,
    groupId: null,
    groupClinicIds: new Set(),
    email: "a@b.c",
    name: "A",
    permissions: new Set(["usuarios.ver"]),
    ...over,
  } as AuthenticatedUser;
}

function res() {
  const r = { statusCode: 0 };
  return {
    status: (code: number) => {
      r.statusCode = code;
      return { json: () => undefined };
    },
    get statusCode() {
      return r.statusCode;
    },
  };
}

describe("acceso de un usuario de grupo", () => {
  const grupo = user({ groupId: "g1", groupClinicIds: new Set(["c1", "c2"]) });

  it("no es de plataforma aunque su clinicId sea null", () => {
    expect(isPlatformUser(grupo)).toBe(false);
    expect(isPlatformUser(user({}))).toBe(true);
    expect(isPlatformUser(user({ clinicId: "c1" }))).toBe(false);
  });

  it("entra a las clínicas de su grupo y a ninguna otra", () => {
    expect(canAccessClinic(grupo, "c1")).toBe(true);
    expect(canAccessClinic(grupo, "c2")).toBe(true);
    expect(canAccessClinic(grupo, "c3")).toBe(false);
    expect(userCanAccessClinic(grupo, "c3", "usuarios.ver" as never)).toBe(false);
    expect(userCanAccessClinic(grupo, "c1", "usuarios.ver" as never)).toBe(true);
  });

  it("requirePermission deja pasar una clínica del grupo y rechaza una ajena con 403", () => {
    const next = vi.fn();
    requirePermission("usuarios.ver" as never)(
      { user: grupo, params: { clinicId: "c2" } } as unknown as Request,
      res() as unknown as Response,
      next
    );
    expect(next).toHaveBeenCalledOnce();

    const next2 = vi.fn();
    const r = res();
    requirePermission("usuarios.ver" as never)(
      { user: grupo, params: { clinicId: "c9" } } as unknown as Request,
      r as unknown as Response,
      next2
    );
    expect(next2).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(403);
  });

  it("NO pasa por las rutas de plataforma (requireSuperAdmin)", () => {
    const next = vi.fn();
    const r = res();
    requireSuperAdmin({ user: grupo } as unknown as Request, r as unknown as Response, next);
    expect(next).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(403);
  });

  it("el usuario de una sola clínica del grupo sigue viendo solo la suya", () => {
    const recepcion = user({ clinicId: "c1" });
    expect(canAccessClinic(recepcion, "c1")).toBe(true);
    expect(canAccessClinic(recepcion, "c2")).toBe(false);
  });
});

describe("regla de precio del grupo (pura)", () => {
  it("aplica el descuento y redondea a centavos", () => {
    expect(applyGroupDiscount(new Prisma.Decimal("1000"), 25).toFixed(2)).toBe("750.00");
    expect(applyGroupDiscount(new Prisma.Decimal("999.99"), 30).toFixed(2)).toBe("699.99");
  });

  it("valida el porcentaje: entero de 0 a 90; 0 o vacío = sin descuento", () => {
    expect(parseDiscountPct(25)).toEqual({ ok: true, value: 25 });
    expect(parseDiscountPct(0)).toEqual({ ok: true, value: null });
    expect(parseDiscountPct(null)).toEqual({ ok: true, value: null });
    expect(parseDiscountPct(91).ok).toBe(false);
    expect(parseDiscountPct(-1).ok).toBe(false);
    expect(parseDiscountPct(12.5).ok).toBe(false);
    expect(parseDiscountPct("20").ok).toBe(false);
  });

  it("la clínica más antigua del grupo paga el precio normal; las demás, el descuento", () => {
    const a = { id: "a", createdAt: new Date("2026-01-01") };
    const b = { id: "b", createdAt: new Date("2026-03-01") };
    const c = { id: "c", createdAt: new Date("2026-06-01") };
    expect(isAdditionalClinic(a, [c, b, a])).toBe(false);
    expect(isAdditionalClinic(b, [c, b, a])).toBe(true);
    expect(isAdditionalClinic(c, [c, b, a])).toBe(true);
  });
});

describe("grupos contra la base", () => {
  const clinicIds: string[] = [];
  const groupIds: string[] = [];
  const planIds: string[] = [];
  const countryIds: string[] = [];

  async function clinica(over: Record<string, unknown> = {}) {
    const c = await prisma.clinic.create({
      data: {
        name: `Clínica Grupo ${Date.now()}-${Math.random()}`,
        whatsappPhoneNumberId: `grp-${Date.now()}-${Math.random()}`,
        whatsappTokenEncrypted: encryptToken("test"),
        email: "t@example.com",
        timezone: "UTC",
        services: "x",
        ...over,
      },
    });
    clinicIds.push(c.id);
    return c;
  }

  afterEach(async () => {
    await prisma.user.deleteMany({ where: { groupId: { in: groupIds } } });
    await prisma.clinic.updateMany({ where: { id: { in: clinicIds } }, data: { groupId: null } });
    await prisma.planPrice.deleteMany({ where: { planId: { in: planIds } } });
    await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
    await prisma.clinicGroup.deleteMany({ where: { id: { in: groupIds } } });
    await prisma.plan.deleteMany({ where: { id: { in: planIds } } });
    await prisma.country.deleteMany({ where: { id: { in: countryIds } } });
    clinicIds.length = groupIds.length = planIds.length = countryIds.length = 0;
  });

  async function grupo(pct: number | null = 25) {
    const r = await createGroup({ name: `Grupo ${Date.now()}-${Math.random()}`, discountPct: pct });
    if (!r.ok) throw new Error(r.reason);
    groupIds.push(r.group.id);
    return r.group;
  }

  it("crea, rechaza nombres repetidos o inválidos y edita", async () => {
    const g = await grupo();
    expect((await createGroup({ name: g.name })).ok).toBe(false);
    expect((await createGroup({ name: "x" })).ok).toBe(false);
    expect((await createGroup({ name: `Otro ${Math.random()}`, discountPct: 120 })).ok).toBe(false);
    expect((await updateGroup(g.id, { discountPct: 30 })).ok).toBe(true);
    const leido = await prisma.clinicGroup.findUnique({ where: { id: g.id } });
    expect(leido?.additionalClinicDiscountPct).toBe(30);
    expect((await updateGroup("no-existe", { discountPct: 10 })).ok).toBe(false);
  });

  it("una clínica está en un solo grupo; agregar y sacar", async () => {
    const g1 = await grupo();
    const g2 = await grupo();
    const c = await clinica();
    expect((await addClinicToGroup(g1.id, c.id)).ok).toBe(true);
    const otro = await addClinicToGroup(g2.id, c.id);
    expect(otro.ok).toBe(false);
    expect(!otro.ok && otro.reason).toBe("clinica_en_otro_grupo");
    expect((await listGroupClinics(g1.id)).map((x) => x.id)).toEqual([c.id]);
    expect(await removeClinicFromGroup(g2.id, c.id)).toBe(false);
    expect(await removeClinicFromGroup(g1.id, c.id)).toBe(true);
  });

  it("la restricción de la base impide un usuario de clínica Y de grupo a la vez", async () => {
    const g = await grupo();
    const c = await clinica();
    await expect(
      prisma.user.create({ data: { email: `x-${Math.random()}@t.c`, name: "X", clinicId: c.id, groupId: g.id } })
    ).rejects.toThrow();
  });

  it("el rol «Admin de grupo» existe una sola vez y trae los permisos de un admin de clínica", async () => {
    const r1 = await ensureGroupAdminRole();
    const r2 = await ensureGroupAdminRole();
    expect(r2.id).toBe(r1.id);
    const permisos = await prisma.rolePermission.count({ where: { roleId: r1.id } });
    expect(permisos).toBeGreaterThan(10);
    expect(await prisma.role.count({ where: { clinicId: null, name: "Admin de grupo" } })).toBe(1);
  });

  it("sugiere el descuento a la 2.ª clínica con el precio de lista; la 1.ª paga el normal", async () => {
    const plan = await prisma.plan.create({ data: { name: `Plan G ${Math.random()}`, features: [] } });
    planIds.push(plan.id);
    const pais = await prisma.country.create({
      data: { id: `Z${Math.floor(Math.random() * 900 + 100)}`.slice(0, 2), name: `País ${Math.random()}`, currency: "MXN", timezones: ["UTC"] },
    });
    countryIds.push(pais.id);
    await prisma.planPrice.create({
      data: { planId: plan.id, countryId: pais.id, billingPeriod: "mensual", amount: new Prisma.Decimal("1000") },
    });
    const g = await grupo(25);
    const primera = await clinica({ planId: plan.id, country: pais.id, membershipBillingPeriod: "mensual" });
    await new Promise((r) => setTimeout(r, 15));
    const segunda = await clinica({ planId: plan.id, country: pais.id, membershipBillingPeriod: "mensual" });
    await addClinicToGroup(g.id, primera.id);
    await addClinicToGroup(g.id, segunda.id);

    expect(await suggestGroupPrice(primera.id)).toEqual({ aplica: false, motivo: "clinica_principal" });
    const s = await suggestGroupPrice(segunda.id);
    expect(s && s.aplica && s.montoSugerido).toBe("750.00");
    expect(s && s.aplica && s.moneda).toBe("MXN");

    const sola = await clinica();
    expect(await suggestGroupPrice(sola.id)).toEqual({ aplica: false, motivo: "sin_grupo" });
    expect(await suggestGroupPrice("no-existe")).toBeNull();
  });
});
