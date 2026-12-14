-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN     "noShowNoticeSentAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Clinic" ADD COLUMN     "noShowAutoContact" BOOLEAN NOT NULL DEFAULT false;
