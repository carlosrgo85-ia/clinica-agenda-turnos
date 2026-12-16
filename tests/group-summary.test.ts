import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { buildGroupSummary, porcentaje, totalizar, type GroupSummaryRow } from "../src/services/group-summary";

/**
 * Resumen consolidado del grupo: solo totales y un comparativo por sede. Nunca una lista de pacientes.
 */

describe("totales (puro)", () => {
  const fila = (over: Partial<GroupSummaryRow>): GroupSummaryRow => ({
    clinicId: "c",
    clinicName: "C",
    citas: 0,
    atendidas: 0,
    canceladas: 0,
    no_asistieron: 0,
    sin_confirmar: 0,
    futuras: 0,
    tasa_cancelacion: null,
    ...over,
  });

  it("suma los conteos y recalcula la tasa con los totales, sin promediar porcentajes", () => {
    const t = totalizar([fila({ citas: 10, canceladas: 5 }), fila({ citas: 90, canceladas: 5 })]);
    expect(t.citas).toBe(100);
    expect(t.canceladas).toBe(10);
    // El promedio de 50 % y 5,6 % sería 27,8 %: la tasa del grupo es 10 %.
    expect(t.tasa_cancelacion).toBe(10);
  });

  it("sin citas la tasa es null, no 0", () => {
    expect(totalizar([]).tasa_cancelacion).toBeNull();
    expect(porcentaje(0, 0)).toBeNull();
    expect(porcentaje(1, 3)).toBe(33.3);
  });
});

describe("resumen del grupo contra la base", () => {
  const clinicIds: string[] = [];
  const groupIds: string[] = [];

  async function sede(groupId: string | null, nombre: string) {
    const c = await prisma.clinic.create({
      data: {
        name: `${nombre} ${Date.now()}-${Math.random()}`,
        whatsappPhoneNumberId: `gs-${Date.now()}-${Math.random()}`,
        whatsappTokenEncrypted: encryptToken("test"),
        email: "t@example.com",
        timezone: "UTC",
        services: "x",
        groupId,
        professionals: { create: [{ name: "Dra. Luna" }] },
        rooms: { create: [{ name: "Sala 1" }] },
      },
      include: { professionals: true, rooms: true },
    });
    clinicIds.push(c.id);
    return c;
  }

  async function cita(c: Awaited<ReturnType<typeof sede>>, hora: number, status: "confirmado" | "cancelado" | "atendido") {
    const patient = await prisma.patient.create({
      data: { clinicId: c.id, phone: `5215${Math.floor(Math.random() * 1e8)}`, name: "Nombre Secreto Del Paciente" },
    });
    return prisma.appointment.create({
      data: {
        clinicId: c.id,
        patientId: patient.id,
        professionalId: c.professionals[0].id,
        roomId: c.rooms[0].id,
        service: "Limpieza",
        startTime: new Date(`2030-06-17T${String(hora).padStart(2, "0")}:00:00.000Z`),
        endTime: new Date(`2030-06-17T${String(hora).padStart(2, "0")}:30:00.000Z`),
        status,
      },
    });
  }

  afterEach(async () => {
    await prisma.appointmentEvent.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.appointment.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.patient.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.professional.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.room.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.clinic.updateMany({ where: { id: { in: clinicIds } }, data: { groupId: null } });
    await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
    await prisma.clinicGroup.deleteMany({ where: { id: { in: groupIds } } });
    clinicIds.length = groupIds.length = 0;
  });

  const QUERY = { desde: "2030-06-17", hasta: "2030-06-17" };
  const AHORA = new Date("2030-06-18T12:00:00.000Z");

  it("suma las sedes, las compara y no trae nada de los pacientes", async () => {
    const g = await prisma.clinicGroup.create({ data: { name: `GS ${Math.random()}` } });
    groupIds.push(g.id);
    const a = await sede(g.id, "Sede A");
    const b = await sede(g.id, "Sede B");
    await cita(a, 10, "atendido");
    await cita(a, 11, "cancelado");
    await cita(b, 10, "atendido");
    await cita(b, 11, "atendido");

    const r = await buildGroupSummary({ clinicId: a.id, query: QUERY, canAccessClinic: () => true, now: AHORA });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const porNombre = Object.fromEntries(r.summary.sedes.map((s) => [s.clinicName.split(" ").slice(0, 2).join(" "), s]));
    expect(porNombre["Sede A"].citas).toBe(2);
    expect(porNombre["Sede A"].canceladas).toBe(1);
    expect(porNombre["Sede B"].citas).toBe(2);
    expect(r.summary.totales.citas).toBe(4);
    expect(r.summary.totales.canceladas).toBe(1);
    expect(r.summary.totales.tasa_cancelacion).toBe(25);
    expect(r.summary.periodo).toEqual({ desde: "2030-06-17", hasta: "2030-06-17" });

    // Nada de pacientes en la respuesta.
    const texto = JSON.stringify(r.summary);
    expect(texto).not.toContain("Nombre Secreto Del Paciente");
    expect(texto).not.toContain("5215");
  });

  it("solo incluye las sedes a las que el usuario accede", async () => {
    const g = await prisma.clinicGroup.create({ data: { name: `GS ${Math.random()}` } });
    groupIds.push(g.id);
    const a = await sede(g.id, "Sede A");
    const b = await sede(g.id, "Sede B");
    await cita(a, 10, "atendido");
    await cita(b, 10, "atendido");
    const r = await buildGroupSummary({ clinicId: a.id, query: QUERY, canAccessClinic: (id) => id === a.id, now: AHORA });
    expect(r.ok && r.summary.sedes.map((s) => s.clinicId)).toEqual([a.id]);
    expect(r.ok && r.summary.totales.citas).toBe(1);
    expect(r.ok && r.summary.notas.join(" ")).toContain("a las que tienes acceso");
  });

  it("una clínica sin grupo no tiene resumen; las fechas inválidas se rechazan", async () => {
    const suelta = await sede(null, "Sola");
    expect(await buildGroupSummary({ clinicId: suelta.id, query: {}, canAccessClinic: () => true })).toEqual({ ok: false, reason: "sin_grupo" });
    const g = await prisma.clinicGroup.create({ data: { name: `GS ${Math.random()}` } });
    groupIds.push(g.id);
    const a = await sede(g.id, "Sede A");
    const r = await buildGroupSummary({ clinicId: a.id, query: { desde: "2030-02-31" }, canAccessClinic: () => true });
    expect(r).toMatchObject({ ok: false, reason: "fechas_invalidas" });
  });
});
