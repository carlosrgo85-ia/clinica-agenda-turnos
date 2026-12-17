import type { Clinic, Prisma, WaitlistEntry, WaitlistOffer } from "@prisma/client";
import { prisma } from "../db/client";
import { describeProfessionalLabel } from "../prompts/professional-label";
import {
  describeWaitlistContext,
  SIN_LISTA_DE_ESPERA,
  type OfferState,
  type WaitlistPromptEntry,
  type WaitlistPromptOffer,
} from "../prompts/waitlist-context";
import { appendConversationMessage, clinicMayInitiateMessages } from "../repositories/clinics.repository";
import { recordSystemAudit } from "./audit";
import { findSlotsForPatient } from "./availability-slots";
import { findServiceInCatalog } from "./catalog";
import { SANDBOX_PATIENT_FILTER } from "./sandbox-phone";
import { sanitizeTemplateParam } from "./next-visit";
import { patientNameParts } from "./patient-admin";
import { describeError, recordSystemEvent, SYSTEM_EVENT_KINDS } from "./system-events";
import {
  addDaysToDateKey,
  clinicDateKey,
  clinicMinutesFromMidnight,
  dateKeyToUtcMidnight,
  formatWallTime,
} from "./time";
import { clinicWhatsAppCreds, sendTemplateMessage } from "./whatsapp";
import { renderTemplateBody } from "./whatsapp-templates";

/**
 * **Lista de espera** (2026-12-09): quien quiere una cita antes de la que hay —o todavía no encontró lugar— queda anotado y, cuando
 * se libera un lugar, se le avisa por WhatsApp.
 *
 * Reglas que no son obvias:
 * - **Anotarse no reserva nada ni bloquea ningún horario** (`WaitlistEntry` es una intención, como la próxima cita sugerida).
 * - **Se avisa a varios a la vez y gana quien confirme primero.** Cada aviso es una `WaitlistOffer`. La reserva la sigue decidiendo
 *   `booking.ts` dentro de su transacción serializable: este buscador solo propone y nunca es el portero (igual que el enumerador de
 *   huecos). A quien llega tarde NO se le manda otra plantilla: cuando contesta, el asistente ve que su oferta quedó `ocupada` y se lo dice.
 * - **El lugar se ofrece solo si de verdad se podría agendar**: se calcula con la misma `findSlotsForPatient()` que usa el asistente
 *   (horario, anticipación mínima, espacio, equipo, quién realiza el servicio).
 * - **Una persona que ya tiene una cita del mismo servicio solo recibe lugares MÁS TEMPRANOS** que esa cita.
 * - **Apagado por defecto** (`Clinic.waitlistOffersEnabled`): el aviso lo inicia la clínica y va por la plantilla `lugar_disponible`,
 *   que Meta tiene que aprobar en cada WABA. Anotar, ver y quitar funciona siempre.
 */

export const WAITLIST_TEMPLATE = "lugar_disponible";
/** Cuántas esperas activas puede tener una misma persona. */
export const WAITLIST_MAX_ACTIVE_PER_PATIENT = 5;
/** Cuánto dura una espera si no se dice hasta cuándo, y el máximo que se acepta. */
export const WAITLIST_DEFAULT_DAYS = 60;
export const WAITLIST_MAX_DAYS = 180;
/** A cuántas personas se les avisa a la vez de un mismo lugar. */
export const WAITLIST_MAX_OFFERS_PER_SLOT = 5;
const MAX_CANDIDATES_SCANNED = 40;
/** Cuántos días de agenda se miran como máximo cuando se libera un lugar largo (un bloqueo de vacaciones). */
const WAITLIST_MAX_SLOT_DAYS = 14;
const MAX_NOTE = 200;
const MAX_SERVICE_NAME = 100;
/** Una oferta se considera vigente para el asistente hasta que pasa este tiempo desde que se mandó. */
export const OFFER_CONTEXT_HOURS = 48;

// --- Resultados ---

export type WaitlistFailure =
  | "datos_invalidos"
  | "no_encontrado"
  | "paciente_no_encontrado"
  | "servicio_no_encontrado"
  | "profesional_no_encontrado"
  | "demasiadas_esperas";

export const WAITLIST_FAILURE_MESSAGE: Record<WaitlistFailure, string> = {
  datos_invalidos: "Hay algún dato inválido: revisa el servicio, las fechas, los días y la franja horaria.",
  no_encontrado: "No se encontró esa espera en esta clínica.",
  paciente_no_encontrado: "No se encontró ese paciente en esta clínica.",
  servicio_no_encontrado: "Ese servicio no está en el catálogo de la clínica.",
  profesional_no_encontrado: "Ese profesional no está activo en esta clínica.",
  demasiadas_esperas: `Una persona puede estar en espera por hasta ${WAITLIST_MAX_ACTIVE_PER_PATIENT} lugares a la vez: quita alguno antes de sumar otro.`,
};

export type WaitlistResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: WaitlistFailure; message: string };

function fail(reason: WaitlistFailure): { ok: false; reason: WaitlistFailure; message: string } {
  return { ok: false, reason, message: WAITLIST_FAILURE_MESSAGE[reason] };
}

// --- Entrada: validación ---

