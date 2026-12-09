-- AlterTable
ALTER TABLE "WaitlistEntry" ADD COLUMN     "forAppointmentStart" TIMESTAMP(3);

-- Lo que ya estaba anotado con una cita de referencia: se rellena con la hora actual de esa cita.
UPDATE "WaitlistEntry" e SET "forAppointmentStart" = a."startTime" FROM "Appointment" a WHERE e."forAppointmentId" = a."id" AND e."forAppointmentStart" IS NULL;
