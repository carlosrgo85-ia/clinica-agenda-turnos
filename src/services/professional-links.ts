import { prisma } from "../db/client";
import type { Db } from "./availability";

/**
 * Un doctor que atiende en varias sedes del grupo (2026-12-15, fase 2).
 *
 * Cada sede conserva su ficha de `Professional`; `personId` dice que son la MISMA persona. Con eso,
 * lo que el doctor tiene en la sede B (más el traslado) bloquea su agenda en la sede A: no se
 * ofrece, no lo agenda el asistente y la Agenda avisa (regla blanda `traslado_insuficiente`).
 *
 * Privacidad: de la otra sede solo se usa el RANGO horario y el nombre de la sede. Nunca el
 * paciente ni el servicio.
 */

export const MAX_TRAVEL_MINUTES = 480;

export interface SiblingBusyRange {
  start: Date;
  end: Date;
  /** La sede donde está ocupado, para decir «Ocupado en {sede}». */
  clinicName: string;
  clinicId: string;
}

/** La fila de un par de sedes se guarda con los ids ordenados: el traslado es simétrico. */
export function orderedPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

export function pairKey(a: string, b: string): string {
  const [x, y] = orderedPair(a, b);
  return `${x}|${y}`;
}

/** Minutos de traslado entre dos sedes: el del par si existe, si no el del grupo. Misma sede = 0. */
export function travelMinutesBetween(
  a: string,
  b: string,
  overrides: Map<string, number>,
  defaultMinutes: number
): number {
  if (a === b) return 0;
  return overrides.get(pairKey(a, b)) ?? defaultMinutes;
}

/** Amplía un rango por el traslado a cada lado. Pura. */
export function expandByTravel(start: Date, end: Date, minutes: number): { start: Date; end: Date } {
  const ms = minutes * 60_000;
  return { start: new Date(start.getTime() - ms), end: new Date(end.getTime() + ms) };
}

export function parseTravelMinutes(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_TRAVEL_MINUTES) return null;
  return value;
}

async function loadTravel(groupId: string, db: Db) {
  const [group, pairs] = await Promise.all([
    db.clinicGroup.findUnique({ where: { id: groupId }, select: { defaultTravelMinutes: true } }),
    db.clinicTravelTime.findMany({ where: { groupId }, select: { clinicAId: true, clinicBId: true, minutes: true } }),
  ]);
  const overrides = new Map<string, number>();
  for (const p of pairs) overrides.set(pairKey(p.clinicAId, p.clinicBId), p.minutes);
  return { overrides, defaultMinutes: group?.defaultTravelMinutes ?? 30 };
}

/**
 * Lo que la MISMA persona tiene confirmado en otras sedes del grupo dentro de [rangeStart, rangeEnd),
 * cada rango ya ampliado por el traslado entre esa sede y la de `professionalId`.
 * Sin vínculo devuelve []: una clínica sin grupo no paga ninguna consulta de más.
 */
export async function siblingBusyRanges(params: {
  professionalId: string;
  rangeStart: Date;
  rangeEnd: Date;
  db?: Db;
}): Promise<SiblingBusyRange[]> {
  const db = params.db ?? prisma;
  const me = await db.professional.findUnique({
    where: { id: params.professionalId },
    select: { clinicId: true, personId: true, person: { select: { groupId: true } } },
  });
  if (!me?.personId || !me.person) return [];

  const siblings = await db.professional.findMany({
    where: { personId: me.personId, clinicId: { not: me.clinicId } },
    select: { id: true, clinicId: true, clinic: { select: { name: true } } },
  });
  if (siblings.length === 0) return [];

  const { overrides, defaultMinutes } = await loadTravel(me.person.groupId, db);
  const out: SiblingBusyRange[] = [];
  for (const sib of siblings) {
    const minutes = travelMinutesBetween(me.clinicId, sib.clinicId, overrides, defaultMinutes);
    const margin = minutes * 60_000;
    const appts = await db.appointment.findMany({
      where: {
        professionalId: sib.id,
        status: "confirmado",
        startTime: { lt: new Date(params.rangeEnd.getTime() + margin) },
        endTime: { gt: new Date(params.rangeStart.getTime() - margin) },
      },
      select: { startTime: true, endTime: true },
    });
    for (const a of appts) {
      const r = expandByTravel(a.startTime, a.endTime, minutes);
      out.push({ ...r, clinicName: sib.clinic.name, clinicId: sib.clinicId });
    }
  }
  return out;
}