/** Lo que se pide al anotar a alguien. Todo opcional salvo el servicio. */
export interface WaitlistInput {
  serviceName?: unknown;
  /** Un profesional en particular; null = cualquiera que realice el servicio. */
  professionalId?: unknown;
  /** "YYYY-MM-DD", día de la clínica. Por default hoy. */
  validFrom?: unknown;
  /** "YYYY-MM-DD". Por default dentro de `WAITLIST_DEFAULT_DAYS`. */
  validUntil?: unknown;
  /** 0 = domingo … 6 = sábado. Vacío = cualquiera. */
  weekdays?: unknown;
  /** "HH:MM" (los dos o ninguno). */
  timeFrom?: unknown;
  timeTo?: unknown;
  note?: unknown;
}

function parseDateKeyStrict(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const date = dateKeyToUtcMidnight(value.trim());
  return date ? date.toISOString().slice(0, 10) : null;
}

function parseHHMM(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) return null;
  return h * 60 + min;
}

const vacio = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

interface ValidatedWindow {
  validFrom: Date;
  validUntil: Date;
  weekdays: number[];
  timeFromMinute: number | null;
  timeToMinute: number | null;
  note: string | null;
}

/** Valida la ventana (fechas, días, franja) y la nota. Pura salvo por el "hoy" de la clínica. */
export function parseWaitlistWindow(
  input: WaitlistInput,
  timezone: string,
  now: Date = new Date()
): WaitlistResult<ValidatedWindow> {
  const hoy = clinicDateKey(now, timezone);
  const desde = vacio(input.validFrom) ? hoy : parseDateKeyStrict(input.validFrom);
  if (!desde) return fail("datos_invalidos");
  const hasta = vacio(input.validUntil) ? addDaysToDateKey(desde, WAITLIST_DEFAULT_DAYS) : parseDateKeyStrict(input.validUntil);
  const tope = addDaysToDateKey(hoy, WAITLIST_MAX_DAYS);
  if (!hasta || !tope || hasta < desde || hasta < hoy || hasta > tope) return fail("datos_invalidos");

  let weekdays: number[] = [];
  if (!vacio(input.weekdays)) {
    if (!Array.isArray(input.weekdays)) return fail("datos_invalidos");
    for (const d of input.weekdays) {
      if (!Number.isInteger(d) || d < 0 || d > 6) return fail("datos_invalidos");
    }
    weekdays = [...new Set(input.weekdays as number[])].sort();
  }

  let timeFromMinute: number | null = null;
  let timeToMinute: number | null = null;
  if (!vacio(input.timeFrom) || !vacio(input.timeTo)) {
    timeFromMinute = parseHHMM(input.timeFrom);
    timeToMinute = parseHHMM(input.timeTo);
    if (timeFromMinute === null || timeToMinute === null || timeFromMinute >= timeToMinute) return fail("datos_invalidos");
  }

  let note: string | null = null;
  if (!vacio(input.note)) {
    if (typeof input.note !== "string" || input.note.trim().length > MAX_NOTE) return fail("datos_invalidos");
    note = input.note.trim();
  }

  return {
    ok: true,
    value: {
      validFrom: dateKeyToUtcMidnight(desde)!,
      validUntil: dateKeyToUtcMidnight(hasta)!,
      weekdays,
      timeFromMinute,
      timeToMinute,
      note,
    },
  };
}

// --- Coincidencia ---

export type EntryWindow = Pick<WaitlistEntry, "validFrom" | "validUntil" | "weekdays" | "timeFromMinute" | "timeToMinute">;

/**
 * ¿Le sirve a esta espera un lugar que arranca en `start`? Día dentro de la vigencia, día de la semana permitido y hora de inicio
 * dentro de la franja. Todo en la zona de la clínica (nunca la del servidor).
 */
export function entryAcceptsStart(entry: EntryWindow, start: Date, timezone: string): boolean {
  const dia = clinicDateKey(start, timezone);
  if (dia < entry.validFrom.toISOString().slice(0, 10) || dia > entry.validUntil.toISOString().slice(0, 10)) return false;
  if (entry.weekdays.length > 0) {
    const weekday = dateKeyToUtcMidnight(dia)!.getUTCDay();
    if (!entry.weekdays.includes(weekday)) return false;
  }
  if (entry.timeFromMinute !== null && entry.timeToMinute !== null) {
    const minuto = clinicMinutesFromMidnight(start, timezone);
    if (minuto < entry.timeFromMinute || minuto >= entry.timeToMinute) return false;
  }
  return true;
}

// --- Anotar, ver y quitar ---

export type WaitlistSource = "asistente" | "panel";

/** Lo que se guarda de una espera, ya validado y resuelto contra el catálogo y los profesionales de la clínica. */
interface ResolvedEntry {
  window: ValidatedWindow;
  serviceName: string;
  serviceId: string | null;
  professionalId: string | null;
}

