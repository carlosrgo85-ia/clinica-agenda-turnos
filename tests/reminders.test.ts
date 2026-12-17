import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/db/client";
import { PLAN_FEATURES } from "../src/config/plan-features";
import { encryptToken } from "../src/services/crypto";

// Ningún WhatsApp sale de verdad: se registra cada plantilla que se habría mandado.
const sendTemplateMessage = vi.fn();
vi.mock("../src/services/whatsapp", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/whatsapp")>()),
  sendTemplateMessage: (...args: unknown[]) => sendTemplateMessage(...args),
}));

// Ningún correo sale de verdad: se registra cada recordatorio por correo que se habría mandado.
const sendPatientReminderEmail = vi.fn();
vi.mock("../src/services/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/email")>()),
  sendPatientReminderEmail: (...args: unknown[]) => sendPatientReminderEmail(...args),
}));

// Las pasadas recorren las clínicas activas: que sean solo las de este test, no las de la base de desarrollo.
const control = vi.hoisted(() => ({ ids: [] as string[], fallar: false }));
vi.mock("../src/repositories/clinics.repository", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/repositories/clinics.repository")>();
  return {
    ...original,
    listActiveClinics: async () => {
      if (control.fallar) throw new Error("base caída");
      return (await original.listActiveClinics()).filter((c) => control.ids.includes(c.id));
    },
  };
});

import { reminderDate, runReminderRound, sendRemindersForWindow } from "../src/jobs/daily-reminders";
import { runTwoHourReminders } from "../src/jobs/two-hour-reminders";

/**
 * Los recordatorios de 24 h y de 2 h. Si fallan, el paciente no recibe el aviso (o lo recibe a una hora
 * corrida, o dos veces), y desde afuera se ve igual que un bug de la plantilla. Contra el Postgres local:
 * docker compose up -d db
 */

const HORA = 3_600_000;
/** 10:20 UTC: la hora en punto es las 10:00. */
const AHORA = new Date("2030-06-12T10:20:00.000Z");
const BASE = new Date("2030-06-12T10:00:00.000Z").getTime();
const clinicIds: string[] = [];
const planIds: string[] = [];

async function crearClinica(options?: { timezone?: string; features?: string[]; active?: boolean; tokenRoto?: boolean; plantilla?: string }) {
  let planId: string | undefined;
  if (options?.features) {
    const plan = await prisma.plan.create({ data: { name: `Plan rec ${Date.now()}-${Math.random()}`, features: options.features } });
    planIds.push(plan.id);
    planId = plan.id;
  }
  const clinic = await prisma.clinic.create({
    data: {
      name: `Clínica rec ${Date.now()}-${Math.random()}`,
      whatsappPhoneNumberId: `rec-${Date.now()}-${Math.random()}`,
      whatsappTokenEncrypted: options?.tokenRoto ? "esto-no-se-puede-descifrar" : encryptToken("test"),
      email: "test@example.com",
      timezone: options?.timezone ?? "UTC",
      services: "x",
      active: options?.active ?? true,
      planId,
      ...(options?.plantilla ? { reminderTemplateName: options.plantilla } : {}),
      professionals: { create: [{ name: "Gómez" }] },
      rooms: { create: [{ name: "Sala 1" }] },
    },
    include: { professionals: true, rooms: true },
  });
  clinicIds.push(clinic.id);
  control.ids.push(clinic.id);
  return clinic;
}
type Clinica = Awaited<ReturnType<typeof crearClinica>>;

let telefono = 5491100000000;
async function cita(clinic: Clinica, startTime: Date, o?: { status?: "confirmado" | "cancelado" | "atendido"; nombre?: string | null; servicio?: string; email?: string | null }) {
  const patient = await prisma.patient.create({
    data: { clinicId: clinic.id, phone: String(telefono++), name: o?.nombre === undefined ? "María López" : o.nombre, email: o?.email ?? null },
  });
  return prisma.appointment.create({
    data: {
      clinicId: clinic.id, patientId: patient.id, professionalId: clinic.professionals[0].id, roomId: clinic.rooms[0].id,
      service: o?.servicio ?? "Limpieza", startTime, endTime: new Date(startTime.getTime() + 30 * 60_000), status: o?.status ?? "confirmado",
    },
    include: { patient: true },
  });
}
const creds = { token: "t", phoneNumberId: "p" };
const enviadosA = () => sendTemplateMessage.mock.calls.map((c) => c[1] as string);

