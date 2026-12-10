import { Router } from "express";
import { env } from "../config/env";
import { runAgentTurn } from "../services/agent-turn";
import { extractAdSourceId, recordCampaignContact } from "../services/campaigns";
import { findClinicByPhoneNumberId } from "../repositories/clinics.repository";
import { getOrCreateConversationPatient } from "../repositories/patients.repository";
import {
  debounceMsFor,
  claimConversationBatch,
  enqueueInboundMessage,
  joinBatch,
  sleep,
} from "../services/inbound-queue";
import { markerForNonText, replyToNonTextMessage, sendFor } from "../services/non-text-reply";
import { markerForVoiceFailure, transcribeVoiceNote, voiceNoteDepsFor } from "../services/voice-notes";
import { recordDeliveryStatuses } from "../services/delivery-status";
import { describeError, recordSystemEvent, SYSTEM_EVENT_KINDS } from "../services/system-events";

export const webhookRouter = Router();

webhookRouter.get("/", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === env.whatsappVerifyToken) {
    res.status(200).send(challenge);
  } else {
    res.sendStatus(403);
  }
});

webhookRouter.post("/", async (req, res) => {
  res.sendStatus(200);

  const value = req.body?.entry?.[0]?.changes?.[0]?.value;
  const message = value?.messages?.[0];

  /**
   * Deja rastro de TODA entrega de Meta, antes de cualquier filtro.
   *
   * Va primero a propósito: si se loguea después de descartar lo que no es
   * texto, un acuse de recibo o un mensaje de audio no dejan rastro, y
   * entonces "Meta nunca nos llamó" y "nos llamó y lo descartamos" se ven
   * exactamente igual. Distinguir esas dos cosas es lo primero que hace
   * falta cuando el bot no contesta: la causa más común es de
   * configuración (callback URL mal cargada, WABA sin suscribir a la app) y
   * no deja ningún error en ningún lado.
   */
  console.log(
    JSON.stringify({
      evento: "webhook_recibido",
      phoneNumberId: value?.metadata?.phone_number_id ?? null,
      tipo: message?.type ?? (value?.statuses ? "status" : "sin_mensaje"),
    })
  );

  // Un aviso de estado (enviado, entregado, leído, FALLÓ): solo se registran los que fallaron. Ver `services/delivery-status.ts`.
  if (!message && value?.statuses) {
    await recordDeliveryStatuses(value);
    return;
  }

  if (!message) return;

  const phoneNumberId: string | undefined = value?.metadata?.phone_number_id;
  if (!phoneNumberId) return;

  const clinic = await findClinicByPhoneNumberId(phoneNumberId);

  const from: string = message.from;
  let text: string;
  /** El texto sin la marca de transcripción, para reconocer campañas por frase. */
  let textForCampaign: string;
  /** Si lo que llegó no se puede leer (audio sin transcribir, imagen, archivo), para contestar con la respuesta fija si no se puede encolar. */
  let avisoDelSistema: { type: string; texto?: string } | null = null;

  if (message.type === "text") {
    if (!clinic || !clinic.active) {
      console.warn(`Mensaje recibido de un número no registrado: ${phoneNumberId}`);
      return;
    }
    text = message.text.body;
    textForCampaign = text;
  } else {
    // Una imagen, un archivo o una nota de voz. Sin clínica activa no se hace nada.
    if (!clinic?.active) return;

    // Una nota de voz se transcribe si la clínica tiene la función (plan + Google configurado) y entra a la cola como si
    // fuera texto. Si no se puede (o la clínica no la tiene), o es una imagen o un archivo, entra a la cola un AVISO del sistema
    // (`markerForNonText`) y el asistente contesta todo junto en UN solo mensaje: antes salía una respuesta fija aparte y quien
    // escribía «Hola» y mandaba un audio recibía dos mensajes seguidos. Nunca se lo deja en visto.
    if (message.type === "audio") {
      const voz = await transcribeVoiceNote({ mediaId: message.audio?.id }, voiceNoteDepsFor(clinic));
      if (voz.ok) {
        text = voz.text;
        textForCampaign = voz.transcript;
      } else {
        text = markerForVoiceFailure(voz.reply);
        textForCampaign = "";
        avisoDelSistema = { type: "audio", texto: voz.reply ?? undefined };
      }
    } else {
      const aviso = markerForNonText(message.type);
      // Reacciones, stickers y cambios de sistema no piden nada.
      if (!aviso) return;
      text = aviso;
      textForCampaign = "";
      avisoDelSistema = { type: message.type };
    }
  }

  /**
   * ¿Llegó por una campaña o promoción? Se detecta ANTES de encolar, así el contacto ya existe cuando el
   * turno arranca y el asistente sabe por qué escribe. El origen sale de dos lados: el anuncio
   * "Click-to-WhatsApp" de Meta (`referral.source_id`, no depende de lo que escriba el paciente) o una frase
   * del texto prellenado de otro canal. **Nunca puede tumbar el mensaje**: si falla, se atiende igual.
   */
  try {
    await recordCampaignContact({
      clinicId: clinic.id,
      phone: from,
      text: textForCampaign,
      adSourceId: extractAdSourceId(message),
    });
  } catch (error) {
    console.error(`No se pudo registrar el origen de campaña del mensaje (clínica ${clinic.id}):`, error);
  }

  /**
   * El mensaje no se contesta acá mismo: se encola y se espera a ver si el
   * paciente sigue escribiendo, porque una sola idea suele venir partida en
   * varios mensajes. Ver `services/inbound-queue.ts`.
   *
   * La respuesta HTTP a Meta ya salió arriba, así que esta espera no retiene
   * a nadie — tampoco una conexión de Prisma ni una transacción.
   */
  let encolado;
  try {
    encolado = await enqueueInboundMessage({ clinicId: clinic.id, patientPhone: from, text });
  } catch (error) {
    console.error(`No se pudo encolar el mensaje de la clínica ${clinic.id}:`, error);
    // Un audio o un archivo no se deja en visto aunque no se pueda encolar: sale la respuesta fija de siempre (nunca lanza).
    if (avisoDelSistema) {
      await replyToNonTextMessage({ clinicId: clinic.id, from, type: avisoDelSistema.type, texto: avisoDelSistema.texto }, { send: sendFor(clinic, from) });
    }
    return;
  }

  // Más espera si es solo un saludo («Hola»): lo más probable es que la petición real venga en el mensaje que sigue.
  await sleep(debounceMsFor(text));

  try {
    const batch = await claimConversationBatch({
      clinicId: clinic.id,
      patientPhone: from,
      // El mensaje propio, no un corte contra el reloj: si llegó algo después
      // de éste, el lote lo junta el intento de ese otro.
      notNewerThan: encolado.receivedAt,
    });
    // Vacío = el paciente siguió escribiendo y el lote lo va a juntar el
    // intento de un mensaje posterior, o ya se lo llevó otra instancia.
    if (batch.length === 0) return;

    console.log(
      JSON.stringify({
        evento: "lote_de_mensajes",
        clinicId: clinic.id,
        mensajes: batch.length,
      })
    );

    const patient = await getOrCreateConversationPatient(clinic.id, from);
    await runAgentTurn({ clinic, patient, from, text: joinBatch(batch) });
  } catch (error) {
    console.error(`Error procesando mensaje de la clínica ${clinic.id}:`, error);
    // El lote ya salió de la cola, así que si el turno murió acá el paciente
    // se quedó sin respuesta y nada más lo va a rescatar: que al menos quede
    // a la vista en "Monitoreo". Sin texto ni teléfono, a propósito.
    await recordSystemEvent({
      kind: SYSTEM_EVENT_KINDS.MENSAJE_SIN_PROCESAR,
      clinicId: clinic.id,
      message: describeError(error),
    });
  }
});
