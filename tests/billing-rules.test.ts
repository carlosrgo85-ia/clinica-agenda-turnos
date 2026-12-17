import { describe, expect, it } from "vitest";
import { DAY_MS, daysSince, daysToNextCut, dunningStateFor, isBillable, noticeDue } from "../src/services/billing-rules";

const t0 = new Date("2026-03-01T10:00:00Z");
const despues = (dias: number, horas = 0) => new Date(t0.getTime() + dias * DAY_MS + horas * 3600_000);

describe("plazos del cobro de la membresía", () => {
  it("el estado sale de los días desde el primer fallo: 7 suspende y 14 inactiva", () => {
    expect(dunningStateFor(t0, t0)).toBe("pago_fallido");
    expect(dunningStateFor(t0, despues(6, 23))).toBe("pago_fallido");
    expect(dunningStateFor(t0, despues(7))).toBe("suspendida");
    expect(dunningStateFor(t0, despues(13, 23))).toBe("suspendida");
    expect(dunningStateFor(t0, despues(14))).toBe("inactiva");
    expect(dunningStateFor(t0, despues(90))).toBe("inactiva");
  });

  it("cuenta días enteros y nunca negativos", () => {
    expect(daysSince(t0, despues(0, 23))).toBe(0);
    expect(daysSince(t0, despues(3, 1))).toBe(3);
    expect(daysSince(t0, new Date(t0.getTime() - DAY_MS))).toBe(0);
  });

  it("los avisos van en orden y cada uno se manda una sola vez", () => {
    expect(noticeDue(t0, null, t0)).toBe("fallo");
    expect(noticeDue(t0, "fallo", despues(3))).toBeNull();
    expect(noticeDue(t0, "fallo", despues(5))).toBe("suspension_proxima");
    expect(noticeDue(t0, "suspension_proxima", despues(6))).toBeNull();
    expect(noticeDue(t0, "suspension_proxima", despues(7))).toBe("suspendida");
    expect(noticeDue(t0, "suspendida", despues(11))).toBeNull();
    expect(noticeDue(t0, "suspendida", despues(12))).toBe("inactivacion_proxima");
    expect(noticeDue(t0, "inactivacion_proxima", despues(14))).toBe("inactiva");
    expect(noticeDue(t0, "inactiva", despues(30))).toBeNull();
  });

  it("si el job estuvo caído manda el aviso vigente, no los atrasados", () => {
    expect(noticeDue(t0, "fallo", despues(8))).toBe("suspendida");
    expect(noticeDue(t0, null, despues(20))).toBe("inactiva");
  });

  it("cuántos días faltan para el siguiente corte", () => {
    expect(daysToNextCut(t0, despues(2))).toBe(5);
    expect(daysToNextCut(t0, despues(7))).toBe(7);
    expect(daysToNextCut(t0, despues(13))).toBe(1);
    expect(daysToNextCut(t0, despues(14))).toBeNull();
  });

  it("solo se cobra a quien tiene un precio: la exonerada y la sin precio quedan fuera", () => {
    expect(isBillable({ membershipPricing: "lista" })).toBe(true);
    expect(isBillable({ membershipPricing: "especial" })).toBe(true);
    expect(isBillable({ membershipPricing: "exonerada" })).toBe(false);
    expect(isBillable({ membershipPricing: null })).toBe(false);
  });
});
