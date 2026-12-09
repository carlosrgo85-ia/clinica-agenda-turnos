import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { purgeAuditForClinics } from "./helpers/audit";
import { encryptToken } from "../src/services/crypto";
import { buildReport, parseReportFilters, REPORT_KINDS, reportToCsv } from "../src/services/reports";

/**
 * El informe «Lista de espera»: cuántas personas pidieron un lugar antes, quién las anotó (asistente o clínica), cuántas pidieron adelantar una
 * cita, cuántas lo lograron y cuántas no, y qué pasó con los avisos.
 */

const clinicIds: string[] = [];
const AHORA = new Date("2030-06-30T12:00:00.000Z");

afterAll(async () => {
  await purgeAuditForClinics(clinicIds);
  for (const clinicId of clinicIds) {
    await prisma.waitlistOffer.deleteMany({ where: { clinicId } });
    await prisma.waitlistEntry.deleteMany({ where: { clinicId } });
    await prisma.appointment.deleteMany({ where: { clinicId } });
    await prisma.patient.deleteMany({ where: { clinicId } });
    await prisma.professional.deleteMany({ where: { clinicId } });
    await prisma.room.deleteMany({ where: { clinicId } });
    await prisma.clinic.delete({ where: { id: clinicId } }).catch(() => undefined);
  }
});

async function escenario() {
  const clinic = await prisma.clinic.create({
    data: {
      name: `Clínica informe espera ${Date.now()}-${Math.random()}`,
      whatsappPhoneNumberId: `wr-${Date.now()}-${Math.random()}`,
      whatsappTokenEncrypted: encryptToken("test"),
      email: "t@example.com",
      timezone: "UTC",
      services: "x",
      professionals: { create: [{ name: "Dra. Uno" }] },
      rooms: { create: [{ name: "Sala 1" }] },
    },
    include: { professionals: true, rooms: true },
  });
  clinicIds.push(clinic.id);
  const prof = clinic.professionals[0].id;
  const sala = clinic.rooms[0].id;
  const paciente = (n: string) =>
    prisma.patient.create({ data: { clinicId: clinic.id, phone: `5215${Math.floor(Math.random() * 1e8)}`, name: n, firstName: n.split(" ")[0], lastName: n.split(" ")[1] } });
  const cita = (patientId: string, inicio: string) =>
    prisma.appointment.create({
      data: { clinicId: clinic.id, patientId, professionalId: prof, roomId: sala, service: "Limpieza", startTime: new Date(inicio), endTime: new Date(new Date(inicio).getTime() + 1_800_000), status: "confirmado" },
    });
  const espera = (patientId: string, o: Record<string, unknown>) =>
    prisma.waitlistEntry.create({
      data: {
        clinicId: clinic.id, patientId, serviceName: "Limpieza", source: "panel",
        validFrom: new Date("2030-06-01T00:00:00.000Z"), validUntil: new Date("2030-09-01T00:00:00.000Z"),
        createdAt: new Date("2030-06-10T10:00:00.000Z"), ...o,
      } as never,
    });
  return { clinic, prof, paciente, cita, espera };
}

const informe = (e: Awaited<ReturnType<typeof escenario>>, q: Record<string, unknown> = {}) => {
  const r = parseReportFilters({ desde: "2030-06-01", hasta: "2030-06-30", ...q }, e.clinic, AHORA);
  if (!r.ok) throw new Error(r.error);
  return buildReport({ kind: "espera", clinic: e.clinic, filters: r.filters, now: AHORA });
};
const kpi = (r: Awaited<ReturnType<typeof informe>>, clave: string) => r.kpis.find((k) => k.clave === clave)?.valor;
const tabla = (r: Awaited<ReturnType<typeof informe>>, clave: string) => r.tablas.find((t) => t.clave === clave)!.filas;

