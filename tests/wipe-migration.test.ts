import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Red de seguridad sobre la migración `wipe_all_patients` (borra TODOS los pacientes y citas de la base donde se aplique). La migración ya se probó aplicándola con
 * `prisma migrate deploy` sobre una base de pruebas; esto evita que una edición posterior le agregue un borrado de más (profesionales, usuarios, clínicas…) o
 * le saque el paso que deja en cola la limpieza de los calendarios.
 */
const MIGRACIONES = ["20261210050000_wipe_all_patients", "20261211170000_wipe_all_patients_again", "20261215120000_wipe_all_patients_3", "20261216220000_wipe_all_patients_4"];

for (const nombre of MIGRACIONES) {
const sql = readFileSync(`prisma/migrations/${nombre}/migration.sql`, "utf8");
const sinComentarios = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe(`migración ${nombre}`, () => {
  it("borra exactamente las tablas de pacientes y citas, y nada más", () => {
    const borradas = [...sinComentarios.matchAll(/DELETE FROM "(\w+)"/g)].map((m) => m[1]).sort();
    expect(borradas).toEqual(
      ["Appointment", "CampaignLead", "ConversationMessage", "Escalation", "Package", "Patient", "PatientComment", "PendingInboundMessage", "WaitlistEntry", "WaitlistOffer"].sort()
    );
  });

  it("todos los borrados son totales (sin WHERE): es una limpieza completa, no parcial", () => {
    for (const m of sinComentarios.matchAll(/DELETE FROM "(\w+)"([^;]*);/g)) expect(m[2].includes("WHERE"), m[1]).toBe(false);
  });

  it("no hace nada más destructivo: ni DROP, ni TRUNCATE, ni borra clínicas, profesionales, usuarios o la auditoría", () => {
    expect(sinComentarios).not.toMatch(/\bDROP\s+(TABLE|COLUMN|SCHEMA|DATABASE)\b/i);
    expect(sinComentarios).not.toMatch(/\bTRUNCATE\b/i);
    for (const tabla of ["Clinic", "Professional", "Room", "Service", "User", "Role", "Campaign", "AuditLog", "CalendarBlock", "Plan"]) {
      expect(sinComentarios, tabla).not.toMatch(new RegExp(`DELETE FROM "${tabla}"`));
      expect(sinComentarios, tabla).not.toMatch(new RegExp(`UPDATE "${tabla}"`));
    }
  });

  it("antes de borrar deja en cola la limpieza de los calendarios (y la auditoría solo con cantidades)", () => {
    const iCola = sinComentarios.indexOf('INSERT INTO "PendingCalendarCleanup"');
    const iBorrado = sinComentarios.indexOf('DELETE FROM "Patient"');
    expect(iCola).toBeGreaterThan(-1);
    expect(iCola).toBeLessThan(iBorrado);
    // La cola no guarda nombres ni teléfonos.
    const insertCola = sinComentarios.slice(iCola, sinComentarios.indexOf(";", iCola));
    expect(insertCola).not.toMatch(/"name"|"phone"|"firstName"|"lastName"|"email"/);
    // La auditoría registra cantidades.
    expect(sinComentarios).toContain("'clinic.patients_cleanup'");
    expect(sinComentarios).toMatch(/jsonb_build_object\('pacientes'/);
  });
});
}