beforeEach(() => {
  sendPatientReminderEmail.mockReset();
  sendPatientReminderEmail.mockResolvedValue(undefined);
  sendTemplateMessage.mockReset();
  sendTemplateMessage.mockResolvedValue(undefined);
  control.fallar = false;
});

afterEach(async () => {
  for (const id of clinicIds) {
    await prisma.systemEvent.deleteMany({ where: { clinicId: id } });
    await prisma.conversationMessage.deleteMany({ where: { clinicId: id } });
    await prisma.appointment.deleteMany({ where: { clinicId: id } });
    await prisma.patient.deleteMany({ where: { clinicId: id } });
    await prisma.room.deleteMany({ where: { clinicId: id } });
    await prisma.professional.deleteMany({ where: { clinicId: id } });
    await prisma.clinic.delete({ where: { id } });
  }
  for (const id of planIds) await prisma.plan.delete({ where: { id } });
  clinicIds.length = 0;
  planIds.length = 0;
  control.ids.length = 0;
});

describe("la ventana: quién recibe el recordatorio", () => {
  it("el primer mensaje sale a una hora FIJA (9:00 del día anterior), no «exactamente 24 h antes»: avisa a las citas de mañana, y a las de hoy con 3 h o más de margen", async () => {
    const c = await crearClinica();
    const maniana = await cita(c, new Date(BASE + 23.5 * HORA)); // 13/06 09:30
    const mananaTarde = await cita(c, new Date(BASE + 33 * HORA)); // 13/06 19:00: también le toca hoy a las 9:00
    const hoyTarde = await cita(c, new Date(BASE + 4 * HORA)); // 12/06 14:00: se agendó tarde, faltan 3 h 40 min
    await cita(c, new Date(BASE + 1 * HORA)); // 12/06 11:00: falta menos de 3 h, ya no vale la pena
    await cita(c, new Date(BASE + 14 * HORA + 24 * HORA)); // pasado mañana: todavía no es el día anterior

    const r = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA);

    expect(r).toEqual({ sent: 3, failed: 0 });
    expect(enviadosA().sort()).toEqual([maniana, mananaTarde, hoyTarde].map((x) => x.patient.phone).sort());
  });

  it("fuera del horario de la clínica (antes de las 8 o desde las 18) no se manda ningún recordatorio", async () => {
    const c = await crearClinica();
    await cita(c, new Date(BASE + 23.5 * HORA));
    const madrugada = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", new Date("2030-06-12T05:20:00.000Z"));
    const noche = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", new Date("2030-06-12T18:20:00.000Z"));
    expect(madrugada).toEqual({ sent: 0, failed: 0 });
    expect(noche).toEqual({ sent: 0, failed: 0 });
  });

  it("a quien acaba de agendar su cita (hace menos de 3 h) no se le pide confirmar de inmediato", async () => {
    const c = await crearClinica();
    const nueva = await cita(c, new Date(BASE + 23.5 * HORA));
    await prisma.appointment.update({ where: { id: nueva.id }, data: { createdAt: new Date(AHORA.getTime() - 30 * 60_000) } });
    expect(await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA)).toEqual({ sent: 0, failed: 0 });
    // Tres horas después ya se le pregunta.
    expect(await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", new Date(AHORA.getTime() + 3 * HORA))).toEqual({ sent: 1, failed: 0 });
  });

  it("una cita en punto recibe el de 2 h a exactamente 2 horas, no a 1", async () => {
    const c = await crearClinica();
    const enPunto = await cita(c, new Date(BASE + 2 * HORA)); // 12:00; la pasada de las 10:00 le avisa
    const a = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 2, "UTC", AHORA);
    const b = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 2, "UTC", new Date(BASE + HORA));
    expect(a.sent).toBe(1);
    expect(b.sent).toBe(0);
    expect(enviadosA()).toEqual([enPunto.patient.phone]);
  });

  it("el de 2 h avisa a quien tiene la cita entre 1 y 2 horas después", async () => {
    const c = await crearClinica();
    const dentro = await cita(c, new Date(BASE + 1.5 * HORA));
    await cita(c, new Date(BASE + 0.5 * HORA));
    await cita(c, new Date(BASE + 2.5 * HORA));
    await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 2, "UTC", AHORA);
    expect(enviadosA()).toEqual([dentro.patient.phone]);
  });

  it("dos pasadas seguidas empalman exacto: una cita en punto cae en UNA sola, sin hueco ni repetición", async () => {
    const c = await crearClinica();
    const enElLimite = await cita(c, new Date(BASE + 24 * HORA)); // empieza justo 24 h después de la hora en punto de la primera pasada

    const pasada1 = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", new Date(BASE + 5_000));
    const pasada2 = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", new Date(BASE + HORA + 40_000));

    // Una cita en punto recibe el aviso a EXACTAMENTE 24 h (la ventana es (from, to]); la pasada siguiente ya no la ve.
    expect(pasada1.sent).toBe(1);
    expect(pasada2.sent).toBe(0);
    expect(enviadosA()).toEqual([enElLimite.patient.phone]);
  });

  it("da lo mismo cuándo dentro de la hora arranca la pasada (10:00:00 o 10:59:59)", async () => {
    const c = await crearClinica();
    await cita(c, new Date(BASE + 23.5 * HORA));
    const a = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", new Date(BASE));
    const b = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", new Date(BASE + HORA - 1));
    // Cada pasada alcanza a la cita, pero el aviso sale UNA sola vez: la segunda ya la encuentra marcada.
    expect([a.sent, b.sent]).toEqual([1, 0]);
    expect(sendTemplateMessage).toHaveBeenCalledTimes(1);
  });

  it("con «sin notificaciones» en la ficha no sale NADA: ni WhatsApp ni correo; a los demás sí", async () => {
    const c = await crearClinica();
    const t = new Date(BASE + 23.5 * HORA);
    const silenciado = await cita(c, t, { email: "silencio@example.com" });
    await prisma.patient.update({ where: { id: silenciado.patientId }, data: { notificationsOff: true } });
    const normal = await cita(c, t, { email: "normal@example.com" });
    const r = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA, {
      clinicName: "Clínica", clinicEmail: "c@example.com", clinicAddress: null,
    });
    expect(r).toEqual({ sent: 1, failed: 0 });
    expect(enviadosA()).toEqual([normal.patient.phone]);
    expect(sendPatientReminderEmail).toHaveBeenCalledTimes(1);
    expect(sendPatientReminderEmail.mock.calls[0][0].to).toBe("normal@example.com");
  });

  it("solo las confirmadas: ni las canceladas ni las ya atendidas", async () => {
    const c = await crearClinica();
    const t = new Date(BASE + 23.5 * HORA);
    const vigente = await cita(c, t);
    await cita(c, t, { status: "cancelado" });
    await cita(c, t, { status: "atendido" });
    await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA);
    expect(enviadosA()).toEqual([vigente.patient.phone]);
  });

  it("solo las citas de ESA clínica", async () => {
    const a = await crearClinica();
    const b = await crearClinica();
    const t = new Date(BASE + 23.5 * HORA);
    const deA = await cita(a, t);
    await cita(b, t);
    await sendRemindersForWindow(a.id, creds, "recordatorio_turno", 24, "UTC", AHORA);
    expect(enviadosA()).toEqual([deA.patient.phone]);
  });
});

