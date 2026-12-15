import type { Clinic, Patient } from "@prisma/client";
import { prisma } from "../db/client";
import { isNoWhatsAppPhone } from "./no-whatsapp";
import { isSandboxPhone } from "./sandbox-phone";
import { sanitizeTemplateParam } from "./next-visit";
import { patientNameParts } from "./patient-admin";
import { clinicWhatsAppCreds, sendTemplateMessage } from "./whatsapp";
import { clinicDateKey, formatWallTime } from "./time";
import { rememberTemplateSent } from "./template-history";
import { describeError, recordSystemEvent, SYSTEM_EVENT_KINDS } from "./system-events";

/**
 * Avisos al PACIENTE cuando una persona de la clínica cambia o cancela su cita
 * desde la Agenda.
 *
 * Es un mensaje iniciado por la clínica, así que va SIEMPRE por plantilla
 * aprobada por Meta (`cita_modificada`, `cita_cancelada`; se crean solas en el
 * WABA al dar de alta la clínica, pero hay que esperar la aprobación). Nunca por
 * `sendTextMessage`.
 *
 * **Es opcional en cada cambio** (decisión del 2026-11-07): la asistente elige
 * si avisar. Nunca puede tumbar el cambio: la cita ya se modificó en Postgres,
 * y que Meta rechace la plantilla o el número no sea válido se loguea y se
 * devuelve en el resultado para mostrarlo en pantalla.
 */

export type PatientNoticeResult = { enviado: true } | { enviado: false; motivo: string };

/** "18/09/2026": la forma en que la clínica escribe las fechas en los avisos. */
function fechaCorta(instant: Date, timezone: string): string {
  const [anio, mes, dia] = clinicDateKey(instant, timezone).split("-");
  return `${dia}/${mes}/${anio}`;
}

export async function notifyPatientOfChange(params: {
  clinic: Pick<Clinic, "id" | "name" | "country" | "timezone" | "whatsappTokenEncrypted" | "whatsappPhoneNumberId">;
  patient: Pick<Patient, "name" | "phone"> & Partial<Pick<Patient, "notificationsOff">>;
  kind: "modificada" | "cancelada";
  service: string;
  /** La hora VIGENTE: la nueva si se movió, la original si se canceló. */
  startTime: Date;
  professionalName: string;
}): Promise<PatientNoticeResult> {
  const { clinic, patient } = params;
  // Sin notificaciones: no sale nada. Se le dice a quien lo pidió desde la Agenda para que se lo comunique por otro medio.
  if (patient.notificationsOff) {
    return { enviado: false, motivo: "Este paciente tiene las notificaciones apagadas en su ficha: no se le mandó ningún aviso. Comuníqueselo por otro medio." };
  }
  const nombre = patient.name ?? "";
  const fecha = fechaCorta(params.startTime, clinic.timezone);
  const hora = formatWallTime(params.startTime, clinic.timezone);

  try {
    const plantilla = params.kind === "modificada" ? "cita_modificada" : "cita_cancelada";
    const parametros =
      params.kind === "modificada"
        ? [nombre, params.service, fecha, hora, params.professionalName]
        : [nombre, params.service, fecha, hora, clinic.name];
    await sendTemplateMessage(clinicWhatsAppCreds(clinic), patient.phone, plantilla, "es", parametros);
    await rememberTemplateSent({ clinicId: clinic.id, patientPhone: patient.phone, templateName: plantilla, parameters: parametros });
    return { enviado: true };
  } catch (error) {
    console.error(
      `No se pudo avisar al paciente del cambio de su cita (clínica ${clinic.id}):`,
      error
    );
    await recordSystemEvent({
      kind: SYSTEM_EVENT_KINDS.WHATSAPP_ENVIO,
      clinicId: clinic.id,
      message: `Aviso al paciente (${params.kind}): ${describeError(error)}`,
    });
    return {
      enviado: false,
      motivo: error instanceof Error ? error.message : "No se pudo enviar el WhatsApp",
    };
  }
}

