import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { addMonthsToDateKey, backfillNextVisits } from "../src/services/next-visit-backfill";
import { purgeAuditForClinics } from "./helpers/audit";

const NOW = new Date("2030-06-17T10:00:00.000Z");
const clinicIds: string[] = [];

afterEach(async () => {
  await purgeAuditForClinics(clinicIds);
  for (const id of clinicIds) {
    await prisma.appointment.deleteMany({ where: { clinicId: id } });
    await prisma.patient.deleteMany({ where: { clinicId: id } });
    await prisma.professional.deleteMany({ where: { clinicId: id } });
    await prisma.room.deleteMany({ where: { clinicId: id } });
    await prisma.clinic.delete({ where: { id } });
  }
  clinicIds.length = 0;
});

describe("sumar meses a una fecha", () => {
  it("deja el último día del mes cuando el día no existe y cruza de año", () => {
    expect(addMonthsToDateKey("2030-08-31", 6)).toBe("2031-02-28");
    expect(addMonthsToDateKey("2030-01-31", 1)).toBe("2030-02-28");
    expect(addMonthsToDateKey("2028-08-31", 6)).toBe("2029-02-28");
    expect(addMonthsToDateKey("2030-11-15", 6)).toBe("2031-05-15");
  });
});

describe("cargar la próxima cita sugerida de los migrados", () => {
  async function escenario() {
    const c = await prisma.clinic.create({
      data: {
        name: `Clínica backfill ${Date.now()}-${Math.random()}`,
        whatsappPhoneNumberId: `bf-${Date.now()}-${Math.random()}`,
        whatsappTokenEncrypted: encryptToken("test"),
        email: "t@example.com",
        timezone: "UTC",
        services: "x",
        professionals: { create: [{ name: "Gómez" }] },
        rooms: { create: [{ name: "Sala 1" }] },
      },
      include: { professionals: true, rooms: true },
    });
    clinicIds.push(c.id);
    const mk = (phone: string, over: Record<string, unknown>) =>
      prisma.patient.create({ data: { clinicId: c.id, phone, name: `P ${phone}`, priorHistory: true, ...over } });
    const reciente = await mk("5215500000001", { priorLastVisitOn: new Date("2030-05-01T00:00:00Z") }); // + 6 = nov 2030
    const viejo = await mk("5215500000002", { priorLastVisitOn: new Date("2028-12-01T00:00:00Z") }); // + 6 = jun 2029: muy vencido
    const yaTiene = await mk("5215500000003", { priorLastVisitOn: new Date("2030-01-01T00:00:00Z"), suggestedNextVisitDate: new Date("2030-09-09T00:00:00Z") });
    const sinFecha = await mk("5215500000004", {});
    const conCita = await mk("5215500000005", { priorLastVisitOn: new Date("2030-02-01T00:00:00Z") });
    await prisma.appointment.create({
      data: { clinicId: c.id, patientId: conCita.id, professionalId: c.professionals[0].id, roomId: c.rooms[0].id, service: "x", startTime: new Date("2030-07-01T10:00:00Z"), endTime: new Date("2030-07-01T10:30:00Z") },
    });
    return { c, reciente, viejo, yaTiene, sinFecha, conCita };
  }

  it("la simulación no escribe nada y cuenta; --apply carga solo a quien corresponde, sin pisar", async () => {
    const e = await escenario();
    const sim = await backfillNextVisits({ clinicId: e.c.id, timezone: "UTC", months: 6, now: NOW });
    expect(sim).toEqual({ candidatos: 2, muyVencidos: 1, aplicados: 0 });
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: e.reciente.id } })).suggestedNextVisitDate).toBeNull();

    const real = await backfillNextVisits({ clinicId: e.c.id, timezone: "UTC", months: 6, apply: true, now: NOW });
    expect(real.aplicados).toBe(2);
    const dia = async (id: string) => (await prisma.patient.findUniqueOrThrow({ where: { id } })).suggestedNextVisitDate?.toISOString().slice(0, 10) ?? null;
    expect(await dia(e.reciente.id)).toBe("2030-11-01");
    expect(await dia(e.viejo.id)).toBe("2029-06-01");
    expect(await dia(e.yaTiene.id)).toBe("2030-09-09"); // no se pisa
    expect(await dia(e.sinFecha.id)).toBeNull(); // sin última visita no hay de dónde
    expect(await dia(e.conCita.id)).toBeNull(); // ya tiene actividad en el sistema

    const audit = await prisma.auditLog.findMany({ where: { clinicId: e.c.id, action: "patient.next_visit_backfill" } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0])).not.toContain("5215500000001");

    // Correrlo otra vez no cambia nada.
    expect((await backfillNextVisits({ clinicId: e.c.id, timezone: "UTC", apply: true, now: NOW })).aplicados).toBe(0);
  });

  it("rechaza un intervalo absurdo", async () => {
    const e = await escenario();
    await expect(backfillNextVisits({ clinicId: e.c.id, timezone: "UTC", months: 0 })).rejects.toThrow();
  });
});