describe("no se avisa dos veces", () => {
  it("si el cron corre dos veces en la misma hora, el paciente recibe UN solo aviso", async () => {
    const c = await crearClinica();
    const a = await cita(c, new Date(BASE + 23.5 * HORA));
    const p1 = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA);
    const p2 = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA);
    expect([p1.sent, p2.sent]).toEqual([1, 0]);
    expect(enviadosA()).toEqual([a.patient.phone]);
    expect((await prisma.appointment.findUnique({ where: { id: a.id } }))!.reminder24SentAt).not.toBeNull();
  });

  it("dos pasadas a la vez (dos instancias) tampoco lo duplican", async () => {
    const c = await crearClinica();
    await cita(c, new Date(BASE + 23.5 * HORA));
    const [p1, p2] = await Promise.all([
      sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA),
      sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA),
    ]);
    expect(p1.sent + p2.sent).toBe(1);
    expect(sendTemplateMessage).toHaveBeenCalledTimes(1);
  });

  it("el de 24 h y el de 2 h son independientes: haber mandado uno no impide el otro", async () => {
    const c = await crearClinica();
    const a = await cita(c, new Date(BASE + 23.5 * HORA));
    await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA);
    // Más tarde, la misma cita está a 1,5 h.
    const r = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 2, "UTC", new Date(BASE + 22 * HORA));
    expect(r.sent).toBe(1);
    const f = (await prisma.appointment.findUnique({ where: { id: a.id } }))!;
    expect(f.reminder24SentAt).not.toBeNull();
    expect(f.reminder2hSentAt).not.toBeNull();
  });

  it("si el envío falla se libera la marca: un reintento sí lo manda", async () => {
    const c = await crearClinica();
    const a = await cita(c, new Date(BASE + 23.5 * HORA));
    sendTemplateMessage.mockRejectedValueOnce(new Error("Meta caído"));
    const fallo = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA);
    expect(fallo).toEqual({ sent: 0, failed: 1 });
    expect((await prisma.appointment.findUnique({ where: { id: a.id } }))!.reminder24SentAt).toBeNull();
    const reintento = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA);
    expect(reintento.sent).toBe(1);
  });
});

