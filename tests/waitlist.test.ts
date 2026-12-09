import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { purgeAuditForClinics } from "./helpers/audit";
import { describeWaitlistContext, SIN_LISTA_DE_ESPERA } from "../src/prompts/waitlist-context";
import { parseAgentResponse } from "../src/services/claude";
import { encryptToken } from "../src/services/crypto";
import {
  addWaitlistEntry,
  cancelWaitlistEntry,
  cancelWaitlistForPatients,
  entryAcceptsStart,
  expireWaitlist,
  listWaitlist,
  loadWaitlistContext,
  onSlotFreed,
  parseWaitlistWindow,
  settleWaitlistAfterBooking,
  WAITLIST_MAX_ACTIVE_PER_PATIENT,
  WAITLIST_MAX_OFFERS_PER_SLOT,
  type WaitlistDeps,
} from "../src/services/waitlist";

/**
 * La lista de espera: validar y anotar, buscar a quién avisarle cuando se libera un lugar, avisar a varios a la vez (gana quien confirme
 * primero) y cerrar lo que corresponde cuando alguien toma el lugar. El envío y el cálculo de huecos se inyectan: acá se prueba la regla,
 * no Meta ni la agenda (que tienen sus propias pruebas).
 */

const clinicIds: string[] = [];
const NOW = new Date("2030-06-17T08:00:00.000Z"); // lunes
const LUGAR_INICIO = new Date("2030-06-18T14:00:00.000Z"); // martes 14:00 (la clínica es UTC)
const LUGAR_FIN = new Date("2030-06-18T14:30:00.000Z");

async function clinica(opts?: { avisos?: boolean; conCatalogo?: boolean }) {
  const c = await prisma.clinic.create({
    data: {
      name: `Clínica espera ${Date.now()}-${Math.random()}`,
      whatsappPhoneNumberId: `we-${Date.now()}-${Math.random()}`,
      whatsappTokenEncrypted: encryptToken("test"),
      email: "test@example.com",
      timezone: "UTC",
      services: "x",
      waitlistOffersEnabled: opts?.avisos ?? true,
      professionals: { create: [{ name: "Dra. Uno" }, { name: "Dr. Dos" }] },
      rooms: { create: [{ name: "Sala 1" }] },
      ...(opts?.conCatalogo ? { serviceCatalog: { create: [{ name: "Limpieza", durationMinutes: 30 }] } } : {}),
    },
    include: { professionals: { orderBy: { name: "asc" } } },
  });
  clinicIds.push(c.id);
  return c;
}

async function paciente(clinicId: string, name: string, extra?: { phone?: string; optOut?: boolean }) {
  return prisma.patient.create({
    data: {
      clinicId,
      phone: extra?.phone ?? `5215${Math.floor(Math.random() * 1e8)}`,
      name,
      firstName: name.split(" ")[0],
      lastName: name.split(" ")[1] ?? null,
      outreachOptOut: extra?.optOut ?? false,
    },
  });
}

function esperarCon(clinic: { id: string; timezone: string }, patientId: string, input: Record<string, unknown> = {}) {
  return addWaitlistEntry({
    clinic,
    patientId,
    source: "panel",
    now: NOW,
    input: { serviceName: "Limpieza", ...input },
  });
}

/** Dependencias falsas: el hueco existe tal cual se liberó, y el envío se registra. */
function deps(opts?: { sinHueco?: Set<string>; envioFalla?: boolean }): { d: WaitlistDeps; enviados: Array<{ to: string; params: string[] }> } {
  const enviados: Array<{ to: string; params: string[] }> = [];
  const d: WaitlistDeps = {
    send: (async (_creds: unknown, to: string, _name: string, _lang: string, params: string[]) => {
      if (opts?.envioFalla) throw new Error("plantilla no aprobada");
      enviados.push({ to, params });
    }) as WaitlistDeps["send"],
    findSlots: (async (p: { patient: { id: string }; fromDateKey?: string }) => {
      if (opts?.sinHueco?.has(p.patient.id)) return { days: [], totalSlots: 0, durationMinutes: 30, blocker: null, restrictedToProfessionalId: null };
      return {
        days: [
          {
            dateKey: "2030-06-18",
            weekday: "martes",
            reason: null,
            exceptionReason: null,
            slots: [
              {
                start: LUGAR_INICIO,
                end: LUGAR_FIN,
                dateKey: "2030-06-18",
                time: "14:00",
                professionalId: "ignorado",
                professionalName: "x",
                professionalTitle: null,
                candidateProfessionalIds: ["__PROF__"],
                candidateProfessionals: [],
              },
            ],
          },
        ],
        totalSlots: 1,
        durationMinutes: 30,
        blocker: null,
        restrictedToProfessionalId: null,
      };
    }) as unknown as WaitlistDeps["findSlots"],
  };
  return { d, enviados };
}

/** Como el hueco falso nombra a `__PROF__`, se reemplaza por el profesional real de cada prueba. */
function depsPara(profId: string, opts?: Parameters<typeof deps>[0]) {
  const base = deps(opts);
  const original = base.d.findSlots;
  base.d.findSlots = (async (p: Parameters<typeof original>[0]) => {
    const r = await original(p);
    for (const day of r.days) for (const s of day.slots) s.candidateProfessionalIds = [profId];
    return r;
  }) as typeof original;
  return base;
}

afterAll(async () => {
  await purgeAuditForClinics(clinicIds);
  for (const clinicId of clinicIds) {
    await prisma.systemEvent.deleteMany({ where: { clinicId } });
    await prisma.conversationMessage.deleteMany({ where: { clinicId } });
    await prisma.waitlistOffer.deleteMany({ where: { clinicId } });
    await prisma.waitlistEntry.deleteMany({ where: { clinicId } });
    await prisma.appointment.deleteMany({ where: { clinicId } });
    await prisma.calendarBlock.deleteMany({ where: { clinicId } });
    await prisma.patient.deleteMany({ where: { clinicId } });
    await prisma.service.deleteMany({ where: { clinicId } });
    await prisma.professional.deleteMany({ where: { clinicId } });
    await prisma.room.deleteMany({ where: { clinicId } });
    await prisma.clinic.delete({ where: { id: clinicId } }).catch(() => undefined);
  }
});

