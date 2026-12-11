-- Borra la conversación (el historial y lo que esté en cola sin contestar) del teléfono 5215564051042, en todas las clínicas.
-- Pedido del dueño del producto (2026-12-10). Solo toca el chat: la ficha del paciente, sus citas y la auditoría quedan como están.
DELETE FROM "ConversationMessage" WHERE "patientPhone" = '5215564051042';
DELETE FROM "PendingInboundMessage" WHERE "patientPhone" = '5215564051042';
