import { describe, expect, it } from "vitest";
import {
  MAX_VOICE_BYTES,
  RESPUESTA_AUDIO_FALLA,
  RESPUESTA_AUDIO_LARGA,
  RESPUESTA_AUDIO_NO_ENTENDIDA,
  transcribeVoiceNote,
  type VoiceNoteDeps,
} from "../src/services/voice-notes";
import { VOICE_TRANSCRIPT_MARKER } from "../src/prompts/voice-transcript";
import { SpeechError } from "../src/services/speech";
import { MediaTooLargeError } from "../src/services/whatsapp";

function armar(over: Partial<VoiceNoteDeps> = {}) {
  const log = { descargas: 0, usos: [] as number[], fallas: [] as string[] };
  const deps: VoiceNoteDeps = {
    enabled: async () => true,
    download: async () => ((log.descargas += 1), { bytes: Buffer.from("audio") }),
    transcribe: async () => ({ text: "Quiero una cita el jueves", seconds: 7 }),
    recordUsage: async (s) => void log.usos.push(s),
    recordFailure: async (m) => void log.fallas.push(m),
    ...over,
  };
  return { deps, log };
}

describe("notas de voz: transcribir y entrar a la cola como texto", () => {
  it("transcribe, marca el texto como transcripción y registra los segundos para el costo", async () => {
    const { deps, log } = armar();
    const r = await transcribeVoiceNote({ mediaId: "m1" }, deps);
    expect(r).toEqual({ ok: true, text: `${VOICE_TRANSCRIPT_MARKER} Quiero una cita el jueves`, transcript: "Quiero una cita el jueves" });
    expect(log.usos).toEqual([7]);
    expect(log.fallas).toEqual([]);
  });

  it("sin la función en el plan (o sin Google) NO descarga el audio ni lo envía a nadie: queda el aviso fijo", async () => {
    const { deps, log } = armar({ enabled: async () => false });
    expect(await transcribeVoiceNote({ mediaId: "m1" }, deps)).toEqual({ ok: false, reply: null });
    expect(log.descargas).toBe(0);
    expect(log.usos).toEqual([]);
  });

  it("sin id de archivo no hace nada", async () => {
    const { deps, log } = armar();
    expect(await transcribeVoiceNote({ mediaId: undefined }, deps)).toEqual({ ok: false, reply: null });
    expect(log.descargas).toBe(0);
  });

  it("una nota demasiado grande o demasiado larga se contesta sin registrar una falla", async () => {
    const grande = armar({ download: async () => { throw new MediaTooLargeError(MAX_VOICE_BYTES + 1); } });
    expect(await transcribeVoiceNote({ mediaId: "m" }, grande.deps)).toEqual({ ok: false, reply: RESPUESTA_AUDIO_LARGA });
    expect(grande.log.fallas).toEqual([]);

    const larga = armar({ transcribe: async () => { throw new SpeechError("demasiado_larga", "x"); } });
    expect(await transcribeVoiceNote({ mediaId: "m" }, larga.deps)).toEqual({ ok: false, reply: RESPUESTA_AUDIO_LARGA });
    expect(larga.log.usos).toEqual([]);
  });

  it("si falla la descarga o Google: respuesta fija pidiendo que escriba y un evento en Monitoreo, sin cobrar", async () => {
    const descarga = armar({ download: async () => { throw new Error("Meta 500"); } });
    expect(await transcribeVoiceNote({ mediaId: "m" }, descarga.deps)).toEqual({ ok: false, reply: RESPUESTA_AUDIO_FALLA });
    expect(descarga.log.fallas[0]).toContain("descargar");

    const google = armar({ transcribe: async () => { throw new SpeechError("error", "Google 503"); } });
    expect(await transcribeVoiceNote({ mediaId: "m" }, google.deps)).toEqual({ ok: false, reply: RESPUESTA_AUDIO_FALLA });
    expect(google.log.fallas[0]).toContain("transcribir");
    expect(google.log.usos).toEqual([]);
  });

  it("si no se entendió nada se avisa, pero el uso se registra porque Google lo facturó", async () => {
    const { deps, log } = armar({ transcribe: async () => ({ text: "", seconds: 3 }) });
    expect(await transcribeVoiceNote({ mediaId: "m" }, deps)).toEqual({ ok: false, reply: RESPUESTA_AUDIO_NO_ENTENDIDA });
    expect(log.usos).toEqual([3]);
  });

  it("nunca lanza, ni siquiera si lo que falla es el propio registro", async () => {
    const { deps } = armar({ recordUsage: async () => { throw new Error("base caída"); } });
    expect(await transcribeVoiceNote({ mediaId: "m" }, deps)).toEqual({ ok: false, reply: RESPUESTA_AUDIO_FALLA });
  });

  it("los textos fijos van de usted", () => {
    for (const t of [RESPUESTA_AUDIO_LARGA, RESPUESTA_AUDIO_NO_ENTENDIDA, RESPUESTA_AUDIO_FALLA]) {
      expect(t).toMatch(/podría|por favor/);
      expect(t).not.toMatch(/puedes|podés|escríbeme|escribime/i);
    }
  });

  it("lo que se registra de una falla no lleva el texto ni el audio", async () => {
    const { deps, log } = armar({ transcribe: async () => { throw new SpeechError("error", "Google 503: caído"); } });
    await transcribeVoiceNote({ mediaId: "m" }, deps);
    expect(log.fallas.join(" ")).not.toContain("Quiero una cita");
  });
});