describe("validación de la ventana", () => {
  it("por default vale desde hoy y por 60 días", () => {
    const r = parseWaitlistWindow({}, "UTC", NOW);
    expect(r).toMatchObject({ ok: true });
    if (r.ok) {
      expect(r.value.validFrom.toISOString().slice(0, 10)).toBe("2030-06-17");
      expect(r.value.validUntil.toISOString().slice(0, 10)).toBe("2030-08-16");
      expect(r.value.weekdays).toEqual([]);
      expect(r.value.timeFromMinute).toBeNull();
    }
  });

  it("acepta días, franja y nota válidos", () => {
    const r = parseWaitlistWindow({ validUntil: "2030-07-01", weekdays: [3, 1, 3], timeFrom: "15:00", timeTo: "19:00", note: " por la tarde " }, "UTC", NOW);
    expect(r).toMatchObject({ ok: true, value: { weekdays: [1, 3], timeFromMinute: 900, timeToMinute: 1140, note: "por la tarde" } });
  });

  it("rechaza lo inválido", () => {
    const malos = [
      { validUntil: "2030-02-31" }, // día que no existe
      { validUntil: "2030-06-01" }, // ya pasó
      { validFrom: "2030-07-10", validUntil: "2030-07-01" }, // hasta antes que desde
      { validUntil: "2031-12-01" }, // más allá del máximo de 180 días
      { weekdays: [7] },
      { weekdays: "lunes" },
      { timeFrom: "15:00" }, // franja a medias
      { timeFrom: "19:00", timeTo: "15:00" },
      { timeFrom: "25:00", timeTo: "26:00" },
      { note: "x".repeat(201) },
    ];
    for (const input of malos) expect(parseWaitlistWindow(input, "UTC", NOW)).toMatchObject({ ok: false, reason: "datos_invalidos" });
  });

  it("la franja puede llegar hasta las 24:00 (todo el resto del día)", () => {
    expect(parseWaitlistWindow({ timeFrom: "12:00", timeTo: "24:00" }, "UTC", NOW)).toMatchObject({ ok: true, value: { timeToMinute: 1440 } });
  });
});

describe("entryAcceptsStart: ¿le sirve un lugar que arranca a esta hora?", () => {
  const entry = (o: Partial<Parameters<typeof entryAcceptsStart>[0]> = {}) => ({
    validFrom: new Date("2030-06-17T00:00:00.000Z"),
    validUntil: new Date("2030-06-30T00:00:00.000Z"),
    weekdays: [] as number[],
    timeFromMinute: null,
    timeToMinute: null,
    ...o,
  });

  it("respeta la vigencia (los dos extremos incluidos)", () => {
    expect(entryAcceptsStart(entry(), new Date("2030-06-17T10:00:00.000Z"), "UTC")).toBe(true);
    expect(entryAcceptsStart(entry(), new Date("2030-06-30T23:00:00.000Z"), "UTC")).toBe(true);
    expect(entryAcceptsStart(entry(), new Date("2030-07-01T09:00:00.000Z"), "UTC")).toBe(false);
    expect(entryAcceptsStart(entry(), new Date("2030-06-16T09:00:00.000Z"), "UTC")).toBe(false);
  });

  it("respeta los días de la semana y la franja", () => {
    const martes = entry({ weekdays: [2], timeFromMinute: 900, timeToMinute: 1140 });
    expect(entryAcceptsStart(martes, new Date("2030-06-18T15:00:00.000Z"), "UTC")).toBe(true);
    expect(entryAcceptsStart(martes, new Date("2030-06-18T14:59:00.000Z"), "UTC")).toBe(false); // antes de la franja
    expect(entryAcceptsStart(martes, new Date("2030-06-18T19:00:00.000Z"), "UTC")).toBe(false); // la franja es [desde, hasta)
    expect(entryAcceptsStart(martes, new Date("2030-06-19T15:00:00.000Z"), "UTC")).toBe(false); // miércoles
  });

  it("calcula el día y la hora en la zona de la clínica, no en UTC", () => {
    // 02:00 UTC del martes es lunes a las 20:00 en México (UTC-6).
    const lunes = entry({ weekdays: [1] });
    expect(entryAcceptsStart(lunes, new Date("2030-06-18T02:00:00.000Z"), "America/Mexico_City")).toBe(true);
    expect(entryAcceptsStart(lunes, new Date("2030-06-18T02:00:00.000Z"), "UTC")).toBe(false);
  });
});

