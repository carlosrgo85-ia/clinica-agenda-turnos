-- AlterTable
ALTER TABLE "ClinicGroup" ADD COLUMN     "defaultTravelMinutes" INTEGER NOT NULL DEFAULT 30;

-- AlterTable
ALTER TABLE "Professional" ADD COLUMN     "personId" TEXT;

-- CreateTable
CREATE TABLE "ProfessionalPerson" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProfessionalPerson_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClinicTravelTime" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "clinicAId" TEXT NOT NULL,
    "clinicBId" TEXT NOT NULL,
    "minutes" INTEGER NOT NULL,

    CONSTRAINT "ClinicTravelTime_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProfessionalPerson_groupId_idx" ON "ProfessionalPerson"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX "ClinicTravelTime_groupId_clinicAId_clinicBId_key" ON "ClinicTravelTime"("groupId", "clinicAId", "clinicBId");

-- AddForeignKey
ALTER TABLE "Professional" ADD CONSTRAINT "Professional_personId_fkey" FOREIGN KEY ("personId") REFERENCES "ProfessionalPerson"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfessionalPerson" ADD CONSTRAINT "ProfessionalPerson_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ClinicGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClinicTravelTime" ADD CONSTRAINT "ClinicTravelTime_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ClinicGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Una persona tiene una sola ficha por clínica.
CREATE UNIQUE INDEX "Professional_personId_clinicId_key" ON "Professional"("personId", "clinicId") WHERE "personId" IS NOT NULL;

ALTER TABLE "ClinicGroup" ADD CONSTRAINT "ClinicGroup_travel_check" CHECK ("defaultTravelMinutes" BETWEEN 0 AND 480);
ALTER TABLE "ClinicTravelTime" ADD CONSTRAINT "ClinicTravelTime_minutes_check" CHECK ("minutes" BETWEEN 0 AND 480);
ALTER TABLE "ClinicTravelTime" ADD CONSTRAINT "ClinicTravelTime_order_check" CHECK ("clinicAId" < "clinicBId");
