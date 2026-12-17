import { describe, expect, it } from "vitest";
import { CARD_EXPIRY_WARNING_DAYS, DAY_MS, cardDaysLeft, cardExpiryKey, daysSince, daysToNextCut, dunningStateFor, isBillable, noticeDue } from "../src/services/billing-rules";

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

  // El día de un instante, en UTC: así los tests no dependen de la zona de la máquina.
  const dia = (d: Date) => d.toISOString().slice(0, 10);
  const aviso = (lastNotice: string | null, lastAt: Date | null, now: Date) => noticeDue(t0, lastNotice, lastAt, now, dia);

  it("el primer aviso sale al fallar y, mientras no pague, se repite UNA vez por día", async () => {
    expect(aviso(null, null, t0)).toBe("fallo");
    expect(aviso("fallo", t0, despues(0, 5))).toBeNull(); // el mismo día: ya se avisó
    expect(aviso("fallo", t0, despues(1))).toBe("fallo");
    expect(aviso("fallo", despues(1), despues(1, 6))).toBeNull();
    expect(aviso("fallo", despues(2), despues(3))).toBe("fallo");
  });

  it("al cambiar de etapa se avisa aunque ya se haya avisado hoy", () => {
    expect(aviso("fallo", despues(4), despues(5))).toBe("suspension_proxima");
    expect(aviso("suspension_proxima", despues(5), despues(6))).toBe("suspension_proxima");
    expect(aviso("suspension_proxima", despues(6), despues(7))).toBe("suspendida");
    // Mismo día: la etapa cambió, así que sale aunque ya hubiera salido otro aviso hoy.
    expect(aviso("suspension_proxima", despues(6, 20), despues(7, 1))).toBe("suspendida");
    expect(aviso("suspendida", despues(8), despues(9))).toBe("suspendida");
    expect(aviso("suspendida", despues(11), despues(12))).toBe("inactivacion_proxima");
  });

  it("la inactivación se avisa UNA vez, completa, y después no se sigue escribiendo todos los días", () => {
    expect(aviso("inactivacion_proxima", despues(13), despues(14))).toBe("inactiva");
    expect(aviso("inactiva", despues(14), despues(15))).toBeNull();
    expect(aviso("inactiva", despues(14), despues(60))).toBeNull();
    expect(aviso(null, null, despues(20))).toBe("inactiva");
  });

  it("si el job estuvo caído manda el aviso vigente, no los atrasados", () => {
    expect(aviso("fallo", despues(2), despues(8))).toBe("suspendida");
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

  it("una tarjeta vale hasta el último día de su mes de vencimiento", () => {
    const ahora = new Date("2027-03-31T12:00:00Z");
    expect(cardDaysLeft(3, 2027, ahora)).toBe(0); // vence hoy: todavía sirve
    expect(cardDaysLeft(3, 2027, new Date("2027-04-01T00:00:01Z"))).toBe(-1);
    expect(cardDaysLeft(4, 2027, ahora)).toBe(30);
    expect(cardDaysLeft(12, 2026, new Date("2026-12-17T00:00:00Z"))).toBe(15); // quedan 15 días de diciembre contando hoy
    expect(CARD_EXPIRY_WARNING_DAYS).toBe(30);
  });

  it("rechaza meses y años imposibles", () => {
    for (const [m, y] of [[0, 2027], [13, 2027], [3, 1999], [1.5, 2027]]) expect(cardDaysLeft(m, y, t0)).toBeNull();
    expect(cardExpiryKey(3, 2027)).toBe("2027-03");
    expect(cardExpiryKey(12, 2030)).toBe("2030-12");
  });
});