describe("anotar, ver y quitar", () => {
  it("anota a una persona y la ve en la lista", async () => {
    const c = await clinica();
    const p = await paciente(c.id, "Ana Paz");
    const r = await esperarCon(c, p.id, { weekdays: [2], timeFrom: "12:00", timeTo: "24:00", note: "prefiere por la tarde" });
    expect(r).toMatchObject({ ok: true, value: { actualizada: false, entry: { status: "activa", serviceName: "Limpieza", source: "panel" } } });

    const lista = await listWaitlist({ clinicId: c.id });
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({ patientName: "Ana Paz", serviceName: "Limpieza", weekdays: [2], timeFrom: "12:00", timeTo: "24:00", pendingOffers: 0 });
  });

  it("con catálogo, el servicio se elige de él (y usa su nombre); uno que no existe se rechaza", async () => {
    const c = await clinica({ conCatalogo: true });
    const p = await paciente(c.id, "Ana Paz");
    const ok = await esperarCon(c, p.id, { serviceName: "limpie" });
    expect(ok).toMatchObject({ ok: true, value: { entry: { serviceName: "Limpieza" } } });
    expect(await esperarCon(c, p.id, { serviceName: "Masaje" })).toMatchObject({ ok: false, reason: "servicio_no_encontrado" });
  });

  it("la misma espera otra vez se actualiza, no se duplica", async () => {
    const c = await clinica();
    const p = await paciente(c.id, "Ana Paz");
    const a = await esperarCon(c, p.id);
    const b = await esperarCon(c, p.id, { validUntil: "2030-07-15" });
    expect(b).toMatchObject({ ok: true, value: { actualizada: true } });
    if (a.ok && b.ok) expect(b.value.entry.id).toBe(a.value.entry.id);
    expect(await prisma.waitlistEntry.count({ where: { clinicId: c.id } })).toBe(1);
  });

  it("tiene un tope de esperas activas por persona", async () => {
    const c = await clinica();
    const p = await paciente(c.id, "Ana Paz");
    for (let i = 0; i < WAITLIST_MAX_ACTIVE_PER_PATIENT; i += 1) expect(await esperarCon(c, p.id, { serviceName: `Servicio ${i}` })).toMatchObject({ ok: true });
    expect(await esperarCon(c, p.id, { serviceName: "Otro" })).toMatchObject({ ok: false, reason: "demasiadas_esperas" });
  });

  it("no mezcla clínicas: el paciente y el profesional tienen que ser de esta clínica", async () => {
    const a = await clinica();
    const b = await clinica();
    const ajeno = await paciente(b.id, "Luis Mora");
    expect(await esperarCon(a, ajeno.id)).toMatchObject({ ok: false, reason: "paciente_no_encontrado" });
    const p = await paciente(a.id, "Ana Paz");
    expect(await esperarCon(a, p.id, { professionalId: b.professionals[0].id })).toMatchObject({ ok: false, reason: "profesional_no_encontrado" });
  });

  it("quitar cierra la espera y sus avisos pendientes; no se puede quitar dos veces", async () => {
    const c = await clinica();
    const p = await paciente(c.id, "Ana Paz");
    const r = await esperarCon(c, p.id);
    if (!r.ok) throw new Error("no se anotó");
    await prisma.waitlistOffer.create({
      data: { clinicId: c.id, entryId: r.value.entry.id, patientId: p.id, professionalId: c.professionals[0].id, slotStart: LUGAR_INICIO, slotEnd: LUGAR_FIN },
    });
    expect(await cancelWaitlistEntry({ clinicId: c.id, entryId: r.value.entry.id })).toMatchObject({ ok: true, value: { status: "cancelada" } });
    expect((await prisma.waitlistOffer.findFirstOrThrow({ where: { entryId: r.value.entry.id } })).outcome).toBe("vencida");
    expect(await cancelWaitlistEntry({ clinicId: c.id, entryId: r.value.entry.id })).toMatchObject({ ok: false, reason: "no_encontrado" });
    // Otra clínica no puede quitarla.
    const otra = await clinica();
    const r2 = await esperarCon(c, p.id, { serviceName: "Otro" });
    if (r2.ok) expect(await cancelWaitlistEntry({ clinicId: otra.id, entryId: r2.value.entry.id })).toMatchObject({ ok: false });
  });

  it("el asistente puede quitar todas las esperas de una persona, o solo las de un servicio", async () => {
    const c = await clinica();
    const p = await paciente(c.id, "Ana Paz");
    await esperarCon(c, p.id, { serviceName: "Limpieza" });
    await esperarCon(c, p.id, { serviceName: "Blanqueamiento" });
    expect(await cancelWaitlistForPatients({ clinicId: c.id, patientIds: [p.id], serviceName: "blanqueamiento" })).toBe(1);
    expect(await cancelWaitlistForPatients({ clinicId: c.id, patientIds: [p.id] })).toBe(1);
    expect(await listWaitlist({ clinicId: c.id })).toHaveLength(0);
  });

  it("la lista filtra por servicio, profesional y texto, y por default solo trae las activas", async () => {
    const c = await clinica();
    const [uno, dos] = c.professionals;
    const a = await paciente(c.id, "Ana Paz", { phone: "5215500000001" });
    const b = await paciente(c.id, "Luis Mora", { phone: "5215500000002" });
    await esperarCon(c, a.id, { serviceName: "Limpieza", professionalId: uno.id });
    const rb = await esperarCon(c, b.id, { serviceName: "Blanqueamiento", professionalId: dos.id });
    if (rb.ok) await cancelWaitlistEntry({ clinicId: c.id, entryId: rb.value.entry.id });

    expect(await listWaitlist({ clinicId: c.id })).toHaveLength(1);
    expect(await listWaitlist({ clinicId: c.id, status: "todas" })).toHaveLength(2);
    expect(await listWaitlist({ clinicId: c.id, service: "limp" })).toHaveLength(1);
    expect(await listWaitlist({ clinicId: c.id, professionalId: uno.id })).toHaveLength(1);
    expect(await listWaitlist({ clinicId: c.id, q: "luis", status: "todas" })).toHaveLength(1);
    expect(await listWaitlist({ clinicId: c.id, q: "5500000001" })).toHaveLength(1);
    expect(await listWaitlist({ clinicId: c.id, q: "zzz" })).toHaveLength(0);
  });

  it("anotar desde el asistente queda en la auditoría, sin datos de la persona", async () => {
    const c = await clinica();
    const p = await paciente(c.id, "Ana Paz");
    const r = await addWaitlistEntry({ clinic: c, patientId: p.id, source: "asistente", now: NOW, input: { serviceName: "Limpieza" } });
    if (!r.ok) throw new Error("no se anotó");
    const fila = await prisma.auditLog.findFirstOrThrow({ where: { clinicId: c.id, action: "waitlist.entry_add" } });
    expect(fila.origin).toBe("whatsapp");
    expect(fila.resourceId).toBe(r.value.entry.id);
    expect(JSON.stringify(fila)).not.toContain(p.phone);
    expect(JSON.stringify(fila)).not.toContain("Ana");
  });
});

