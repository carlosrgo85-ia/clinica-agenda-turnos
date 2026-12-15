import { prisma } from "../db/client";
import { SANDBOX_PATIENT_FILTER } from "./sandbox-phone";
import { addDaysToDateKey, clinicDateKey, clinicWallTimeToUtc } from "./time";
import { parseDateKey } from "./patient-admin";

/**
 * A quién hay que contactar por su próxima cita sugerida.
 *
 * `Patient.suggestedNextVisitDate` es una SUGERENCIA del personal (un control en
 * 6 meses), no una cita. Este proceso busca a quienes ya les toca y todavía no
 * tienen un turno, para que el asistente les escriba primero.
 */

/** Cuántos mensajes como máximo por clínica en cada corrida: nunca una ráfaga. */
export const MAX_OUTREACH_PER_RUN = 20;

/**
 * Los MUY vencidos (2026-12-11): quien tiene la fecha sugerida vencida hace más de `DORMANT_OVERDUE_DAYS` días (con una fecha
 * «última visita + 6 meses», es quien lleva más de un año sin venir) no se contacta de golpe aunque haya miles: pasan DESPUÉS de
 * quienes les toca ahora y solo `MAX_DORMANT_PER_DAY` por clínica por día. Escribirle a mucha gente que nunca pidió el contacto, junta,
 * es lo que baja la calidad del número de WhatsApp de la clínica.
 */
export const DORMANT_OVERDUE_DAYS = 180;
export const MAX_DORMANT_PER_DAY = 15;

export interface DuePatient {
  id: string;
  phone: string;
  name: string | null;
  firstName: string | null;
  suggestedNextVisitDate: Date;
  suggestedNextVisitNote: string | null;
}

/**
 * Los pacientes a los que hoy corresponde escribirles.
 *
 * - Su fecha sugerida es de hoy, anterior, o cae dentro de `leadDays` días: se les
 *   avisa ANTES, para que puedan elegir un horario cómodo.
 * - **No tienen ya un turno confirmado a futuro**: si ya sacaron la cita, avisarles
 *   es molestar.
 * - **No pidieron que no los contactemos** (`outreachOptOut`).
 * - **No se les escribió ya por esta sugerencia** (`nextVisitOutreachSentAt`): un
 *   solo mensaje por sugerencia, que se rearma al cambiar la fecha.
 *
 * "Hoy" es el día de la clínica, no el del servidor.
 */
