-- Limpieza de TODOS los pacientes, sus chats y sus citas de TODAS las clínicas, a pedido del dueño del producto (2026-12-16). Es la misma limpieza de
-- `20261210050000_wipe_all_patients` y `20261211170000_wipe_all_patients_again` y `20261215120000_wipe_all_patients_3` (que ya se aplicaron): se repite con otro nombre porque Prisma no vuelve a correr una migración ya aplicada.
--
-- *** IRREVERSIBLE y SIN CONDICIONES: se aplica en CUALQUIER base donde se corra `prisma migrate deploy`. Respaldo antes (scripts/db-backup.sh). ***
--
-- Borra: pacientes, citas (con sus eventos), conversaciones y mensajes en cola, derivaciones, comentarios, paquetes de pacientes, contactos de campaña y lista de espera.
-- NO borra: clínicas, profesionales, espacios, servicios, horarios, usuarios, campañas, catálogos, bloqueos de calendario, ni lo que es solo metadatos (costos,
-- solicitudes al modelo, eventos de monitoreo). La auditoría es de solo agregar y no se toca: se le suma una fila por clínica con cantidades.
--
-- Lo que esta migración NO puede hacer es avisarle a Google: los eventos espejo y las invitaciones de las citas borradas siguen en el calendario de cada profesional.
-- Por eso, ANTES de borrar, deja en `PendingCalendarCleanup` lo que hay que limpiar (sin datos de pacientes); el worker (`jobs/calendar-orphan-cleanup.ts`) borra
-- los eventos espejo y manda la cancelación de las invitaciones de las citas futuras.
DO $$
DECLARE
  n_pacientes integer;
  n_citas integer;
  n_pendientes integer;
BEGIN
  SELECT count(*) INTO n_pacientes FROM "Patient";
  SELECT count(*) INTO n_citas FROM "Appointment";

  -- 1) El UID de la invitación de cada cita es el de la PRIMERA de su cadena de reprogramaciones (services/ics-uid.ts → resolveIcsRootId).
  --    UNION (y no UNION ALL) para que un ciclo imposible no deje la consulta dando vueltas.
  CREATE TEMP TABLE _raiz ON COMMIT DROP AS
    WITH RECURSIVE cadena(id, candidato, padre) AS (
      SELECT a."id", a."id", a."rescheduledFromId" FROM "Appointment" a
      UNION
      SELECT c."id", p."id", p."rescheduledFromId" FROM cadena c JOIN "Appointment" p ON p."id" = c."padre"
    )
    SELECT "id", "candidato" AS raiz FROM cadena WHERE "padre" IS NULL;

  -- 2) Lo que quedaría huérfano en los calendarios: el evento espejo de toda cita no cancelada (las canceladas ya lo perdieron al cancelarse) y la
  --    invitación de las confirmadas que todavía no pasaron.
  INSERT INTO "PendingCalendarCleanup" ("id", "clinicId", "professionalId", "googleEventId", "icsUid", "startTime", "endTime", "service")
  SELECT
    gen_random_uuid()::text,
    a."clinicId",
    a."professionalId",
    CASE WHEN a."status" <> 'cancelado' THEN a."googleEventId" END,
    CASE WHEN a."status" = 'confirmado' AND a."startTime" > now() THEN COALESCE(r.raiz, a."id") END,
    a."startTime",
    a."endTime",
    a."service"
  FROM "Appointment" a
  LEFT JOIN _raiz r ON r."id" = a."id"
  WHERE (a."status" <> 'cancelado' AND a."googleEventId" IS NOT NULL)
     OR (a."status" = 'confirmado' AND a."startTime" > now());
  GET DIAGNOSTICS n_pendientes = ROW_COUNT;

  -- 3) Las cantidades por clínica, para la auditoría (antes de borrar).
  CREATE TEMP TABLE _resumen ON COMMIT DROP AS
    SELECT c."id" AS clinic_id,
           (SELECT count(*) FROM "Patient" p WHERE p."clinicId" = c."id") AS pacientes,
           (SELECT count(*) FROM "Appointment" a WHERE a."clinicId" = c."id") AS citas
    FROM "Clinic" c;

  -- 4) Los datos. La lista de espera primero (cuelga de los pacientes) y las citas antes que los paquetes (una cita puede consumir una sesión).
  DELETE FROM "WaitlistOffer";
  DELETE FROM "WaitlistEntry";
  DELETE FROM "CampaignLead";
  DELETE FROM "ConversationMessage";
  DELETE FROM "PendingInboundMessage";
  DELETE FROM "Escalation";
  DELETE FROM "PatientComment";
  DELETE FROM "Appointment";        -- AppointmentEvent se borra en cascada
  DELETE FROM "Package";
  DELETE FROM "Patient";

  -- 5) Un registro por clínica, solo con cantidades (ni teléfonos ni nombres).
  INSERT INTO "AuditLog" ("id", "occurredAt", "clinicId", "action", "origin", "resourceType", "resourceId", "outcome", "details")
  SELECT gen_random_uuid()::text, now(), r.clinic_id, 'clinic.patients_cleanup', 'sistema', 'clinics', r.clinic_id, 'ok',
         jsonb_build_object('pacientes', r.pacientes, 'citas', r.citas, 'via', 'migracion', 'motivo', 'limpieza a pedido del dueño del producto (2026-12-16)')
  FROM _resumen r
  WHERE r.pacientes > 0 OR r.citas > 0;

  RAISE NOTICE 'wipe_all_patients_4: % pacientes y % citas borrados; % eventos de calendario en cola de limpieza.', n_pacientes, n_citas, n_pendientes;
END $$;