/**
 * Le avisa al paciente que **no asistió** a su cita y le ofrece reagendar (plantilla `cita_no_asistida`; 2026-12-14). Se llama al marcar «No asistió»
 * (si la clínica lo tiene automático, `Clinic.noShowAutoContact`) o con el botón «Avisar al paciente» de la cita.
 *
 * - **Un solo aviso por cita**: se RECLAMA `Appointment.noShowNoticeSentAt` antes de mandar (UPDATE condicionado) y se libera si el envío falla.
 * - Respeta **«Sin notificaciones»** y **«No contactar»** de la ficha, y no le escribe a un paciente sin WhatsApp ni de pruebas.
 * - Lo mandado queda en el historial de la conversación: si responde, el asistente sabe a qué contesta y le ofrece horarios.
 * - Nunca lanza: el resultado dice si salió y, si no, por qué (para mostrarlo en pantalla).
 */
export async function notifyPatientOfNoShow(params: {
  clinic: Pick<Clinic, "id" | "name" | "country" | "timezone" | "whatsappTokenEncrypted" | "whatsappPhoneNumberId">;
  appointmentId: string;
  now?: Date;
}): Promise<PatientNoticeResult> {
  const { clinic } = params;
  const cita = await prisma.appointment.findFirst({
    where: { id: params.appointmentId, clinicId: clinic.id },
    include: { patient: true },
  });
  if (!cita) return { enviado: false, motivo: "No se encontró la cita." };
  if (cita.status !== "no_asistio") return { enviado: false, motivo: "La cita no está marcada como «no asistió»." };
  const p = cita.patient;
  if (p.notificationsOff) return { enviado: false, motivo: "Este paciente tiene las notificaciones apagadas en su ficha: no se le mandó ningún aviso." };
  if (p.outreachOptOut) return { enviado: false, motivo: "Este paciente pidió que no lo contactemos: no se le mandó el aviso." };
  if (isNoWhatsAppPhone(p.phone) || isSandboxPhone(p.phone)) return { enviado: false, motivo: "Este paciente no tiene un WhatsApp al que avisarle." };

  // Si ya volvió a agendar (por ejemplo la asistente le dio otra cita directo en la Agenda), no se le ofrece reagendar: ya tiene una cita por venir.
  const ahora = params.now ?? new Date();
  const yaTieneOtra = await prisma.appointment.count({
    where: { clinicId: clinic.id, patientId: p.id, status: "confirmado", startTime: { gte: ahora }, id: { not: cita.id } },
  });
  if (yaTieneOtra > 0) return { enviado: false, motivo: "Este paciente ya tiene otra cita agendada: no hace falta ofrecerle reagendar." };

  // Reclamo: dos clics (o el automático y el botón) no le escriben dos veces.
  const { count } = await prisma.appointment.updateMany({
    where: { id: cita.id, noShowNoticeSentAt: null },
    data: { noShowNoticeSentAt: params.now ?? new Date() },
  });
  if (count === 0) return { enviado: false, motivo: "Ya se le avisó a este paciente por esta cita." };

  const parametros = [
    sanitizeTemplateParam(p.firstName ?? patientNameParts({ name: p.name, firstName: null, lastName: null }).firstName, "paciente"),
    sanitizeTemplateParam(cita.service, "su cita", 60),
    fechaCorta(cita.startTime, clinic.timezone),
    sanitizeTemplateParam(clinic.name, "la clínica", 80),
  ];
  try {
    await sendTemplateMessage(clinicWhatsAppCreds(clinic), p.phone, "cita_no_asistida", "es", parametros);
    await rememberTemplateSent({ clinicId: clinic.id, patientPhone: p.phone, templateName: "cita_no_asistida", parameters: parametros });
    return { enviado: true };
  } catch (error) {
    // Se libera para poder reintentar con el botón.
    await prisma.appointment.updateMany({ where: { id: cita.id }, data: { noShowNoticeSentAt: null } }).catch(() => undefined);
    console.error(`No se pudo avisar al paciente que no asistió (clínica ${clinic.id}):`, error);
    await recordSystemEvent({
      kind: SYSTEM_EVENT_KINDS.WHATSAPP_ENVIO,
      clinicId: clinic.id,
      message: `Aviso de «no asistió» (plantilla cita_no_asistida): ${describeError(error).replace(/\d{8,}/g, "[teléfono]")}`,
    });
    return { enviado: false, motivo: error instanceof Error ? error.message : "No se pudo enviar el WhatsApp" };
  }
}
