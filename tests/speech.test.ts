import { describe, expect, it } from "vitest";
import { parseBilledSeconds, parseServiceAccountJson, resolveSpeechConfig, SpeechError, transcribeAudio } from "../src/services/speech";

const CONFIG = { clientEmail: "sa@p.iam.gserviceaccount.com", privateKey: "KEY", projectId: "mi-proyecto", location: "global", model: "long", languageCode: "es-MX" };
const token = async () => "tok";
const respuesta = (status: number, body: unknown) =>
  (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("credenciales de voz a texto: un solo proyecto de Google Cloud", () => {
  const sa = { client_email: "sa@p.iam.gserviceaccount.com", private_key: "-----BEGIN-----\nX\n-----END-----\n", project_id: "mi-proyecto" };
  const fuente = (o: Record<string, unknown> = {}) => ({ credentials: undefined, projectId: undefined, location: "global", model: "long", languageCode: "es-MX", ...o }) as never;

  it("lee el JSON de la cuenta de servicio en crudo o en base64", () => {
    expect(parseServiceAccountJson(JSON.stringify(sa))?.project_id).toBe("mi-proyecto");
    expect(parseServiceAccountJson(Buffer.from(JSON.stringify(sa)).toString("base64"))?.client_email).toBe(sa.client_email);
    expect(parseServiceAccountJson("no es json")).toBeNull();
    expect(parseServiceAccountJson(undefined)).toBeNull();
  });

  it("toma proyecto y cuenta del JSON dedicado", () => {
    const c = resolveSpeechConfig(fuente({ credentials: JSON.stringify(sa) }), {} as never);
    expect(c).toMatchObject({ clientEmail: sa.client_email, projectId: "mi-proyecto", model: "long", languageCode: "es-MX" });
  });

  it("sin JSON dedicado reutiliza la cuenta de servicio de Calendar, con GOOGLE_CLOUD_PROJECT", () => {
    const c = resolveSpeechConfig(fuente({ projectId: "otro" }), { clientEmail: "cal@p.iam", privateKey: "K\\nL" } as never);
    expect(c).toMatchObject({ clientEmail: "cal@p.iam", projectId: "otro", privateKey: "K\nL" });
  });

  it("sin credenciales o sin proyecto no está configurada", () => {
    expect(resolveSpeechConfig(fuente(), {} as never)).toBeNull();
    expect(resolveSpeechConfig(fuente(), { clientEmail: "a", privateKey: "b" } as never)).toBeNull();
  });
});

describe("transcribeAudio", () => {
  it("une los tramos reconocidos y toma los segundos facturados (redondeados hacia arriba)", async () => {
    const r = await transcribeAudio(Buffer.from("audio"), {
      config: CONFIG,
      getAccessToken: token,
      fetchImpl: respuesta(200, {
        results: [{ alternatives: [{ transcript: "Hola, quiero una cita" }] }, { alternatives: [{ transcript: "para el jueves" }] }],
        metadata: { totalBilledDuration: "6.200s" },
      }),
    });
    expect(r).toEqual({ text: "Hola, quiero una cita para el jueves", seconds: 7 });
  });

  it("manda el audio en base64, en es-MX, sin activar el registro de datos y a la URL del proyecto", async () => {
    let url = "";
    let body: Record<string, unknown> = {};
    let headers: Record<string, string> = {};
    await transcribeAudio(Buffer.from("abc"), {
      config: CONFIG,
      getAccessToken: token,
      fetchImpl: (async (u: string, init: RequestInit) => {
        url = u;
        body = JSON.parse(String(init.body));
        headers = init.headers as Record<string, string>;
        return new Response(JSON.stringify({ results: [] }));
      }) as unknown as typeof fetch,
    });
    expect(url).toBe("https://speech.googleapis.com/v2/projects/mi-proyecto/locations/global/recognizers/_:recognize");
    expect(headers.Authorization).toBe("Bearer tok");
    expect(body.content).toBe(Buffer.from("abc").toString("base64"));
    expect(body.config).toEqual({ autoDecodingConfig: {}, languageCodes: ["es-MX"], model: "long" });
    // Nada de "logging" ni de guardar el audio: el cuerpo solo trae la configuración y el contenido.
    expect(Object.keys(body).sort()).toEqual(["config", "content"]);
  });

  it("una región distinta usa su propio host", async () => {
    let url = "";
    await transcribeAudio(Buffer.from("a"), {
      config: { ...CONFIG, location: "us-central1" },
      getAccessToken: token,
      fetchImpl: (async (u: string) => ((url = u), new Response("{}"))) as unknown as typeof fetch,
    });
    expect(url.startsWith("https://us-central1-speech.googleapis.com/v2/projects/mi-proyecto/locations/us-central1/")).toBe(true);
  });

  it("sin resultados devuelve texto vacío (se le pide que escriba)", async () => {
    const r = await transcribeAudio(Buffer.alloc(8000), { config: CONFIG, getAccessToken: token, fetchImpl: respuesta(200, {}) });
    expect(r.text).toBe("");
    expect(r.seconds).toBe(2); // sin duración informada: se estima por el tamaño
  });

  it("un audio de más de 60 s es 'demasiado_larga'; otro 400 y los 5xx son 'error'", async () => {
    const largo = respuesta(400, '{"error":{"message":"Audio can be of a maximum of 60 seconds."}}');
    await expect(transcribeAudio(Buffer.from("a"), { config: CONFIG, getAccessToken: token, fetchImpl: largo })).rejects.toMatchObject({ code: "demasiado_larga" });
    await expect(transcribeAudio(Buffer.from("a"), { config: CONFIG, getAccessToken: token, fetchImpl: respuesta(400, "formato raro") })).rejects.toMatchObject({ code: "error" });
    await expect(transcribeAudio(Buffer.from("a"), { config: CONFIG, getAccessToken: token, fetchImpl: respuesta(503, "caído") })).rejects.toMatchObject({ code: "error" });
  });

  it("sin configuración, o si falla la autenticación, falla sin llamar a Google", async () => {
    await expect(transcribeAudio(Buffer.from("a"), { config: null })).rejects.toBeInstanceOf(SpeechError);
    await expect(
      transcribeAudio(Buffer.from("a"), { config: CONFIG, getAccessToken: async () => { throw new Error("sin permiso"); }, fetchImpl: respuesta(200, {}) })
    ).rejects.toMatchObject({ code: "error" });
  });
});

describe("parseBilledSeconds", () => {
  it("redondea hacia arriba y rechaza lo ilegible", () => {
    expect(parseBilledSeconds("6s")).toBe(6);
    expect(parseBilledSeconds("6.001s")).toBe(7);
    expect(parseBilledSeconds("abc")).toBeNull();
    expect(parseBilledSeconds(undefined)).toBeNull();
  });
});
