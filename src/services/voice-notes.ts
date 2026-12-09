import { prisma } from "../db/client";
import { PLAN_FEATURES, planIncludes } from "../config/plan-features";
import { VOICE_TRANSCRIPT_MARKER } from "../prompts/voice-transcript";
import { recordUsageEvent } from "./costs";
import { describeError, recordSystemEvent, SYSTEM_EVENT_KINDS } from "./system-events";
import { isSpeechConfigured, SpeechError, transcribeAudio, type Transcription } from "./speech";
import { clinicWhatsAppCreds, downloadMedia, MediaTooLargeError } from "./whatsapp";

/**
 * Las notas de voz de WhatsApp: se descargan, se transcriben y el texto entra a la MISMA cola que un mensaje escrito
 * (el asistente lo trata como texto, con una marca que avisa que lo transcribió una máquina).
 *
 * Lo que garantiza este módulo:
 * - **Solo con la función en el plan** (`transcripcion_voz`) y con Google configurado; si no, el paciente recibe el aviso
 *   fijo de siempre (`RESPUESTA_A_AUDIO`) y el audio **no se descarga ni se envía a nadie**.
 * - **El audio no se guarda**: vive en memoria lo que dura la transcripción. Se conserva el texto (como cualquier mensaje).
 * - **Nada se registra con contenido**: ni el audio ni el texto van a Monitoreo; solo clínica, tipo de falla y segundos.
 * - **Nunca lanza**: cualquier falla termina en una respuesta fija al paciente pidiéndole que escriba.
 */

/** Tope de tamaño de la nota (~60 s de Opus pesan 400 KB; esto deja margen). Más grande ni se descarga. */
export const MAX_VOICE_BYTES = 1_500_000;

export const RESPUESTA_AUDIO_LARGA =
  "La nota de voz es demasiado larga para que pueda escucharla. ¿Me lo podría escribir o enviar una más corta, por favor?";
export const RESPUESTA_AUDIO_NO_ENTENDIDA = "No logré entender su nota de voz. ¿Me lo podría escribir, por favor?";
export const RESPUESTA_AUDIO_FALLA = "No pude escuchar su nota de voz en este momento. ¿Me lo podría escribir, por favor?";

export type VoiceNoteResult =
  /** Texto listo para encolar, y el texto limpio (sin la marca) para detectar campañas. */
  | { ok: true; text: string; transcript: string }
  /** Qué contestarle al paciente. `null` = usar el aviso fijo de siempre. */
  | { ok: false; reply: string | null };

export interface VoiceNoteDeps {
  /** ¿La clínica tiene la función y Google está configurado? */
  enabled: () => Promise<boolean>;
  download: (mediaId: string) => Promise<{ bytes: Buffer }>;
  transcribe: (audio: Buffer) => Promise<Transcription>;
  recordUsage: (seconds: number) => Promise<void>;
  recordFailure: (message: string) => Promise<void>;
}

export async function transcribeVoiceNote(params: { mediaId: string | undefined }, deps: VoiceNoteDeps): Promise<VoiceNoteResult> {
  try {
    if (!params.mediaId || !(await deps.enabled())) return { ok: false, reply: null };

    let audio: Buffer;
    try {
      audio = (await deps.download(params.mediaId)).bytes;
    } catch (error) {
      if (error instanceof MediaTooLargeError) return { ok: false, reply: RESPUESTA_AUDIO_LARGA };
      await deps.recordFailure(`No se pudo descargar la nota de voz: ${describeError(error)}`);
      return { ok: false, reply: RESPUESTA_AUDIO_FALLA };
    }

    let resultado: Transcription;
    try {
      resultado = await deps.transcribe(audio);
    } catch (error) {
      if (error instanceof SpeechError && error.code === "demasiado_larga") return { ok: false, reply: RESPUESTA_AUDIO_LARGA };
      await deps.recordFailure(`No se pudo transcribir la nota de voz: ${describeError(error)}`);
      return { ok: false, reply: RESPUESTA_AUDIO_FALLA };
    }

    // Google la facturó aunque no se haya entendido nada: se registra el uso en los dos casos.
    await deps.recordUsage(resultado.seconds);
    if (!resultado.text) return { ok: false, reply: RESPUESTA_AUDIO_NO_ENTENDIDA };
    return { ok: true, text: `${VOICE_TRANSCRIPT_MARKER} ${resultado.text}`, transcript: resultado.text };
  } catch (error) {
    console.error("Error inesperado con una nota de voz:", error);
    return { ok: false, reply: RESPUESTA_AUDIO_FALLA };
  }
}

/** Las dependencias reales, atadas a una clínica. */
export function voiceNoteDepsFor(clinic: Parameters<typeof clinicWhatsAppCreds>[0]): VoiceNoteDeps {
  return {
    enabled: async () => {
      if (!isSpeechConfigured()) return false;
      const plan = await prisma.clinic.findUnique({ where: { id: clinic.id }, select: { plan: { select: { features: true } } } });
      return planIncludes(plan ?? {}, PLAN_FEATURES.VOICE_TRANSCRIPTION);
    },
    download: (mediaId) => downloadMedia(clinicWhatsAppCreds(clinic), mediaId, MAX_VOICE_BYTES),
    transcribe: (audio) => transcribeAudio(audio),
    recordUsage: (seconds) => recordUsageEvent({ clinicId: clinic.id, provider: "google_speech", kind: "transcripcion", quantity: seconds }),
    recordFailure: (message) => recordSystemEvent({ kind: SYSTEM_EVENT_KINDS.TRANSCRIPCION_FALLO, clinicId: clinic.id, message }),
  };
}

/**
 * El aviso para la cola cuando una nota de voz NO se pudo transcribir (ver `markerForNonText`): dice por qué, para que el asistente le pida lo correcto
 * (que la escriba, o que mande una más corta). `reply` es la respuesta fija que ya existía para cada caso (`null` = la función no está activa).
 */
export function markerForVoiceFailure(reply: string | null): string {
  if (reply === RESPUESTA_AUDIO_LARGA) return "[La persona envió una nota de voz demasiado larga para escucharla]";
  if (reply === RESPUESTA_AUDIO_NO_ENTENDIDA) return "[La persona envió una nota de voz que no se entendió]";
  if (reply === RESPUESTA_AUDIO_FALLA) return "[La persona envió una nota de voz que no se pudo escuchar por un problema técnico]";
  return "[La persona envió una nota de voz que no se puede escuchar]";
}
