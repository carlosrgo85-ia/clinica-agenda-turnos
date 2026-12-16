-- AlterTable
ALTER TABLE "Clinic" ADD COLUMN     "groupId" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "groupId" TEXT;

-- CreateTable
CREATE TABLE "ClinicGroup" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "additionalClinicDiscountPct" INTEGER,

    CONSTRAINT "ClinicGroup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClinicGroup_name_key" ON "ClinicGroup"("name");

-- AddForeignKey
ALTER TABLE "Clinic" ADD CONSTRAINT "Clinic_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ClinicGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ClinicGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Un usuario es de plataforma (ninguno), de una clínica o de un grupo: nunca de las dos cosas.
ALTER TABLE "User" ADD CONSTRAINT "User_clinic_or_group_check"
  CHECK ("clinicId" IS NULL OR "groupId" IS NULL);

ALTER TABLE "ClinicGroup" ADD CONSTRAINT "ClinicGroup_discount_check"
  CHECK ("additionalClinicDiscountPct" IS NULL OR ("additionalClinicDiscountPct" BETWEEN 0 AND 90));