async function resolveEntryData(
  clinic: Pick<Clinic, "id" | "timezone">,
  input: WaitlistInput,
  now?: Date
): Promise<WaitlistResult<ResolvedEntry>> {
  const ventana = parseWaitlistWindow(input, clinic.timezone, now);
  if (!ventana.ok) return ventana;

  const pedido = typeof input.serviceName === "string" ? input.serviceName.trim() : "";
  if (!pedido || pedido.length > MAX_SERVICE_NAME) return fail("datos_invalidos");

  // Con catálogo cargado, el servicio se elige de él (así coincide con lo que se agenda); sin catálogo es el texto de la persona.
  const catalogo = await prisma.service.count({ where: { clinicId: clinic.id, active: true } });
  let serviceName = pedido;
  let serviceId: string | null = null;
  if (catalogo > 0) {
    const servicio = await findServiceInCatalog(clinic.id, pedido);
    if (!servicio) return fail("servicio_no_encontrado");
    serviceName = servicio.name;
    serviceId = servicio.id;
  }

  let professionalId: string | null = null;
  if (!vacio(input.professionalId)) {
    if (typeof input.professionalId !== "string") return fail("datos_invalidos");
    const prof = await prisma.professional.findFirst({
      where: { id: input.professionalId, clinicId: clinic.id, active: true },
      select: { id: true },
    });
    if (!prof) return fail("profesional_no_encontrado");
    professionalId = prof.id;
  }
  return { ok: true, value: { window: ventana.value, serviceName, serviceId, professionalId } };
}

/**
 * La cita que la persona quiere adelantar: su próxima cita confirmada del mismo servicio, si tiene una. Mientras siga en pie, la espera solo
 * le sirve un lugar más temprano, y **cuando llega esa fecha sin haberse adelantado, la espera vence** (`expireWaitlist`).
 */
async function findAnchorAppointment(
  clinicId: string,
  patientId: string,
  serviceName: string,
  now: Date
): Promise<{ forAppointmentId: string | null; forAppointmentStart: Date | null }> {
  const cita = await prisma.appointment.findFirst({
    where: { clinicId, patientId, status: "confirmado", startTime: { gt: now }, service: { equals: serviceName, mode: "insensitive" } },
    orderBy: { startTime: "asc" },
    select: { id: true, startTime: true },
  });
  return { forAppointmentId: cita?.id ?? null, forAppointmentStart: cita?.startTime ?? null };
}

const datosDeEntrada = (r: ResolvedEntry) => ({
  ...r.window,
  serviceName: r.serviceName,
  serviceId: r.serviceId,
  professionalId: r.professionalId,
});

export async function addWaitlistEntry(params: {
  clinic: Pick<Clinic, "id" | "timezone">;
  patientId: string;
  input: WaitlistInput;
  source: WaitlistSource;
  userId?: string | null;
  now?: Date;
}): Promise<WaitlistResult<{ entry: WaitlistEntry; actualizada: boolean }>> {
  const { clinic } = params;
  const paciente = await prisma.patient.findFirst({ where: { id: params.patientId, clinicId: clinic.id }, select: { id: true } });
  if (!paciente) return fail("paciente_no_encontrado");

  const resuelta = await resolveEntryData(clinic, params.input, params.now);
  if (!resuelta.ok) return resuelta;
  const { serviceName, professionalId } = resuelta.value;

  const activas = await prisma.waitlistEntry.findMany({ where: { clinicId: clinic.id, patientId: paciente.id, status: "activa" } });
  const misma = activas.find((e) => e.serviceName.toLowerCase() === serviceName.toLowerCase() && e.professionalId === professionalId);
  const ancla = await findAnchorAppointment(clinic.id, paciente.id, serviceName, params.now ?? new Date());
  const datos = { ...datosDeEntrada(resuelta.value), ...ancla };

  let entry: WaitlistEntry;
  let actualizada = false;
  if (misma) {
    // La misma espera otra vez: se actualiza en vez de duplicarla (conserva su lugar en la fila).
    entry = await prisma.waitlistEntry.update({ where: { id: misma.id }, data: datos });
    actualizada = true;
  } else {
    if (activas.length >= WAITLIST_MAX_ACTIVE_PER_PATIENT) return fail("demasiadas_esperas");
    entry = await prisma.waitlistEntry.create({
      data: { clinicId: clinic.id, patientId: paciente.id, source: params.source, createdByUserId: params.userId ?? null, ...datos },
    });
  }

  // Lo que anota el asistente no pasa por la API: se registra explícitamente (las rutas del panel ya quedan auditadas).
  if (params.source === "asistente") {
    await recordSystemAudit({
      origin: "whatsapp",
      clinicId: clinic.id,
      action: "waitlist.entry_add",
      resourceType: "waitlist",
      resourceId: entry.id,
      details: { actualizada },
    }).catch((error) => console.error("No se pudo registrar el alta en la lista de espera:", error));
  }
  return { ok: true, value: { entry, actualizada } };
}

/**
 * Edita una espera activa (servicio, profesional, vigencia, días, franja y nota). La persona no cambia: para otra persona se anota una espera
 * nueva. La cita que quiere adelantar se vuelve a calcular con el servicio nuevo. Las ya cerradas no se editan: son historia.
 */