describe("lo que ve el paciente", () => {
  it("manda la plantilla con [nombre, fecha, hora, servicio], en español, con las credenciales y el nombre de la plantilla de la clínica", async () => {
    const c = await crearClinica();
    const a = await cita(c, new Date(BASE + 23.5 * HORA), { servicio: "Control" }); // mañana 09:30 UTC
    await sendRemindersForWindow(c.id, creds, "mi_plantilla", 24, "UTC", AHORA);
    expect(sendTemplateMessage).toHaveBeenCalledWith(creds, a.patient.phone, "mi_plantilla", "es", ["María López", "13/06/2030", "09:30", "Control", "Gómez"]);
  });

  it("la fecha y la hora son las de la clínica, no las del servidor: un paciente de México no ve la hora corrida", async () => {
    const c = await crearClinica({ timezone: "America/Mexico_City" }); // UTC-6 en junio
    await cita(c, new Date("2030-06-13T09:30:00.000Z")); // mañana; en México son las 03:30
    // 16:20 UTC son las 10:20 en México: dentro del horario de la clínica (a las 10:20 UTC allá serían las 4 de la madrugada).
    await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "America/Mexico_City", new Date("2030-06-12T16:20:00.000Z"));
    expect(sendTemplateMessage.mock.calls[0][4]).toEqual(["María López", "13/06/2030", "03:30", "Limpieza", "Gómez"]);
  });

  it("si en la clínica ya es otro día que en UTC, avisa el día de la clínica", async () => {
    const c = await crearClinica({ timezone: "America/Mexico_City" });
    // 02:30 UTC del 13 son las 20:30 del 12 en México: en UTC es otro día. A las 10:20 de México del 12 (16:20 UTC)
    // la cita es de esa misma tarde y el paciente tiene que ver la fecha de la clínica, no la de UTC.
    await cita(c, new Date("2030-06-13T02:30:00.000Z"));
    await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "America/Mexico_City", new Date("2030-06-12T16:20:00.000Z"));
    expect(sendTemplateMessage.mock.calls[0][4]).toEqual(["María López", "12/06/2030", "20:30", "Limpieza", "Gómez"]);
  });

  it("un paciente sin nombre recibe 'paciente'", async () => {
    const c = await crearClinica();
    await cita(c, new Date(BASE + 23.5 * HORA), { nombre: null });
    await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA);
    expect((sendTemplateMessage.mock.calls[0][4] as string[])[0]).toBe("paciente");
  });

  it("reminderDate da el formato de las plantillas (día/mes/año) en la fecha de la clínica", () => {
    expect(reminderDate(new Date("2030-06-13T09:30:00Z"), "UTC")).toBe("13/06/2030");
    expect(reminderDate(new Date("2030-06-13T03:30:00Z"), "America/Mexico_City")).toBe("12/06/2030");
  });
});

