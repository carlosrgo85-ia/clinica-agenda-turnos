import { reportJobError, trackedCron } from "./tracked-cron";
import { prisma } from "../db/client";
import {
  clinicWhatsAppCreds,
  sendTemplateMessage,
  type ClinicWhatsAppCreds,
} from "../services/whatsapp";
import { excludeOutreachSuspended, listActiveClinics } from "../repositories/clinics.repository";
import { SANDBOX_PATIENT_FILTER } from "../services/sandbox-phone";
import { rememberTemplateSent } from "../services/template-history";
import { sendPatientReminderEmail } from "../services/email";
import { clinicDateKey, formatWallTime } from "../services/time";
import { describeError, recordSystemEvent, SYSTEM_EVENT_KINDS } from "../services/system-events";
import { describeProfessionalLabel } from "../prompts/professional-label";
import { isStageDue, type ConfirmationStage } from "../services/confirmation-cadence";
import { clinicWeekday } from "../services/time";

const HORA_MS = 3_600_000;

/**
 * Recordatorio de 24hs antes. Incluido para todas las clínicas activas.
 *
 * **Corre cada hora**, igual que el de 2hs: cada pasada avisa a quienes tienen su cita entre 23 y
 * 24 horas más adelante. Antes corría una sola vez por día (a las 18:00 del servidor) con esa misma
 * ventana de una hora, así que solo recordaba las citas de las 17:00 a las 18:00 del día siguiente
 * y el resto de los pacientes no recibía nada. Cada hora, cada cita cae en exactamente una pasada,
 * sin importar la zona horaria de la clínica.
 *
 * Cada clínica va en su propio try/catch: si una falla (una query, un
 * token vencido, lo que sea), no puede tirar abajo el resto del cron ni,
 * si la excepción escapa del callback async de node-cron, matar el
 * proceso entero (Node >=15 aborta en una promesa rechazada sin manejar).
 */
export function scheduleDailyReminders(): void {
  trackedCron("daily-reminders", "0 * * * *", async () => {
    await runReminderRound({ job: "daily-reminders", hoursAhead: 24 });
  });
}

/**
 * Una pasada de recordatorios sobre las clínicas activas (las que cumplan `appliesTo`, si se
 * pasa). Es la misma para el de 24hs y el de 2hs: solo cambia la anticipación y a quién aplica.
 * Exportada y con la hora inyectable para poder probarla sin cron.
 */
export async function runReminderRound(params: {
  /** Nombre del cron, para el latido y los errores de Monitoreo. */
  job: string;
  hoursAhead: number;
  /** Filtro por clínica (el plan, por ejemplo). Por defecto, todas. */
  appliesTo?: (clinic: Awaited<ReturnType<typeof listActiveClinics>>[number]) => boolean;
  now?: Date;
}): Promise<void> {
  try {
    const clinics = (await excludeOutreachSuspended(await listActiveClinics())).filter((c) => params.appliesTo?.(c) ?? true);
    for (const clinic of clinics) {
      try {
        await sendRemindersForWindow(
          clinic.id,
          clinicWhatsAppCreds(clinic),
          clinic.reminderTemplateName,
          params.hoursAhead,
          clinic.timezone,
          params.now,
          { clinicName: clinic.name, clinicEmail: clinic.email, clinicAddress: clinic.address }
        );
        // El recordatorio «de 24 h» y sus seguimientos de confirmación van en la misma pasada.
        if (params.hoursAhead === 24) {
          await sendConfirmationFollowUps(clinic, clinicWhatsAppCreds(clinic), params.now);
        }
      } catch (error) {
        await reportJobError(
          params.job,
          `Error mandando recordatorios de ${params.hoursAhead}hs de la clínica ${clinic.id}`,
          error,
          clinic.id
        );
      }
    }
  } catch (error) {
    await reportJobError(params.job, `Error en el cron de recordatorios de ${params.hoursAhead}hs`, error);
  }
}

/** "18/09/2026": el formato que usan las plantillas, en la fecha local de la clínica. */
export function reminderDate(instant: Date, timezone: string): string {
  const [y, m, d] = clinicDateKey(instant, timezone).split("-");
  return `${d}/${m}/${y}`;
}