export async function updateWaitlistEntry(params: {
  clinic: Pick<Clinic, "id" | "timezone">;
  entryId: string;
  input: WaitlistInput;
  now?: Date;
}): Promise<WaitlistResult<WaitlistEntry>> {
  const actual = await prisma.waitlistEntry.findFirst({ where: { id: params.entryId, clinicId: params.clinic.id, status: "activa" } });
  if (!actual) return fail("no_encontrado");

  const resuelta = await resolveEntryData(params.clinic, params.input, params.now);
  if (!resuelta.ok) return resuelta;

  const ancla = await findAnchorAppointment(params.clinic.id, actual.patientId, resuelta.value.serviceName, params.now ?? new Date());
  const entry = await prisma.waitlistEntry.update({
    where: { id: actual.id },
    data: { ...datosDeEntrada(resuelta.value), ...ancla },
  });
  return { ok: true, value: entry };
}

/** Cierra una espera. Sus avisos pendientes ya no cuentan. */
export async function cancelWaitlistEntry(params: {
  clinicId: string;
  entryId: string;
  /** Quién la cerró, solo para la auditoría del asistente. */
  source?: WaitlistSource;
}): Promise<WaitlistResult<WaitlistEntry>> {
  const entry = await prisma.waitlistEntry.findFirst({ where: { id: params.entryId, clinicId: params.clinicId, status: "activa" } });
  if (!entry) return fail("no_encontrado");
  const cerrada = await prisma.waitlistEntry.update({ where: { id: entry.id }, data: { status: "cancelada", closedAt: new Date(), closeReason: "quitada" } });
  await prisma.waitlistOffer.updateMany({
    where: { entryId: entry.id, outcome: "pendiente" },
    data: { outcome: "vencida", closedAt: new Date() },
  });
  if (params.source === "asistente") {
    await recordSystemAudit({
      origin: "whatsapp",
      clinicId: params.clinicId,
      action: "waitlist.entry_cancel",
      resourceType: "waitlist",
      resourceId: entry.id,
    }).catch((error) => console.error("No se pudo registrar la baja de la lista de espera:", error));
  }
  return { ok: true, value: cerrada };
}

/** El asistente quita a la persona de la lista (todas sus esperas activas, o las de un servicio). Devuelve cuántas cerró. */
export async function cancelWaitlistForPatients(params: {
  clinicId: string;
  patientIds: string[];
  serviceName?: string | null;
}): Promise<number> {
  const activas = await prisma.waitlistEntry.findMany({
    where: { clinicId: params.clinicId, patientId: { in: params.patientIds }, status: "activa" },
  });
  const objetivo = params.serviceName?.trim().toLowerCase();
  const aCerrar = activas.filter((e) => !objetivo || e.serviceName.toLowerCase().includes(objetivo) || objetivo.includes(e.serviceName.toLowerCase()));
  for (const e of aCerrar) await cancelWaitlistEntry({ clinicId: params.clinicId, entryId: e.id, source: "asistente" });
  return aCerrar.length;
}

export interface WaitlistRow {
  id: string;
  patientId: string;
  patientName: string;
  patientPhone: string;
  serviceName: string;
  professionalId: string | null;
  professionalName: string | null;
  validFrom: string;
  validUntil: string;
  weekdays: number[];
  timeFrom: string | null;
  timeTo: string | null;
  note: string | null;
  status: string;
  source: string;
  createdAt: string;
  /** Su cita actual, la que quiere adelantar, si tiene una vigente (ISO). */
  forAppointmentAt: string | null;
  /** Por qué terminó sin cumplirse (`quitada`, `vigencia`, `llego_su_cita`), si terminó. */
  closeReason: string | null;
  /** Cuántos avisos tiene sin contestar. */
  pendingOffers: number;
  /** Cuántos avisos recibió en total. */
  totalOffers: number;
}

const minutosAHHMM = (m: number | null): string | null =>
  m === null ? null : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** La lista para el panel. Por default solo las activas: es una cola de trabajo, no un historial. */
export async function listWaitlist(params: {
  clinicId: string;
  status?: "activa" | "cumplida" | "cancelada" | "vencida" | "todas";
  /** Parte del nombre del servicio. */
  service?: string;
  professionalId?: string;
  /** Nombre o teléfono (parcial). */
  q?: string;
  limit?: number;
}): Promise<WaitlistRow[]> {
  const q = params.q?.trim();
  const where: Prisma.WaitlistEntryWhereInput = {
    clinicId: params.clinicId,
    ...(params.status === "todas" ? {} : { status: params.status ?? "activa" }),
    ...(params.service ? { serviceName: { contains: params.service.trim(), mode: "insensitive" } } : {}),
    ...(params.professionalId ? { professionalId: params.professionalId } : {}),
    ...(q
      ? {
          patient: {
            OR: [
              { name: { contains: q, mode: "insensitive" } },
              ...(q.replace(/\D/g, "").length >= 3 ? [{ phone: { contains: q.replace(/\D/g, "") } }] : []),
            ],
          },
        }
      : {}),
  };
  const rows = await prisma.waitlistEntry.findMany({
    where,
    orderBy: { createdAt: "asc" },
    take: Math.min(Math.max(params.limit ?? 200, 1), 500),
    include: {
      patient: { select: { name: true, firstName: true, lastName: true, phone: true } },
      offers: { select: { outcome: true } },
    },
  });
  const profIds = [...new Set(rows.map((r) => r.professionalId).filter((x): x is string => Boolean(x)))];
  const profs = profIds.length
    ? await prisma.professional.findMany({ where: { id: { in: profIds } }, select: { id: true, name: true } })
    : [];
  const anclas = rows.map((r) => r.forAppointmentId).filter((x): x is string => Boolean(x));
  const citas = anclas.length
    ? await prisma.appointment.findMany({ where: { id: { in: anclas }, status: "confirmado" }, select: { id: true, startTime: true } })
    : [];
  return rows.map((r) => ({
    id: r.id,
    forAppointmentAt: citas.find((c) => c.id === r.forAppointmentId)?.startTime.toISOString() ?? null,
    closeReason: r.closeReason,
    patientId: r.patientId,
    patientName: r.patient.name ?? "Sin nombre",
    patientPhone: r.patient.phone,
    serviceName: r.serviceName,
    professionalId: r.professionalId,
    professionalName: profs.find((p) => p.id === r.professionalId)?.name ?? null,
    validFrom: r.validFrom.toISOString().slice(0, 10),
    validUntil: r.validUntil.toISOString().slice(0, 10),
    weekdays: r.weekdays,
    timeFrom: minutosAHHMM(r.timeFromMinute),
    timeTo: minutosAHHMM(r.timeToMinute),
    note: r.note,
    status: r.status,
    source: r.source,
    createdAt: r.createdAt.toISOString(),
    pendingOffers: r.offers.filter((o) => o.outcome === "pendiente").length,
    totalOffers: r.offers.length,
  }));
}

