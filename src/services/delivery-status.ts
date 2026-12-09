import { findClinicByPhoneNumberId } from "../repositories/clinics.repository";
import { describeError, recordSystemEvent, SYSTEM_EVENT_KINDS } from "./system-events";

/**
 * Qué pasó DESPUÉS de que Meta aceptó un mensaje.
 *
 * Cuando mandamos un mensaje, la Graph API contesta 200 si lo **aceptó para entregarlo**, no si llegó. Que no llegue (el número no
 * tiene WhatsApp, la persona bloqueó a la clínica, un tope de marketing, la plantilla se pausó…) Meta lo avisa después, por el
 * mismo webhook, en un aviso de estado (`statuses`: `sent`, `delivered`, `read` o `failed`). Antes el webhook los ignoraba: un
 * recordatorio podía figurar como enviado y no llegar nunca sin que se viera en ningún lado (2026-12-09).
 *
 * Solo se registra lo que **falló** (`failed`): lo demás es ruido y llenaría Monitoreo. El evento lleva el código y el motivo de Meta,
 * **nunca el teléfono ni el texto** del mensaje.
 */

interface RawStatus {
  status?: unknown;
  errors?: Array<{ code?: unknown; title?: unknown; message?: unknown; error_data?: { details?: unknown } }>;
}

export interface DeliveryFailure {
  code: string;
  motivo: string;
}

/** De los avisos de estado de un webhook, los que dicen que el mensaje no se entregó, ya sin datos del destinatario. */
export function extractDeliveryFailures(statuses: unknown): DeliveryFailure[] {
  if (!Array.isArray(statuses)) return [];
  const fallas: DeliveryFailure[] = [];
  for (const s of statuses as RawStatus[]) {
    if (s?.status !== "failed") continue;
    const e = s.errors?.[0];
    const texto = [e?.title, e?.message, e?.error_data?.details].filter((x): x is string => typeof x === "string" && x.length > 0)[0];
    fallas.push({
      code: e?.code !== undefined ? String(e.code) : "desconocido",
      // Un teléfono dentro del texto de Meta se tapa: un evento de monitoreo no lleva datos del paciente.
      motivo: (texto ?? "sin detalle").replace(/\d{8,}/g, "[teléfono]"),
    });
  }
  return fallas;
}

/** Registra en Monitoreo cada mensaje que Meta dice que no se entregó. **Nunca lanza**: se llama desde el webhook. */
export async function recordDeliveryStatuses(value: { metadata?: { phone_number_id?: string }; statuses?: unknown }): Promise<number> {
  try {
    const fallas = extractDeliveryFailures(value.statuses);
    if (fallas.length === 0) return 0;
    const phoneNumberId = value.metadata?.phone_number_id;
    const clinic = phoneNumberId ? await findClinicByPhoneNumberId(phoneNumberId) : null;
    for (const f of fallas) {
      await recordSystemEvent({
        kind: SYSTEM_EVENT_KINDS.WHATSAPP_ENTREGA,
        clinicId: clinic?.id ?? null,
        message: `Meta no entregó un mensaje (código ${f.code}): ${f.motivo}`,
      });
    }
    return fallas.length;
  } catch (error) {
    console.error("No se pudo registrar el estado de entrega de un mensaje:", describeError(error));
    return 0;
  }
}
