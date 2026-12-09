-- Limpieza ÚNICA de las fichas de prueba antes de las pruebas productivas (2026-12-09).
--
-- Borra a los pacientes y todo lo que cuelga de ellos, pero SOLO si en toda la base hay exactamente
-- dos pacientes (las dos fichas de prueba creadas al probar el asistente). Si hay otra cantidad
-- (una base de desarrollo, o producción con pacientes reales), no toca nada: borrar por conteo es
-- seguro porque nunca puede alcanzar a pacientes reales que se hayan sumado después.
-- Idempotente: una vez aplicada, ya no hay dos pacientes y las corridas siguientes no hacen nada.
-- Deja un registro en AuditLog (origen `sistema`) con solo cantidades: ni teléfono ni nombre.
DO $$
DECLARE
  n_pacientes integer;
  n_citas integer;
BEGIN
  SELECT count(*) INTO n_pacientes FROM "Patient";
  IF n_pacientes <> 2 THEN
    RAISE NOTICE 'cleanup_test_patients: hay % pacientes (se esperaban 2); no se borra nada.', n_pacientes;
    RETURN;
  END IF;

  CREATE TEMP TABLE _borrar ON COMMIT DROP AS
    SELECT "id", "clinicId", "phone" FROM "Patient";

  DELETE FROM "CampaignLead" l USING _borrar b WHERE l."clinicId" = b."clinicId" AND l."patientPhone" = b."phone";
  DELETE FROM "ConversationMessage" m USING _borrar b WHERE m."clinicId" = b."clinicId" AND m."patientPhone" = b."phone";
  DELETE FROM "PendingInboundMessage" m USING _borrar b WHERE m."clinicId" = b."clinicId" AND m."patientPhone" = b."phone";
  DELETE FROM "Escalation" e USING _borrar b WHERE e."clinicId" = b."clinicId" AND (e."patientId" = b."id" OR e."patientPhone" = b."phone");

  DELETE FROM "Appointment" a USING _borrar b WHERE a."patientId" = b."id";
  GET DIAGNOSTICS n_citas = ROW_COUNT;  -- AppointmentEvent se borra en cascada

  DELETE FROM "PatientComment" c USING _borrar b WHERE c."patientId" = b."id";
  DELETE FROM "Package" p USING _borrar b WHERE p."patientId" = b."id";
  DELETE FROM "Patient" p USING _borrar b WHERE p."id" = b."id";

  INSERT INTO "AuditLog" ("id", "occurredAt", "action", "origin", "resourceType", "outcome", "details")
  VALUES (
    gen_random_uuid()::text, now(), 'patient.test_cleanup', 'sistema', 'Patient', 'ok',
    jsonb_build_object('pacientes', n_pacientes, 'citas', n_citas, 'motivo', 'limpieza unica previa a las pruebas productivas')
  );
END $$;