// --- Se libera un lugar: buscar a quién avisarle ---

export interface WaitlistDeps {
  send: typeof sendTemplateMessage;
  findSlots: typeof findSlotsForPatient;
}
const defaultDeps: WaitlistDeps = { send: sendTemplateMessage, findSlots: findSlotsForPatient };

/** "18/09/2026": como la clínica escribe las fechas en los avisos. */
function fechaCorta(instant: Date, timezone: string): string {
  const [anio, mes, dia] = clinicDateKey(instant, timezone).split("-");
  return `${dia}/${mes}/${anio}`;
}

export interface SlotFreedResult {
  /** A cuántas personas se les avisó. */
  ofrecidos: number;
  /** Por qué no se avisó a nadie, si fue por una regla y no porque no había interesados. */
  motivo?: "apagado" | "sin_whatsapp" | "ya_paso" | "error";
}

/**
 * Se liberó un lugar (una cita se canceló, se movió o cambió de profesional): se avisa a quienes lo esperan.
 *
 * **Nunca lanza** (se llama después de cerrar la transacción que liberó el lugar, y que falle el aviso no puede deshacerla), y no hace nada
 * con la lista de espera apagada. Cada oferta se **reclama antes de mandarla** (la fila `WaitlistOffer` tiene un único por espera +
 * profesional + hora: dos corridas no avisan dos veces) y se borra si el envío falla; si falla se corta la tanda con UN evento, porque con la
 * plantilla sin aprobar fallaría para todos.
 */
