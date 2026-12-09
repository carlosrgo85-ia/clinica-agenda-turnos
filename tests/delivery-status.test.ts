import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { extractDeliveryFailures, recordDeliveryStatuses } from "../src/services/delivery-status";

const falla = (over: Record<string, unknown> = {}) => ({
  id: "wamid.XYZ",
  status: "failed",
  recipient_id: "525564051042",
  errors: [{ code: 131026, title: "Message undeliverable", message: "Message undeliverable al 525564051042" }],
  ...over,
});

describe("extractDeliveryFailures: solo lo que no se entregó, sin datos del destinatario", () => {
  it("toma los failed y deja pasar sent, delivered y read", () => {
    const r = extractDeliveryFailures([{ status: "sent" }, { status: "delivered" }, { status: "read" }, falla()]);
    expect(r).toEqual([{ code: "131026", motivo: "Message undeliverable" }]);
  });

  it("tapa un teléfono que venga dentro del texto de Meta", () => {
    const r = extractDeliveryFailures([falla({ errors: [{ code: 1, message: "No se pudo enviar a 525564051042" }] })]);
    expect(r[0].motivo).toBe("No se pudo enviar a [teléfono]");
    expect(JSON.stringify(r)).not.toContain("525564051042");
  });

  it("un failed sin detalle igual se registra, y lo que no es una lista se ignora", () => {
    expect(extractDeliveryFailures([{ status: "failed" }])).toEqual([{ code: "desconocido", motivo: "sin detalle" }]);
    expect(extractDeliveryFailures(undefined)).toEqual([]);
    expect(extractDeliveryFailures("x")).toEqual([]);
  });
});

describe("recordDeliveryStatuses", () => {
  const ids: string[] = [];
  afterEach(async () => {
    for (const id of ids) {
      await prisma.systemEvent.deleteMany({ where: { clinicId: id } });
      await prisma.clinic.delete({ where: { id } });
    }
    ids.length = 0;
  });

  it("deja un evento por mensaje que falló, con la clínica, el código y el motivo, y sin el teléfono", async () => {
    const pn = `ds-${Date.now()}-${Math.random()}`;
    const c = await prisma.clinic.create({
      data: { name: "Clínica entrega", whatsappPhoneNumberId: pn, whatsappTokenEncrypted: encryptToken("t"), email: "t@x.test", timezone: "UTC", services: "x" },
    });
    ids.push(c.id);
    const n = await recordDeliveryStatuses({ metadata: { phone_number_id: pn }, statuses: [falla(), { status: "delivered" }] });
    expect(n).toBe(1);
    const ev = await prisma.systemEvent.findMany({ where: { clinicId: c.id, kind: "whatsapp_entrega" } });
    expect(ev).toHaveLength(1);
    expect(ev[0].message).toContain("131026");
    expect(ev[0].message).not.toContain("525564051042");
  });

  it("sin fallas no escribe nada, y nunca lanza", async () => {
    expect(await recordDeliveryStatuses({ metadata: { phone_number_id: "x" }, statuses: [{ status: "read" }] })).toBe(0);
    await expect(recordDeliveryStatuses({ statuses: [falla()] })).resolves.toBeGreaterThanOrEqual(0);
  });
});
