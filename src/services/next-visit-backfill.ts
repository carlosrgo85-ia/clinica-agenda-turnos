import { prisma } from "../db/client";
import { recordSystemAudit } from "./audit";
import { clinicDateKey } from "./time";
import { DORMANT_OVERDUE_DAYS } from "./next-visit";

/**
 * Carga la «próxima cita sugerida» (`Patient.suggestedNextVisitDate`) de los pacientes MIGRADOS a partir de la fecha de su última visita
 * (`priorLastVisitOn`, del Excel): última visita + N meses (por defecto 6, un control típico). Con eso el contacto por próxima cita
 * (`jobs/next-visit-outreach.ts`) les escribe cuando les toca, sin construir un proceso aparte. Ver «Contactar a quien se le acerca la próxima cita».
 *
 * - **Solo a quien no tiene ninguna sugerencia** (no pisa lo que el personal cargó) y **no tiene ninguna cita** en el sistema
 *   (quien ya se atendió o agendó acá se maneja por su historial real, no por la fecha del Excel).
 * - **No manda nada**: solo carga la fecha. Quién recibe el mensaje y cuándo lo decide el contacto por próxima cita, que sigue apagado
 *   hasta que el super-admin lo prenda y que respeta «No contactar», «Sin notificaciones» y los topes (los muy vencidos, de a poco).
 * - Deja una fila de auditoría por clínica (solo cantidades).
 */

/** Suma meses a una fecha YYYY-MM-DD (UTC), dejando el día en el último del mes si no existe (31 de agosto + 6 = 28 de febrero). */
export function addMonthsToDateKey(dateKey: string, months: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const total = m - 1 + months;
  const year = y + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const ultimoDia = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(d, ultimoDia))).toISOString().slice(0, 10);
}

export interface BackfillResult {
  /** A cuántos se les cargaría (o se les cargó) la fecha. */
  candidatos: number;
  /** De ellos, cuántos ya están muy vencidos (más de un año sin venir con el intervalo de 6 meses): se contactarán de a poco. */
  muyVencidos: number;
  /** A cuántos se les cargó de verdad (0 en una simulación). */
  aplicados: number;
}

export async function backfillNextVisits(params: {
  clinicId: string;
  timezone: string;
  months?: number;
  apply?: boolean;
  now?: Date;
}): Promise<BackfillResult> {
  const months = params.months ?? 6;
  if (!Number.isInteger(months) || months < 1 || months > 60) throw new Error("Los meses tienen que ser un entero entre 1 y 60.");
  const hoy = clinicDateKey(params.now ?? new Date(), params.timezone);

  const pacientes = await prisma.patient.findMany({
    where: {
      clinicId: params.clinicId,
      priorHistory: true,
      priorLastVisitOn: { not: null },
      suggestedNextVisitDate: null,
      appointments: { none: {} },
    },
    select: { id: true, priorLastVisitOn: true },
  });

  let muyVencidos = 0;
  let aplicados = 0;
  const corte = new Date(`${hoy}T00:00:00.000Z`).getTime() - DORMANT_OVERDUE_DAYS * 86_400_000;
  for (const p of pacientes) {
    const base = (p.priorLastVisitOn as Date).toISOString().slice(0, 10);
    const sugerida = addMonthsToDateKey(base, months);
    if (new Date(`${sugerida}T00:00:00.000Z`).getTime() < corte) muyVencidos += 1;
    if (params.apply) {
      // Condicionado a que siga sin sugerencia: si el personal cargó una mientras tanto, no se pisa.
      const { count } = await prisma.patient.updateMany({
        where: { id: p.id, suggestedNextVisitDate: null },
        data: { suggestedNextVisitDate: new Date(`${sugerida}T00:00:00.000Z`) },
      });
      aplicados += count;
    }
  }

  if (params.apply && aplicados > 0) {
    await recordSystemAudit({
      origin: "sistema",
      clinicId: params.clinicId,
      action: "patient.next_visit_backfill",
      resourceType: "clinic",
      resourceId: params.clinicId,
      details: { pacientes: aplicados, muyVencidos, meses: months },
    });
  }
  return { candidatos: pacientes.length, muyVencidos, aplicados };
}