export async function onSlotFreed(
  params: {
    clinicId: string;
    professionalId: string;
    /** El lugar que quedó libre. */
    start: Date;
    end: Date;
    /** Quien lo liberó (no se le ofrece su propio lugar). */
    excludePatientIds?: string[];
    now?: Date;
  },
  deps: WaitlistDeps = defaultDeps
): Promise<SlotFreedResult> {
  try {
    const now = params.now ?? new Date();
    // Lo que ya pasó no se puede ofrecer: si el lugar liberado empezó antes de ahora (un bloqueo que ya había arrancado), solo cuenta lo que queda.
    if (params.end.getTime() <= now.getTime()) return { ofrecidos: 0, motivo: "ya_paso" };
    const desde = params.start.getTime() > now.getTime() ? params.start : now;

    const clinic = await prisma.clinic.findUnique({ where: { id: params.clinicId } });
    if (!clinic || !clinic.active || !clinic.waitlistOffersEnabled) return { ofrecidos: 0, motivo: "apagado" };
    // Suspendida por falta de pago: no se le escribe a nadie por iniciativa de la clínica.
    if (!(await clinicMayInitiateMessages(clinic.id))) return { ofrecidos: 0, motivo: "apagado" };

    const hoy = clinicDateKey(now, clinic.timezone);
    const candidatos = await prisma.waitlistEntry.findMany({
      where: {
        clinicId: clinic.id,
        status: "activa",
        validUntil: { gte: dateKeyToUtcMidnight(hoy)! },
        patientId: { notIn: params.excludePatientIds ?? [] },
        patient: { outreachOptOut: false, notificationsOff: false, NOT: SANDBOX_PATIENT_FILTER },
        OR: [{ professionalId: null }, { professionalId: params.professionalId }],
        // Ya se le avisó de este mismo lugar, o tiene un aviso pendiente que se pisa con él (no se le manda uno por cada hueco de un bloqueo largo).
        AND: [
          { offers: { none: { professionalId: params.professionalId, slotStart: { gte: desde, lt: params.end } } } },
          { offers: { none: { professionalId: params.professionalId, outcome: "pendiente", slotStart: { lt: params.end }, slotEnd: { gt: desde } } } },
        ],
      },
      orderBy: { createdAt: "asc" },
      take: MAX_CANDIDATES_SCANNED,
      include: { patient: true },
    });
    if (candidatos.length === 0) return { ofrecidos: 0 };

    // Un lugar puede abarcar varias horas o días (un bloqueo manual que se borra): se miran todos los días que toca, hasta un tope.
    const dateKey = clinicDateKey(desde, clinic.timezone);
    const ultimoDia = clinicDateKey(new Date(params.end.getTime() - 1), clinic.timezone);
    const dias = Math.min(
      WAITLIST_MAX_SLOT_DAYS,
      Math.round((Date.parse(`${ultimoDia}T00:00:00Z`) - Date.parse(`${dateKey}T00:00:00Z`)) / 86_400_000) + 1
    );
    let ofrecidos = 0;

    for (const entry of candidatos) {
      if (ofrecidos >= WAITLIST_MAX_OFFERS_PER_SLOT) break;

      // La cita que quiere adelantar: la que anotó al anotarse (si sigue en pie) o, si no la hay, su próxima del mismo servicio. Solo le sirve un
      // lugar MÁS TEMPRANO que esa cita, y su propia cita no cuenta como ocupada. Si la cita original ya llegó (o se atendió) la espera está por
      // vencer: no se le ofrece nada.
      let actual: { id: string; startTime: Date } | null = null;
      if (entry.forAppointmentId) {
        const ancla = await prisma.appointment.findUnique({
          where: { id: entry.forAppointmentId },
          select: { id: true, startTime: true, status: true },
        });
        if (ancla && ancla.status !== "cancelado") {
          if (ancla.status !== "confirmado" || ancla.startTime.getTime() <= now.getTime()) continue;
          actual = { id: ancla.id, startTime: ancla.startTime };
        }
      }
      actual ??= await prisma.appointment.findFirst({
        where: {
          clinicId: clinic.id,
          patientId: entry.patientId,
          status: "confirmado",
          startTime: { gt: now },
          service: { equals: entry.serviceName, mode: "insensitive" },
        },
        orderBy: { startTime: "asc" },
        select: { id: true, startTime: true },
      });
      if (actual && actual.startTime.getTime() <= desde.getTime()) continue;

      // ¿Se podría agendar de verdad? La misma consulta que usa el asistente: horario, anticipación, espacio, equipo y quién hace el servicio.
      const huecos = await deps.findSlots({
        clinic,
        patient: entry.patient,
        requestedService: entry.serviceName,
        requestedProfessionalId: params.professionalId,
        excludeAppointmentId: actual?.id ?? null,
        fromDateKey: dateKey,
        days: dias,
        now,
      });
      const hueco = huecos.days
        .flatMap((d) => d.slots)
        .find(
          (s) =>
            s.start.getTime() >= desde.getTime() &&
            s.start.getTime() < params.end.getTime() &&
            s.candidateProfessionalIds.includes(params.professionalId) &&
            entryAcceptsStart(entry, s.start, clinic.timezone) &&
            (!actual || s.start.getTime() < actual.startTime.getTime())
        );
      if (!hueco) continue;

      // Se reclama antes de mandar.
      let oferta: WaitlistOffer;
      try {
        oferta = await prisma.waitlistOffer.create({
          data: {
            clinicId: clinic.id,
            entryId: entry.id,
            patientId: entry.patientId,
            professionalId: params.professionalId,
            slotStart: hueco.start,
            slotEnd: hueco.end,
          },
        });
      } catch {
        continue; // otra corrida ya le avisó
      }

      const nombre = sanitizeTemplateParam(
        entry.patient.firstName ?? patientNameParts({ name: entry.patient.name, firstName: null, lastName: null }).firstName,
        "paciente"
      );
      const parametros = [
        nombre,
        sanitizeTemplateParam(entry.serviceName, "su cita", 60),
        fechaCorta(hueco.start, clinic.timezone),
        formatWallTime(hueco.start, clinic.timezone),
        sanitizeTemplateParam(clinic.name, "la clínica", 80),
      ];
      try {
        await deps.send(clinicWhatsAppCreds(clinic), entry.patient.phone, WAITLIST_TEMPLATE, "es", parametros);
      } catch (error) {
        await prisma.waitlistOffer.delete({ where: { id: oferta.id } }).catch(() => undefined);
        await recordSystemEvent({
          kind: SYSTEM_EVENT_KINDS.WHATSAPP_ENVIO,
          clinicId: clinic.id,
          message: `Lista de espera (plantilla ${WAITLIST_TEMPLATE}): ${describeError(error)}`,
        });
        return { ofrecidos, motivo: "error" };
      }

      ofrecidos += 1;
      await recordSystemAudit({
        origin: "sistema",
        clinicId: clinic.id,
        action: "waitlist.offer_sent",
        resourceType: "waitlist",
        resourceId: entry.id,
        details: { oferta: oferta.id },
      }).catch((error) => console.error("No se pudo registrar el aviso de la lista de espera:", error));
      // Lo que se le mandó, en el historial: cuando responda, el asistente tiene que saber a qué contesta.
      const texto = renderTemplateBody(WAITLIST_TEMPLATE, parametros);
      if (texto) {
        await appendConversationMessage({
          clinicId: clinic.id,
          patientPhone: entry.patient.phone,
          role: "assistant",
          content: texto,
        }).catch((error) => console.error("No se pudo guardar el aviso de la lista de espera en el historial:", error));
      }
    }
    return { ofrecidos };
  } catch (error) {
    console.error(`Falló la búsqueda en la lista de espera (clínica ${params.clinicId}):`, error);
    await recordSystemEvent({
      kind: SYSTEM_EVENT_KINDS.WHATSAPP_ENVIO,
      clinicId: params.clinicId,
      message: `Lista de espera: ${describeError(error)}`,
    });
    return { ofrecidos: 0, motivo: "error" };
  }
}

