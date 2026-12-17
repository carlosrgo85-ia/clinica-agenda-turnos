import { PLAN_FEATURES, planIncludes } from "../config/plan-features";
import { prisma } from "../db/client";
import { appendConversationMessage, excludeOutreachSuspended, listActiveClinics } from "../repositories/clinics.repository";
import { recordSystemAudit } from "../services/audit";
import {
  buildLeadFollowUpText,
  effectiveAttempts,
  nextLeadFollowUpAt,
  WHATSAPP_WINDOW_MS,
  WINDOW_MARGIN_MS,
} from "../services/lead-follow-up";
import { patientNameParts } from "../services/patient-admin";
import { SANDBOX_PHONE_PREFIX } from "../services/sandbox-phone";
import { describeError, recordSystemEvent, SYSTEM_EVENT_KINDS } from "../services/system-events";
import { clinicMinutesFromMidnight } from "../services/time";
import { clinicWhatsAppCreds, sendTextMessage } from "../services/whatsapp";
import { reportJobError, trackedCron } from "./tracked-cron";

/**
 * Seguimiento a quien escribió por su cuenta, se interesó y dejó de contestar: un texto libre dentro de la ventana de 24 h de
 * WhatsApp (sin plantilla) para ayudarle a cerrar la cita antes de que la ventana se cierre.
 *
 * - **Configurable por clínica** (`Clinic.leadFollowUp*`): cuántos intentos (0 = apagado), cuánto después de su último mensaje el
 *   primero y cuánto entre uno y otro. Un CHECK de la base impone los límites.
 * - **Solo mientras la ventana siga abierta** (con margen): pasado ese tiempo ya no se puede escribir sin plantilla y no se intenta.
 * - Desde el segundo intento el texto pregunta si prefiere que dejemos de escribirle; si dice que sí, el asistente marca
 *   `Patient.outreachOptOut` y no se le vuelve a escribir (ni esto, ni el contacto por próxima cita, ni los avisos de lista de espera).
 * - **No se le escribe** a quien tiene una cita futura, ya fue atendido o canceló (solo `nuevo_contacto` / `interesado`), pidió que no lo
 *   contacten, tiene una derivación pendiente, llegó por una campaña con seguimiento propio abierto, está en el chat de pruebas o
 *   tiene un mensaje sin contestar en la cola.
 * - **Cada envío se reclama antes de mandarlo** (UPDATE condicionado al contador): dos corridas no le escriben dos veces; si falla
 *   se libera y se corta la tanda de esa clínica con UN solo evento. Solo en el horario de la clínica, máx. 20 por corrida.
 * - Queda en el historial de la conversación y en la auditoría (origen `sistema`, sin teléfono ni nombre).
 */

export const LEAD_FOLLOWUP_FROM_HOUR = 9;
export const LEAD_FOLLOWUP_TO_HOUR = 18;
export const MAX_LEAD_FOLLOWUPS_PER_RUN = 20;

export function scheduleLeadFollowUp(): void {
  trackedCron("lead-followup", "*/15 * * * *", async () => {
    await runLeadFollowUp();
  });
}

export interface LeadFollowUpDeps {
  send: typeof sendTextMessage;
}
const defaultDeps: LeadFollowUpDeps = { send: sendTextMessage };

/** Devuelve cuántos seguimientos se mandaron. */
export async function runLeadFollowUp(
  now = new Date(),
  deps: LeadFollowUpDeps = defaultDeps,
  options?: { clinicIds?: string[] }
): Promise<number> {
  const clinics = await excludeOutreachSuspended(await listActiveClinics());
  let enviados = 0;
  for (const clinic of clinics) {
    if (options?.clinicIds && !options.clinicIds.includes(clinic.id)) continue;
    if (clinic.leadFollowUpMaxAttempts <= 0 || !planIncludes(clinic, PLAN_FEATURES.LEAD_FOLLOWUP)) continue;
    // Un problema de una clínica no puede dejar sin seguimiento a las que faltan.
    try {
      const hora = Math.floor(clinicMinutesFromMidnight(now, clinic.timezone) / 60);
      if (hora < LEAD_FOLLOWUP_FROM_HOUR || hora > LEAD_FOLLOWUP_TO_HOUR) continue;
      enviados += await sendForClinic(clinic, now, deps);
    } catch (error) {
      await reportJobError("lead-followup", `Error en el seguimiento de interesados de la clínica ${clinic.id}`, error, clinic.id);
    }
  }
  return enviados;
}