describe("cuando el envío falla", () => {
  it("un recordatorio que falla no frena a los demás pacientes, y se cuenta", async () => {
    const c = await crearClinica();
    const t = new Date(BASE + 23.5 * HORA);
    const a = await cita(c, t);
    const b = await cita(c, t);
    const d = await cita(c, t);
    sendTemplateMessage.mockImplementation(async (_c: unknown, to: string) => {
      if (to === b.patient.phone) throw new Error("Meta rechazó la plantilla");
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const r = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA);
      expect(r).toEqual({ sent: 2, failed: 1 });
    } finally {
      log.mockRestore();
    }
    expect(enviadosA().sort()).toEqual([a.patient.phone, b.patient.phone, d.patient.phone].sort());
  });

  it("la falla queda en Monitoreo con la plantilla y el motivo, pero sin el teléfono del paciente", async () => {
    const c = await crearClinica();
    const a = await cita(c, new Date(BASE + 23.5 * HORA));
    sendTemplateMessage.mockRejectedValueOnce(
      new Error(`WhatsApp devolvió 404 al enviar a ${a.patient.phone}: Template name does not exist in the translation`)
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA);
    } finally {
      log.mockRestore();
    }
    const eventos = await prisma.systemEvent.findMany({ where: { clinicId: c.id, kind: "whatsapp_envio" } });
    expect(eventos).toHaveLength(1);
    expect(eventos[0].message).toContain("recordatorio_turno");
    expect(eventos[0].message).toContain("Template name does not exist");
    expect(eventos[0].message).not.toContain(a.patient.phone as string);
  });
});

describe("la pasada sobre las clínicas", () => {
  it("el de 2 h solo lo reciben las clínicas cuyo plan lo incluye", async () => {
    const plus = await crearClinica({ features: [PLAN_FEATURES.REMINDER_2H] });
    const base = await crearClinica({ features: [] });
    const sinPlan = await crearClinica();
    const t = new Date(BASE + 1.5 * HORA);
    const dePlus = await cita(plus, t);
    await cita(base, t);
    await cita(sinPlan, t);

    await runTwoHourReminders(AHORA);

    expect(enviadosA()).toEqual([dePlus.patient.phone]);
  });

  it("usa el nombre de plantilla de cada clínica y su zona horaria", async () => {
    const c = await crearClinica({ features: [PLAN_FEATURES.REMINDER_2H], timezone: "America/Mexico_City", plantilla: "recordatorio_mx" });
    await cita(c, new Date(BASE + 1.5 * HORA)); // 11:30 UTC = 05:30 en México
    await runTwoHourReminders(AHORA);
    expect(sendTemplateMessage.mock.calls[0][2]).toBe("recordatorio_mx");
    expect((sendTemplateMessage.mock.calls[0][4] as string[])[2]).toBe("05:30");
  });

  it("el de 24 h alcanza a todas las clínicas activas, sin mirar el plan, y no a las dadas de baja", async () => {
    const a = await crearClinica();
    const b = await crearClinica({ features: [] });
    const baja = await crearClinica({ active: false });
    const t = new Date(BASE + 23.5 * HORA);
    const deA = await cita(a, t);
    const deB = await cita(b, t);
    await cita(baja, t);

    await runReminderRound({ job: "daily-reminders", hoursAhead: 24, now: AHORA });

    expect(enviadosA().sort()).toEqual([deA.patient.phone, deB.patient.phone].sort());
  });

  it("una clínica que falla se anota en Monitoreo y no deja sin recordatorio a las demás", async () => {
    const rota = await crearClinica({ tokenRoto: true }); // el token no se puede descifrar
    const sana = await crearClinica();
    const t = new Date(BASE + 23.5 * HORA);
    await cita(rota, t);
    const deSana = await cita(sana, t);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(runReminderRound({ job: "daily-reminders", hoursAhead: 24, now: AHORA })).resolves.toBeUndefined();
    } finally {
      log.mockRestore();
    }

    expect(enviadosA()).toEqual([deSana.patient.phone]);
    const eventos = await prisma.systemEvent.findMany({ where: { clinicId: rota.id, kind: "cron_error" } });
    expect(eventos).toHaveLength(1);
    expect(eventos[0].message).toContain("daily-reminders");
  });

  it("si falla incluso la consulta de las clínicas, no lanza (una promesa sin manejar mata el worker)", async () => {
    control.fallar = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(runReminderRound({ job: "daily-reminders", hoursAhead: 24, now: AHORA })).resolves.toBeUndefined();
      await expect(runTwoHourReminders(AHORA)).resolves.toBeUndefined();
    } finally {
      log.mockRestore();
    }
    expect(sendTemplateMessage).not.toHaveBeenCalled();
  });
});

