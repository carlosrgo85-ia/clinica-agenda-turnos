import { isNoWhatsAppPhone } from "./no-whatsapp";
import { decryptToken } from "./crypto";
import { recordWhatsAppSend } from "./costs";
import { redactTokens } from "./whatsapp-token";

/**
 * Todas las funciones reciben el token y el phoneNumberId de la clínica
 * puntual que está enviando el mensaje — nunca se leen de env global,
 * porque cada clínica tiene su propio número de WhatsApp.
 */

export const GRAPH_API_BASE = "https://graph.facebook.com/v20.0";

export interface ClinicWhatsAppCreds {
  token: string;
  phoneNumberId: string;
  /**
   * De qué clínica es el envío, para medir su consumo (`UsageEvent`). Va en las credenciales a propósito: toda
   * función de envío las recibe, así que ningún mensaje sale sin dejar su rastro de costo y no hay que tocar
   * a cada llamador.
   */
  clinicId: string;
  /** El país de la clínica (ISO alpha-2): Meta cobra distinto por país. */
  country: string | null;
}

/**
 * Credenciales de envío de una clínica, con el token ya descifrado.
 *
 * Es el ÚNICO lugar donde se descifra `Clinic.whatsappTokenEncrypted`: si
 * cada llamador lo hiciera por su cuenta, tarde o temprano alguno loguea el
 * token o lo mete en una respuesta de la API.
 */
export function clinicWhatsAppCreds(clinic: {
  id: string;
  country: string | null;
  whatsappTokenEncrypted: string;
  whatsappPhoneNumberId: string;
}): ClinicWhatsAppCreds {
  return {
    token: decryptToken(clinic.whatsappTokenEncrypted),
    phoneNumberId: clinic.whatsappPhoneNumberId,
    clinicId: clinic.id,
    country: clinic.country,
  };
}

/**
 * WhatsApp identifica a los móviles mexicanos como "521" + 10 dígitos (el 1
 * es un resabio histórico), y ese es el `wa_id` que llega en el webhook y el
 * que queda guardado en `Patient.phone`. Pero la Graph API **rechaza** ese
 * mismo string como destinatario con el error 131030; hay que mandarle el
 * número sin el 1, y ella lo resuelve al `wa_id` con 1.
 *
 * Ojo: el 9 de los móviles argentinos (`549`) NO es lo mismo — ese sí hace
 * falta al enviar, así que no se toca.
 */
function normalizeRecipient(to: string): string {
  return /^521\d{10}$/.test(to) ? `52${to.slice(3)}` : to;
}

async function postMessage(
  creds: ClinicWhatsAppCreds,
  payload: Record<string, unknown>
): Promise<void> {
  const response = await fetch(`${GRAPH_API_BASE}/${creds.phoneNumberId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${creds.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  // La Graph API contesta 200 con un error adentro muy pocas veces, pero un
  // token vencido, un destinatario no autorizado o la ventana de 24hs cerrada
  // vienen como 4xx. Sin esto el envío falla en silencio y la clínica cree
  // que el mensaje salió.
  if (!response.ok) {
    throw new Error(
      `WhatsApp devolvió ${response.status} al enviar a ${payload.to}: ${redactTokens(await response.text())}`
    );
  }
}

/** El archivo que mandó el paciente pesa más de lo que se acepta: no se descarga. */
export class MediaTooLargeError extends Error {
  constructor(public readonly bytes: number) {
    super(`El archivo pesa ${bytes} bytes y supera el máximo permitido`);
    this.name = "MediaTooLargeError";
  }
}

/**
 * Descarga un archivo que mandó el paciente (hoy, una nota de voz). Son dos pasos de Meta: se pide la URL del archivo con
 * su id, y esa URL (que caduca en minutos) se baja con el mismo token. Si Meta informa que pesa más de `maxBytes` no se descarga.
 * El archivo queda solo en memoria: quien lo llama lo descarta al terminar.
 */
export async function downloadMedia(
  creds: ClinicWhatsAppCreds,
  mediaId: string,
  maxBytes: number
): Promise<{ bytes: Buffer; mimeType: string | null }> {
  const headers = { Authorization: `Bearer ${creds.token}` };
  const meta = await fetch(`${GRAPH_API_BASE}/${encodeURIComponent(mediaId)}?phone_number_id=${encodeURIComponent(creds.phoneNumberId)}`, { headers });
  if (!meta.ok) throw new Error(`Meta devolvió ${meta.status} al pedir el archivo: ${redactTokens((await meta.text()).slice(0, 300))}`);
  const info = (await meta.json()) as { url?: string; mime_type?: string; file_size?: number };
  if (!info.url) throw new Error("Meta no devolvió la URL del archivo");
  if (typeof info.file_size === "number" && info.file_size > maxBytes) throw new MediaTooLargeError(info.file_size);

  const file = await fetch(info.url, { headers });
  if (!file.ok) throw new Error(`Meta devolvió ${file.status} al descargar el archivo`);
  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.length > maxBytes) throw new MediaTooLargeError(bytes.length);
  return { bytes, mimeType: info.mime_type ?? null };
}

/** Envía un mensaje de texto libre (solo válido dentro de la ventana de 24hs). */
/** Un paciente «sin WhatsApp» no tiene número: no se le puede mandar nada (red de seguridad; los jobs ya lo respetan por `notificationsOff`). */
function assertHasWhatsApp(to: string): void {
  if (isNoWhatsAppPhone(to)) throw new Error("Este paciente no tiene WhatsApp cargado: no se le puede enviar ningún mensaje.");
}

export async function sendTextMessage(
  creds: ClinicWhatsAppCreds,
  to: string,
  body: string
): Promise<void> {
  assertHasWhatsApp(to);
  await postMessage(creds, {
    messaging_product: "whatsapp",
    to: normalizeRecipient(to),
    type: "text",
    text: { body },
  });
  // Solo si salió: un envío que Meta rechazó no se cobra. Nunca lanza.
  await recordWhatsAppSend({ clinicId: creds.clinicId, country: creds.country, to, kind: "texto" });
}

/**
 * Envía un mensaje de plantilla aprobada por Meta (necesario para mensajes
 * iniciados por la clínica, como el recordatorio de turno). El nombre de la
 * plantilla puede variar por clínica (Clinic.reminderTemplateName).
 */
export async function sendTemplateMessage(
  creds: ClinicWhatsAppCreds,
  to: string,
  templateName: string,
  languageCode: string,
  parameters: string[]
): Promise<void> {
  assertHasWhatsApp(to);
  await postMessage(creds, {
    messaging_product: "whatsapp",
    to: normalizeRecipient(to),
    type: "template",
    template: {
      name: templateName,
      language: { code: languageCode },
      components: [
        {
          type: "body",
          parameters: parameters.map((text) => ({ type: "text", text })),
        },
      ],
    },
  });
  await recordWhatsAppSend({ clinicId: creds.clinicId, country: creds.country, to, kind: "plantilla", templateName });
}