async function sendForClinic(
  clinic: Awaited<ReturnType<typeof listActiveClinics>>[number],
  now: Date,
  deps: LeadFollowUpDeps
): Promise<number> {
  const config = {
    maxAttempts: clinic.leadFollowUpMaxAttempts,
    afterMinutes: clinic.leadFollowUpAfterMinutes,
    intervalMinutes: clinic.leadFollowUpIntervalMinutes,
  };
  // Mensajes de las últimas 24 h de esta clínica: de ahí sale quién escribió, quién quedó sin respuesta nuestra y cuándo.
  const desde = new Date(now.getTime() - WHATSAPP_WINDOW_MS + WINDOW_MARGIN_MS);
  const mensajes = await prisma.conversationMessage.findMany({
    where: { clinicId: clinic.id, createdAt: { gte: desde }, NOT: { patientPhone: { startsWith: SANDBOX_PHONE_PREFIX } } },
    orderBy: { createdAt: "desc" },
    select: { patientPhone: true, role: true, createdAt: true },
    take: 5000,
  });
  const ultimoDeCada = new Map<string, { lastRole: string; lastInboundAt: Date | null }>();
  for (const m of mensajes) {
    const e = ultimoDeCada.get(m.patientPhone);
    if (!e) {
      ultimoDeCada.set(m.patientPhone, { lastRole: m.role, lastInboundAt: m.role === "patient" ? m.createdAt : null });
    } else if (!e.lastInboundAt && m.role === "patient") {
      e.lastInboundAt = m.createdAt;
    }
  }

  let enviados = 0;
  for (const [phone, info] of ultimoDeCada) {
    if (enviados >= MAX_LEAD_FOLLOWUPS_PER_RUN) break;
    // Si lo último de la conversación es de la persona, el turno está en curso o falló: no es "dejó de contestar".
    if (info.lastRole !== "assistant" || !info.lastInboundAt) continue;

    const personas = await prisma.patient.findMany({ where: { clinicId: clinic.id, phone }, orderBy: { createdAt: "asc" } });
    const titular = personas[0];
    if (!titular || personas.some((p) => p.outreachOptOut || p.notificationsOff)) continue;
    if (titular.stage !== "nuevo_contacto" && titular.stage !== "interesado") continue;

    const state = { lastInboundAt: info.lastInboundAt, count: titular.leadFollowUpCount, lastFollowUpAt: titular.leadFollowUpAt };
    const cuando = nextLeadFollowUpAt(state, config);
    if (!cuando || cuando.getTime() > now.getTime()) continue;
    // El último mensaje del asistente tiene que ser posterior al de la persona, y el seguimiento anterior (si hubo) cuenta como tal.
    const hechos = effectiveAttempts(state);

    const [citas, derivaciones, campana, enCola] = await Promise.all([
      prisma.appointment.count({
        where: { clinicId: clinic.id, patientId: { in: personas.map((p) => p.id) }, status: { not: "cancelado" }, startTime: { gte: now } },
      }),
      prisma.escalation.count({ where: { clinicId: clinic.id, patientPhone: phone, resolvedAt: null } }),
      prisma.campaignLead.count({ where: { clinicId: clinic.id, patientPhone: phone, status: "abierto" } }),
      prisma.pendingInboundMessage.count({ where: { clinicId: clinic.id, patientPhone: phone } }),
    ]);
    if (citas > 0 || derivaciones > 0 || campana > 0 || enCola > 0) continue;

    // Se reclama antes de enviar: sin esto, dos corridas superpuestas le escribirían dos veces.
    const { count } = await prisma.patient.updateMany({
      where: { id: titular.id, leadFollowUpCount: titular.leadFollowUpCount, leadFollowUpAt: titular.leadFollowUpAt },
      data: { leadFollowUpCount: hechos + 1, leadFollowUpAt: now },
    });
    if (count === 0) continue;

    const firstName = titular.firstName ?? patientNameParts({ name: titular.name, firstName: null, lastName: null }).firstName ?? null;
    const texto = buildLeadFollowUpText({ firstName, clinicName: clinic.name, attempt: hechos + 1 });
    try {
      await deps.send(clinicWhatsAppCreds(clinic), phone, texto);
    } catch (error) {
      // Se libera para reintentar, y se corta la tanda: si Meta rechaza el envío, fallaría para todos.
      await prisma.patient.update({
        where: { id: titular.id },
        data: { leadFollowUpCount: titular.leadFollowUpCount, leadFollowUpAt: titular.leadFollowUpAt },
      });
      await recordSystemEvent({
        kind: SYSTEM_EVENT_KINDS.WHATSAPP_ENVIO,
        clinicId: clinic.id,
        message: `Seguimiento de interesado (texto libre): ${describeError(error)}`,
      });
      break;
    }

    enviados += 1;
    await recordSystemAudit({
      origin: "sistema",
      clinicId: clinic.id,
      action: "patient.lead_followup_sent",
      resourceType: "patients",
      resourceId: titular.id,
      // Sin teléfono ni nombre: solo qué intento.
      details: { intento: hechos + 1, maximo: config.maxAttempts },
    });
    await appendConversationMessage({ clinicId: clinic.id, patientPhone: phone, role: "assistant", content: texto }).catch((error) =>
      console.error("No se pudo guardar el seguimiento en el historial:", error)
    );
  }
  return enviados;
}
