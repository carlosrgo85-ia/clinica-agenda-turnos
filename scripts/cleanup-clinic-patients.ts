/**
 * Borra TODOS los pacientes de una clínica con sus citas (para empezar las pruebas productivas con la clínica limpia). Ver `src/services/clinic-cleanup.ts`.
 *
 * Por defecto es una SIMULACIÓN: cuenta lo que borraría y no escribe nada. Para borrar de verdad: --apply Y --confirm "<nombre exacto de la clínica>".
 *
 *   npx tsx scripts/cleanup-clinic-patients.ts --clinic "RL ORTHODONTICS"                       # simulación
 *   npx tsx scripts/cleanup-clinic-patients.ts --clinic <clinicId> --apply --confirm "RL ORTHODONTICS"
 *
 * **Correrlo con el entorno de producción** (por ejemplo en la shell del servicio web de Render): para cancelar las citas y borrar los eventos del
 * calendario necesita la misma base y las mismas claves que el servidor (CALENDAR_TOKEN_ENCRYPTION_KEY y las credenciales de Google).
 *
 * Es IRREVERSIBLE. Antes: respaldo de la base (scripts/db-backup.sh). No avisa a los pacientes; sí le manda la cancelación al profesional de cada cita futura.
 */
import { prisma } from "../src/db/client";
import { previewClinicCleanup, runClinicCleanup, type CleanupSummary } from "../src/services/clinic-cleanup";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

function mostrar(r: CleanupSummary) {
  console.log(`\nClínica: ${r.clinicName} (${r.clinicId})`);
  console.log(`  Pacientes ........................ ${r.patients}${r.sandboxPatients ? ` (${r.sandboxPatients} del chat de pruebas)` : ""}`);
  console.log(`  Citas ............................ ${r.appointments}`);
  console.log(`    confirmadas a futuro (se cancelan, avisan al profesional) ... ${r.futureConfirmed}`);
  console.log(`    con evento en el calendario ................................. ${r.withCalendarEvent}`);
  console.log(`  Mensajes de conversación ......... ${r.conversationMessages}`);
  console.log(`  Esperas en la lista de espera .... ${r.waitlistEntries}`);
  console.log(`  Comentarios / paquetes / derivaciones / contactos de campaña: ${r.comments} / ${r.packages} / ${r.escalations} / ${r.campaignLeads}`);
}

async function main() {
  const quien = arg("clinic");
  if (!quien) throw new Error('Falta --clinic <id o nombre exacto>.');
  const candidatas = await prisma.clinic.findMany({
    where: { OR: [{ id: quien }, { name: { equals: quien, mode: "insensitive" } }] },
    select: { id: true, name: true },
  });
  if (candidatas.length === 0) throw new Error(`No hay ninguna clínica con ese id o nombre: «${quien}».`);
  if (candidatas.length > 1) throw new Error(`Hay ${candidatas.length} clínicas que coinciden; usa el id: ${candidatas.map((c) => `${c.name} (${c.id})`).join(", ")}`);
  const clinica = candidatas[0];

  const antes = await previewClinicCleanup(clinica.id);
  mostrar(antes);

  if (!flag("apply")) {
    console.log("\nSIMULACIÓN: no se borró nada. Para borrar de verdad: --apply --confirm \"" + clinica.name + "\"  (con respaldo de la base antes).");
    return;
  }
  const confirm = arg("confirm");
  if (confirm !== clinica.name) {
    throw new Error(`Con --apply hace falta --confirm con el nombre EXACTO de la clínica: --confirm "${clinica.name}". No se borró nada.`);
  }
  if (antes.patients === 0) {
    console.log("\nNo hay pacientes: nada que borrar.");
    return;
  }

  console.log("\nBorrando…");
  const r = await runClinicCleanup({ clinicId: clinica.id, confirmName: confirm });
  console.log(`Listo: ${r.patients} paciente(s) y ${r.appointments} cita(s) borrados.`);
  console.log(`  Citas canceladas por la vía normal (le llegó la cancelación al profesional): ${r.cancelled}`);
  console.log(`  Eventos del calendario borrados: ${r.mirrorsRemoved}`);
  if (r.calendarErrors > 0) {
    console.log(`  ATENCIÓN: ${r.calendarErrors} cancelación(es) o borrado(s) de evento fallaron (el dato se borró igual). Hay que quitar esos eventos a mano del calendario.`);
  }
  console.log("  Las invitaciones de citas que ya no existían ANTES de esta limpieza (de borrados anteriores) no se pueden limpiar desde acá: quitarlas a mano del calendario.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
