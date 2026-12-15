import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPhoneNumberStatus, registerPhoneNumber } from "../src/services/whatsapp";

/** Consulta de solo lectura del número en Meta: nombre aplicado, estado de la revisión y calidad; sin filtrar el token. */

const creds = { token: "EAAB" + "x".repeat(60), phoneNumberId: "123456789" };
afterEach(() => vi.unstubAllGlobals());

const respuesta = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

describe("estado del número en Meta", () => {
  it("lee el nombre aplicado, el cambio en trámite y la calidad, y manda el token solo en la cabecera", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      respuesta(200, {
        display_phone_number: "+52 55 2765 3297",
        verified_name: "Pontic",
        name_status: "APPROVED",
        new_display_name: "RL Orthodontics",
        new_name_status: "PENDING_REVIEW",
        quality_rating: "GREEN",
        status: "CONNECTED",
        messaging_limit_tier: "TIER_250",
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const r = await fetchPhoneNumberStatus(creds);
    expect(r).toMatchObject({ nombreVerificado: "Pontic", nombreNuevo: "RL Orthodontics", estadoDelNombreNuevo: "PENDING_REVIEW", calidad: "GREEN", estado: "CONNECTED" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/123456789?fields=");
    expect(String(url)).not.toContain("EAAB");
    expect((init as { headers: Record<string, string> }).headers.Authorization).toBe(`Bearer ${creds.token}`);
  });

  it("si Meta no reconoce algún campo (400), reintenta con los básicos", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(respuesta(400, { error: { code: 100, message: "Tried accessing nonexisting field" } }))
      .mockResolvedValueOnce(respuesta(200, { verified_name: "RL Orthodontics", name_status: "APPROVED", quality_rating: "GREEN", status: "CONNECTED" }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await fetchPhoneNumberStatus(creds);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r.nombreVerificado).toBe("RL Orthodontics");
    expect(r.nombreNuevo).toBeNull();
  });

  it("un error de Meta sube con el token tapado", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respuesta(401, { error: { message: `Invalid OAuth access token ${creds.token}` } })));
    await expect(fetchPhoneNumberStatus(creds)).rejects.toThrow(/401/);
    await expect(fetchPhoneNumberStatus(creds)).rejects.not.toThrow(new RegExp(creds.token));
  });
});

describe("registrar el número (aplicar un cambio de nombre)", () => {
  it("manda el PIN en el cuerpo, el token en la cabecera, y no devuelve nada si sale bien", async () => {
    const fetchMock = vi.fn().mockResolvedValue(respuesta(200, { success: true }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(registerPhoneNumber(creds, "123456")).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/123456789/register");
    expect((init as { method: string }).method).toBe("POST");
    expect(JSON.parse((init as { body: string }).body)).toEqual({ messaging_product: "whatsapp", pin: "123456" });
    expect(String(url)).not.toContain("123456\"");
  });

  it("rechaza un PIN que no es de 6 dígitos sin llamar a Meta", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    for (const malo of ["12345", "1234567", "abcdef", ""]) await expect(registerPhoneNumber(creds, malo)).rejects.toThrow(/6 dígitos/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("traduce los errores conocidos de Meta y nunca devuelve el PIN ni el token", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respuesta(400, { error: { code: 133005, message: `PIN 654321 incorrecto con ${creds.token}` } })));
    await expect(registerPhoneNumber(creds, "654321")).rejects.toThrow(/no coincide con el de verificación en dos pasos/);

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respuesta(500, { error: { code: 1, message: `falló con PIN 654321 y token ${creds.token}` } })));
    const error = await registerPhoneNumber(creds, "654321").catch((e: Error) => e);
    expect((error as Error).message).toContain("500");
    expect((error as Error).message).not.toContain("654321");
    expect((error as Error).message).not.toContain(creds.token);
  });
});