export async function findPatientsDueForOutreach(params: {
  clinicId: string;
  timezone: string;
  leadDays: number;
  /** Tope diario de los muy vencidos de ESTA clínica (`Clinic.maxDormantPerDay`). Sin esto rige el valor por defecto. */
  maxDormantPerDay?: number;
  now?: Date;
  limit?: number;
}): Promise<DuePatient[]> {
  const now = params.now ?? new Date();
  const hoy = clinicDateKey(now, params.timezone);
  const limite = addDaysToDateKey(hoy, params.leadDays);
  const limiteDate = limite ? parseDateKey(limite) : null;
  if (!limiteDate) return [];

  const tope = params.limit ?? MAX_OUTREACH_PER_RUN;
  const corteMuyVencidos = addDaysToDateKey(hoy, -DORMANT_OVERDUE_DAYS);
  const corteDate = corteMuyVencidos ? parseDateKey(corteMuyVencidos) : null;

  const base = {
    clinicId: params.clinicId,
    outreachOptOut: false,
    notificationsOff: false,
    // Chat de pruebas: a un paciente de prueba no se le escribe.
    NOT: SANDBOX_PATIENT_FILTER,
    nextVisitOutreachSentAt: null,
    // Sin ninguna cita confirmada de aquí en adelante.
    appointments: { none: { status: "confirmado" as const, startTime: { gte: now } } },
  };
  const select = {
    id: true,
    phone: true,
    name: true,
    firstName: true,
    suggestedNextVisitDate: true,
    suggestedNextVisitNote: true,
  } as const;

  // 1) A quienes les toca ahora (su fecha no está muy vencida): primero y con el tope normal de la corrida.
  const recientes = await prisma.patient.findMany({
    where: { ...base, suggestedNextVisitDate: { not: null, lte: limiteDate, ...(corteDate ? { gte: corteDate } : {}) } },
    orderBy: [{ suggestedNextVisitDate: "asc" }, { createdAt: "asc" }],
    take: tope,
    select,
  });

  // 2) Los muy vencidos, con lo que sobre de la corrida y SIN pasar del tope diario de la clínica.
  let muyVencidos: typeof recientes = [];
  const lugar = tope - recientes.length;
  if (lugar > 0 && corteDate) {
    const inicioDelDia = clinicWallTimeToUtc(hoy, "00:00", params.timezone) ?? new Date(now.getTime() - 24 * 3600_000);
    const yaHoy = await prisma.patient.count({
      where: { clinicId: params.clinicId, nextVisitOutreachSentAt: { gte: inicioDelDia }, suggestedNextVisitDate: { lt: corteDate } },
    });
    const restan = Math.min(lugar, (params.maxDormantPerDay ?? MAX_DORMANT_PER_DAY) - yaHoy);
    if (restan > 0) {
      muyVencidos = await prisma.patient.findMany({
        where: { ...base, suggestedNextVisitDate: { not: null, lt: corteDate } },
        orderBy: [{ suggestedNextVisitDate: "desc" }, { createdAt: "asc" }],
        take: restan,
        select,
      });
    }
  }

  const elegidos = [...recientes, ...muyVencidos];

  // FAMILIA (2026-12-14): quienes comparten número y también les toca ahora se suman, aunque se pase del tope o los haya dejado afuera el tope, para
  // que el job les escriba en UN solo mensaje y no se parta la familia entre corridas. Cumplen los mismos filtros (no «No contactar», sin cita por venir…).
  if (elegidos.length > 0) {
    const companeros = await prisma.patient.findMany({
      where: {
        ...base,
        phone: { in: [...new Set(elegidos.map((p) => p.phone))] },
        id: { notIn: elegidos.map((p) => p.id) },
        suggestedNextVisitDate: { not: null, lte: limiteDate },
      },
      orderBy: [{ suggestedNextVisitDate: "asc" }, { createdAt: "asc" }],
      select,
    });
    elegidos.push(...companeros);
  }
  return elegidos as DuePatient[];
}

/** «Juan», «Juan y Ana», «Juan, Ana y María»; con muchos, los primeros y «y N más» (un parámetro de plantilla no puede ser larguísimo). */
export function joinNames(names: string[], max = 5): string {
  const limpios = names.map((n) => n.trim()).filter(Boolean);
  const unicos = limpios.filter((n, i) => limpios.indexOf(n) === i);
  if (unicos.length <= 1) return unicos[0] ?? "";
  if (unicos.length > max) return `${unicos.slice(0, max).join(", ")} y ${unicos.length - max} más`;
  return `${unicos.slice(0, -1).join(", ")} y ${unicos[unicos.length - 1]}`;
}

/** Junta a los pacientes que comparten número: un grupo por teléfono, en el orden en que aparecen. */
export function groupByPhone<T extends { phone: string }>(rows: T[]): T[][] {
  const grupos = new Map<string, T[]>();
  for (const r of rows) grupos.set(r.phone, [...(grupos.get(r.phone) ?? []), r]);
  return [...grupos.values()];
}

/**
 * Un parámetro de plantilla de Meta no puede tener saltos de línea, tabuladores ni
 * más de tres espacios seguidos, y los largos desmedidos la rechazan. El texto del
 * personal ("control de ortodoncia") pasa por acá antes de mandarse.
 */
export function sanitizeTemplateParam(value: string, fallback: string, max = 60): string {
  const limpio = value.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
  return (limpio || fallback).slice(0, max).trim();
}
