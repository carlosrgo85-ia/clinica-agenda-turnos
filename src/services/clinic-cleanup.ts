import { prisma } from "../db/client";
import type { ClinicWithCalendarAccount } from "../repositories/clinics.repository";
import { cancelAppointment, desespejar } from "./appointment-admin";
import { recordSystemAudit } from "./audit";
import { CLINIC_CALENDAR_INCLUDE } from "./calendar";

/**
 * **Limpieza de TODOS los pacientes de una clínica con sus citas**: para empezar las pruebas productivas con la clínica limpia.
 *
 * Lo que la migración `cleanup_test_patients` NO hizo y dejó huérfano (2026-12-09): borró las filas de la base sin avisarle a Google, y las
 * invitaciones y los eventos espejo de esas citas quedaron en el calendario del profesional. Esto lo hace en el orden correcto:
 *
 * 1. Quita la lista de espera de esas personas (primero: si no, al cancelar sus citas se le avisaría de «se liberó un lugar» a otro paciente de prueba).
 * 2. **Cancela por la vía normal** (`cancelAppointment`) cada cita confirmada que todavía no pasó: le llega la cancelación al profesional (la invitación
 *    se retira de su calendario) y se borra el evento espejo. Sin avisar al paciente.
 * 3. Borra el evento espejo de las demás citas que lo tengan (las ya pasadas o atendidas; las canceladas ya lo perdieron).
 * 4. Borra los datos: contactos de campaña, conversaciones, mensajes en cola, derivaciones, comentarios, paquetes, citas (con sus eventos) y pacientes.
 * 5. Deja UN registro en Auditoría (origen `sistema`) con solo cantidades.
 *
 * **No toca** lo que no es de un paciente: profesionales, espacios, servicios, horarios, usuarios, campañas, ni los rastros sin texto
 * (`AgentRequest`, `UsageEvent`, `SystemEvent`: solo metadatos). La auditoría es de solo agregar y no se borra.
 *
 * Con `apply: false` no escribe nada: solo cuenta. Con `apply: true` hay que pasar el nombre EXACTO de la clínica (`confirmName`): un seguro contra
 * correrlo sobre la clínica equivocada. **Es irreversible: respaldo de la base antes (`scripts/db-backup.sh`).**
 */

export interface CleanupSummary {
  clinicId: string;
  clinicName: string;
  patients: number;
  /** Los teléfonos de prueba del chat de pruebas (`prueba:`), ya contados dentro de `patients`. */
  sandboxPatients: number;
  appointments: number;
  /** Confirmadas que todavía no pasaron: se cancelan por la vía normal (le llega la cancelación al profesional). */
  futureConfirmed: number;
  /** Citas que tienen un evento en el calendario del profesional. */
  withCalendarEvent: number;
  conversationMessages: number;
  waitlistEntries: number;
  comments: number;
  packages: number;
  escalations: number;
  campaignLeads: number;
}

export interface CleanupResult extends CleanupSummary {
  cancelled: number;
  mirrorsRemoved: number;
  /** Cancelaciones o borrados de evento que fallaron (el dato se borra igual; esos eventos hay que quitarlos a mano del calendario). */
  calendarErrors: number;
}

export interface CleanupDeps {
  cancel: (params: { clinic: ClinicWithCalendarAccount; userId: string; appointmentId: string; notifyPatient?: boolean; reason?: unknown }) => Promise<{ ok: boolean }>;
  removeMirror: (params: { clinic: ClinicWithCalendarAccount; professionalId: string; googleEventId: string | null }) => Promise<void>;
}
const defaultDeps: CleanupDeps = { cancel: cancelAppointment, removeMirror: desespejar };

export const CLEANUP_ACTOR = "script:limpieza";

export async function previewClinicCleanup(clinicId: string, now: Date = new Date()): Promise<CleanupSummary> {
  const clinic = await prisma.clinic.findUnique({ where: { id: clinicId }, select: { id: true, name: true } });
  if (!clinic) throw new Error("Esa clínica no existe.");
  const patients = await prisma.patient.findMany({ where: { clinicId }, select: { id: true, phone: true } });
  const ids = patients.map((p) => p.id);
  const phones = patients.map((p) => p.phone);
  const [appointments, futureConfirmed, withCalendarEvent, conversationMessages, waitlistEntries, comments, packages, escalations, campaignLeads] = await Promise.all([
    prisma.appointment.count({ where: { clinicId, patientId: { in: ids } } }),
    prisma.appointment.count({ where: { clinicId, patientId: { in: ids }, status: "confirmado", startTime: { gt: now } } }),
    prisma.appointment.count({ where: { clinicId, patientId: { in: ids }, googleEventId: { not: null } } }),
    prisma.conversationMessage.count({ where: { clinicId, patientPhone: { in: phones } } }),
    prisma.waitlistEntry.count({ where: { clinicId, patientId: { in: ids } } }),
    prisma.patientComment.count({ where: { clinicId, patientId: { in: ids } } }),
    prisma.package.count({ where: { clinicId, patientId: { in: ids } } }),
    prisma.escalation.count({ where: { clinicId, OR: [{ patientId: { in: ids } }, { patientPhone: { in: phones } }] } }),
    prisma.campaignLead.count({ where: { clinicId, patientPhone: { in: phones } } }),
  ]);
  return {
    clinicId,
    clinicName: clinic.name,
    patients: patients.length,
    sandboxPatients: patients.filter((p) => p.phone.startsWith("prueba:")).length,
    appointments,
    futureConfirmed,
    withCalendarEvent,
    conversationMessages,
    waitlistEntries,
    comments,
    packages,
    escalations,
    campaignLeads,
  };
}

