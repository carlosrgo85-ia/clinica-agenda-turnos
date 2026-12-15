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

export interface PhoneNumberStatus {
  /** El número, como lo muestra Meta. */
  numero: string | null;
  /** El nombre visible APROBADO y aplicado hoy (`verified_name`): es el que ven los pacientes. */
  nombreVerificado: string | null;
  /** Estado de la revisión del nombre actual (`APPROVED`, `AVAILABLE_WITHOUT_REVIEW`, `DECLINED`, `EXPIRED`, `PENDING_REVIEW`, `NONE`). */
  estadoDelNombre: string | null;
  /** Si hay un cambio de nombre en trámite: el nombre nuevo (`new_display_name`) y en qué estado está (`new_name_status`). */
  nombreNuevo: string | null;
  estadoDelNombreNuevo: string | null;
  /** Calidad del número (`GREEN`, `YELLOW`, `RED`, `UNKNOWN`). */
  calidad: string | null;
  /** Estado del número en Meta (`CONNECTED`, `PENDING`, `FLAGGED`, `RESTRICTED`…). */
  estado: string | null;
  /** Nivel de mensajes (cuántas conversaciones nuevas por día puede iniciar). */
  nivelDeMensajes: string | null;
  plataforma: string | null;
}

/**
 * Lee de Meta (SOLO LECTURA) cómo está el número de WhatsApp de la clínica: el nombre visible que ya se aplicó, el estado de la revisión del nombre y la
 * calidad. Sirve para saber si «RL Orthodontics» ya está aplicado o sigue en revisión sin entrar al Explorador de la API Graph. **No devuelve el token**
 * y redacta cualquier token en los errores. Si Meta no reconoce algún campo, se reintenta con los básicos (el error #100 de campo inexistente no
 * tiene que dejar la pantalla sin nada).
 */
export async function fetchPhoneNumberStatus(creds: { token: string; phoneNumberId: string }): Promise<PhoneNumberStatus> {
  const COMPLETOS = "verified_name,display_phone_number,quality_rating,name_status,new_display_name,new_name_status,status,messaging_limit_tier,platform_type";
  const BASICOS = "verified_name,display_phone_number,quality_rating,name_status,status";
  const pedir = (campos: string) =>
    fetch(`${GRAPH_API_BASE}/${encodeURIComponent(creds.phoneNumberId)}?fields=${campos}`, { headers: { Authorization: `Bearer ${creds.token}` } });

  let respuesta = await pedir(COMPLETOS);
  if (respuesta.status === 400) respuesta = await pedir(BASICOS);
  if (!respuesta.ok) {
    throw new Error(`Meta devolvió ${respuesta.status} al consultar el número: ${redactTokens((await respuesta.text()).slice(0, 400))}`);
  }
  const d = (await respuesta.json()) as Record<string, unknown>;
  const texto = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    numero: texto(d.display_phone_number),
    nombreVerificado: texto(d.verified_name),
    estadoDelNombre: texto(d.name_status),
    nombreNuevo: texto(d.new_display_name),
    estadoDelNombreNuevo: texto(d.new_name_status),
    calidad: texto(d.quality_rating),
    estado: texto(d.status),
    nivelDeMensajes: texto(d.messaging_limit_tier),
    plataforma: texto(d.platform_type),
  };
}

/** Lo que Meta contesta al registrar, traducido: los códigos de la API de registro más comunes. */
const REGISTER_ERRORS: Record<number, string> = {
  133005: "El PIN no coincide con el de verificación en dos pasos que ya tiene este número. Si no lo recuerdas, hay que restablecerlo desde el administrador de WhatsApp.",
  133006: "Meta pide verificar primero el número de teléfono.",
  133008: "Se probaron demasiados PIN: Meta bloqueó los intentos por un rato. Espera e inténtalo más tarde.",
  133009: "El PIN se probó demasiado rápido: espera unos minutos antes de volver a intentar.",
  133010: "Meta dice que este número no está registrado todavía.",
};

/**
 * Registra el número en la API de la Nube (`POST /<phone-number-id>/register` con el PIN de verificación en dos pasos). Es el paso que Meta exige DESPUÉS de
 * aprobar un cambio de nombre visible: sin él el nombre nuevo no se aplica (hay 14 días desde la aprobación). **El PIN no se guarda ni se loguea**; los
 * tokens se tapan en los errores. Lanza con un mensaje en español si Meta rechaza.
 */
export async function registerPhoneNumber(creds: { token: string; phoneNumberId: string }, pin: string): Promise<void> {
  if (!/^\d{6}$/.test(pin)) throw new Error("El PIN tiene que ser de 6 dígitos.");
  const response = await fetch(`${GRAPH_API_BASE}/${encodeURIComponent(creds.phoneNumberId)}/register`, {
    method: "POST",
    headers: { Authorization: `Bearer ${creds.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", pin }),
  });
  if (response.ok) return;

  const crudo = await response.text();
  let codigo: number | null = null;
  try {
    codigo = (JSON.parse(crudo) as { error?: { code?: number } }).error?.code ?? null;
  } catch {
    // No era JSON: se informa el texto (tapado).
  }
  const explicacion = codigo !== null ? REGISTER_ERRORS[codigo] : undefined;
  // El PIN nunca viaja en el mensaje: aunque Meta lo repitiera, se tapa.
  const seguro = redactTokens(crudo.replaceAll(pin, "••••••")).slice(0, 300);
  throw new Error(explicacion ?? `Meta devolvió ${response.status} al registrar el número: ${seguro}`);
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