/**
 * Manda el recordatorio a quienes tienen una cita confirmada que empieza después de `hoursAhead - 1` y hasta
 * `hoursAhead` horas después del comienzo de la hora en curso (una cita en punto lo recibe a exactamente `hoursAhead` horas).
 *
 * **La ventana parte de la hora en punto, no del instante exacto**: con `new Date()` cada pasada
 * calculaba su ventana desde unos milisegundos distintos, y entre una pasada y la siguiente podía
 * quedar un hueco (o un solape) justo donde cae una cita que empieza en punto. Desde la hora en
 * punto, las ventanas de dos pasadas seguidas empalman exacto: cada cita cae en una sola.
 *
 * **La fecha y la hora que ve el paciente son las de la clínica** (`timezone`), no las del
 * servidor: con `toLocaleTimeString()` a secas, un servidor en UTC le decía a un paciente de México
 * una hora corrida 6 horas. Devuelve cuántos mandó y cuántos fallaron.
 */
/** Anticipación del recordatorio → columna de `Appointment` donde queda anotado que ya se mandó. */
const REMINDER_MARK: Record<number, "reminder24SentAt" | "reminder2hSentAt"> = {
  24: "reminder24SentAt",
  2: "reminder2hSentAt",
};

export async function sendRemindersForWindow(
  clinicId: string,
  creds: ClinicWhatsAppCreds,
  templateName: string,
  hoursAhead: number,
  timezone: string,
  now: Date = new Date(),
  /** Datos de la clínica para el recordatorio por correo. Sin esto no se manda ninguno (los tests y quien llame sin clínica). */
  clinicInfo?: { clinicName: string; clinicEmail: string | null; clinicAddress: string | null }
): Promise<{ sent: number; failed: number }> {
  const horaEnPunto = Math.floor(now.getTime() / HORA_MS) * HORA_MS;
  const from = new Date(horaEnPunto + (hoursAhead - 1) * HORA_MS);
  const to = new Date(horaEnPunto + hoursAhead * HORA_MS);
  const include = { patient: true, professional: { include: { title: true } } } as const;

  // El recordatorio «de 24 h» ya NO sale «exactamente 24 h antes» sino a una hora fija de la clínica (9:00 del día anterior; ver
  // `services/confirmation-cadence.ts`): con el cálculo exacto una cita a las 8:00 o a las 20:00 lo recibía de madrugada o de noche. El de
  // 2 h sigue siendo exacto.
  const appointments =
    hoursAhead === 24
      ? (
          await prisma.appointment.findMany({
            where: {
              clinicId,
              status: "confirmado",
              reminder24SentAt: null,
              // La cota de arriba solo acota la consulta: el momento exacto lo decide `isStageDue`.
              startTime: { gt: now, lte: new Date(now.getTime() + 48 * HORA_MS) },
              NOT: { patient: SANDBOX_PATIENT_FILTER },
            },
            include,
          })
        ).filter((a) => isStageDue({ stage: 1, now, startTime: a.startTime, createdAt: a.createdAt, timezone, openingMinute: null, previousSentAt: null }))
      : await prisma.appointment.findMany({
          where: {
            clinicId,
            status: "confirmado",
            // (from, to]: abierto al principio y CERRADO al final, para que una cita en punto reciba el aviso a EXACTAMENTE `hoursAhead` horas
            // (con [from, to) una cita de las 10:00 recibía el de «2 h» a las 09:00, o sea una hora antes: 2026-12-11). Las dos pasadas
            // seguidas siguen empalmando sin hueco ni repetición.
            startTime: { gt: from, lte: to },
            // Chat de pruebas: a un paciente de prueba no se le escribe.
            NOT: { patient: SANDBOX_PATIENT_FILTER },
          },
          include,
        });

  // Qué marca guarda que este recordatorio ya salió (el de 24 h y el de 2 h son independientes).
  const marca = REMINDER_MARK[hoursAhead];
  if (!marca) throw new Error(`No hay marca de "ya enviado" para un recordatorio de ${hoursAhead} h.`);

  let sent = 0;
  let failed = 0;
  for (const appt of appointments) {
    if (!appt.patient.phone) continue;
    // Sin notificaciones (ficha del paciente): no se le manda nada, ni por WhatsApp ni por correo.
    if (appt.patient.notificationsOff) continue;
    // Ya salió (una pasada anterior, o la otra instancia): no se repite.
    if (appt[marca] !== null) continue;

    // Se RECLAMA antes de mandar, con un UPDATE condicionado a que siga sin marca: si dos pasadas
    // (un reinicio justo en la hora, o dos instancias del worker) llegan a la vez, solo una gana y
    // la otra recibe 0. Mismo patrón que el contacto por próxima cita y el seguimiento de campañas.
    const reclamo = await prisma.appointment.updateMany({
      where: { id: appt.id, [marca]: null },
      data: { [marca]: new Date() },
    });
    if (reclamo.count === 0) continue;

    // ¿Salió por algún canal? Solo si ninguno salió se libera la marca para reintentar.
    let salioPorAlgunCanal = false;
    const parametros = [
      appt.patient.name ?? "paciente",
      reminderDate(appt.startTime, timezone),
      formatWallTime(appt.startTime, timezone),
      appt.service,
      // Quién lo atiende, con su título («Dr. Rodrigo López»), como lo ve el paciente en todo lo demás.
      describeProfessionalLabel(appt.professional.name, appt.professional.title?.name ?? null),
    ];
    try {
      await sendTemplateMessage(creds, appt.patient.phone, templateName, "es", parametros);
      await rememberTemplateSent({ clinicId: clinicId, patientPhone: appt.patient.phone, templateName, parameters: parametros });
      sent += 1;
      salioPorAlgunCanal = true;
    } catch (error) {
      failed += 1;
      console.error(`Error enviando recordatorio de ${appt.id}:`, error);
      // Antes solo quedaba en el log: con la plantilla sin crear o rechazada en el WABA de la clínica, ningún recordatorio salía y
      // en Monitoreo no se veía nada (2026-12-09). El mensaje de Meta trae el teléfono del paciente: se tapa, porque un evento
      // de monitoreo no lleva datos del paciente.
      await recordSystemEvent({
        kind: SYSTEM_EVENT_KINDS.WHATSAPP_ENVIO,
        clinicId,
        message: `Recordatorio de ${hoursAhead} h (plantilla ${templateName}): ${describeError(error).replace(/\d{8,}/g, "[teléfono]")}`,
      });
    }

    // Por correo, además, a quien dio el suyo. Es un canal aparte: que uno falle no impide el otro.
    if (clinicInfo) {
      try {
        const destino = await emailForReminder(clinicId, appt.patient);
        if (destino) {
          await sendPatientReminderEmail({
            ...clinicInfo,
            to: destino,
            patientName: appt.patient.name ?? "paciente",
            fecha: parametros[1],
            hora: parametros[2],
            service: appt.service,
            hoursAhead,
          });
          salioPorAlgunCanal = true;
        }
      } catch (error) {
        console.error(`Error enviando el recordatorio por correo de ${appt.id}:`, error);
        // El mensaje del servidor de correo puede traer la dirección del paciente: se tapa.
        await recordSystemEvent({
          kind: SYSTEM_EVENT_KINDS.CORREO_ENVIO,
          clinicId,
          message: `Recordatorio de ${hoursAhead} h por correo: ${describeError(error).replace(/[^\s<>"']+@[^\s<>"']+/g, "[correo]")}`,
        });
      }
    }

    // El aviso no salió por ningún canal: se libera la marca para que un reintento (o la próxima corrida de esa misma ventana)
    // pueda mandarlo. Solo si falló todo: lo que ya salió no se repite.
    if (!salioPorAlgunCanal) {
      await prisma.appointment.updateMany({ where: { id: appt.id }, data: { [marca]: null } }).catch(() => undefined);
    }
  }
  return { sent, failed };
}