describe("onSlotFreed: se libera un lugar", () => {
  it("avisa a varios a la vez por la plantilla, con los datos del lugar, y deja los avisos registrados", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const a = await paciente(c.id, "Ana Paz");
    const b = await paciente(c.id, "Luis Mora");
    await esperarCon(c, a.id);
    await esperarCon(c, b.id);
    const { d, enviados } = depsPara(prof);

    const r = await onSlotFreed({ clinicId: c.id, professionalId: prof, start: LUGAR_INICIO, end: LUGAR_FIN, now: NOW }, d);
    expect(r).toEqual({ ofrecidos: 2 });
    expect(enviados.map((e) => e.to).sort()).toEqual([a.phone, b.phone].sort());
    expect(enviados[0].params).toEqual(["Ana", "Limpieza", "18/06/2030", "14:00", c.name]);

    const ofertas = await prisma.waitlistOffer.findMany({ where: { clinicId: c.id } });
    expect(ofertas).toHaveLength(2);
    expect(ofertas.every((o) => o.outcome === "pendiente")).toBe(true);
    // El mensaje queda en el historial de cada conversación (para que el asistente sepa a qué responde).
    const hist = await prisma.conversationMessage.findMany({ where: { clinicId: c.id, patientPhone: a.phone } });
    expect(hist).toHaveLength(1);
    expect(hist[0].content).toContain("Hay uno disponible para Limpieza");
    // Auditoría del aviso: sin teléfono ni nombre.
    const aud = await prisma.auditLog.findMany({ where: { clinicId: c.id, action: "waitlist.offer_sent" } });
    expect(aud).toHaveLength(2);
    expect(JSON.stringify(aud)).not.toContain(a.phone);
  });

  it("no hace nada con los avisos apagados, aunque haya gente esperando", async () => {
    const c = await clinica({ avisos: false });
    const a = await paciente(c.id, "Ana Paz");
    await esperarCon(c, a.id);
    const { d, enviados } = depsPara(c.professionals[0].id);
    expect(await onSlotFreed({ clinicId: c.id, professionalId: c.professionals[0].id, start: LUGAR_INICIO, end: LUGAR_FIN, now: NOW }, d)).toEqual({
      ofrecidos: 0,
      motivo: "apagado",
    });
    expect(enviados).toHaveLength(0);
  });

  it("no le ofrece el lugar a quien lo liberó, ni a quien pidió que no lo contacten", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const quienCancelo = await paciente(c.id, "Ana Paz");
    const noContactar = await paciente(c.id, "Luis Mora", { optOut: true });
    const interesado = await paciente(c.id, "Eva Ríos");
    for (const p of [quienCancelo, noContactar, interesado]) await esperarCon(c, p.id);
    const { d, enviados } = depsPara(prof);
    const r = await onSlotFreed({ clinicId: c.id, professionalId: prof, start: LUGAR_INICIO, end: LUGAR_FIN, excludePatientIds: [quienCancelo.id], now: NOW }, d);
    expect(r.ofrecidos).toBe(1);
    expect(enviados[0].to).toBe(interesado.phone);
  });

  it("no le escribe a un paciente del chat de pruebas", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const prueba = await paciente(c.id, "Prueba Chat", { phone: "prueba:alguien" });
    await esperarCon(c, prueba.id);
    const { d, enviados } = depsPara(prof);
    expect((await onSlotFreed({ clinicId: c.id, professionalId: prof, start: LUGAR_INICIO, end: LUGAR_FIN, now: NOW }, d)).ofrecidos).toBe(0);
    expect(enviados).toHaveLength(0);
  });

  it("respeta el profesional pedido, los días y la franja", async () => {
    const c = await clinica();
    const [uno, dos] = c.professionals;
    const conOtro = await paciente(c.id, "Ana Paz");
    const otroDia = await paciente(c.id, "Luis Mora");
    const otraHora = await paciente(c.id, "Eva Ríos");
    const sirve = await paciente(c.id, "Rosa Gil");
    await esperarCon(c, conOtro.id, { professionalId: dos.id });
    await esperarCon(c, otroDia.id, { weekdays: [1] }); // el lugar es martes
    await esperarCon(c, otraHora.id, { timeFrom: "08:00", timeTo: "12:00" }); // el lugar es a las 14:00
    await esperarCon(c, sirve.id, { professionalId: uno.id, weekdays: [2], timeFrom: "12:00", timeTo: "24:00" });
    const { d, enviados } = depsPara(uno.id);
    const r = await onSlotFreed({ clinicId: c.id, professionalId: uno.id, start: LUGAR_INICIO, end: LUGAR_FIN, now: NOW }, d);
    expect(r.ofrecidos).toBe(1);
    expect(enviados[0].to).toBe(sirve.phone);
  });

  it("si ya tiene una cita del mismo servicio, solo le sirve un lugar más temprano", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const sala = (await prisma.room.findFirstOrThrow({ where: { clinicId: c.id } })).id;
    const antes = await paciente(c.id, "Ana Paz"); // su cita es DESPUÉS del lugar: le sirve
    const despues = await paciente(c.id, "Luis Mora"); // su cita es ANTES del lugar: no le sirve
    for (const [p, inicio] of [
      [antes, new Date("2030-06-25T10:00:00.000Z")],
      [despues, new Date("2030-06-18T09:00:00.000Z")],
    ] as const) {
      await prisma.appointment.create({
        data: { clinicId: c.id, patientId: p.id, professionalId: prof, roomId: sala, service: "Limpieza", startTime: inicio, endTime: new Date(inicio.getTime() + 1_800_000), status: "confirmado" },
      });
      await esperarCon(c, p.id);
    }
    const { d, enviados } = depsPara(prof);
    await onSlotFreed({ clinicId: c.id, professionalId: prof, start: LUGAR_INICIO, end: LUGAR_FIN, now: NOW }, d);
    expect(enviados.map((e) => e.to)).toEqual([antes.phone]);
  });

  it("solo avisa a quien de verdad podría agendar ese lugar (el cálculo de huecos manda)", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const sinLugar = await paciente(c.id, "Ana Paz");
    const conLugar = await paciente(c.id, "Luis Mora");
    await esperarCon(c, sinLugar.id);
    await esperarCon(c, conLugar.id);
    const { d, enviados } = depsPara(prof, { sinHueco: new Set([sinLugar.id]) });
    await onSlotFreed({ clinicId: c.id, professionalId: prof, start: LUGAR_INICIO, end: LUGAR_FIN, now: NOW }, d);
    expect(enviados.map((e) => e.to)).toEqual([conLugar.phone]);
  });

  it("avisa a lo sumo a WAITLIST_MAX_OFFERS_PER_SLOT personas, en orden de llegada", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const gente = [];
    for (let i = 0; i < WAITLIST_MAX_OFFERS_PER_SLOT + 2; i += 1) {
      const p = await paciente(c.id, `Persona${i} Prueba`);
      await esperarCon(c, p.id);
      gente.push(p);
      await new Promise((r) => setTimeout(r, 5)); // createdAt distintos
    }
    const { d, enviados } = depsPara(prof);
    const r = await onSlotFreed({ clinicId: c.id, professionalId: prof, start: LUGAR_INICIO, end: LUGAR_FIN, now: NOW }, d);
    expect(r.ofrecidos).toBe(WAITLIST_MAX_OFFERS_PER_SLOT);
    expect(enviados.map((e) => e.to)).toEqual(gente.slice(0, WAITLIST_MAX_OFFERS_PER_SLOT).map((p) => p.phone));
  });

  it("no le avisa dos veces del mismo lugar", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const a = await paciente(c.id, "Ana Paz");
    await esperarCon(c, a.id);
    const { d, enviados } = depsPara(prof);
    await onSlotFreed({ clinicId: c.id, professionalId: prof, start: LUGAR_INICIO, end: LUGAR_FIN, now: NOW }, d);
    await onSlotFreed({ clinicId: c.id, professionalId: prof, start: LUGAR_INICIO, end: LUGAR_FIN, now: NOW }, d);
    expect(enviados).toHaveLength(1);
    expect(await prisma.waitlistOffer.count({ where: { clinicId: c.id } })).toBe(1);
  });

  it("si el envío falla, libera la oferta, corta la tanda con UN evento y no lanza", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    for (const n of ["Ana Paz", "Luis Mora", "Eva Ríos"]) await esperarCon(c, (await paciente(c.id, n)).id);
    const { d } = depsPara(prof, { envioFalla: true });
    const r = await onSlotFreed({ clinicId: c.id, professionalId: prof, start: LUGAR_INICIO, end: LUGAR_FIN, now: NOW }, d);
    expect(r).toEqual({ ofrecidos: 0, motivo: "error" });
    expect(await prisma.waitlistOffer.count({ where: { clinicId: c.id } })).toBe(0);
    const eventos = await prisma.systemEvent.findMany({ where: { clinicId: c.id } });
    expect(eventos).toHaveLength(1);
    expect(eventos[0].message).toContain("lugar_disponible");
  });

  it("un lugar que ya pasó no se ofrece", async () => {
    const c = await clinica();
    const a = await paciente(c.id, "Ana Paz");
    await esperarCon(c, a.id);
    const { d, enviados } = depsPara(c.professionals[0].id);
    const r = await onSlotFreed({ clinicId: c.id, professionalId: c.professionals[0].id, start: new Date("2030-06-16T10:00:00.000Z"), end: new Date("2030-06-16T10:30:00.000Z"), now: NOW }, d);
    expect(r.motivo).toBe("ya_paso");
    expect(enviados).toHaveLength(0);
  });
});

