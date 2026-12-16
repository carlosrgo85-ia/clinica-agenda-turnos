import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listCalendarBlocks,
  mirrorAppointmentToCalendar,
  removeMirroredEvent,
  resolveCalendarTargetForProfessional,
} from "../src/services/calendar";
import { googleCalendarProvider } from "../src/services/calendar-providers/google";
import type { CalendarTarget } from "../src/services/calendar";

/**
 * `services/calendar.ts` despacha por `target.provider`: quien agenda no sabe
 * qué sistema hay detrás. Acá se verifica el despacho y que el target
 * siempre diga de qué proveedor es.
 */

const target: CalendarTarget = { provider: "google", calendarId: "cal-1", account: null };

afterEach(() => vi.restoreAllMocks());

describe("resolveCalendarTargetForProfessional", () => {
  it("el calendario compartido de la clínica manda sobre el del profesional", () => {
    const t = resolveCalendarTargetForProfessional(
      { sharedCalendarId: "compartido" },
      { googleCalendarId: "personal" }
    );
    expect(t).toMatchObject({ provider: "google", calendarId: "compartido" });
  });

  it("sin compartido usa el personal, con su proveedor", () => {
    const t = resolveCalendarTargetForProfessional(
      { sharedCalendarId: null },
      { googleCalendarId: "personal" }
    );
    expect(t).toMatchObject({ provider: "google", calendarId: "personal" });
  });

  it("devuelve null si no hay ningún calendario enlazado", () => {
    expect(
      resolveCalendarTargetForProfessional({ sharedCalendarId: null }, { googleCalendarId: null })
    ).toBeNull();
  });
});

describe("despacho al proveedor", () => {
  it("mirrorAppointmentToCalendar separa el target del resto y devuelve el id", async () => {
    const spy = vi.spyOn(googleCalendarProvider, "createEvent").mockResolvedValue("evt-1");
    const id = await mirrorAppointmentToCalendar({
      target,
      appointmentId: "a1",
      clinicId: "c1",
      patientName: "Ana",
      professionalName: "Gómez",
      service: "Limpieza",
      startTime: "2030-01-01T10:00:00Z",
      endTime: "2030-01-01T10:30:00Z",
    });
    expect(id).toBe("evt-1");
    expect(spy).toHaveBeenCalledOnce();
    const [recibidoTarget, evento] = spy.mock.calls[0];
    expect(recibidoTarget).toBe(target);
    expect(evento).not.toHaveProperty("target");
    expect(evento).toMatchObject({ appointmentId: "a1", service: "Limpieza" });
  });

  it("removeMirroredEvent y listCalendarBlocks llegan al proveedor", async () => {
    const del = vi.spyOn(googleCalendarProvider, "deleteEvent").mockResolvedValue();
    const list = vi.spyOn(googleCalendarProvider, "listBlocks").mockResolvedValue([]);
    const from = new Date("2030-01-01");
    const to = new Date("2030-01-15");

    await removeMirroredEvent(target, "evt-1");
    await expect(listCalendarBlocks(target, from, to, "clinica-a")).resolves.toEqual([]);

    expect(del).toHaveBeenCalledWith(target, "evt-1");
    // La clínica que lee viaja al proveedor: así distingue su espejo del de otra clínica.
    expect(list).toHaveBeenCalledWith(target, from, to, "clinica-a");
  });

  it("un proveedor desconocido falla con un mensaje claro", async () => {
    const raro = { ...target, provider: "outlook" } as unknown as CalendarTarget;
    await expect(removeMirroredEvent(raro, "x")).rejects.toThrow(/desconocido/);
  });
});

describe("isOwnAppointmentEvent (Google): qué eventos son nuestros y no se copian como bloqueos", () => {
  it("reconoce el espejo (propiedades internas) y la invitación por correo (UID «<id>@pontic»)", async () => {
    const { isOwnAppointmentEvent } = await import("../src/services/calendar-providers/google");
    expect(isOwnAppointmentEvent({ extendedProperties: { private: { appointmentId: "a1" } } })).toBe(true);
    expect(isOwnAppointmentEvent({ extendedProperties: { private: { source: "clinica-agenda-turnos" } } })).toBe(true);
    // La invitación llega sin nuestras propiedades, solo con el UID de la invitación.
    expect(isOwnAppointmentEvent({ iCalUID: "cmabc123@pontic" })).toBe(true);
    expect(isOwnAppointmentEvent({ iCalUID: "CMABC123@PONTIC" })).toBe(true);
  });

  it("un evento ajeno sigue siendo ajeno", async () => {
    const { isOwnAppointmentEvent } = await import("../src/services/calendar-providers/google");
    expect(isOwnAppointmentEvent({})).toBe(false);
    expect(isOwnAppointmentEvent({ iCalUID: "abc123@google.com" })).toBe(false);
    expect(isOwnAppointmentEvent({ iCalUID: "pontic@evil.example" })).toBe(false);
    expect(isOwnAppointmentEvent({ iCalUID: null })).toBe(false);
  });
});

describe("el espejo de OTRA clínica de la plataforma en el mismo calendario del doctor", () => {
  it("Google: es ajeno para la clínica que lee (se importa como bloqueo); el propio sigue descartándose", async () => {
    const { isOwnAppointmentEvent } = await import("../src/services/calendar-providers/google");
    const deB = { extendedProperties: { private: { appointmentId: "a1", clinicId: "clinica-b", source: "clinica-agenda-turnos" } } };
    expect(isOwnAppointmentEvent(deB, "clinica-a")).toBe(false);
    expect(isOwnAppointmentEvent(deB, "clinica-b")).toBe(true);
    // Sin saber quién lee, o sin clinicId en el evento: como siempre, se descarta.
    expect(isOwnAppointmentEvent(deB)).toBe(true);
    expect(isOwnAppointmentEvent({ extendedProperties: { private: { appointmentId: "a1" } } }, "clinica-a")).toBe(true);
  });

  it("Microsoft: mismo criterio con las propiedades extendidas", async () => {
    const { esEspejoPropio } = await import("../src/services/calendar-providers/microsoft");
    const prop = (name: string, value: string) => ({
      id: `String {b3a1d5e8-6f2c-4c7a-9d14-2e8f0a7c5b61} Name ${name}`,
      value,
    });
    const deB = { singleValueExtendedProperties: [prop("appointmentId", "a1"), prop("clinicId", "clinica-b")] };
    expect(esEspejoPropio(deB, "clinica-a")).toBe(false);
    expect(esEspejoPropio(deB, "clinica-b")).toBe(true);
    expect(esEspejoPropio(deB)).toBe(true);
    expect(esEspejoPropio({ singleValueExtendedProperties: [prop("appointmentId", "a1")] }, "clinica-a")).toBe(true);
    expect(esEspejoPropio({}, "clinica-a")).toBe(false);
  });
});
