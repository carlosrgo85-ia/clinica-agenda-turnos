ALTER TABLE "Appointment" ADD COLUMN "confirmNotice2SentAt" TIMESTAMP(3);
ALTER TABLE "Appointment" ADD COLUMN "confirmNotice3SentAt" TIMESTAMP(3);
ALTER TABLE "Clinic" ADD COLUMN "confirmationFollowUps" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Clinic" ADD CONSTRAINT "Clinic_confirmationFollowUps_check" CHECK ("confirmationFollowUps" BETWEEN 0 AND 2);