describe("settleWaitlistAfterBooking: alguien tomó un lugar", () => {
  async function conDosAvisados() {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const sala = (await prisma.room.findFirstOrThrow({ where: { clinicId: c.id } })).id;
    const gana = await paciente(c.id, "Ana Paz");
    const llegaTarde = await paciente(c.id, "Luis Mora");
    const eGana = await esperarCon(c, gana.id);
    const eTarde = await esperarCon(c, llegaTarde.id);
    const { d } = depsPara(prof);
    await onSlotFreed({ clinicId: c.id, professionalId: prof, start: LUGAR_INICIO, end: LUGAR_FIN, now: NOW }, d);
    const cita = await prisma.appointment.create({
      data: { clinicId: c.id, patientId: gana.id, professionalId: prof, roomId: sala, service: "Limpieza", startTime: LUGAR_INICIO, endTime: LUGAR_FIN, status: "confirmado" },
    });
    return { c, prof, gana, llegaTarde, cita, eGana, eTarde };
  }

  it("cumple la espera de quien agendó, acepta su aviso y deja el de los demás como ocupado", async () => {
    const x = await conDosAvisados();
    await settleWaitlistAfterBooking({
      clinicId: x.c.id,
      timezone: "UTC",
      appointment: { id: x.cita.id, patientId: x.gana.id, professionalId: x.prof, startTime: LUGAR_INICIO, endTime: LUGAR_FIN, service: "Limpieza" },
    });
    if (!x.eGana.ok || !x.eTarde.ok) throw new Error("setup");
    const gana = await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: x.eGana.value.entry.id } });
    expect(gana).toMatchObject({ status: "cumplida", fulfilledAppointmentId: x.cita.id });
    expect((await prisma.waitlistOffer.findFirstOrThrow({ where: { patientId: x.gana.id } })).outcome).toBe("aceptada");
    // El que llega tarde sigue esperando, pero su aviso de ese lugar ya quedó ocupado.
    expect((await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: x.eTarde.value.entry.id } })).status).toBe("activa");
    expect((await prisma.waitlistOffer.findFirstOrThrow({ where: { patientId: x.llegaTarde.id } })).outcome).toBe("ocupada");
  });

  it("el que llega tarde ve en el contexto del asistente que YA SE OCUPÓ; el que ganó, no", async () => {
    const x = await conDosAvisados();
    await settleWaitlistAfterBooking({
      clinicId: x.c.id,
      timezone: "UTC",
      appointment: { id: x.cita.id, patientId: x.gana.id, professionalId: x.prof, startTime: LUGAR_INICIO, endTime: LUGAR_FIN, service: "Limpieza" },
    });
    const tarde = await loadWaitlistContext({ clinic: x.c, patients: [{ id: x.llegaTarde.id, name: "Luis Mora" }] });
    expect(tarde).toContain("YA SE OCUPÓ");
    expect(tarde).toContain("Luis Mora");
    expect(tarde).not.toContain("Ana Paz"); // nunca de otras personas
  });

  it("un lugar sin dueño todavía se ve como DISPONIBLE, y trae la cita que se cambiaría", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const sala = (await prisma.room.findFirstOrThrow({ where: { clinicId: c.id } })).id;
    const p = await paciente(c.id, "Ana Paz");
    const actual = await prisma.appointment.create({
      data: { clinicId: c.id, patientId: p.id, professionalId: prof, roomId: sala, service: "Limpieza", startTime: new Date("2030-06-25T10:00:00.000Z"), endTime: new Date("2030-06-25T10:30:00.000Z"), status: "confirmado" },
    });
    await esperarCon(c, p.id);
    const { d } = depsPara(prof);
    await onSlotFreed({ clinicId: c.id, professionalId: prof, start: LUGAR_INICIO, end: LUGAR_FIN, now: NOW }, d);
    const ctx = await loadWaitlistContext({ clinic: c, patients: [{ id: p.id, name: "Ana Paz" }] });
    expect(ctx).toContain("DISPONIBLE");
    expect(ctx).toContain(`id ${actual.id}`);
    expect(ctx).toContain("Esperas activas:");
  });

  it("agendar por su cuenta (sin aviso) también cierra su espera", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const sala = (await prisma.room.findFirstOrThrow({ where: { clinicId: c.id } })).id;
    const p = await paciente(c.id, "Ana Paz");
    const e = await esperarCon(c, p.id, { weekdays: [2] });
    const cita = await prisma.appointment.create({
      data: { clinicId: c.id, patientId: p.id, professionalId: prof, roomId: sala, service: "Limpieza", startTime: LUGAR_INICIO, endTime: LUGAR_FIN, status: "confirmado" },
    });
    await settleWaitlistAfterBooking({ clinicId: c.id, timezone: "UTC", appointment: { id: cita.id, patientId: p.id, professionalId: prof, startTime: LUGAR_INICIO, endTime: LUGAR_FIN, service: "Limpieza" } });
    if (e.ok) expect((await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: e.value.entry.id } })).status).toBe("cumplida");
  });

  it("una cita de otro servicio no cumple la espera", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const sala = (await prisma.room.findFirstOrThrow({ where: { clinicId: c.id } })).id;
    const p = await paciente(c.id, "Ana Paz");
    const e = await esperarCon(c, p.id, { serviceName: "Limpieza" });
    const cita = await prisma.appointment.create({
      data: { clinicId: c.id, patientId: p.id, professionalId: prof, roomId: sala, service: "Extracción", startTime: LUGAR_INICIO, endTime: LUGAR_FIN, status: "confirmado" },
    });
    await settleWaitlistAfterBooking({ clinicId: c.id, timezone: "UTC", appointment: { id: cita.id, patientId: p.id, professionalId: prof, startTime: LUGAR_INICIO, endTime: LUGAR_FIN, service: "Extracción" } });
    if (e.ok) expect((await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: e.value.entry.id } })).status).toBe("activa");
  });
});

