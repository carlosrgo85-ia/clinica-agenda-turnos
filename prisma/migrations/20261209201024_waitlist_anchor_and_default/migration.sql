-- AlterTable
ALTER TABLE "Clinic" ALTER COLUMN "waitlistOffersEnabled" SET DEFAULT true;

-- AlterTable
ALTER TABLE "WaitlistEntry" ADD COLUMN     "closeReason" TEXT,
ADD COLUMN     "forAppointmentId" TEXT;

-- Los avisos de la lista de espera arrancan encendidos (decidido el 2026-12-09), también en las clínicas que ya existían.
UPDATE "Clinic" SET "waitlistOffersEnabled" = true;
