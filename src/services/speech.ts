import { google } from "googleapis";
import { env } from "../config/env";

/**
 * Voz a texto con Google Cloud Speech-to-Text v2, para las notas de voz de WhatsApp.
 *
 * Es una API de Google Cloud con credenciales propias del servidor (una cuenta de servicio): **no usa OAuth ni los permisos de
 * Calendar**, así que no pasa por la verificación de la app de Google. Vive en el mismo proyecto de Google Cloud que el resto
 * de las APIs de la plataforma.
 *
 * Se usa `Recognize` (síncrono): sirve para audio de hasta ~60 s, que es lo que dura una nota de voz normal. Una más larga la
 * rechaza Google y se le pide al paciente que la escriba. **No se activa el registro de datos** (no hay ningún campo de
 * "data logging" en la solicitud): según la documentación pública de Google Cloud, sin eso no se guardan ni el audio ni la
 * transcripción. El audio solo viaja en el cuerpo de la llamada y no se guarda en ningún lado de la plataforma.
 */

/** Por qué falló, para decidir qué se le contesta al paciente. */
export type SpeechErrorCode = "no_configurado" | "demasiado_larga" | "error";

export class SpeechError extends Error {
  constructor(
    public readonly code: SpeechErrorCode,
    message: string
  ) {
    super(message);
    this.name = "SpeechError";
  }
}

export interface SpeechConfig {
  clientEmail: string;
  privateKey: string;
  projectId: string;
  location: string;
  model: string;
  languageCode: string;
}

interface RawCredentials {
  client_email?: string;
  private_key?: string;
  project_id?: string;
}

/** El JSON de la cuenta de servicio, en crudo o en base64. null si no se puede leer. */
export function parseServiceAccountJson(raw: string | undefined): RawCredentials | null {
  if (!raw) return null;
  const candidatos = [raw.trim()];
  try {
    candidatos.push(Buffer.from(raw.trim(), "base64").toString("utf8"));
  } catch {
    /* no era base64 */
  }
  for (const c of candidatos) {
    if (!c.startsWith("{")) continue;
    try {
      const json = JSON.parse(c) as RawCredentials;
      if (json.client_email && json.private_key) return json;
    } catch {
      /* siguiente candidato */
    }
  }
  return null;
}

/**
 * La configuración de voz a texto, o null si no está lista (sin credenciales o sin proyecto). Acepta la cuenta de servicio
 * propia de voz o, si no está, la de Calendar (`GOOGLE_CLIENT_EMAIL` / `GOOGLE_PRIVATE_KEY`) con `GOOGLE_CLOUD_PROJECT`:
 * un solo proyecto y, si se quiere, una sola cuenta de servicio.
 */
export function resolveSpeechConfig(source: typeof env.googleSpeech = env.googleSpeech, legacy = env.google): SpeechConfig | null {
  const dedicada = parseServiceAccountJson(source.credentials);
  const clientEmail = dedicada?.client_email ?? legacy.clientEmail;
  const privateKey = (dedicada?.private_key ?? legacy.privateKey)?.replace(/\\n/g, "\n");
  const projectId = dedicada?.project_id ?? source.projectId;
  if (!clientEmail || !privateKey || !projectId) return null;
  return { clientEmail, privateKey, projectId, location: source.location, model: source.model, languageCode: source.languageCode };
}

export function isSpeechConfigured(): boolean {
  return resolveSpeechConfig() !== null;
}

/**
 * Por qué la voz a texto NO está lista, en palabras de quien administra la plataforma (o null si lo está). `isSpeechConfigured()` solo decía «no»,
 * y una variable mal pegada en Render dejaba la función apagada sin que nadie se enterara (2026-12-09). Nunca incluye el valor de la credencial.
 */
export function describeSpeechSetup(source: typeof env.googleSpeech = env.googleSpeech, legacy: typeof env.google = env.google): { configured: boolean; problem: string | null } {
  if (resolveSpeechConfig(source, legacy)) return { configured: true, problem: null };
  if (source.credentials) {
    return {
      configured: false,
      problem:
        "La variable GOOGLE_SPEECH_CREDENTIALS existe pero no se puede leer como la clave JSON de una cuenta de servicio (tiene que traer client_email y private_key). " +
        "Tiene que ser el archivo de clave completo, en base64 y sin saltos de línea: base64 -w0 clave.json. Si es el JSON de un cliente OAuth u otro archivo, no sirve.",
    };
  }
  if (!legacy.clientEmail || !legacy.privateKey) {
    return { configured: false, problem: "Falta la variable GOOGLE_SPEECH_CREDENTIALS en el servicio web de Render (o no se reinició después de crearla)." };
  }
  return { configured: false, problem: "Falta el proyecto de Google Cloud: la cuenta de Calendar sirve, pero hace falta GOOGLE_CLOUD_PROJECT." };
}