describe("mantenimiento", () => {
  it("cierra las esperas cuya vigencia pasó y los avisos de lugares que ya pasaron", async () => {
    const c = await clinica();
    const p = await paciente(c.id, "Ana Paz");
    const vieja = await prisma.waitlistEntry.create({
      data: {
        clinicId: c.id, patientId: p.id, serviceName: "Limpieza", source: "panel",
        validFrom: new Date("2030-01-01T00:00:00.000Z"), validUntil: new Date("2030-01-10T00:00:00.000Z"),
      },
    });
    await prisma.waitlistOffer.create({
      data: { clinicId: c.id, entryId: vieja.id, patientId: p.id, professionalId: c.professionals[0].id, slotStart: new Date("2030-01-05T10:00:00.000Z"), slotEnd: new Date("2030-01-05T10:30:00.000Z") },
    });
    const r = await expireWaitlist(new Date("2030-06-17T00:00:00.000Z"));
    expect(r.esperas).toBeGreaterThanOrEqual(1);
    expect(r.ofertas).toBeGreaterThanOrEqual(1);
    expect((await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: vieja.id } })).status).toBe("vencida");
    expect((await prisma.waitlistOffer.findFirstOrThrow({ where: { entryId: vieja.id } })).outcome).toBe("vencida");
  });
});

describe("lo que ve el asistente", () => {
  it("sin esperas ni avisos dice que no hay nada", () => {
    expect(describeWaitlistContext([], [], "UTC")).toBe(SIN_LISTA_DE_ESPERA);
  });

  it("describe las esperas con su servicio, vigencia, días y franja", () => {
    const t = describeWaitlistContext(
      [{ personName: "Ana Paz", serviceName: "Limpieza", professionalLabel: "Dra. Uno", validUntil: "2030-07-01", weekdays: [1, 3], timeFrom: "15:00", timeTo: "19:00" }],
      [],
      "UTC"
    );
    expect(t).toContain("Ana Paz espera un lugar para Limpieza");
    expect(t).toContain("con Dra. Uno");
    expect(t).toContain("hasta el 01/07/2030");
    expect(t).toContain("solo lunes, miércoles");
    expect(t).toContain("entre las 15:00 y las 19:00");
  });

  it("un lugar ocupado o vencido NO trae instrucción de cambiar una cita", () => {
    const t = describeWaitlistContext(
      [],
      [{ personName: "Ana Paz", serviceName: "Limpieza", professionalLabel: "Dra. Uno", start: LUGAR_INICIO, state: "ocupada", currentAppointmentId: "abc" }],
      "UTC"
    );
    expect(t).toContain("YA SE OCUPÓ");
    expect(t).not.toContain("turno_a_modificar");
  });
});

