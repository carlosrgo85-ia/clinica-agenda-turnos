import { afterEach, describe, expect, it } from "vitest";
import { purgeAuditForClinics } from "./helpers/audit";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { setPatientEmail } from "../src/repositories/patients.repository";
import { updatePatient } from "../src/services/patient-admin";
import { emailForReminder } from "../src/jobs/daily-reminders";

const clinicIds: string[] = [];
async function clinica() {
  const c = await prisma.clinic.create({
    data: { name: `Clínica correo ${Date.now()}-${Math.random()}`, whatsappPhoneNumberId: `pe-${Date.now()}-${Math.random()}`, whatsappTokenEncrypted: encryptToken("t"), email: "t@x.test", timezone: "UTC", services: "x" },
  });
  clinicIds.push(c.id);
  return c;
}
afterEach(async () => {
  await purgeAuditForClinics(clinicIds);
  for (const id of clinicIds) {
    await prisma.patient.deleteMany({ where: { clinicId: id } });
    await prisma.clinic.delete({ where: { id } });
  }
  clinicIds.length = 0;
});

describe("setPatientEmail", () => {
  it("guarda, reemplaza y quita; ignora lo vacío; rechaza lo inválido sin tocar nada", async () => {
    const c = await clinica();
    const p = await prisma.patient.create({ data: { clinicId: c.id, phone: "5215500000001", name: "Ana López" } });

    expect(await setPatientEmail({ patient: p, raw: "Ana@Example.com" })).toEqual({ estado: "guardado", email: "ana@example.com", reemplazo: false });
    const p2 = await prisma.patient.findUniqueOrThrow({ where: { id: p.id } });
    expect(p2.email).toBe("ana@example.com");

    expect(await setPatientEmail({ patient: p2, raw: "ana@example.com" })).toEqual({ estado: "sin_cambios" });
    expect(await setPatientEmail({ patient: p2, raw: "ana@gmial.com" })).toEqual({ estado: "invalido", texto: "ana@gmial.com", sugerencia: "ana@gmail.com" });
    expect(await setPatientEmail({ patient: p2, raw: "   " })).toBeNull();
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: p.id } })).email).toBe("ana@example.com");

    expect(await setPatientEmail({ patient: p2, raw: "otra@example.com" })).toEqual({ estado: "guardado", email: "otra@example.com", reemplazo: true });
    const p3 = await prisma.patient.findUniqueOrThrow({ where: { id: p.id } });
    expect(await setPatientEmail({ patient: p3, quitar: true })).toEqual({ estado: "quitado" });
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: p.id } })).email).toBeNull();
    expect(await setPatientEmail({ patient: { ...p3, email: null }, quitar: true })).toEqual({ estado: "sin_cambios" });
  });

  it("no toca la ficha de otra clínica", async () => {
    const a = await clinica();
    const b = await clinica();
    const ajena = await prisma.patient.create({ data: { clinicId: b.id, phone: "5215500000002", name: "Otra" } });
    await setPatientEmail({ patient: { id: ajena.id, clinicId: a.id, email: null }, raw: "x@example.com" });
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: ajena.id } })).email).toBeNull();
  });
});

describe("el correo en la ficha del panel", () => {
  it("se carga validado, se borra con vacío, y un correo inválido se rechaza", async () => {
    const c = await clinica();
    const p = await prisma.patient.create({ data: { clinicId: c.id, phone: "5215500000003", name: "Ana López" } });

    const ok = await updatePatient({ clinicId: c.id, patientId: p.id, changes: { email: " Ana@Example.com " } });
    expect(ok.ok && ok.value.email).toBe("ana@example.com");
    expect(ok.ok && ok.changedFields).toEqual(["email"]);

    const mal = await updatePatient({ clinicId: c.id, patientId: p.id, changes: { email: "no-es-un-correo" } });
    expect(mal).toMatchObject({ ok: false, reason: "correo_invalido" });

    const sin = await updatePatient({ clinicId: c.id, patientId: p.id, changes: { email: "" } });
    expect(sin.ok && sin.value.email).toBeNull();
  });
});

describe("emailForReminder", () => {
  it("el propio, o el del titular del número, o ninguno", async () => {
    const c = await clinica();
    const titular = await prisma.patient.create({ data: { clinicId: c.id, phone: "5215500000004", name: "Papá", email: "papa@example.com" } });
    const hija = await prisma.patient.create({ data: { clinicId: c.id, phone: titular.phone, name: "Hija" } });
    const otra = await prisma.patient.create({ data: { clinicId: c.id, phone: "5215500000005", name: "Sola" } });
    expect(await emailForReminder(c.id, titular)).toBe("papa@example.com");
    expect(await emailForReminder(c.id, hija)).toBe("papa@example.com");
    expect(await emailForReminder(c.id, { ...hija, email: "hija@example.com" })).toBe("hija@example.com");
    expect(await emailForReminder(c.id, otra)).toBeNull();
  });
});
