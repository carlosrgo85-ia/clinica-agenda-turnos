import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { PLAN_FEATURES } from "../src/config/plan-features";
import { encryptToken } from "../src/services/crypto";
import { describeSpeechSetup } from "../src/services/speech";
import { transcribeVoiceNote, voiceNoteDepsFor, voiceTranscriptionStatus, INACTIVE_NOTICE_HOURS, type VoiceNoteDeps } from "../src/services/voice-notes";
import { SYSTEM_EVENT_KINDS } from "../src/services/system-events";

/**
 * Por qué la transcripción de notas de voz puede estar apagada, dicho en claro (2026-12-09: la variable estaba creada en Render y la función seguía
 * apagada sin ningún mensaje) y un aviso en Monitoreo cuando llega un audio con la función inactiva.
 */

const clinicIds: string[] = [];
const planIds: string[] = [];
afterAll(async () => {
  for (const id of clinicIds) {
    await prisma.systemEvent.deleteMany({ where: { clinicId: id } });
    await prisma.clinic.delete({ where: { id } }).catch(() => undefined);
  }
  for (const id of planIds) await prisma.plan.delete({ where: { id } }).catch(() => undefined);
});

const sinLegacy = { clientEmail: undefined, privateKey: undefined } as never;
const fuente = (o: Record<string, unknown> = {}) => ({ credentials: undefined, projectId: undefined, location: "global", model: "long", languageCode: "es-MX", ...o }) as never;
const clave = (o: Record<string, unknown> = {}) => ({ client_email: "voz@proyecto.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n", project_id: "mi-proyecto", ...o });
const base64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");

describe("describeSpeechSetup: por qué Google no está listo", () => {
  it("lista con la clave de la cuenta de servicio en base64 o en crudo", () => {
    expect(describeSpeechSetup(fuente({ credentials: base64(clave()) }), sinLegacy)).toEqual({ configured: true, problem: null });
    expect(describeSpeechSetup(fuente({ credentials: JSON.stringify(clave()) }), sinLegacy)).toEqual({ configured: true, problem: null });
  });

  it("sin la variable dice que falta (o que el servicio no se reinició)", () => {
    const r = describeSpeechSetup(fuente(), sinLegacy);
    expect(r.configured).toBe(false);
    expect(r.problem).toContain("Falta la variable GOOGLE_SPEECH_CREDENTIALS");
    expect(r.problem).toContain("se reinició");
  });

  it("con la variable creada pero que no es la clave de una cuenta de servicio, lo dice (el caso que se queda en silencio)", () => {
    for (const credentials of ["no-es-un-json", base64({ web: { client_id: "x", client_secret: "y" } }), base64(clave({ private_key: undefined })), "{ roto"]) {
      const r = describeSpeechSetup(fuente({ credentials }), sinLegacy);
      expect(r.configured).toBe(false);
      expect(r.problem).toContain("no se puede leer como la clave JSON de una cuenta de servicio");
      expect(r.problem).toContain("base64 -w0");
    }
  });

  it("NUNCA incluye el valor de la credencial en el mensaje", () => {
    const secreto = "SUPER-SECRETO-1234";
    const r = describeSpeechSetup(fuente({ credentials: secreto }), sinLegacy);
    expect(JSON.stringify(r)).not.toContain(secreto);
  });

  it("con la cuenta de Calendar pero sin proyecto, pide GOOGLE_CLOUD_PROJECT", () => {
    const legacy = { clientEmail: "cal@x.iam.gserviceaccount.com", privateKey: "k" } as never;
    expect(describeSpeechSetup(fuente(), legacy).problem).toContain("GOOGLE_CLOUD_PROJECT");
    expect(describeSpeechSetup(fuente({ projectId: "p" }), legacy)).toEqual({ configured: true, problem: null });
  });
});

