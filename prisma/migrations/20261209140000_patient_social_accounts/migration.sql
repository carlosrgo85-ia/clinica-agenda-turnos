-- Cuentas de Instagram y Facebook del paciente, solo como referencia (todavía no se responde por esos canales). Columnas nuevas y nullable: no cambia datos.
ALTER TABLE "Patient" ADD COLUMN "instagramHandle" TEXT;
ALTER TABLE "Patient" ADD COLUMN "facebookProfile" TEXT;