describe("informe «Lista de espera»", () => {
  it("existe entre los informes", () => {
    expect(REPORT_KINDS).toContain("espera");
  });

  it("separa lo anotado por el asistente de lo anotado por la clínica, y quién pidió adelanto, cumplió o no", async () => {
    const e = await escenario();
    const [a, b, c, d, f, g] = await Promise.all(["Ana Paz", "Luis Mora", "Eva Ríos", "Rosa Gil", "Juan Sol", "Mario Paz"].map(e.paciente));

    // Asistente: Ana pidió adelantar su cita del 25 y lo logró (lugar el 20: 5 días antes); Luis pidió adelantar y la espera venció porque llegó su cita.
    const citaNuevaAna = await e.cita(a.id, "2030-06-20T10:00:00.000Z");
    await e.espera(a.id, { source: "asistente", forAppointmentStart: new Date("2030-06-25T10:00:00.000Z"), status: "cumplida", fulfilledAppointmentId: citaNuevaAna.id, closedAt: new Date("2030-06-12T10:00:00.000Z") });
    await e.espera(b.id, { source: "asistente", forAppointmentStart: new Date("2030-06-22T10:00:00.000Z"), status: "vencida", closeReason: "llego_su_cita", closedAt: new Date("2030-06-22T10:00:00.000Z") });
    // Asistente: Eva no tenía cita, consiguió lugar.
    const citaEva = await e.cita(c.id, "2030-06-21T09:00:00.000Z");
    await e.espera(c.id, { source: "asistente", status: "cumplida", fulfilledAppointmentId: citaEva.id, closedAt: new Date("2030-06-11T10:00:00.000Z") });
    // Clínica: Rosa pidió adelantar y sigue esperando; Juan sin cita, la quitaron; Mario con cita, venció por vigencia.
    await e.espera(d.id, { source: "panel", forAppointmentStart: new Date("2030-07-10T10:00:00.000Z") });
    await e.espera(f.id, { source: "panel", status: "cancelada", closeReason: "quitada", closedAt: new Date("2030-06-15T10:00:00.000Z") });
    await e.espera(g.id, { source: "panel", forAppointmentStart: new Date("2030-07-12T10:00:00.000Z"), status: "vencida", closeReason: "vigencia", closedAt: new Date("2030-06-29T10:00:00.000Z") });

    const r = await informe(e);
    expect(kpi(r, "anotadas")).toBe(6);
    expect(kpi(r, "por_asistente")).toBe(3);
    expect(kpi(r, "por_clinica")).toBe(3);
    expect(kpi(r, "pidieron_adelanto")).toBe(4); // Ana, Luis, Rosa, Mario
    expect(kpi(r, "cumplidas")).toBe(2); // Ana y Eva
    expect(kpi(r, "adelantadas")).toBe(1); // solo Ana: Eva no tenía cita que adelantar
    expect(kpi(r, "no_adelantadas")).toBe(3); // Luis, Rosa, Mario
    expect(kpi(r, "tasa")).toBe(33.3);
    expect(kpi(r, "dias_ganados")).toBe(5);

    // Por origen: [quién, anotadas, pidieron adelanto, con lugar, adelantadas, terminaron sin lugar, siguen, % con lugar]
    const [asistente, clinica, total] = tabla(r, "por_origen");
    expect(asistente).toEqual(["Asistente (WhatsApp)", 3, 2, 2, 1, 1, 0, 66.7]);
    expect(clinica).toEqual(["Clínica (panel)", 3, 2, 0, 0, 2, 1, 0]);
    expect(total).toEqual(["Total", 6, 4, 2, 1, 3, 1, 33.3]);

    const resultado = Object.fromEntries(tabla(r, "resultado").map(([k, v]) => [k as string, v]));
    expect(resultado["Adelantaron su cita"]).toBe(1);
    expect(resultado["Consiguieron lugar sin tener cita"]).toBe(1);
    expect(resultado["Siguen esperando"]).toBe(1);
    expect(resultado["Llegó su cita original sin adelantarse"]).toBe(1);
    expect(resultado["Pasó la fecha hasta la que les servía"]).toBe(1);
    expect(resultado["La quitó el personal o la persona"]).toBe(1);
  });

  it("cuenta los avisos y cuántos se aprovecharon", async () => {
    const e = await escenario();
    const p = await e.paciente("Ana Paz");
    const entrada = await e.espera(p.id, { source: "asistente" });
    const oferta = (outcome: string, h: number) =>
      prisma.waitlistOffer.create({
        data: { clinicId: e.clinic.id, entryId: entrada.id, patientId: p.id, professionalId: e.prof, slotStart: new Date(`2030-06-2${h}T10:00:00.000Z`), slotEnd: new Date(`2030-06-2${h}T10:30:00.000Z`), outcome: outcome as never, sentAt: new Date("2030-06-15T10:00:00.000Z") },
      });
    await oferta("aceptada", 0);
    await oferta("ocupada", 1);
    await oferta("vencida", 2);
    await oferta("pendiente", 3);
    const r = await informe(e);
    expect(kpi(r, "avisos")).toBe(4);
    expect(kpi(r, "avisos_aceptados")).toBe(1);
    expect(kpi(r, "tasa_avisos")).toBe(25);
    expect(Object.fromEntries(tabla(r, "avisos_resultado").map(([k, v]) => [k as string, v]))).toMatchObject({
      "Tomó el lugar": 1,
      "Llegó tarde: ya se había ocupado": 1,
      "No contestó y el lugar pasó": 1,
      "Sin respuesta todavía": 1,
    });
  });

  it("solo cuenta lo anotado dentro del período y de la clínica", async () => {
    const e = await escenario();
    const otra = await escenario();
    const p = await e.paciente("Ana Paz");
    await e.espera(p.id, { createdAt: new Date("2030-05-01T10:00:00.000Z") }); // antes del período
    await otra.espera((await otra.paciente("Luis Mora")).id, {}); // de otra clínica
    const r = await informe(e);
    expect(kpi(r, "anotadas")).toBe(0);
    expect(kpi(r, "tasa")).toBeNull(); // sin datos no es 0 %
    expect(kpi(r, "tasa_avisos")).toBeNull();
  });

  it("el filtro de profesional deja solo las esperas que pidieron a ese profesional", async () => {
    const e = await escenario();
    const p = await e.paciente("Ana Paz");
    const q = await e.paciente("Luis Mora");
    await e.espera(p.id, { professionalId: e.prof });
    await e.espera(q.id, {}); // con cualquiera
    expect(kpi(await informe(e), "anotadas")).toBe(2);
    expect(kpi(await informe(e, { professionalId: e.prof }), "anotadas")).toBe(1);
  });

  it("el detalle trae quién la anotó, si pidió adelanto, su cita original y los días adelantados, y el CSV lo exporta", async () => {
    const e = await escenario();
    const p = await e.paciente("Ana Paz");
    const nueva = await e.cita(p.id, "2030-06-20T10:00:00.000Z");
    await e.espera(p.id, { source: "asistente", forAppointmentStart: new Date("2030-06-25T10:00:00.000Z"), status: "cumplida", fulfilledAppointmentId: nueva.id, closedAt: new Date("2030-06-12T10:00:00.000Z") });
    const r = await informe(e);
    expect(r.detalle.total).toBe(1);
    const fila = r.detalle.filas[0];
    const col = (n: string) => fila[r.detalle.columnas.indexOf(n)];
    expect(col("Quién la anotó")).toBe("Asistente (WhatsApp)");
    expect(col("Pidió adelantar una cita")).toBe("Sí");
    expect(col("Su cita original")).toBe("2030-06-25 10:00");
    expect(col("Estado")).toBe("Tomó un lugar");
    expect(col("Días adelantados")).toBe(5);
    const csv = reportToCsv(r);
    expect(csv).toContain("Quién la anotó");
    expect(csv).toContain("Asistente (WhatsApp)");
  });
});