/** ¿El doctor está ocupado (o en traslado) por una cita en otra sede en ese rango? Devuelve la sede, o null. */
export async function siblingConflict(
  professionalId: string,
  start: Date,
  end: Date,
  db: Db = prisma
): Promise<SiblingBusyRange | null> {
  const ranges = await siblingBusyRanges({ professionalId, rangeStart: start, rangeEnd: end, db });
  return ranges.find((r) => r.start.getTime() < end.getTime() && r.end.getTime() > start.getTime()) ?? null;
}

// ───────────────────────── Vincular fichas de la misma persona ─────────────────────────

export type LinkFailure =
  | "no_encontrado"
  | "sin_grupo"
  | "misma_clinica"
  | "otro_grupo"
  | "sin_acceso"
  | "ya_tiene_ficha_en_esta_sede"
  | "ya_vinculado";

export const LINK_MESSAGES: Record<LinkFailure, string> = {
  no_encontrado: "No se encontró al profesional.",
  sin_grupo: "Esta clínica no pertenece a un grupo.",
  misma_clinica: "Los dos profesionales son de la misma clínica: el vínculo es entre sedes distintas.",
  otro_grupo: "Los dos profesionales tienen que ser de clínicas del mismo grupo.",
  sin_acceso: "No tienes acceso a la otra sede.",
  ya_tiene_ficha_en_esta_sede: "Esa persona ya tiene una ficha en esta clínica.",
  ya_vinculado: "Este profesional ya está vinculado con otro: quita primero ese vínculo.",
};

/** ¿Se puede vincular `otherProfessionalId` (de otra sede) con una ficha de `clinicId`? No escribe nada. */
export async function checkLink(params: {
  clinicId: string;
  otherProfessionalId: string;
  /** La ficha ya existente de esta clínica (al vincular después de crearla no hay: `null`). */
  selfProfessionalId?: string | null;
  canAccessClinic: (clinicId: string) => boolean;
  db?: Db;
}): Promise<{ ok: true; groupId: string; otherPersonId: string | null } | { ok: false; reason: LinkFailure }> {
  const db = params.db ?? prisma;
  const [clinic, other, self] = await Promise.all([
    db.clinic.findUnique({ where: { id: params.clinicId }, select: { groupId: true } }),
    db.professional.findUnique({
      where: { id: params.otherProfessionalId },
      select: { clinicId: true, personId: true, clinic: { select: { groupId: true } } },
    }),
    params.selfProfessionalId
      ? db.professional.findFirst({
          where: { id: params.selfProfessionalId, clinicId: params.clinicId },
          select: { personId: true },
        })
      : Promise.resolve(null),
  ]);
  if (!clinic || !other) return { ok: false, reason: "no_encontrado" };
  if (params.selfProfessionalId && !self) return { ok: false, reason: "no_encontrado" };
  if (!clinic.groupId) return { ok: false, reason: "sin_grupo" };
  if (other.clinicId === params.clinicId) return { ok: false, reason: "misma_clinica" };
  if (other.clinic.groupId !== clinic.groupId) return { ok: false, reason: "otro_grupo" };
  if (!params.canAccessClinic(other.clinicId) || !params.canAccessClinic(params.clinicId)) {
    return { ok: false, reason: "sin_acceso" };
  }
  if (self?.personId) return { ok: false, reason: "ya_vinculado" };
  if (other.personId) {
    const yaAca = await db.professional.count({ where: { personId: other.personId, clinicId: params.clinicId } });
    if (yaAca > 0) return { ok: false, reason: "ya_tiene_ficha_en_esta_sede" };
  }
  return { ok: true, groupId: clinic.groupId, otherPersonId: other.personId };
}

