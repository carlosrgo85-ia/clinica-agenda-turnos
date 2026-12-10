import { prisma } from "../db/client";
import { sendProfessionalAppointmentEmail } from "../services/email";
import {
  CLINIC_CALENDAR_INCLUDE,
  PROFESSIONAL_CALENDAR_INCLUDE,
  removeMirroredEvent,
  resolveCalendarTargetForProfessional,
  type CalendarTarget,
} from "../services/calendar";
import { describeError, recordSystemEvent, SYSTEM_EVENT_KINDS } from "../services/system-events";
import { clinicDateKey, formatWallTime } from "../services/time";
import { trackedCron } from "./tracked-cron";

/**
 * Limpia de los calendarios de los profesionales lo que dejó la limpieza de la base (`PendingCalendarCleanup`, que llena la migración `wipe_all_patients`):
 * borra el **evento espejo** y cancela la **invitación por correo** (mismo `UID`, `METHOD:CANCEL`) de las citas que ya no existen.
 *
 * - **Reintenta** hasta `MAX_ATTEMPTS` veces (Google caído, SMTP caído) y deja el último error en la fila; al agotarse queda UN evento en Monitoreo con lo que
 *   hay que quitar a mano.
 * - **Un evento que ya no está** (404/410) cuenta como hecho: era lo que se quería.
 * - **Sin datos de pacientes**: el correo de cancelación sale con un texto genérico (la fila no guarda nombres).
 * - Respeta las preferencias del profesional: sin correo o con los avisos de cancelación apagados no se le escribe (el evento espejo igual se borra).
 * - Las filas hechas se borran a los `KEEP_DONE_DAYS` días.
 */
export const MAX_ATTEMPTS = 5;
export const BATCH_SIZE = 25;
const KEEP_DONE_DAYS = 30;

export interface OrphanCleanupDeps {
  removeMirror: (target: CalendarTarget, googleEventId: string) => Promise<void>;
  sendCancel: typeof sendProfessionalAppointmentEmail;
}
const defaultDeps: OrphanCleanupDeps = { removeMirror: removeMirroredEvent, sendCancel: sendProfessionalAppointmentEmail };

/** Un error de «ya no existe»: el evento no está, que es el resultado que se buscaba. */
export function isGone(error: unknown): boolean {
  const e = error as { code?: unknown; status?: unknown; response?: { status?: unknown } } | null;
  return [e?.code, e?.status, e?.response?.status].some((c) => c === 404 || c === 410 || c === "404" || c === "410");
}

export interface OrphanCleanupResult {
  hechas: number;
  fallidas: number;
  abandonadas: number;
}

export async function processPendingCalendarCleanup(now: Date = new Date(), deps: OrphanCleanupDeps = defaultDeps): Promise<OrphanCleanupResult> {
  const result: OrphanCleanupResult = { hechas: 0, fallidas: 0, abandonadas: 0 };

  const filas = await prisma.pendingCalendarCleanup.findMany({
    where: { doneAt: null, attempts: { lt: MAX_ATTEMPTS } },
    orderBy: { createdAt: "asc" },
    take: BATCH_SIZE,
  });

  for (const f of filas) {
    try {
      const [clinic, professional] = await Promise.all([
        prisma.clinic.findUnique({ where: { id: f.clinicId }, include: CLINIC_CALENDAR_INCLUDE }),
        prisma.professional.findUnique({ where: { id: f.professionalId }, include: PROFESSIONAL_CALENDAR_INCLUDE }),
      ]);

      // Sin clínica o sin profesional ya no hay calendario que limpiar.
      if (clinic && professional) {
        if (f.googleEventId) {
          const target = resolveCalendarTargetForProfessional(clinic, professional);
          if (target) {
            try {
              await deps.removeMirror(target, f.googleEventId);
            } catch (error) {
              if (!isGone(error)) throw error;
            }
          }
        }

        if (f.icsUid && professional.notifyByEmail && professional.contactEmail && professional.notifyOnCancel !== false) {
          await deps.sendCancel({
            clinicName: clinic.name,
            clinicEmail: clinic.email,
            to: professional.contactEmail,
            professionalName: professional.name,
            appointmentId: f.icsUid,
            start: f.startTime,
            end: f.endTime,
            fecha: clinicDateKey(f.startTime, clinic.timezone),
            hora: formatWallTime(f.startTime, clinic.timezone),
            service: f.service,
            patientName: "Cita eliminada en una limpieza de datos",
            roomName: null,
            preferredRoomUnavailable: false,
            evento: "cancelada",
          });
        }
      }

      await prisma.pendingCalendarCleanup.update({ where: { id: f.id }, data: { doneAt: now, lastError: null } });
      result.hechas += 1;
    } catch (error) {
      const intentos = f.attempts + 1;
      await prisma.pendingCalendarCleanup.update({ where: { id: f.id }, data: { attempts: intentos, lastError: describeError(error).slice(0, 300) } });
      result.fallidas += 1;
      if (intentos >= MAX_ATTEMPTS) {
        result.abandonadas += 1;
        // UN evento por fila abandonada, sin datos de pacientes: hay que quitar ese evento del calendario a mano.
        await recordSystemEvent({
          kind: SYSTEM_EVENT_KINDS.CRON_ERROR,
          clinicId: f.clinicId,
          message: `No se pudo limpiar del calendario un evento de una cita borrada (${f.googleEventId ? "evento espejo" : "invitación"}, ${clinicDateKey(f.startTime, "UTC")}): hay que quitarlo a mano. ${describeError(error)}`,
        });
      }
    }
  }

  // Las filas hechas hace tiempo ya no hacen falta.
  await prisma.pendingCalendarCleanup.deleteMany({ where: { doneAt: { lt: new Date(now.getTime() - KEEP_DONE_DAYS * 86_400_000) } } });
  return result;
}

export function scheduleCalendarOrphanCleanup(): void {
  trackedCron("calendar-orphan-cleanup", "*/10 * * * *", async () => {
    const r = await processPendingCalendarCleanup();
    if (r.hechas > 0 || r.fallidas > 0) console.info(JSON.stringify({ evento: "limpieza_de_calendarios", ...r }));
  });
}