describe("el recordatorio por correo: además del WhatsApp, a quien dio su correo", () => {
  const info = { clinicName: "Clínica Demo", clinicEmail: "clinica@x.test", clinicAddress: "Durango 33" };
  const ventana = new Date(BASE + 23.5 * HORA);

  it("a quien tiene correo le llega también por correo, con fecha, hora, servicio y los datos de la clínica", async () => {
    const c = await crearClinica();
    const a = await cita(c, ventana, { email: "maria@example.com", servicio: "Limpieza" });
    const r = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA, info);
    expect(r).toEqual({ sent: 1, failed: 0 });
    expect(sendPatientReminderEmail).toHaveBeenCalledTimes(1);
    expect(sendPatientReminderEmail.mock.calls[0][0]).toMatchObject({
      to: "maria@example.com", patientName: "María López", service: "Limpieza", hoursAhead: 24, ...info,
      fecha: reminderDate(a.startTime, "UTC"),
    });
  });

  it("quien no dio correo recibe solo el WhatsApp, y sin datos de la clínica no sale ningún correo", async () => {
    const c = await crearClinica();
    await cita(c, ventana);
    await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA, info);
    expect(sendPatientReminderEmail).not.toHaveBeenCalled();

    const c2 = await crearClinica();
    await cita(c2, ventana, { email: "x@example.com" });
    await sendRemindersForWindow(c2.id, creds, "recordatorio_turno", 24, "UTC", AHORA);
    expect(sendPatientReminderEmail).not.toHaveBeenCalled();
  });

  it("quien no tiene correo propio usa el del titular de su WhatsApp (la ficha más vieja de ese número)", async () => {
    const c = await crearClinica();
    const titular = await cita(c, new Date(BASE + 50 * HORA), { email: "titular@example.com" });
    const hija = await prisma.patient.create({ data: { clinicId: c.id, phone: titular.patient.phone, name: "Hija" } });
    await prisma.appointment.create({
      data: {
        clinicId: c.id, patientId: hija.id, professionalId: c.professionals[0].id, roomId: c.rooms[0].id,
        service: "Limpieza", startTime: ventana, endTime: new Date(ventana.getTime() + 30 * 60_000),
      },
    });
    await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA, info);
    expect(sendPatientReminderEmail.mock.calls.map((x) => x[0].to)).toEqual(["titular@example.com"]);
  });

  it("si falla el correo, el WhatsApp sale igual y la falla queda en Monitoreo sin la dirección", async () => {
    const c = await crearClinica();
    await cita(c, ventana, { email: "maria@example.com" });
    sendPatientReminderEmail.mockRejectedValueOnce(new Error("550 No such user maria@example.com"));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let r;
    try {
      r = await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA, info);
    } finally {
      log.mockRestore();
    }
    expect(r).toEqual({ sent: 1, failed: 0 });
    const ev = await prisma.systemEvent.findMany({ where: { clinicId: c.id, kind: "correo_envio" } });
    expect(ev).toHaveLength(1);
    expect(ev[0].message).toContain("[correo]");
    expect(ev[0].message).not.toContain("maria@example.com");
  });

  it("si falla el WhatsApp pero sale el correo, la marca NO se libera (el aviso ya llegó por un canal)", async () => {
    const c = await crearClinica();
    const a = await cita(c, ventana, { email: "maria@example.com" });
    sendTemplateMessage.mockRejectedValueOnce(new Error("Meta caído"));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA, info);
    } finally {
      log.mockRestore();
    }
    const fila = await prisma.appointment.findUniqueOrThrow({ where: { id: a.id } });
    expect(fila.reminder24SentAt).not.toBeNull();
  });

  it("si fallan los dos canales, la marca se libera para reintentar", async () => {
    const c = await crearClinica();
    const a = await cita(c, ventana, { email: "maria@example.com" });
    sendTemplateMessage.mockRejectedValueOnce(new Error("Meta caído"));
    sendPatientReminderEmail.mockRejectedValueOnce(new Error("SMTP caído"));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await sendRemindersForWindow(c.id, creds, "recordatorio_turno", 24, "UTC", AHORA, info);
    } finally {
      log.mockRestore();
    }
    const fila = await prisma.appointment.findUniqueOrThrow({ where: { id: a.id } });
    expect(fila.reminder24SentAt).toBeNull();
  });
});
