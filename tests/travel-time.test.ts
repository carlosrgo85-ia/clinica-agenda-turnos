import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { checkAvailability, isProfessionalFree } from "../src/services/availability";
import {
  checkLink,
  expandByTravel,
  getGroupInfo,
  linkProfessionals,
  orderedPair,
  parseTravelMinutes,
  setTravelTimes,
  siblingBusyRanges,
  siblingConflict,
  travelMinutesBetween,
  unlinkProfessional,
} from "../src/services/professional-links";

/**
 * Un doctor en varias sedes del grupo: lo que tiene en una (más el traslado) lo ocupa en las otras.
 * Cada sede conserva su ficha; el vínculo solo dice que es la misma persona.
 */

describe("traslado (puro)", () => {
  it("el par es simétrico y misma sede = 0", () => {
    expect(orderedPair("b", "a")).toEqual(["a", "b"]);
    const o = new Map([["a|b", 45]]);
    expect(travelMinutesBetween("b", "a", o, 30)).toBe(45);
    expect(travelMinutesBetween("a", "c", o, 30)).toBe(30);
    expect(travelMinutesBetween("a", "a", o, 30)).toBe(0);
  });

  it("amplía el rango a cada lado", () => {
    const r = expandByTravel(new Date("2026-12-20T15:00:00Z"), new Date("2026-12-20T16:00:00Z"), 30);
    expect(r.start.toISOString()).toBe("2026-12-20T14:30:00.000Z");
    expect(r.end.toISOString()).toBe("2026-12-20T16:30:00.000Z");
  });

  it("valida los minutos: entero de 0 a 480", () => {
    expect(parseTravelMinutes(0)).toBe(0);
    expect(parseTravelMinutes(480)).toBe(480);
    expect(parseTravelMinutes(481)).toBeNull();
    expect(parseTravelMinutes(-1)).toBeNull();
    expect(parseTravelMinutes(1.5)).toBeNull();
    expect(parseTravelMinutes("30")).toBeNull();
  });
});