/** Vincula la ficha `selfProfessionalId` con la de otra sede. Llamar después de `checkLink`. */
export async function linkProfessionals(params: {
  selfProfessionalId: string;
  otherProfessionalId: string;
  groupId: string;
  otherPersonId: string | null;
}): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const personId =
      params.otherPersonId ?? (await tx.professionalPerson.create({ data: { groupId: params.groupId } })).id;
    if (!params.otherPersonId) {
      await tx.professional.update({ where: { id: params.otherProfessionalId }, data: { personId } });
    }
    await tx.professional.update({ where: { id: params.selfProfessionalId }, data: { personId } });
  });
}

/** Quita el vínculo de una ficha. Si la persona queda con una sola ficha, ya no hay nada que vincular y se borra. */
export async function unlinkProfessional(clinicId: string, professionalId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const p = await tx.professional.findFirst({ where: { id: professionalId, clinicId }, select: { personId: true } });
    if (!p?.personId) return false;
    await tx.professional.update({ where: { id: professionalId }, data: { personId: null } });
    const quedan = await tx.professional.findMany({ where: { personId: p.personId }, select: { id: true } });
    if (quedan.length <= 1) {
      await tx.professional.updateMany({ where: { personId: p.personId }, data: { personId: null } });
      await tx.professionalPerson.delete({ where: { id: p.personId } });
    }
    return true;
  });
}

export interface GroupInfo {
  group: { id: string; name: string; defaultTravelMinutes: number };
  clinics: { id: string; name: string }[];
  pairs: { clinicAId: string; clinicBId: string; minutes: number }[];
  /** Doctores de OTRAS sedes que esta clínica puede vincular (solo los de sedes a las que el usuario accede). */
  candidates: {
    id: string;
    name: string;
    clinicId: string;
    clinicName: string;
    linkedClinicNames: string[];
    /** Esa persona ya tiene ficha en ESTA clínica: no se puede vincular otra (se ofrece solo a quien no). */
    linkedHere: boolean;
    /** Para prellenar el alta de la ficha en esta sede (mismo grupo, mismo dueño). */
    contactEmail: string | null;
    whatsappPhone: string | null;
  }[];
  /** Por ficha de ESTA clínica: en qué otras sedes está la misma persona. */
  links: Record<string, string[]>;
}

/** Todo lo que la pantalla de Recursos necesita sobre el grupo. `null` = la clínica no tiene grupo. */
export async function getGroupInfo(clinicId: string, canAccess: (clinicId: string) => boolean): Promise<GroupInfo | null> {
  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: {
      group: {
        select: {
          id: true,
          name: true,
          defaultTravelMinutes: true,
          clinics: { where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } },
          travel: { select: { clinicAId: true, clinicBId: true, minutes: true } },
        },
      },
    },
  });
  const group = clinic?.group;
  if (!group) return null;

  const otras = group.clinics.filter((c) => c.id !== clinicId && canAccess(c.id));
  const profesionales = await prisma.professional.findMany({
    where: { clinicId: { in: [clinicId, ...otras.map((c) => c.id)] }, active: true },
    select: {
      id: true,
      name: true,
      clinicId: true,
      personId: true,
      contactEmail: true,
      whatsappPhone: true,
      clinic: { select: { name: true } },
    },
    orderBy: { name: "asc" },
  });
  const porPersona = new Map<string, { clinicId: string; clinicName: string }[]>();
  for (const p of profesionales) {
    if (!p.personId) continue;
    const lista = porPersona.get(p.personId) ?? [];
    lista.push({ clinicId: p.clinicId, clinicName: p.clinic.name });
    porPersona.set(p.personId, lista);
  }

  const links: Record<string, string[]> = {};
  for (const p of profesionales.filter((x) => x.clinicId === clinicId && x.personId)) {
    links[p.id] = (porPersona.get(p.personId!) ?? []).filter((s) => s.clinicId !== clinicId).map((s) => s.clinicName);
  }

  return {
    group: { id: group.id, name: group.name, defaultTravelMinutes: group.defaultTravelMinutes },
    clinics: group.clinics,
    pairs: group.travel,
    candidates: profesionales
      .filter((p) => p.clinicId !== clinicId)
      .map((p) => ({
        id: p.id,
        name: p.name,
        clinicId: p.clinicId,
        clinicName: p.clinic.name,
        contactEmail: p.contactEmail,
        whatsappPhone: p.whatsappPhone,
        linkedHere: p.personId ? (porPersona.get(p.personId) ?? []).some((s) => s.clinicId === clinicId) : false,
        linkedClinicNames: p.personId
          ? (porPersona.get(p.personId) ?? []).filter((s) => s.clinicId !== p.clinicId).map((s) => s.clinicName)
          : [],
      })),
    links,
  };
}