describe("una nota de voz con la función inactiva deja un aviso", () => {
  const deps = (over: Partial<VoiceNoteDeps> = {}): { d: VoiceNoteDeps; avisos: number } & Record<string, unknown> => {
    const estado = { avisos: 0 };
    const d: VoiceNoteDeps = {
      enabled: async () => false,
      download: async () => { throw new Error("no debe descargar"); },
      transcribe: async () => { throw new Error("no debe transcribir"); },
      recordUsage: async () => undefined,
      recordFailure: async () => undefined,
      recordInactive: async () => { estado.avisos += 1; },
      ...over,
    } as VoiceNoteDeps;
    return { d, get avisos() { return estado.avisos; } } as never;
  };

  it("inactiva: no descarga ni transcribe, responde con el aviso genérico y registra que llegó un audio", async () => {
    const x = deps();
    expect(await transcribeVoiceNote({ mediaId: "m1" }, x.d)).toEqual({ ok: false, reply: null });
    expect(x.avisos).toBe(1);
  });

  it("sin id de audio no hay nada que avisar", async () => {
    const x = deps();
    expect(await transcribeVoiceNote({ mediaId: undefined }, x.d)).toEqual({ ok: false, reply: null });
    expect(x.avisos).toBe(0);
  });

  it("un fallo al registrar el aviso no tumba la respuesta al paciente", async () => {
    const x = deps({ recordInactive: async () => { throw new Error("base caída"); } });
    expect(await transcribeVoiceNote({ mediaId: "m1" }, x.d)).toEqual({ ok: false, reply: null });
  });
});

describe("con la base: estado por clínica y aviso sin repetirse", () => {
  async function clinica(features: string[] | null) {
    let planId: string | null = null;
    if (features) {
      const plan = await prisma.plan.create({ data: { name: `Plan voz ${Date.now()}-${Math.random()}`, features } as never });
      planIds.push(plan.id);
      planId = plan.id;
    }
    const c = await prisma.clinic.create({
      data: { name: `Clínica voz ${Date.now()}-${Math.random()}`, whatsappPhoneNumberId: `vs-${Date.now()}-${Math.random()}`, whatsappTokenEncrypted: encryptToken("t"), email: "t@example.com", timezone: "UTC", services: "x", ...(planId ? { planId } : {}) },
    });
    clinicIds.push(c.id);
    return c;
  }

  it("dice cuál de las dos llaves falta: la función en el plan, o que no hay plan", async () => {
    const sinFuncion = await voiceTranscriptionStatus((await clinica(["recordatorio_2h"])).id);
    expect(sinFuncion.planIncludes).toBe(false);
    expect(sinFuncion.enabled).toBe(false);
    expect(sinFuncion.missing.join(" ")).toContain("no incluye «Entender las notas de voz»");

    const sinPlan = await voiceTranscriptionStatus((await clinica(null)).id);
    expect(sinPlan.planIncludes).toBe(false);
    expect(sinPlan.missing.join(" ")).toContain("no tiene un plan asignado");

    const conFuncion = await voiceTranscriptionStatus((await clinica([PLAN_FEATURES.VOICE_TRANSCRIPTION])).id);
    expect(conFuncion.planIncludes).toBe(true);
    expect(conFuncion.planName).toContain("Plan voz");
    // `enabled` exige las dos llaves: sin Google configurado en el entorno de pruebas sigue apagada, y lo dice.
    expect(conFuncion.enabled).toBe(conFuncion.speechConfigured);
    if (!conFuncion.speechConfigured) expect(conFuncion.missing.join(" ")).toContain("GOOGLE_SPEECH_CREDENTIALS");
  });

  it("el aviso a Monitoreo sale una vez por clínica (no una por audio) y lleva el motivo, sin datos del paciente", async () => {
    const c = await clinica(["recordatorio_2h"]);
    const dep = voiceNoteDepsFor(c as never);
    await dep.recordInactive!();
    await dep.recordInactive!();
    await dep.recordInactive!();
    const eventos = await prisma.systemEvent.findMany({ where: { clinicId: c.id, kind: SYSTEM_EVENT_KINDS.TRANSCRIPCION_INACTIVA } });
    expect(eventos).toHaveLength(1);
    expect(eventos[0].severity).toBe("warning");
    expect(eventos[0].message).toContain("la transcripción no está activa");
    expect(eventos[0].message).toContain("no incluye «Entender las notas de voz»");

    // Pasado el período vuelve a avisar (por si el problema sigue).
    await prisma.systemEvent.updateMany({ where: { id: eventos[0].id }, data: { createdAt: new Date(Date.now() - (INACTIVE_NOTICE_HOURS + 1) * 3_600_000) } });
    await dep.recordInactive!();
    expect(await prisma.systemEvent.count({ where: { clinicId: c.id, kind: SYSTEM_EVENT_KINDS.TRANSCRIPCION_INACTIVA } })).toBe(2);
  });
});