describe("doctor en varias sedes (contra la base)", () => {
  const clinicIds: string[] = [];
  const groupIds: string[] = [];

  async function clinica(groupId: string | null) {
    const c = await prisma.clinic.create({
      data: {
        name: `Sede ${Date.now()}-${Math.random()}`,
        whatsappPhoneNumberId: `trv-${Date.now()}-${Math.random()}`,
        whatsappTokenEncrypted: encryptToken("test"),
        email: "t@example.com",
        timezone: "UTC",
        services: "x",
        groupId,
        rooms: { create: [{ name: "Sala 1" }] },
        professionals: { create: [{ name: "Dra. Luna" }] },
      },
      include: { professionals: true, rooms: true },
    });
    clinicIds.push(c.id);
    return c;
  }

  async function escenario(defaultTravel = 30) {
    const group = await prisma.clinicGroup.create({ data: { name: `G ${Math.random()}`, defaultTravelMinutes: defaultTravel } });
    groupIds.push(group.id);
    const a = await clinica(group.id);
    const b = await clinica(group.id);
    const pa = a.professionals[0];
    const pb = b.professionals[0];
    const check = await checkLink({ clinicId: a.id, otherProfessionalId: pb.id, selfProfessionalId: pa.id, canAccessClinic: () => true });
    if (!check.ok) throw new Error(check.reason);
    await linkProfessionals({ selfProfessionalId: pa.id, otherProfessionalId: pb.id, groupId: group.id, otherPersonId: check.otherPersonId });
    return { group, a, b, pa, pb };
  }

  async function cita(clinicId: string, professionalId: string, roomId: string, start: string, minutes = 60) {
    const patient = await prisma.patient.create({ data: { clinicId, phone: `5215${Math.floor(Math.random() * 1e8)}`, name: "P" } });
    const s = new Date(start);
    return prisma.appointment.create({
      data: {
        clinicId,
        patientId: patient.id,
        professionalId,
        roomId,
        service: "x",
        startTime: s,
        endTime: new Date(s.getTime() + minutes * 60_000),
        status: "confirmado",
      },
    });
  }

  afterEach(async () => {
    await prisma.appointment.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.patient.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.professional.updateMany({ where: { clinicId: { in: clinicIds } }, data: { personId: null } });
    await prisma.professional.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.room.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.professionalPerson.deleteMany({ where: { groupId: { in: groupIds } } });
    await prisma.clinicTravelTime.deleteMany({ where: { groupId: { in: groupIds } } });
    await prisma.clinic.updateMany({ where: { id: { in: clinicIds } }, data: { groupId: null } });
    await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
    await prisma.clinicGroup.deleteMany({ where: { id: { in: groupIds } } });
    clinicIds.length = groupIds.length = 0;
  });

  it("una cita en la sede B ocupa al doctor en la A, con el traslado a cada lado", async () => {
    const { a, b, pa, pb } = await escenario(30);
    await cita(b.id, pb.id, b.rooms[0].id, "2026-12-21T15:00:00Z", 60); // 15:00–16:00 en B

    // 14:30–15:00 en A cae dentro del traslado previo (30 min): ocupado.
    const dentro = await siblingConflict(pa.id, new Date("2026-12-21T14:00:00Z"), new Date("2026-12-21T14:45:00Z"));
    expect(dentro).not.toBeNull();
    expect(dentro?.clinicName).toBe(b.name);
    // 16:30 en adelante: ya llega.
    expect(await siblingConflict(pa.id, new Date("2026-12-21T16:30:00Z"), new Date("2026-12-21T17:00:00Z"))).toBeNull();
    // Antes del traslado previo: libre.
    expect(await siblingConflict(pa.id, new Date("2026-12-21T13:00:00Z"), new Date("2026-12-21T14:30:00Z"))).toBeNull();

    // La decisión del asistente (regla dura) y el «primer profesional libre» lo respetan.
    const r = await checkAvailability({
      clinicId: a.id,
      professionalId: pa.id,
      start: new Date("2026-12-21T16:00:00Z"),
      end: new Date("2026-12-21T16:30:00Z"),
    });
    expect(r.available).toBe(false);
    expect(r.reason).toBe("profesional_ocupado_otra_sede");
    expect(await isProfessionalFree(a.id, pa.id, new Date("2026-12-21T16:00:00Z"), new Date("2026-12-21T16:30:00Z"))).toBe(false);
    expect(await isProfessionalFree(a.id, pa.id, new Date("2026-12-21T17:00:00Z"), new Date("2026-12-21T17:30:00Z"))).toBe(true);
  });

  it("no hay margen entre citas de la MISMA sede (solo el solape de siempre)", async () => {
    const { a, pa } = await escenario(30);
    await cita(a.id, pa.id, a.rooms[0].id, "2026-12-21T15:00:00Z", 60);
    expect(await siblingBusyRanges({ professionalId: pa.id, rangeStart: new Date("2026-12-21T00:00:00Z"), rangeEnd: new Date("2026-12-22T00:00:00Z") })).toEqual([]);
  });

  it("el traslado de un par pisa al del grupo y es simétrico", async () => {
    const { group, a, b, pa, pb } = await escenario(30);
    await cita(b.id, pb.id, b.rooms[0].id, "2026-12-21T15:00:00Z", 60);
    expect((await setTravelTimes(group.id, { pairs: [{ clinicAId: b.id, clinicBId: a.id, minutes: 90 }] })).ok).toBe(true);
    // Con 90 min, a las 17:00 todavía no llega (16:00 + 90 = 17:30).
    expect(await siblingConflict(pa.id, new Date("2026-12-21T17:00:00Z"), new Date("2026-12-21T17:15:00Z"))).not.toBeNull();
    // Y al revés: una cita en A bloquea a B con el mismo margen.
    await cita(a.id, pa.id, a.rooms[0].id, "2026-12-22T10:00:00Z", 60);
    expect(await siblingConflict(pb.id, new Date("2026-12-22T12:00:00Z"), new Date("2026-12-22T12:15:00Z"))).not.toBeNull();
    // Borrar el par vuelve al valor del grupo.
    await setTravelTimes(group.id, { pairs: [{ clinicAId: a.id, clinicBId: b.id, minutes: null }] });
    expect(await siblingConflict(pa.id, new Date("2026-12-21T17:00:00Z"), new Date("2026-12-21T17:15:00Z"))).toBeNull();
  });

  it("una cita cancelada no ocupa; sin vínculo no hay efecto", async () => {
    const { b, pa, pb } = await escenario(30);
    const c = await cita(b.id, pb.id, b.rooms[0].id, "2026-12-21T15:00:00Z", 60);
    await prisma.appointment.update({ where: { id: c.id }, data: { status: "cancelado" } });
    expect(await siblingConflict(pa.id, new Date("2026-12-21T15:00:00Z"), new Date("2026-12-21T15:30:00Z"))).toBeNull();

    const suelta = await clinica(null);
    expect(await siblingBusyRanges({ professionalId: suelta.professionals[0].id, rangeStart: new Date("2026-12-21T00:00:00Z"), rangeEnd: new Date("2026-12-22T00:00:00Z") })).toEqual([]);
  });

  it("reglas del vínculo: mismo grupo, otra sede, sin duplicar la ficha en la misma clínica, acceso", async () => {
    const { group, a, b, pa, pb } = await escenario();
    const c = await clinica(group.id);
    // Ya vinculado: no se puede vincular de nuevo la misma ficha.
    expect((await checkLink({ clinicId: a.id, otherProfessionalId: c.professionals[0].id, selfProfessionalId: pa.id, canAccessClinic: () => true }))).toEqual({ ok: false, reason: "ya_vinculado" });
    // Esa persona ya tiene ficha en A: otra ficha de A no se puede vincular con ella.
    const otraEnA = await prisma.professional.create({ data: { clinicId: a.id, name: "Otro" } });
    expect(await checkLink({ clinicId: a.id, otherProfessionalId: pb.id, selfProfessionalId: otraEnA.id, canAccessClinic: () => true })).toEqual({ ok: false, reason: "ya_tiene_ficha_en_esta_sede" });
    // Misma clínica.
    expect(await checkLink({ clinicId: a.id, otherProfessionalId: otraEnA.id, selfProfessionalId: pa.id, canAccessClinic: () => true })).toEqual({ ok: false, reason: "misma_clinica" });
    // Sin acceso a la otra sede.
    expect(await checkLink({ clinicId: a.id, otherProfessionalId: c.professionals[0].id, selfProfessionalId: otraEnA.id, canAccessClinic: (id) => id === a.id })).toEqual({ ok: false, reason: "sin_acceso" });
    // Otro grupo.
    const g2 = await prisma.clinicGroup.create({ data: { name: `G2 ${Math.random()}` } });
    groupIds.push(g2.id);
    const ajena = await clinica(g2.id);
    expect(await checkLink({ clinicId: a.id, otherProfessionalId: ajena.professionals[0].id, selfProfessionalId: otraEnA.id, canAccessClinic: () => true })).toEqual({ ok: false, reason: "otro_grupo" });
    // La base impide dos fichas de la misma persona en una clínica.
    const person = (await prisma.professional.findUnique({ where: { id: pb.id } }))!.personId!;
    await expect(prisma.professional.update({ where: { id: otraEnA.id }, data: { personId: person } })).rejects.toThrow();
    void b;
  });

  it("quitar el vínculo deja a la persona sin vínculo cuando queda una sola ficha", async () => {
    const { a, pa, pb } = await escenario();
    expect(await unlinkProfessional(a.id, pa.id)).toBe(true);
    const [x, y] = await Promise.all([prisma.professional.findUnique({ where: { id: pa.id } }), prisma.professional.findUnique({ where: { id: pb.id } })]);
    expect(x?.personId).toBeNull();
    expect(y?.personId).toBeNull();
    expect(await unlinkProfessional(a.id, pa.id)).toBe(false);
  });

  it("getGroupInfo: candidatos solo de sedes accesibles y vínculos de esta ficha", async () => {
    const { group, a, b, pa } = await escenario();
    const c = await clinica(group.id);
    const todo = await getGroupInfo(a.id, () => true);
    expect(todo?.candidates.map((x) => x.clinicName).sort()).toEqual([b.name, c.name].sort());
    expect(todo?.links[pa.id]).toEqual([b.name]);
    // La doctora de B ya tiene ficha en A (es la misma persona): no se ofrece para vincular otra vez.
    expect(todo?.candidates.find((x) => x.clinicName === b.name)?.linkedHere).toBe(true);
    expect(todo?.candidates.find((x) => x.clinicName === c.name)?.linkedHere).toBe(false);
    const solo = await getGroupInfo(a.id, (id) => id === a.id);
    expect(solo?.candidates).toEqual([]);
    expect(await getGroupInfo((await clinica(null)).id, () => true)).toBeNull();
  });

  it("validación de setTravelTimes", async () => {
    const { group, a } = await escenario();
    expect(await setTravelTimes(group.id, { defaultMinutes: 600 })).toEqual({ ok: false, reason: "minutos_invalidos" });
    expect(await setTravelTimes(group.id, { pairs: [{ clinicAId: a.id, clinicBId: "otra", minutes: 10 }] })).toEqual({ ok: false, reason: "sede_ajena" });
    expect((await setTravelTimes(group.id, { defaultMinutes: 45 })).ok).toBe(true);
    expect((await prisma.clinicGroup.findUnique({ where: { id: group.id } }))?.defaultTravelMinutes).toBe(45);
  });
});