export async function runClinicCleanup(
  params: { clinicId: string; confirmName: string; now?: Date },
  deps: CleanupDeps = defaultDeps
): Promise<CleanupResult> {
  const now = params.now ?? new Date();
  const clinic = await prisma.clinic.findUnique({ where: { id: params.clinicId }, include: CLINIC_CALENDAR_INCLUDE });
  if (!clinic) throw new Error("Esa clínica no existe.");
  if (clinic.name !== params.confirmName) {
    throw new Error(`El nombre de confirmación no coincide con el de la clínica («${clinic.name}»). No se borró nada.`);
  }

  const resumen = await previewClinicCleanup(clinic.id, now);
  const result: CleanupResult = { ...resumen, cancelled: 0, mirrorsRemoved: 0, calendarErrors: 0 };
  if (resumen.patients === 0) return result;

  const patients = await prisma.patient.findMany({ where: { clinicId: clinic.id }, select: { id: true, phone: true } });
  const ids = patients.map((p) => p.id);
  const phones = patients.map((p) => p.phone);

  // 1) La lista de espera primero: al cancelar sus citas no tiene que salir ningún aviso de «se liberó un lugar».
  await prisma.waitlistOffer.deleteMany({ where: { clinicId: clinic.id, patientId: { in: ids } } });
  await prisma.waitlistEntry.deleteMany({ where: { clinicId: clinic.id, patientId: { in: ids } } });

  // 2) Las citas confirmadas que no pasaron, por la vía normal.
  const futuras = await prisma.appointment.findMany({
    where: { clinicId: clinic.id, patientId: { in: ids }, status: "confirmado", startTime: { gt: now } },
    select: { id: true },
  });
  for (const cita of futuras) {
    try {
      const r = await deps.cancel({ clinic, userId: CLEANUP_ACTOR, appointmentId: cita.id, notifyPatient: false, reason: "Limpieza de datos de prueba" });
      if (r.ok) result.cancelled += 1;
    } catch (error) {
      result.calendarErrors += 1;
      console.error(`No se pudo cancelar la cita ${cita.id}:`, error);
    }
  }

  // 3) El evento espejo de las demás (las canceladas ya lo perdieron al cancelarse).
  const conEvento = await prisma.appointment.findMany({
    where: { clinicId: clinic.id, patientId: { in: ids }, googleEventId: { not: null }, status: { not: "cancelado" } },
    select: { id: true, professionalId: true, googleEventId: true },
  });
  for (const cita of conEvento) {
    try {
      await deps.removeMirror({ clinic, professionalId: cita.professionalId, googleEventId: cita.googleEventId });
      result.mirrorsRemoved += 1;
    } catch (error) {
      result.calendarErrors += 1;
      console.error(`No se pudo borrar el evento del calendario de la cita ${cita.id}:`, error);
    }
  }

  // 4) Los datos, en una sola transacción.
  await prisma.$transaction(async (tx) => {
    await tx.campaignLead.deleteMany({ where: { clinicId: clinic.id, patientPhone: { in: phones } } });
    await tx.conversationMessage.deleteMany({ where: { clinicId: clinic.id, patientPhone: { in: phones } } });
    await tx.pendingInboundMessage.deleteMany({ where: { clinicId: clinic.id, patientPhone: { in: phones } } });
    await tx.escalation.deleteMany({ where: { clinicId: clinic.id, OR: [{ patientId: { in: ids } }, { patientPhone: { in: phones } }] } });
    await tx.patientComment.deleteMany({ where: { clinicId: clinic.id, patientId: { in: ids } } });
    await tx.package.deleteMany({ where: { clinicId: clinic.id, patientId: { in: ids } } });
    await tx.appointment.deleteMany({ where: { clinicId: clinic.id, patientId: { in: ids } } });
    await tx.patient.deleteMany({ where: { clinicId: clinic.id, id: { in: ids } } });
  });

  // 5) Un solo registro, con cantidades: ni teléfonos, ni nombres.
  await recordSystemAudit({
    origin: "sistema",
    clinicId: clinic.id,
    action: "clinic.patients_cleanup",
    resourceType: "clinics",
    resourceId: clinic.id,
    details: {
      pacientes: resumen.patients,
      citas: resumen.appointments,
      canceladas: result.cancelled,
      eventosDeCalendarioBorrados: result.mirrorsRemoved,
      erroresDeCalendario: result.calendarErrors,
    },
  }).catch((error) => console.error("No se pudo registrar la limpieza en la auditoría:", error));

  return result;
}