// --- Alguien agendó: cerrar lo que corresponda ---

/**
 * Se creó una cita. Si la persona estaba esperando ese servicio, su espera se cumple; y **los avisos pendientes de OTRAS personas
 * para ese lugar quedan como `ocupada`** (el que llegue tarde recibe esa explicación cuando escribe). Nunca lanza.
 */
export async function settleWaitlistAfterBooking(params: {
  clinicId: string;
  appointment: { id: string; patientId: string; professionalId: string; startTime: Date; endTime: Date; service: string };
  timezone: string;
}): Promise<void> {
  try {
    const { clinicId, appointment } = params;
    const ahora = new Date();

    const esperas = await prisma.waitlistEntry.findMany({
      where: { clinicId, patientId: appointment.patientId, status: "activa" },
    });
    const servicio = (appointment.service ?? "").toLowerCase();
    const cumplidas = esperas.filter(
      (e) =>
        servicio !== "" &&
        (e.serviceName.toLowerCase() === servicio || servicio.includes(e.serviceName.toLowerCase())) &&
        (e.professionalId === null || e.professionalId === appointment.professionalId) &&
        entryAcceptsStart(e, appointment.startTime, params.timezone)
    );
    for (const e of cumplidas) {
      await prisma.waitlistEntry.update({
        where: { id: e.id },
        data: { status: "cumplida", closedAt: ahora, fulfilledAppointmentId: appointment.id },
      });
      // Su oferta de ese lugar (si la hubo) se acepta; las demás de la misma espera ya no hacen falta.
      await prisma.waitlistOffer.updateMany({
        where: { entryId: e.id, outcome: "pendiente", professionalId: appointment.professionalId, slotStart: appointment.startTime },
        data: { outcome: "aceptada", closedAt: ahora },
      });
      await prisma.waitlistOffer.updateMany({
        where: { entryId: e.id, outcome: "pendiente" },
        data: { outcome: "vencida", closedAt: ahora },
      });
      await recordSystemAudit({
        origin: "sistema",
        clinicId,
        action: "waitlist.entry_fulfilled",
        resourceType: "waitlist",
        resourceId: e.id,
      }).catch(() => undefined);
    }

    // El lugar quedó tomado: los avisos de otras personas que se pisan con esta cita ya no sirven.
    const ocupadas = await prisma.waitlistOffer.updateMany({
      where: {
        clinicId,
        outcome: "pendiente",
        professionalId: appointment.professionalId,
        patientId: { not: appointment.patientId },
        slotStart: { lt: appointment.endTime },
        slotEnd: { gt: appointment.startTime },
      },
      data: { outcome: "ocupada", closedAt: ahora },
    });
    if (ocupadas.count > 0) {
      await recordSystemAudit({
        origin: "sistema",
        clinicId,
        action: "waitlist.offers_taken",
        resourceType: "waitlist",
        resourceId: appointment.id,
        details: { avisosCerrados: ocupadas.count },
      }).catch(() => undefined);
    }
  } catch (error) {
    console.error(`No se pudo cerrar la lista de espera tras agendar (clínica ${params.clinicId}):`, error);
  }
}

// --- Mantenimiento ---

/**
 * Cierra lo vencido y devuelve cuántas filas cerró:
 * - los avisos de lugares que ya pasaron sin que nadie los tomara (`vencida`);
 * - las esperas cuya **vigencia** pasó (`vencida`, `closeReason: "vigencia"`);
 * - las esperas de quien quería **adelantar una cita** cuando esa cita ya llegó sin adelantarse (`vencida`, `closeReason: "llego_su_cita"`): ya no
 *   hay nada que adelantar. Si esa cita se canceló, la espera sigue como una espera cualquiera (se le quita la cita de referencia).
 */
