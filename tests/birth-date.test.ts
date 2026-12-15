import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db/client";
import { encryptToken } from "../src/services/crypto";
import { ageOn, parseBirthDate } from "../src/services/birth-date";
import { createPatient, updatePatient } from "../src/services/patient-admin";
import { analyzeRows, applyImport, interpretTable } from "../src/services/patient-import";
import { purgeAuditForClinics } from "./helpers/audit";

const HOY = "2030-06-17";
const clinicIds: string[] = [];
async function crearClinica() {
  const c = await prisma.clinic.create({
    data: { name: `Clínica nac ${Date.now()}-${Math.random()}`, whatsappPhoneNumberId: `nac-${Date.now()}-${Math.random()}`, whatsappTokenEncrypted: encryptToken("t"), email: "t@example.com", timezone: "UTC", services: "x" },
  });
  clinicIds.push(c.id);
  return c.id;
}
afterEach(async () => {
  await purgeAuditForClinics(clinicIds);
  for (const id of clinicIds) {
    await prisma.patient.deleteMany({ where: { clinicId: id } });
    await prisma.clinic.delete({ where: { id } });
  }
  clinicIds.length = 0;
});

describe("fecha de nacimiento: validación", () => {
  it("acepta una fecha real del pasado y rechaza futuras, anteriores a 1900, imposibles y basura", () => {
    expect(parseBirthDate("1990-12-15", HOY)?.toISOString().slice(0, 10)).toBe("1990-12-15");
    expect(parseBirthDate("2030-06-17", HOY)).not.toBeNull(); // nació hoy
    for (const mala of ["2030-06-18", "1899-12-31", "1990-02-31", "15/12/1990", "", null, 42]) expect(parseBirthDate(mala, HOY), String(mala)).toBeNull();
  });
  it("calcula la edad en años cumplidos", () => {
    expect(ageOn("1990-12-15", "2030-12-14")).toBe(39);
    expect(ageOn("1990-12-15", "2030-12-15")).toBe(40);
  });
});

describe("la ficha y el alta", () => {
  it("se carga en el alta, se edita y se borra desde la ficha; una fecha inválida se rechaza", async () => {
    const clinicId = await crearClinica();
    const mala = await createPatient({ clinicId, firstName: "Ana", lastName: "Pérez", phone: "5215512345678", birthDate: "2031-01-01", today: HOY });
    expect(mala).toMatchObject({ ok: false, reason: "fecha_nacimiento_invalida" });

    const r = await createPatient({ clinicId, firstName: "Ana", lastName: "Pérez", phone: "5215512345678", birthDate: "1990-12-15", today: HOY });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.birthDate?.toISOString().slice(0, 10)).toBe("1990-12-15");

    const cambiada = await updatePatient({ clinicId, patientId: r.value.id, changes: { birthDate: "1991-01-02", today: HOY } });
    expect(cambiada.ok).toBe(true);
    if (cambiada.ok) expect(cambiada.changedFields).toContain("birthDate");
    expect(await updatePatient({ clinicId, patientId: r.value.id, changes: { birthDate: "1850-01-01", today: HOY } })).toMatchObject({ ok: false, reason: "fecha_nacimiento_invalida" });
    const borrada = await updatePatient({ clinicId, patientId: r.value.id, changes: { birthDate: null, today: HOY } });
    expect(borrada.ok).toBe(true);
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: r.value.id } })).birthDate).toBeNull();
  });
});

describe("la migración", () => {
  it("detecta la columna con distintos títulos y la carga; una fecha inválida se descarta con aviso, sin inventar", async () => {
    const parsed = interpretTable([
      ["Paciente", "Celular", "Fecha de nacimiento", "Última visita"],
      ["Ana Pérez", "5215512345678", "15/12/1990", "14/03/2025"],
      ["Luis Gómez", "5215587654321", "31/02/1980", ""],
      ["Mario Díaz", "5215511112222", "", ""],
    ]);
    expect(parsed.detected.nacimiento).toBe("Fecha de nacimiento");
    const clinicId = await crearClinica();
    const a = await analyzeRows(clinicId, parsed.rows, { now: new Date("2030-06-17T10:00:00Z") });
    expect(a.warnings.filter((w) => w.warning === "nacimiento_descartada").map((w) => w.rowNumber)).toEqual([3]);
    await applyImport(clinicId, a, { columnas: [] });
    const nac = async (name: string) => (await prisma.patient.findFirstOrThrow({ where: { clinicId, name } })).birthDate?.toISOString().slice(0, 10) ?? null;
    expect(await nac("Ana Pérez")).toBe("1990-12-15");
    expect(await nac("Luis Gómez")).toBeNull();
    expect(await nac("Mario Díaz")).toBeNull();
  });
});

describe("qué le falta a la ficha", () => {
  it("avisa de la fecha de nacimiento, el correo y el WhatsApp (en una ficha sin número)", async () => {
    const { missingPatientData } = await import("../src/services/patient-completeness");
    expect(missingPatientData({ birthDate: null, email: null, phone: "5215512345678" })).toEqual(["fecha de nacimiento", "correo electrónico"]);
    expect(missingPatientData({ birthDate: new Date("1990-12-15"), email: "a@b.com", phone: "5215512345678" })).toEqual([]);
    expect(missingPatientData({ birthDate: new Date("1990-12-15"), email: "a@b.com", phone: "sin-whatsapp:abc" })).toEqual(["WhatsApp"]);
  });

  it("la ficha y la lista traen `datosFaltantes` y se vacía al completarlos", async () => {
    const { getPatientDetail } = await import("../src/services/patient-admin");
    const clinicId = await crearClinica();
    const r = await createPatient({ clinicId, firstName: "Ana", lastName: "Pérez", phone: "5215512345678", today: HOY });
    if (!r.ok) throw new Error("no se creó");
    const antes = await getPatientDetail({ clinicId, patientId: r.value.id });
    expect(antes.ok && antes.value.paciente.datosFaltantes).toEqual(["fecha de nacimiento", "correo electrónico"]);
    await updatePatient({ clinicId, patientId: r.value.id, changes: { birthDate: "1990-12-15", email: "ana@example.com", today: HOY } });
    const despues = await getPatientDetail({ clinicId, patientId: r.value.id });
    expect(despues.ok && despues.value.paciente.datosFaltantes).toEqual([]);
  });
});
