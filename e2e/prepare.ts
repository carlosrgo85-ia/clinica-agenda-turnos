/**
 * Deja listo el entorno de los recorridos en navegador: una base propia (`clinica_e2e`, nunca la de
 * desarrollo), con las migraciones, el seed y una clínica mínima que puede agendar.
 *
 * Se corre antes de levantar el servidor (`npm run test:e2e`). Rehace la base entera cada vez: así cada
 * corrida parte de lo mismo y no hay que limpiar nada.
 */
import "dotenv/config";
import { execSync } from "node:child_process";
import { NOMBRE_BASE, ADMIN, SUPER, CLINICA, PROFESIONAL, SERVICIO, PACIENTE } from "./datos";

function urlConBase(base: string): string {
  const original = process.env.DATABASE_URL;
  if (!original) throw new Error("Falta DATABASE_URL (la de desarrollo, de donde se saca el servidor de Postgres).");
  const u = new URL(original);
  u.pathname = `/${base}`;
  return u.toString();
}

async function rehacerBase(): Promise<void> {
  const { PrismaClient } = await import("@prisma/client");
  const admin = new PrismaClient({ datasources: { db: { url: urlConBase("postgres") } } });
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${NOMBRE_BASE} WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE ${NOMBRE_BASE}`);
  } finally {
    await admin.$disconnect();
  }
}

async function main() {
  await rehacerBase();
  process.env.DATABASE_URL = urlConBase(NOMBRE_BASE);

  const entorno = { ...process.env, DATABASE_URL: process.env.DATABASE_URL };
  execSync("npx prisma migrate deploy", { stdio: "pipe", env: entorno });
  execSync("npx tsx prisma/seed.ts", { stdio: "pipe", env: entorno });

  // Recién ahora (con DATABASE_URL apuntando a la base de los recorridos) se carga el cliente de Prisma.
  const { prisma } = await import("../src/db/client");
  const { hashPassword } = await import("../src/services/auth");
  const { encryptToken } = await import("../src/services/crypto");
  const { ensureClinicAdminRole } = await import("../src/repositories/roles.repository");

  const rolSuper = await prisma.role.findFirstOrThrow({ where: { clinicId: null, name: "Super Admin" } });
  await prisma.user.create({
    data: { email: SUPER.email, name: SUPER.name, clinicId: null, passwordHash: await hashPassword(SUPER.password), roles: { create: [{ roleId: rolSuper.id }] } },
  });

  const clinica = await prisma.clinic.create({
    data: {
      name: CLINICA.nombre,
      whatsappPhoneNumberId: CLINICA.phoneNumberId,
      whatsappTokenEncrypted: encryptToken("token-e2e"),
      email: "clinica@e2e.test",
      timezone: "America/Mexico_City",
      services: SERVICIO,
      minLeadMinutes: 0,
    },
  });

  const rolAdmin = await ensureClinicAdminRole(clinica.id);
  await prisma.user.create({
    data: { email: ADMIN.email, name: ADMIN.name, clinicId: clinica.id, passwordHash: await hashPassword(ADMIN.password), roles: { create: [{ roleId: rolAdmin.id }] } },
  });

  // Abierta toda la semana de 08:00 a 20:00: los recorridos agendan "mañana a las 11:00" sin importar el día.
  const dias = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"] as const;
  await prisma.workingHours.createMany({
    data: dias.map((weekday) => ({ clinicId: clinica.id, weekday, startMinute: 8 * 60, endMinute: 20 * 60 })),
  });
  await prisma.room.create({ data: { clinicId: clinica.id, name: "Consultorio 1" } });
  const servicio = await prisma.service.create({ data: { clinicId: clinica.id, name: SERVICIO, durationMinutes: 30 } });
  await prisma.professional.create({
    data: { clinicId: clinica.id, name: PROFESIONAL, services: { connect: [{ id: servicio.id }] } },
  });
  // Más profesionales (un equipo grande) para probar la Agenda con muchas columnas.
  for (let i = 1; i <= 9; i++) {
    await prisma.professional.create({
      data: { clinicId: clinica.id, name: `Equipo ${String(i).padStart(2, "0")}`, services: { connect: [{ id: servicio.id }] } },
    });
  }
  await prisma.patient.create({
    data: { clinicId: clinica.id, phone: PACIENTE.telefono, name: `${PACIENTE.nombre} ${PACIENTE.apellido}`, firstName: PACIENTE.nombre, lastName: PACIENTE.apellido },
  });

  // Cliente OAuth de Google de mentira: lo justo para que la pantalla de Calendarios ofrezca «Conectar».
  await prisma.platformOAuthApp.create({
    data: {
      provider: "google",
      clientId: "e2e-client-id.apps.googleusercontent.com",
      redirectUri: "http://localhost:3100/oauth/google/callback",
      clientSecretEncrypted: encryptToken("e2e-secret"),
    },
  });

  await prisma.$disconnect();
  console.log(`Entorno de los recorridos listo (${NOMBRE_BASE}).`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
