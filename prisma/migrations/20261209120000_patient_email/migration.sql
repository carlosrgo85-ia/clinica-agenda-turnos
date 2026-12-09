-- Correo electrónico opcional del paciente (para el recordatorio por correo). Columna nueva y nullable: no cambia datos.
ALTER TABLE "Patient" ADD COLUMN "email" TEXT;
