-- CreateEnum
CREATE TYPE "WaitlistStatus" AS ENUM ('activa', 'cumplida', 'cancelada', 'vencida');

-- CreateEnum
CREATE TYPE "WaitlistOfferOutcome" AS ENUM ('pendiente', 'aceptada', 'ocupada', 'vencida');

-- AlterTable
ALTER TABLE "Clinic" ADD COLUMN     "waitlistOffersEnabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "WaitlistEntry" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "serviceName" TEXT NOT NULL,
    "serviceId" TEXT,
    "professionalId" TEXT,
    "validFrom" DATE NOT NULL,
    "validUntil" DATE NOT NULL,
    "weekdays" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "timeFromMinute" INTEGER,
    "timeToMinute" INTEGER,
    "note" TEXT,
    "status" "WaitlistStatus" NOT NULL DEFAULT 'activa',
    "source" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "fulfilledAppointmentId" TEXT,

    CONSTRAINT "WaitlistEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WaitlistOffer" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "professionalId" TEXT NOT NULL,
    "slotStart" TIMESTAMP(3) NOT NULL,
    "slotEnd" TIMESTAMP(3) NOT NULL,
    "outcome" "WaitlistOfferOutcome" NOT NULL DEFAULT 'pendiente',
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "WaitlistOffer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WaitlistEntry_clinicId_status_createdAt_idx" ON "WaitlistEntry"("clinicId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "WaitlistEntry_patientId_idx" ON "WaitlistEntry"("patientId");

-- CreateIndex
CREATE INDEX "WaitlistOffer_clinicId_slotStart_professionalId_idx" ON "WaitlistOffer"("clinicId", "slotStart", "professionalId");

-- CreateIndex
CREATE INDEX "WaitlistOffer_patientId_outcome_idx" ON "WaitlistOffer"("patientId", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "WaitlistOffer_entryId_professionalId_slotStart_key" ON "WaitlistOffer"("entryId", "professionalId", "slotStart");

-- AddForeignKey
ALTER TABLE "WaitlistEntry" ADD CONSTRAINT "WaitlistEntry_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WaitlistEntry" ADD CONSTRAINT "WaitlistEntry_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WaitlistOffer" ADD CONSTRAINT "WaitlistOffer_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WaitlistOffer" ADD CONSTRAINT "WaitlistOffer_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "WaitlistEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Integridad: la espera termina después de empezar, y la franja horaria es un rango válido del día.
ALTER TABLE "WaitlistEntry" ADD CONSTRAINT "WaitlistEntry_vigencia_check" CHECK ("validUntil" >= "validFrom");
ALTER TABLE "WaitlistEntry" ADD CONSTRAINT "WaitlistEntry_franja_check" CHECK (
  ("timeFromMinute" IS NULL AND "timeToMinute" IS NULL)
  OR ("timeFromMinute" IS NOT NULL AND "timeToMinute" IS NOT NULL AND "timeFromMinute" >= 0 AND "timeToMinute" <= 1440 AND "timeFromMinute" < "timeToMinute")
);
