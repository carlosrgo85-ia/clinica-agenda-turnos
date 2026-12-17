import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { buildReport, parseReportFilters } from "../src/services/reports";

/** Reporte «Confirmaciones»: ¿sirve la cadena de mensajes? */

const AHORA = new Date("2030-06-20T15:00:00.000Z");
const clinicIds: string[] = [];
const t = (s: string) => new Date(s);

async function escenario() {
  const clinic = await prisma.clinic.create({
    data: {
      name: `Clínica conf ${Date.now()}-${Math.random()}`,
      whatsappPhoneNumberId: `rc-${Date.now()}-${Math.random()}`,
      whatsappTokenEncrypted: encryptToken("t"),
      email: "t@example.com",
      timezone: "UTC",
      services: "x",
      professionals: { create: [{ name: "López" }] },
      rooms: { create: [{ name: "Sala 1" }] },
    },
    include: { professionals: true, rooms: true },
  });
  clinicIds.push(clinic.id);
  let n = 0;
  const cita = async (dia: number, over: Record<string, unknown>) => {
    const patient = await prisma.patient.create({ data: { clinicId: clinic.id, phone: `52188${Math.floor(Math.random() * 1e8)}${n++}`, name: `Paciente ${n}` } });
    const start = new Date(Date.UTC(2030, 5, dia, 11, 0));
    return prisma.appointment.create({
      data: {
        clinicId: clinic.id, patientId: patient.id, professionalId: clinic.professionals[0].id, roomId: clinic.rooms[0].id,
        service: "Valoración", startTime: start, endTime: new Date(start.getTime() + 1_800_000), status: "confirmado",
        reminder24SentAt: new Date(start.getTime() - 26 * 3_600_000), ...over,
      },
    });
  };
  return { clinic, cita };
}

afterEach(async () => {
  for (const id of clinicIds) {
    await prisma.appointment.deleteMany({ where: { clinicId: id } });
    await prisma.patient.deleteMany({ where: { clinicId: id } });
    await prisma.professional.deleteMany({ where: { clinicId: id } });
    await prisma.room.deleteMany({ where: { clinicId: id } });
    await prisma.clinic.delete({ where: { id } });
  }
  clinicIds.length = 0;
});

describe("reporte de confirmaciones", () => {
  it("separa cuándo confirmaron y qué pasó con quienes nunca confirmaron", async () => {
    const e = await escenario();
    const m1 = (d: number) => new Date(Date.UTC(2030, 5, d - 1, 9, 0));
    const m2 = (d: number) => new Date(Date.UTC(2030, 5, d - 1, 17, 0));
    const m3 = (d: number) => new Date(Date.UTC(2030, 5, d, 9, 0));
    // confirmó con el 1 y asistió
    await e.cita(10, { confirmedByPatientAt: new Date(m1(10).getTime() + 600_000), status: "atendido", attendedAt: t("2030-06-10T11:30:00Z") });
    // confirmó con el 2
    await e.cita(11, { confirmNotice2SentAt: m2(11), confirmedByPatientAt: new Date(m2(11).getTime() + 600_000), status: "atendido", attendedAt: t("2030-06-11T11:30:00Z") });
    // confirmó con el 3
    await e.cita(12, { confirmNotice2SentAt: m2(12), confirmNotice3SentAt: m3(12), confirmedByPatientAt: new Date(m3(12).getTime() + 600_000), status: "atendido", attendedAt: t("2030-06-12T11:30:00Z") });
    // nunca confirmó y asistió (lo marcó una persona)
    await e.cita(13, { confirmNotice2SentAt: m2(13), confirmNotice3SentAt: m3(13), status: "atendido", attendedAt: t("2030-06-13T11:30:00Z") });
    // nunca confirmó y no asistió
    await e.cita(14, { status: "no_asistio" });
    // nunca confirmó y el sistema la dio por atendida: no prueba nada → «sin dato»
    await e.cita(15, { status: "atendido", attendedAt: null });
    // no entran: cancelada, sin recordatorio, y una futura
    await e.cita(16, { status: "cancelado" });
    await e.cita(17, { reminder24SentAt: null });
    await e.cita(25, {});

    const filters = parseReportFilters({ desde: "2030-06-01", hasta: "2030-06-30" }, e.clinic, AHORA);
    if (!filters.ok) throw new Error(filters.error);
    const r = await buildReport({ kind: "confirmaciones", clinic: e.clinic, filters: filters.filters, now: AHORA });

    const kpi = (k: string) => r.kpis.find((x) => x.clave === k)?.valor;
    expect(kpi("con_aviso")).toBe(6);
    expect(kpi("confirmaron")).toBe(3);
    expect(kpi("tasa_confirmacion")).toBe(50);
    expect(kpi("con_mensaje_1")).toBe(1);
    expect(kpi("con_mensaje_2")).toBe(1);
    expect(kpi("con_mensaje_3")).toBe(1);
    expect(kpi("nunca_confirmaron")).toBe(3);
    expect(kpi("nunca_pero_asistieron")).toBe(1);

    const resultado = r.tablas.find((x) => x.clave === "resultado_por_confirmacion")!;
    expect(resultado.filas).toEqual([
      ["Confirmaron", 3, 0, 0, 3],
      ["Nunca confirmaron", 1, 1, 1, 3],
    ]);
    expect(r.detalle.total).toBe(6);
  });

  it("sin citas no revienta: los porcentajes quedan en null", async () => {
    const e = await escenario();
    const filters = parseReportFilters({ desde: "2030-06-01", hasta: "2030-06-30" }, e.clinic, AHORA);
    if (!filters.ok) throw new Error(filters.error);
    const r = await buildReport({ kind: "confirmaciones", clinic: e.clinic, filters: filters.filters, now: AHORA });
    expect(r.kpis.find((x) => x.clave === "tasa_confirmacion")?.valor).toBeNull();
    expect(r.detalle.total).toBe(0);
  });
});
