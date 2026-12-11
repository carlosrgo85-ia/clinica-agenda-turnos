/**
 * Carga la «próxima cita sugerida» de los pacientes MIGRADOS a partir de su última visita (la del Excel): última visita + N meses.
 * Ver `src/services/next-visit-backfill.ts`. Por defecto es una SIMULACIÓN; para cargar de verdad, --apply.
 *
 *   npx tsx scripts/suggest-next-visits.ts --clinic <clinicId>                     # simulación, con el intervalo de la clínica (6 meses por defecto)
 *   npx tsx scripts/suggest-next-visits.ts --clinic <clinicId> --months 6 --apply
 *
 * No manda ningún mensaje: solo carga la fecha. El contacto por próxima cita (apagado por defecto, plan Plus, plantilla `proximo_control`
 * aprobada) es quien les escribe, y a los que llevan más de un año sin venir los contacta de a poco (tope diario por clínica, 15 por defecto).
 * Antes de --apply en producción: respaldo de la base (scripts/db-backup.sh).
 */
import { prisma } from "../src/db/client";
import { backfillNextVisits } from "../src/services/next-visit-backfill";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const clinicId = arg("clinic");
  if (!clinicId) throw new Error("Falta --clinic <id>.");
  const clinic = await prisma.clinic.findUnique({ where: { id: clinicId }, select: { id: true, name: true, timezone: true, reactivationMonths: true, maxDormantPerDay: true } });
  if (!clinic) throw new Error("Esa clínica no existe.");
  // Sin --months rige el intervalo de la clínica (detalle de la clínica → «Reactivación de pacientes migrados»).
  const months = arg("months") ? Number(arg("months")) : clinic.reactivationMonths;
  const apply = process.argv.includes("--apply");

  const r = await backfillNextVisits({ clinicId, timezone: clinic.timezone, months, apply });
  console.log(`Clínica: ${clinic.name} · última visita + ${months} meses`);
  console.log(`  Pacientes a los que se les ${apply ? "cargó" : "cargaría"} la fecha: ${apply ? r.aplicados : r.candidatos}`);
  console.log(`  De ellos, muy vencidos (más de un año sin venir): ${r.muyVencidos} → se contactarán de a poco (${clinic.maxDormantPerDay} por día).`);
  if (!apply) console.log("Simulación: no se escribió nada. Repetir con --apply para cargar.");
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