/**
 * A qué correo va el recordatorio de una cita: el de la persona y, si no dio uno, el del titular de ese WhatsApp (la ficha más
 * vieja de ese número), igual que los avisos de toda la familia salen al mismo teléfono. null si ninguno dio un correo.
 */
export async function emailForReminder(clinicId: string, patient: { phone: string; email: string | null }): Promise<string | null> {
  if (patient.email) return patient.email;
  const titular = await prisma.patient.findFirst({
    where: { clinicId, phone: patient.phone },
    orderBy: { createdAt: "asc" },
    select: { email: true },
  });
  return titular?.email ?? null;
}

/** Las plantillas de los mensajes 2 y 3 (`CLINIC_TEMPLATES`). Son fijas, no por clínica. */
export const CONFIRMATION_TEMPLATES = { 2: "confirmacion_pendiente", 3: "recordatorio_cita_hoy" } as const;
const CONFIRMATION_MARK = { 2: "confirmNotice2SentAt", 3: "confirmNotice3SentAt" } as const;
const PREVIOUS_MARK = { 2: "reminder24SentAt", 3: "confirmNotice2SentAt" } as const;

/**
 * Los mensajes 2 y 3 de confirmación, a quien todavía no confirmó (`Clinic.confirmationFollowUps` los habilita: 0 = ninguno, 1 = solo el 2,
 * 2 = los dos). **Solo WhatsApp por plantilla** (no correo). Cada uno se RECLAMA antes de mandar y se libera si falla; si falla, se corta la
 * tanda de la clínica con UN solo evento en Monitoreo (con la plantilla sin aprobar fallaría para todos). Nunca cancela nada.
 *
 * No se le escribe a quien ya confirmó, ni con «Sin notificaciones» ni «No contactar» (es insistir, no un aviso de lo ya agendado), ni a un
 * paciente de pruebas. Devuelve cuántos mandó.
 */
