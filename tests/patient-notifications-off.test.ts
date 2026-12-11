import { describe, expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn());
vi.mock("../src/services/whatsapp", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/whatsapp")>();
  return { ...original, sendTemplateMessage: send, clinicWhatsAppCreds: () => ({ token: "t", phoneNumberId: "p" }) };
});

import { notifyPatientOfChange } from "../src/services/patient-notifications";

/** Un paciente con «sin notificaciones» no recibe el aviso de que se cambió o canceló su cita: se le dice a quien lo pidió. */
describe("avisos de cambios de cita con las notificaciones apagadas", () => {
  const clinic = { id: "c", name: "Clínica", country: "MX", timezone: "UTC", whatsappTokenEncrypted: "x", whatsappPhoneNumberId: "y" } as never;
  const base = { clinic, kind: "cancelada" as const, service: "Limpieza", startTime: new Date("2030-06-17T10:00:00Z"), professionalName: "Gómez" };

  it("no manda nada y explica por qué", async () => {
    send.mockReset();
    const r = await notifyPatientOfChange({ ...base, patient: { name: "María", phone: "5215500000000", notificationsOff: true } });
    expect(send).not.toHaveBeenCalled();
    expect(r).toMatchObject({ enviado: false });
    expect((r as { motivo: string }).motivo).toMatch(/notificaciones apagadas/);
  });

  it("sin la opción, sale como siempre", async () => {
    send.mockReset();
    send.mockResolvedValue(undefined);
    const r = await notifyPatientOfChange({ ...base, patient: { name: "María", phone: "5215500000000", notificationsOff: false } });
    expect(r).toEqual({ enviado: true });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
