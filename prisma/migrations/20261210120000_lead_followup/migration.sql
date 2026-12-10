-- Seguimiento a quien escribió por su cuenta, se interesó y dejó de contestar (dentro de la ventana de 24 h).
ALTER TABLE "Clinic" ADD COLUMN "leadFollowUpMaxAttempts" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN "leadFollowUpAfterMinutes" INTEGER NOT NULL DEFAULT 90,
ADD COLUMN "leadFollowUpIntervalMinutes" INTEGER NOT NULL DEFAULT 120;

ALTER TABLE "Clinic" ADD CONSTRAINT "Clinic_leadFollowUp_limits" CHECK (
  "leadFollowUpMaxAttempts" BETWEEN 0 AND 5
  AND "leadFollowUpAfterMinutes" BETWEEN 15 AND 720
  AND "leadFollowUpIntervalMinutes" BETWEEN 30 AND 720
);

ALTER TABLE "Patient" ADD COLUMN "leadFollowUpCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "leadFollowUpAt" TIMESTAMP(3);
