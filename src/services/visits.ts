import type { Prisma } from "@prisma/client";
import { prisma } from "../db/client";
import { clinicDateKey, clinicMinutesFromMidnight, clinicWallTimeToUtc, dateKeyToUtcMidnight, minutesToWallTime } from "./time";
import { onSlotFreed, type WaitlistDeps } from "./waitlist";
import { upsertScheduleException, WorkingHoursValidationError, type Interval } from "./working-hours";

/**
 * Visitas de los profesionales VISITANTES (`Professional.visitingOnly`, 2026-12-11).
 *
 * Un visitante no está fijo en la clínica: va cuando se lo necesita. **Una visita es una `ScheduleException` de ese profesional
 * con tramos** (la misma tabla de los feriados y las jornadas especiales), y la regla de que un visitante solo atiende en ellas
 * vive en un solo lugar: `resolveDayIntervals()` (`working-hours.ts`). Por eso la Agenda, los reportes, las reservas y el
 * asistente ven las visitas sin enterarse de nada nuevo.
 *
 * Esto es solo el ABM: validar, guardar, contar lo que se afecta y avisar a la lista de espera.
 */

export const VISIT_REASON = "Visita";

type Db = Prisma.TransactionClient | typeof prisma;

export interface VisitInput {
  clinicId: string;
  professionalId: string;
  /** Fecha local de la clínica, "YYYY-MM-DD". */
  dateKey: string;
  /** Tramos de la visita, en minutos desde la medianoche local. Al menos uno. */
  tramos: Interval[];
  /** Espacio que va a usar ese día (opcional; es una preferencia). */
  roomId?: string | null;
}

export type VisitResult =
  | { ok: true; dateKey: string }
  | { ok: false; reason: "profesional_no_visitante" | "espacio_no_encontrado" | "fecha_en_el_pasado" | "sin_tramos" | "invalida"; message: string }
  | {
      ok: false;
      reason: "requiere_confirmacion";
      message: string;
      /** Citas confirmadas de ese profesional ese día que quedarían fuera de la visita. */
      citasAfectadas: number;
    };

/** Las citas confirmadas del profesional ese día (hora de la clínica) que NO entran completas en alguno de los tramos. */
export async function countAppointmentsOutside(params: {
  clinicId: string;
  professionalId: string;
  dateKey: string;
  timezone: string;
  tramos: Interval[];
  db?: Db;
}): Promise<number> {
  const db = params.db ?? prisma;
  const inicio = clinicWallTimeToUtc(params.dateKey, "00:00", params.timezone);
  if (!inicio) return 0;
  // 36 h alcanzan para cubrir el día local aunque cambie el horario; después se filtra por fecha local.
  const citas = await db.appointment.findMany({
    where: {
      clinicId: params.clinicId,
      professionalId: params.professionalId,
      status: "confirmado",
      startTime: { gte: inicio, lt: new Date(inicio.getTime() + 36 * 3600_000) },
    },
    select: { startTime: true, endTime: true },
  });
  return citas.filter((c) => {
    if (clinicDateKey(c.startTime, params.timezone) !== params.dateKey) return false;
    const s = clinicMinutesFromMidnight(c.startTime, params.timezone);
    const e = s + Math.round((c.endTime.getTime() - c.startTime.getTime()) / 60_000);
    return !params.tramos.some((t) => s >= t.startMinute && e <= t.endMinute);
  }).length;
}

/** Hoy en la zona de la clínica. */
function hoy(timezone: string, now: Date): string {
  return clinicDateKey(now, timezone);
}

/**
 * Programa (o reemplaza) la visita de un profesional visitante en una fecha.
 *
 * Reemplazar una visita con citas que quedarían fuera del nuevo horario pide confirmación (`force`): las citas NO se cancelan
 * solas, se tratan una por una con el flujo normal de la Agenda.
 */
export async function saveVisit(
  input: VisitInput & { timezone: string; force?: boolean; now?: Date },
  waitlist?: WaitlistDeps
): Promise<VisitResult> {
  const { clinicId, professionalId, dateKey, timezone } = input;
  const now = input.now ?? new Date();

  const profesional = await prisma.professional.findFirst({
    where: { id: professionalId, clinicId },
    select: { id: true, visitingOnly: true },
  });
  if (!profesional || !profesional.visitingOnly) {
    return { ok: false, reason: "profesional_no_visitante", message: "Solo se programan visitas para profesionales marcados como visitantes." };
  }
  if (!dateKeyToUtcMidnight(dateKey)) {
    return { ok: false, reason: "invalida", message: `Fecha inválida: "${dateKey}". El formato es YYYY-MM-DD.` };
  }
  if (dateKey < hoy(timezone, now)) {
    return { ok: false, reason: "fecha_en_el_pasado", message: "No se puede programar una visita en una fecha que ya pasó." };
  }
  if (input.tramos.length === 0) {
    return { ok: false, reason: "sin_tramos", message: "Indica de qué hora a qué hora va a atender." };
  }

  if (input.roomId) {
    const espacio = await prisma.room.findFirst({ where: { id: input.roomId, clinicId, active: true }, select: { id: true } });
    if (!espacio) return { ok: false, reason: "espacio_no_encontrado", message: "El espacio elegido no existe o está desactivado." };
  }

  if (!input.force) {
    const afectadas = await countAppointmentsOutside({ clinicId, professionalId, dateKey, timezone, tramos: input.tramos });
    if (afectadas > 0) {
      return {
        ok: false,
        reason: "requiere_confirmacion",
        citasAfectadas: afectadas,
        message: `Hay ${afectadas} ${afectadas === 1 ? "cita agendada" : "citas agendadas"} ese día que quedaría${afectadas === 1 ? "" : "n"} fuera del nuevo horario. No se cancelan solas: habría que moverlas o cancelarlas desde la Agenda.`,
      };
    }
  }

  try {
    await upsertScheduleException({
      clinicId,
      input: { dateKey, reason: VISIT_REASON, professionalId, tramos: input.tramos, preferredRoomId: input.roomId ?? null },
    });
  } catch (error) {
    if (error instanceof WorkingHoursValidationError) {
      return { ok: false, reason: "invalida", message: error.errores.join(" ") };
    }
    throw error;
  }

  // Una visita nueva abre lugares: se avisa a quien espera a ese profesional. Nunca falla ni demora la respuesta.
  for (const tramo of input.tramos) {
    const start = clinicWallTimeToUtc(dateKey, minutesToWallTime(tramo.startMinute), timezone);
    const end = clinicWallTimeToUtc(dateKey, minutesToWallTime(tramo.endMinute), timezone);
    if (start && end) await onSlotFreed({ clinicId, professionalId, start, end }, waitlist);
  }
  return { ok: true, dateKey };
}