// ───────────────────────── Traslado entre sedes ─────────────────────────

export type TravelFailure = "sin_grupo" | "minutos_invalidos" | "sede_ajena";

/**
 * Guarda el traslado por defecto del grupo y/o los de pares concretos. `minutes: null` en un par
 * borra su valor propio (vuelve al del grupo). Valida contra las sedes del grupo.
 */
export async function setTravelTimes(
  groupId: string,
  input: { defaultMinutes?: unknown; pairs?: unknown }
): Promise<{ ok: true } | { ok: false; reason: TravelFailure }> {
  const group = await prisma.clinicGroup.findUnique({
    where: { id: groupId },
    select: { clinics: { select: { id: true } } },
  });
  if (!group) return { ok: false, reason: "sin_grupo" };
  const sedes = new Set(group.clinics.map((c) => c.id));

  let defaultMinutes: number | undefined;
  if (input.defaultMinutes !== undefined) {
    const m = parseTravelMinutes(input.defaultMinutes);
    if (m === null) return { ok: false, reason: "minutos_invalidos" };
    defaultMinutes = m;
  }
  const pairs: { a: string; b: string; minutes: number | null }[] = [];
  if (input.pairs !== undefined) {
    if (!Array.isArray(input.pairs)) return { ok: false, reason: "minutos_invalidos" };
    for (const raw of input.pairs as Record<string, unknown>[]) {
      const a = raw?.clinicAId;
      const b = raw?.clinicBId;
      if (typeof a !== "string" || typeof b !== "string" || a === b || !sedes.has(a) || !sedes.has(b)) {
        return { ok: false, reason: "sede_ajena" };
      }
      const minutes = raw.minutes === null ? null : parseTravelMinutes(raw.minutes);
      if (raw.minutes !== null && minutes === null) return { ok: false, reason: "minutos_invalidos" };
      pairs.push({ a, b, minutes });
    }
  }

  await prisma.$transaction(async (tx) => {
    if (defaultMinutes !== undefined) {
      await tx.clinicGroup.update({ where: { id: groupId }, data: { defaultTravelMinutes: defaultMinutes } });
    }
    for (const p of pairs) {
      const [clinicAId, clinicBId] = orderedPair(p.a, p.b);
      if (p.minutes === null) {
        await tx.clinicTravelTime.deleteMany({ where: { groupId, clinicAId, clinicBId } });
      } else {
        await tx.clinicTravelTime.upsert({
          where: { groupId_clinicAId_clinicBId: { groupId, clinicAId, clinicBId } },
          create: { groupId, clinicAId, clinicBId, minutes: p.minutes },
          update: { minutes: p.minutes },
        });
      }
    }
  });
  return { ok: true };
}
