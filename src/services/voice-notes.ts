import { prisma } from "../db/client";
import { PLAN_FEATURES, planIncludes } from "../config/plan-features";
import { VOICE_TRANSCRIPT_MARKER } from "../prompts/voice-transcript";
import { recordUsageEvent } from "./costs";
import { describeError, recordSystemEvent, SYSTEM_EVENT_KINDS } from "./system-events";
import { describeSpeechSetup, isSpeechConfigured, SpeechError, transcribeAudio, type Transcription } from "./speech";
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
  /** Avisa que llegó una nota de voz con la función inactiva. Opcional: los tests que no lo prueban no lo pasan. */
  recordInactive?: () => Promise<void>;
}

export async function transcribeVoiceNote(params: { mediaId: string | undefined }, deps: VoiceNoteDeps): Promise<VoiceNoteResult> {
  try {
    if (!params.mediaId) return { ok: false, reply: null };
    if (!(await deps.enabled())) {
      // Función apagada: no es un error, pero llega un audio y nadie lo ve. Queda un aviso (con el motivo) para que se note.
      await deps.recordInactive?.().catch(() => undefined);
      return { ok: false, reply: null };
    }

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

/** Cada cuánto como máximo se avisa en Monitoreo que llegan audios con la transcripción inactiva (por clínica). */
export const INACTIVE_NOTICE_HOURS = 6;

export interface VoiceTranscriptionStatus {
  /** Las dos llaves: Google listo Y la función en el plan de la clínica. */
  enabled: boolean;
  speechConfigured: boolean;
  /** Por qué Google no está listo (sin valores secretos), o null. */
  speechProblem: string | null;
  planIncludes: boolean;
  planName: string | null;
  /** Qué falta, en palabras de quien administra. Vacío si está activa. */
  missing: string[];
}

/** Si la transcripción de notas de voz está activa para una clínica, y si no, qué falta. Es lo que decide `enabled()` y lo que muestra el panel. */
export async function voiceTranscriptionStatus(clinicId: string): Promise<VoiceTranscriptionStatus> {
  const setup = describeSpeechSetup();
  const clinic = await prisma.clinic.findUnique({ where: { id: clinicId }, select: { plan: { select: { name: true, features: true } } } });
  const planIncluye = planIncludes(clinic ?? {}, PLAN_FEATURES.VOICE_TRANSCRIPTION);
  const missing: string[] = [];
  if (!setup.configured) missing.push(setup.problem ?? "Google Speech-to-Text no está configurado.");
  if (!planIncluye) {
    missing.push(
      clinic?.plan
        ? `El plan «${clinic.plan.name}» de la clínica no incluye «Entender las notas de voz» (Catálogos → Planes), o la clínica no está en ese plan.`
        : "La clínica no tiene un plan asignado (membresía)."
    );
  }
  return {
    enabled: setup.configured && planIncluye,
    speechConfigured: setup.configured,
    speechProblem: setup.problem,
    planIncludes: planIncluye,
    planName: clinic?.plan?.name ?? null,
    missing,
  };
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
    recordInactive: async () => {
      // Un aviso, no un error, y sin repetirse: con muchos audios llenaría Monitoreo de lo mismo.
      const desde = new Date(Date.now() - INACTIVE_NOTICE_HOURS * 3_600_000);
      const reciente = await prisma.systemEvent.findFirst({
        where: { clinicId: clinic.id, kind: SYSTEM_EVENT_KINDS.TRANSCRIPCION_INACTIVA, createdAt: { gte: desde } },
        select: { id: true },
      });
      if (reciente) return;
      const estado = await voiceTranscriptionStatus(clinic.id);
      await recordSystemEvent({
        kind: SYSTEM_EVENT_KINDS.TRANSCRIPCION_INACTIVA,
        severity: "warning",
        clinicId: clinic.id,
        message: `Llegó una nota de voz y la transcripción no está activa. ${estado.missing.join(" ")}`.trim(),
      });
    },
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