/** Quita la visita de una fecha. Con citas agendadas ese día pide confirmación (`force`) y no las toca. */
export async function removeVisit(params: {
  clinicId: string;
  professionalId: string;
  dateKey: string;
  timezone: string;
  force?: boolean;
}): Promise<{ ok: true; borradas: number } | { ok: false; reason: "no_encontrada" | "requiere_confirmacion"; message: string; citasAfectadas?: number }> {
  const { clinicId, professionalId, dateKey, timezone } = params;
  const date = dateKeyToUtcMidnight(dateKey);
  if (!date) return { ok: false, reason: "no_encontrada", message: "Fecha inválida." };

  const existe = await prisma.scheduleException.count({ where: { clinicId, professionalId, date, startMinute: { not: null } } });
  if (existe === 0) return { ok: false, reason: "no_encontrada", message: "No había una visita programada para esa fecha." };

  if (!params.force) {
    const afectadas = await countAppointmentsOutside({ clinicId, professionalId, dateKey, timezone, tramos: [] });
    if (afectadas > 0) {
      return {
        ok: false,
        reason: "requiere_confirmacion",
        citasAfectadas: afectadas,
        message: `Ese día hay ${afectadas} ${afectadas === 1 ? "cita agendada" : "citas agendadas"} con este profesional. Quitar la visita no las cancela: habría que moverlas o cancelarlas desde la Agenda.`,
      };
    }
  }

  const { count } = await prisma.scheduleException.deleteMany({ where: { clinicId, professionalId, date } });
  return { ok: true, borradas: count };
}

/** Las visitas programadas (de profesionales visitantes) en un rango de fechas, agrupadas por profesional y fecha. */
export async function listVisits(params: { clinicId: string; desde?: string; hasta?: string; professionalId?: string }) {
  const desde = params.desde ? dateKeyToUtcMidnight(params.desde) : null;
  const hasta = params.hasta ? dateKeyToUtcMidnight(params.hasta) : null;
  const filas = await prisma.scheduleException.findMany({
    where: {
      clinicId: params.clinicId,
      professional: { visitingOnly: true },
      ...(params.professionalId ? { professionalId: params.professionalId } : { professionalId: { not: null } }),
      ...(desde || hasta ? { date: { ...(desde ? { gte: desde } : {}), ...(hasta ? { lte: hasta } : {}) } } : {}),
    },
    orderBy: [{ date: "asc" }, { startMinute: "asc" }],
    include: { preferredRoom: { select: { id: true, name: true } } },
  });

  const grupos = new Map<string, typeof filas>();
  for (const f of filas) {
    const key = `${f.date.toISOString().slice(0, 10)}::${f.professionalId}`;
    grupos.set(key, [...(grupos.get(key) ?? []), f]);
  }
  return [...grupos.values()].filter((g) => g.some((r) => r.startMinute !== null)).map((g) => ({
    professionalId: g[0].professionalId as string,
    dateKey: g[0].date.toISOString().slice(0, 10),
    roomId: g[0].preferredRoom?.id ?? null,
    roomName: g[0].preferredRoom?.name ?? null,
    tramos: g
      .filter((r) => r.startMinute !== null && r.endMinute !== null)
      .map((r) => ({
        startMinute: r.startMinute as number,
        endMinute: r.endMinute as number,
        desde: minutesToWallTime(r.startMinute as number),
        hasta: minutesToWallTime(r.endMinute as number),
      })),
  }));
}

/**
 * El espacio que el profesional va a usar ese día por su VISITA, si se la programó con uno. Tiene prioridad sobre su espacio
 * habitual (`Professional.preferredRoomId`) y, como él, es una preferencia. Para los demás profesionales devuelve null.
 */
export async function visitRoomForDay(params: {
  clinicId: string;
  professionalId: string;
  start: Date;
  timezone: string;
  db?: Db;
}): Promise<string | null> {
  const date = dateKeyToUtcMidnight(clinicDateKey(params.start, params.timezone));
  if (!date) return null;
  const fila = await (params.db ?? prisma).scheduleException.findFirst({
    where: {
      clinicId: params.clinicId,
      professionalId: params.professionalId,
      date,
      reason: VISIT_REASON,
      preferredRoomId: { not: null },
    },
    select: { preferredRoomId: true },
  });
  return fila?.preferredRoomId ?? null;
}
