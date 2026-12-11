-- Complemento de 20261210230000_delete_chat_5215564051042: borrar el chat no borra las marcas de la ficha que dicen que ya se le mandó la
-- presentación del asistente y el aviso de privacidad (viven en "Patient", no en el historial). Se limpian para que ese número los vuelva a
-- recibir en su próxima respuesta. Pedido del dueño del producto (2026-12-10); solo toca esas dos marcas de las fichas de ese teléfono.
UPDATE "Patient"
SET "assistantIntroSentAt" = NULL, "privacyNoticeSentAt" = NULL
WHERE "phone" = '5215564051042';