export async function sendConfirmationFollowUps(
  clinic: { id: string; timezone: string; confirmationFollowUps: number },
  creds: ClinicWhatsAppCreds,
  now: Date = new Date()
): Promise<{ sent: number; failed: number }> {
  if (clinic.confirmationFollowUps <= 0) return { sent: 0, failed: 0 };
  const etapas = ([2, 3] as ConfirmationStage[]).filter((e) => e <= clinic.confirmationFollowUps + 1) as (2 | 3)[];
  const citas = await prisma.appointment.findMany({
    where: {
      clinicId: clinic.id,
      status: "confirmado",
      confirmedByPatientAt: null,
      reminder24SentAt: { not: null },
      startTime: { gt: now, lte: new Date(now.getTime() + 48 * HORA_MS) },
      NOT: { patient: SANDBOX_PATIENT_FILTER },
    },
    include: { patient: true, professional: { include: { title: true } } },
    orderBy: { startTime: "asc" },
  });
  // Cuándo abre la clínica cada día de la semana (el horario de la clínica, no el de cada profesional).
  const horarios = await prisma.workingHours.findMany({ where: { clinicId: clinic.id, professionalId: null } });
  const aperturaDe = (inicio: Date): number | null => {
    const dia = clinicWeekday(inicio, clinic.timezone);
    const minutos = horarios.filter((h) => h.weekday === dia).map((h) => h.startMinute);
    return minutos.length ? Math.min(...minutos) : null;
  };

  let sent = 0;
  let failed = 0;
  for (const cita of citas) {
    if (!cita.patient.phone || cita.patient.notificationsOff || cita.patient.outreachOptOut) continue;
    // El mensaje que le toca es el primero de los habilitados que todavía no salió (nunca dos en la misma pasada).
    const etapa = etapas.find((e) => cita[CONFIRMATION_MARK[e]] === null);
    if (!etapa) continue;
    const previa = cita[PREVIOUS_MARK[etapa]];
    if (!isStageDue({ stage: etapa, now, startTime: cita.startTime, createdAt: cita.createdAt, timezone: clinic.timezone, openingMinute: aperturaDe(cita.startTime), previousSentAt: previa })) continue;

    const marca = CONFIRMATION_MARK[etapa];
    const reclamo = await prisma.appointment.updateMany({ where: { id: cita.id, [marca]: null, confirmedByPatientAt: null }, data: { [marca]: new Date() } });
    if (reclamo.count === 0) continue;

    const profesional = describeProfessionalLabel(cita.professional.name, cita.professional.title?.name ?? null);
    const nombre = cita.patient.name ?? "paciente";
    const fecha = reminderDate(cita.startTime, clinic.timezone);
    const hora = formatWallTime(cita.startTime, clinic.timezone);
    // [nombre, fecha, hora, profesional] el 2; [nombre, hora, profesional] el 3.
    const parametros = etapa === 2 ? [nombre, fecha, hora, profesional] : [nombre, hora, profesional];
    const plantilla = CONFIRMATION_TEMPLATES[etapa];
    try {
      await sendTemplateMessage(creds, cita.patient.phone, plantilla, "es", parametros);
      await rememberTemplateSent({ clinicId: clinic.id, patientPhone: cita.patient.phone, templateName: plantilla, parameters: parametros });
      sent += 1;
    } catch (error) {
      failed += 1;
      await prisma.appointment.updateMany({ where: { id: cita.id }, data: { [marca]: null } }).catch(() => undefined);
      await recordSystemEvent({
        kind: SYSTEM_EVENT_KINDS.WHATSAPP_ENVIO,
        clinicId: clinic.id,
        message: `Seguimiento de confirmación (plantilla ${plantilla}): ${describeError(error).replace(/\d{8,}/g, "[teléfono]")}`,
      });
      break; // con la plantilla sin aprobar fallaría para todos: un solo evento
    }
  }
  return { sent, failed };
}