export async function expireWaitlist(now: Date = new Date()): Promise<{ esperas: number; ofertas: number; llegoSuCita: number }> {
  const ofertas = await prisma.waitlistOffer.updateMany({
    where: { outcome: "pendiente", slotStart: { lt: now } },
    data: { outcome: "vencida", closedAt: now },
  });

  // Las vigencias son días de cada clínica: se compara con el día UTC de hoy menos uno, para no cerrar nunca una espera de más
  // (cerrar tarde por unas horas no daña nada; cerrar antes, sí).
  const ayer = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  const esperas = await prisma.waitlistEntry.updateMany({
    where: { status: "activa", validUntil: { lt: ayer } },
    data: { status: "vencida", closedAt: now, closeReason: "vigencia" },
  });

  let llegoSuCita = 0;
  const conAncla = await prisma.waitlistEntry.findMany({
    where: { status: "activa", forAppointmentId: { not: null } },
    select: { id: true, forAppointmentId: true },
  });
  if (conAncla.length > 0) {
    const citas = await prisma.appointment.findMany({
      where: { id: { in: conAncla.map((e) => e.forAppointmentId!) } },
      select: { id: true, startTime: true, status: true },
    });
    for (const e of conAncla) {
      const cita = citas.find((c) => c.id === e.forAppointmentId);
      if (!cita || cita.status === "cancelado") {
        // La cita original ya no existe: la persona sigue esperando un lugar, pero sin cita que adelantar.
        await prisma.waitlistEntry.updateMany({ where: { id: e.id, status: "activa" }, data: { forAppointmentId: null } });
      } else if (cita.status === "atendido" || cita.startTime.getTime() <= now.getTime()) {
        const { count } = await prisma.waitlistEntry.updateMany({
          where: { id: e.id, status: "activa" },
          data: { status: "vencida", closedAt: now, closeReason: "llego_su_cita" },
        });
        llegoSuCita += count;
        await prisma.waitlistOffer.updateMany({ where: { entryId: e.id, outcome: "pendiente" }, data: { outcome: "vencida", closedAt: now } });
      }
    }
  }
  return { esperas: esperas.count + llegoSuCita, ofertas: ofertas.count, llegoSuCita };
}

// --- Lo que ve el asistente ---

/**
 * El bloque «Lista de espera» del prompt: las esperas activas y los lugares avisados en las últimas `OFFER_CONTEXT_HOURS` horas de las
 * personas de ESE número (nunca de otras). **Nunca lanza**: sin el bloque se atiende como cualquier mensaje.
 */
export async function loadWaitlistContext(params: {
  clinic: Pick<Clinic, "id" | "timezone">;
  patients: Array<{ id: string; name: string | null }>;
  now?: Date;
}): Promise<string> {
  try {
    const now = params.now ?? new Date();
    const ids = params.patients.map((p) => p.id);
    if (ids.length === 0) return SIN_LISTA_DE_ESPERA;
    const nombre = (id: string) => params.patients.find((p) => p.id === id)?.name ?? "Esta persona";

    const [entradas, ofertas] = await Promise.all([
      prisma.waitlistEntry.findMany({
        where: { clinicId: params.clinic.id, patientId: { in: ids }, status: "activa" },
        orderBy: { createdAt: "asc" },
        take: 10,
      }),
      prisma.waitlistOffer.findMany({
        where: {
          clinicId: params.clinic.id,
          patientId: { in: ids },
          sentAt: { gte: new Date(now.getTime() - OFFER_CONTEXT_HOURS * 3_600_000) },
        },
        orderBy: { sentAt: "desc" },
        take: 10,
        include: { entry: { select: { serviceName: true, status: true } } },
      }),
    ]);

    const profIds = [...new Set([...entradas.map((e) => e.professionalId), ...ofertas.map((o) => o.professionalId)].filter((x): x is string => Boolean(x)))];
    const profs = profIds.length
      ? await prisma.professional.findMany({ where: { id: { in: profIds } }, select: { id: true, name: true, title: { select: { name: true } } } })
      : [];
    const etiqueta = (id: string | null) => {
      const p = profs.find((x) => x.id === id);
      return p ? describeProfessionalLabel(p.name, p.title?.name ?? null) : null;
    };

    const paraEntradas: WaitlistPromptEntry[] = entradas.map((e) => ({
      personName: nombre(e.patientId),
      serviceName: e.serviceName,
      professionalLabel: etiqueta(e.professionalId),
      validUntil: e.validUntil.toISOString().slice(0, 10),
      weekdays: e.weekdays,
      timeFrom: minutosAHHMM(e.timeFromMinute),
      timeTo: minutosAHHMM(e.timeToMinute),
    }));

    const paraOfertas: WaitlistPromptOffer[] = [];
    for (const o of ofertas) {
      let state: OfferState =
        o.outcome === "aceptada" ? "aceptada" : o.outcome === "ocupada" ? "ocupada" : o.outcome === "vencida" ? "vencida" : "disponible";
      if (state === "disponible" && (o.slotStart.getTime() <= now.getTime() || o.entry.status !== "activa")) state = "vencida";
      // La cita que ya tiene de ese servicio: si toma el lugar, esa se cambia.
      const actual =
        state === "disponible"
          ? await prisma.appointment.findFirst({
              where: {
                clinicId: params.clinic.id,
                patientId: o.patientId,
                status: "confirmado",
                startTime: { gt: now },
                service: { equals: o.entry.serviceName, mode: "insensitive" },
              },
              orderBy: { startTime: "asc" },
              select: { id: true },
            })
          : null;
      paraOfertas.push({
        personName: nombre(o.patientId),
        serviceName: o.entry.serviceName,
        professionalLabel: etiqueta(o.professionalId) ?? "el profesional",
        start: o.slotStart,
        state,
        currentAppointmentId: actual?.id ?? null,
      });
    }
    return describeWaitlistContext(paraEntradas, paraOfertas, params.clinic.timezone);
  } catch (error) {
    console.error(`No se pudo leer la lista de espera (clínica ${params.clinic.id}):`, error);
    return SIN_LISTA_DE_ESPERA;
  }
}