/** "6s" o "6.500s" → 7 (se factura por segundo, redondeando hacia arriba). null si no se puede leer. */
export function parseBilledSeconds(duration: unknown): number | null {
  if (typeof duration !== "string") return null;
  const m = /^(\d+(?:\.\d+)?)s$/.exec(duration.trim());
  return m ? Math.ceil(Number(m[1])) : null;
}

export interface Transcription {
  text: string;
  /** Segundos de audio facturados por Google (o una estimación si no los informó). */
  seconds: number;
}

export interface SpeechDeps {
  config?: SpeechConfig | null;
  getAccessToken?: (config: SpeechConfig) => Promise<string>;
  fetchImpl?: typeof fetch;
}

async function defaultAccessToken(config: SpeechConfig): Promise<string> {
  const auth = new google.auth.GoogleAuth({
    credentials: { client_email: config.clientEmail, private_key: config.privateKey },
    projectId: config.projectId,
    scopes: ["https://www.googleapis.com/auth/cloud-platform"],
  });
  const token = await auth.getAccessToken();
  if (!token) throw new Error("Google no entregó un token de acceso para Speech-to-Text");
  return token;
}

/** Los audios de más de ~60 s los rechaza `Recognize`: se reconoce por el mensaje (400) y se trata aparte. */
const AUDIO_LARGO = /(60 seconds|too long|maximum.*(duration|length)|duration.*(exceed|limit)|exceeds.*(duration|limit))/i;

/** Transcribe una nota de voz. El audio no se guarda en ningún lado. Lanza `SpeechError`. */
export async function transcribeAudio(audio: Buffer, deps: SpeechDeps = {}): Promise<Transcription> {
  const config = deps.config === undefined ? resolveSpeechConfig() : deps.config;
  if (!config) throw new SpeechError("no_configurado", "Falta configurar Google Speech-to-Text");

  let token: string;
  try {
    token = await (deps.getAccessToken ?? defaultAccessToken)(config);
  } catch (error) {
    throw new SpeechError("error", `No se pudo autenticar con Google Speech-to-Text: ${error instanceof Error ? error.message : String(error)}`);
  }

  const host = config.location === "global" ? "speech.googleapis.com" : `${config.location}-speech.googleapis.com`;
  const url = `https://${host}/v2/projects/${encodeURIComponent(config.projectId)}/locations/${encodeURIComponent(config.location)}/recognizers/_:recognize`;

  let response: Response;
  try {
    response = await (deps.fetchImpl ?? fetch)(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        // El formato (Opus en un contenedor Ogg, el de las notas de voz de WhatsApp) se detecta solo.
        config: { autoDecodingConfig: {}, languageCodes: [config.languageCode], model: config.model },
        content: audio.toString("base64"),
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new SpeechError("error", `No se pudo llamar a Google Speech-to-Text: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!response.ok) {
    const cuerpo = (await response.text()).slice(0, 400);
    if (response.status === 400 && AUDIO_LARGO.test(cuerpo)) {
      throw new SpeechError("demasiado_larga", "La nota de voz es más larga de lo que acepta Google Speech-to-Text");
    }
    throw new SpeechError("error", `Google Speech-to-Text devolvió ${response.status}: ${cuerpo}`);
  }

  const json = (await response.json()) as {
    results?: Array<{ alternatives?: Array<{ transcript?: string }> }>;
    metadata?: { totalBilledDuration?: string };
  };
  const text = (json.results ?? [])
    .map((r) => r.alternatives?.[0]?.transcript?.trim() ?? "")
    .filter(Boolean)
    .join(" ")
    .trim();
  // Si Google no informa la duración, se estima por el tamaño (Opus de voz: ~4 KB por segundo).
  const seconds = parseBilledSeconds(json.metadata?.totalBilledDuration) ?? Math.max(1, Math.ceil(audio.length / 4000));
  return { text, seconds };
}
