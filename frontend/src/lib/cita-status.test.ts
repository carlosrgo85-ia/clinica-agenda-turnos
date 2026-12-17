import { describe, expect, it } from "vitest";
import { estadoDeCita } from "./cita-status";

const AHORA = new Date("2030-06-17T12:00:00Z").getTime();
const fin = (iso: string) => ({ endTime: iso });

describe("estado visible de una cita", () => {
  it("agendada: pendiente antes de que termine, «por marcar» cuando ya pasó y nadie la marcó", () => {
    expect(estadoDeCita({ status: "confirmado", ...fin("2030-06-17T13:00:00Z") }, AHORA).clave).toBe("pendiente");
    expect(estadoDeCita({ status: "confirmado", ...fin("2030-06-17T11:30:00Z") }, AHORA).clave).toBe("por_marcar");
  });
  it("atendida confirmada por una persona vs automática", () => {
    expect(estadoDeCita({ status: "atendido", attendedAt: "2030-06-17T11:00:00Z", ...fin("2030-06-17T11:30:00Z") }, AHORA).etiqueta).toBe("Atendida");
    expect(estadoDeCita({ status: "atendido", attendedAt: null, ...fin("2030-06-16T11:30:00Z") }, AHORA).etiqueta).toBe("Atendida (auto)");
  });
  it("no asistió y cancelada", () => {
    expect(estadoDeCita({ status: "no_asistio", ...fin("2030-06-17T11:30:00Z") }, AHORA)).toMatchObject({ clave: "no_asistio", icono: "✗" });
    expect(estadoDeCita({ status: "cancelado", ...fin("2030-06-17T11:30:00Z") }, AHORA).clave).toBe("cancelada");
  });
});

import { confirmacionDeCita } from "./cita-status";

describe("confirmación del paciente en la Agenda", () => {
  const cita = (over: object) => ({ status: "confirmado", startTime: "2030-06-18T10:00:00Z", endTime: "2030-06-18T10:30:00Z", ...over });
  it("confirmó: se ve aunque falten varios días", () => {
    expect(confirmacionDeCita(cita({ confirmedByPatientAt: "2030-06-16T09:00:00Z", startTime: "2030-06-25T10:00:00Z", endTime: "2030-06-25T10:30:00Z" }), AHORA)).toBe("confirmo");
  });
  it("sin confirmar solo cuando faltan 48 h o menos (antes todavía no se le preguntó)", () => {
    expect(confirmacionDeCita(cita({}), AHORA)).toBe("sin_confirmar");
    expect(confirmacionDeCita(cita({ startTime: "2030-06-25T10:00:00Z", endTime: "2030-06-25T10:30:00Z" }), AHORA)).toBeNull();
  });
  it("no aplica a citas que ya pasaron, canceladas ni atendidas", () => {
    expect(confirmacionDeCita(cita({ startTime: "2030-06-17T10:00:00Z", endTime: "2030-06-17T10:30:00Z" }), AHORA)).toBeNull();
    expect(confirmacionDeCita(cita({ status: "cancelado" }), AHORA)).toBeNull();
    expect(confirmacionDeCita(cita({ status: "atendido" }), AHORA)).toBeNull();
  });
});
