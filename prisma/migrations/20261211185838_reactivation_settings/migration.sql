-- AlterTable
ALTER TABLE "Clinic" ADD COLUMN     "maxDormantPerDay" INTEGER NOT NULL DEFAULT 15,
ADD COLUMN     "reactivationMonths" INTEGER NOT NULL DEFAULT 6;

-- Los límites los impone también la base.
ALTER TABLE "Clinic" ADD CONSTRAINT "Clinic_reactivation_limits" CHECK ("reactivationMonths" BETWEEN 1 AND 60 AND "maxDormantPerDay" BETWEEN 0 AND 200);