describe("parseAgentResponse: campos de la lista de espera", () => {
  const base = {
    intent: "otro",
    respuesta_al_paciente: "Hola",
    requiere_horarios_disponibles: false,
    confirmacion_explicita: false,
    escalar_a_humano: false,
  };
  const parse = (extra: Record<string, unknown>) => parseAgentResponse(JSON.stringify({ ...base, ...extra }));

  it("son opcionales: que falten significa que no pasó nada", () => {
    expect(parse({})).toMatchObject({ lista_espera: null, espera_hasta: null, espera_franja: null });
  });

  it("acepta los valores conocidos y descarta el resto", () => {
    expect(parse({ lista_espera: "anotar", espera_hasta: "2030-07-01", espera_franja: "tarde" })).toMatchObject({
      lista_espera: "anotar",
      espera_hasta: "2030-07-01",
      espera_franja: "tarde",
    });
    expect(parse({ lista_espera: "borrar todo", espera_hasta: "pronto", espera_franja: "noche" })).toMatchObject({
      lista_espera: null,
      espera_hasta: null,
      espera_franja: null,
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Edición, cita original, bloqueos y vencimiento (2026-12-09)
// ---------------------------------------------------------------------------------------------------------------------
import { createManualBlocks, deleteManualBlock, updateManualBlock } from "../src/services/appointment-admin";
import { updateWaitlistEntry } from "../src/services/waitlist";

async function citaDe(c: { id: string; professionals: Array<{ id: string }> }, patientId: string, inicio: Date, service = "Limpieza", status: "confirmado" | "cancelado" | "atendido" = "confirmado") {
  const sala = (await prisma.room.findFirstOrThrow({ where: { clinicId: c.id } })).id;
  return prisma.appointment.create({
    data: { clinicId: c.id, patientId, professionalId: c.professionals[0].id, roomId: sala, service, startTime: inicio, endTime: new Date(inicio.getTime() + 1_800_000), status },
  });
}

describe("editar una espera", () => {
  it("cambia servicio, profesional, vigencia, días, franja y nota; la persona no cambia", async () => {
    const c = await clinica();
    const p = await paciente(c.id, "Ana Paz");
    const r = await esperarCon(c, p.id);
    if (!r.ok) throw new Error("setup");
    const e = await updateWaitlistEntry({
      clinic: c,
      entryId: r.value.entry.id,
      now: NOW,
      input: { serviceName: "Blanqueamiento", professionalId: c.professionals[1].id, validUntil: "2030-07-20", weekdays: [1, 2], timeFrom: "09:00", timeTo: "12:00", note: "solo mañanas" },
    });
    expect(e).toMatchObject({
      ok: true,
      value: { id: r.value.entry.id, patientId: p.id, serviceName: "Blanqueamiento", professionalId: c.professionals[1].id, weekdays: [1, 2], timeFromMinute: 540, timeToMinute: 720, note: "solo mañanas", status: "activa" },
    });
  });

  it("rechaza lo inválido, no edita una cerrada ni una de otra clínica", async () => {
    const c = await clinica();
    const otra = await clinica();
    const p = await paciente(c.id, "Ana Paz");
    const r = await esperarCon(c, p.id);
    if (!r.ok) throw new Error("setup");
    const id = r.value.entry.id;
    expect(await updateWaitlistEntry({ clinic: c, entryId: id, now: NOW, input: { serviceName: "Limpieza", validUntil: "2030-02-31" } })).toMatchObject({ ok: false, reason: "datos_invalidos" });
    expect(await updateWaitlistEntry({ clinic: c, entryId: id, now: NOW, input: { serviceName: "" } })).toMatchObject({ ok: false, reason: "datos_invalidos" });
    expect(await updateWaitlistEntry({ clinic: otra, entryId: id, now: NOW, input: { serviceName: "Limpieza" } })).toMatchObject({ ok: false, reason: "no_encontrado" });
    await cancelWaitlistEntry({ clinicId: c.id, entryId: id });
    expect(await updateWaitlistEntry({ clinic: c, entryId: id, now: NOW, input: { serviceName: "Limpieza" } })).toMatchObject({ ok: false, reason: "no_encontrado" });
  });

  it("al cambiar el servicio vuelve a calcular la cita que quiere adelantar", async () => {
    const c = await clinica();
    const p = await paciente(c.id, "Ana Paz");
    const limpieza = await citaDe(c, p.id, new Date("2030-06-25T10:00:00.000Z"), "Limpieza");
    const r = await esperarCon(c, p.id);
    if (!r.ok) throw new Error("setup");
    expect(r.value.entry.forAppointmentId).toBe(limpieza.id);
    const e = await updateWaitlistEntry({ clinic: c, entryId: r.value.entry.id, now: NOW, input: { serviceName: "Extracción" } });
    expect(e).toMatchObject({ ok: true, value: { forAppointmentId: null } });
  });
});

describe("la cita original: si llega y no se adelantó, la espera vence", () => {
  it("anota la cita que quiere adelantar al anotarse", async () => {
    const c = await clinica();
    const p = await paciente(c.id, "Ana Paz");
    const sin = await esperarCon(c, (await paciente(c.id, "Luis Mora")).id);
    expect(sin.ok && sin.value.entry.forAppointmentId).toBeNull();
    const cita = await citaDe(c, p.id, new Date("2030-06-25T10:00:00.000Z"));
    const r = await esperarCon(c, p.id);
    expect(r.ok && r.value.entry.forAppointmentId).toBe(cita.id);
    // También guarda cuándo era, para medir cuánto se adelantó aunque la cita se mueva después.
    expect(r.ok && r.value.entry.forAppointmentStart?.toISOString()).toBe("2030-06-25T10:00:00.000Z");
    const lista = await listWaitlist({ clinicId: c.id, q: "Ana" });
    expect(lista[0].forAppointmentAt).toBe("2030-06-25T10:00:00.000Z");
  });

  it("cuando llega la fecha de su cita sin adelantarse, queda vencida con ese motivo", async () => {
    const c = await clinica();
    const p = await paciente(c.id, "Ana Paz");
    await citaDe(c, p.id, new Date("2030-06-25T10:00:00.000Z"));
    const r = await esperarCon(c, p.id);
    if (!r.ok) throw new Error("setup");
    await expireWaitlist(new Date("2030-06-24T12:00:00.000Z"));
    expect((await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: r.value.entry.id } })).status).toBe("activa");

    const despues = await expireWaitlist(new Date("2030-06-25T10:30:00.000Z"));
    expect(despues.llegoSuCita).toBeGreaterThanOrEqual(1);
    expect(await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: r.value.entry.id } })).toMatchObject({ status: "vencida", closeReason: "llego_su_cita" });
    // Ya no figura entre las activas, pero se ve en el historial con su motivo.
    expect(await listWaitlist({ clinicId: c.id })).toHaveLength(0);
    expect((await listWaitlist({ clinicId: c.id, status: "vencida" }))[0].closeReason).toBe("llego_su_cita");
  });

  it("si la cita original se canceló, la espera sigue como una cualquiera (sin cita que adelantar)", async () => {
    const c = await clinica();
    const p = await paciente(c.id, "Ana Paz");
    const cita = await citaDe(c, p.id, new Date("2030-06-25T10:00:00.000Z"));
    const r = await esperarCon(c, p.id);
    if (!r.ok) throw new Error("setup");
    await prisma.appointment.update({ where: { id: cita.id }, data: { status: "cancelado" } });
    await expireWaitlist(new Date("2030-06-26T10:00:00.000Z"));
    expect(await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: r.value.entry.id } })).toMatchObject({ status: "activa", forAppointmentId: null });
  });

  it("si la cita se atendió o la espera pasó su vigencia, también vence (con su motivo)", async () => {
    const c = await clinica();
    const a = await paciente(c.id, "Ana Paz");
    const b = await paciente(c.id, "Luis Mora");
    const cita = await citaDe(c, a.id, new Date("2030-06-25T10:00:00.000Z"));
    const ra = await esperarCon(c, a.id);
    const rb = await esperarCon(c, b.id, { validUntil: "2030-06-20" });
    await prisma.appointment.update({ where: { id: cita.id }, data: { status: "atendido" } });
    await expireWaitlist(new Date("2030-06-27T10:00:00.000Z"));
    if (ra.ok) expect((await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: ra.value.entry.id } })).closeReason).toBe("llego_su_cita");
    if (rb.ok) expect(await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: rb.value.entry.id } })).toMatchObject({ status: "vencida", closeReason: "vigencia" });
  });

  it("no se le ofrece ningún lugar a quien ya llegó su cita original", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const p = await paciente(c.id, "Ana Paz");
    await citaDe(c, p.id, new Date("2030-06-18T09:00:00.000Z")); // su cita es ANTES del lugar
    await esperarCon(c, p.id);
    const { d, enviados } = depsPara(prof);
    await onSlotFreed({ clinicId: c.id, professionalId: prof, start: LUGAR_INICIO, end: LUGAR_FIN, now: NOW }, d);
    expect(enviados).toHaveLength(0);
  });
});

describe("el default: los avisos arrancan encendidos", () => {
  it("una clínica nueva tiene los avisos de la lista de espera prendidos", async () => {
    const c = await prisma.clinic.create({
      data: { name: `Clínica default ${Date.now()}`, whatsappPhoneNumberId: `wd-${Date.now()}-${Math.random()}`, whatsappTokenEncrypted: encryptToken("test"), email: "t@example.com", timezone: "UTC", services: "x" },
    });
    clinicIds.push(c.id);
    expect(c.waitlistOffersEnabled).toBe(true);
  });
});

describe("un bloqueo manual que se borra libera tiempo", () => {
  async function conBloqueo() {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const p = await paciente(c.id, "Ana Paz");
    await esperarCon(c, p.id);
    const bloqueos = await createManualBlocks({
      clinicId: c.id,
      timezone: "UTC",
      userId: "u1",
      professionalIds: [prof],
      date: "2030-06-18",
      startTime: "13:00",
      endTime: "16:00",
      title: "Reunión",
    } as never);
    if (!bloqueos.ok) throw new Error("no se creó el bloqueo");
    return { c, prof, p, bloqueo: bloqueos.blocks[0] };
  }

  it("al borrarlo se le avisa a quien esperaba, con el primer hueco que cabe dentro del bloqueo", async () => {
    const { c, prof, p, bloqueo } = await conBloqueo();
    const { d, enviados } = depsPara(prof);
    expect(await deleteManualBlock(c.id, bloqueo.id, d)).toEqual({ ok: true });
    expect(enviados).toHaveLength(1);
    expect(enviados[0].to).toBe(p.phone);
    expect(enviados[0].params.slice(2, 4)).toEqual(["18/06/2030", "14:00"]); // el hueco falso es martes 14:00, dentro de 13:00-16:00
  });

  it("al moverlo, el tiempo que dejó libre se ofrece", async () => {
    const { c, prof, p, bloqueo } = await conBloqueo();
    const { d, enviados } = depsPara(prof);
    const r = await updateManualBlock({ clinicId: c.id, timezone: "UTC", blockId: bloqueo.id, changes: { date: "2030-06-19" }, waitlist: d });
    expect(r.ok).toBe(true);
    expect(enviados.map((e) => e.to)).toEqual([p.phone]);
  });

  it("borrar uno que no existe no avisa a nadie", async () => {
    const c = await clinica();
    const { d, enviados } = depsPara(c.professionals[0].id);
    expect(await deleteManualBlock(c.id, "no-existe", d)).toEqual({ ok: false });
    expect(enviados).toHaveLength(0);
  });

  it("un bloqueo que ya había empezado ofrece solo lo que queda por delante", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const p = await paciente(c.id, "Ana Paz");
    await esperarCon(c, p.id);
    const { d, enviados } = depsPara(prof);
    // El bloqueo empezó el día 17 y termina el 19: desde "ahora" (lunes 17 a las 08:00) hasta el fin.
    const r = await onSlotFreed({ clinicId: c.id, professionalId: prof, start: new Date("2030-06-16T00:00:00.000Z"), end: new Date("2030-06-19T00:00:00.000Z"), now: NOW }, d);
    expect(r.ofrecidos).toBe(1);
    expect(enviados).toHaveLength(1);
  });

  it("un bloqueo largo no le manda a la misma persona un aviso por cada hueco", async () => {
    const c = await clinica();
    const prof = c.professionals[0].id;
    const p = await paciente(c.id, "Ana Paz");
    await esperarCon(c, p.id);
    const { d, enviados } = depsPara(prof);
    await onSlotFreed({ clinicId: c.id, professionalId: prof, start: new Date("2030-06-18T00:00:00.000Z"), end: new Date("2030-06-19T00:00:00.000Z"), now: NOW }, d);
    await onSlotFreed({ clinicId: c.id, professionalId: prof, start: new Date("2030-06-18T00:00:00.000Z"), end: new Date("2030-06-19T00:00:00.000Z"), now: NOW }, d);
    expect(enviados).toHaveLength(1);
  });
});
