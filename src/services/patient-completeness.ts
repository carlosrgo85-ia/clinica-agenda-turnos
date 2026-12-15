import { isNoWhatsAppPhone } from "./no-whatsapp";

/**
 * Qué datos opcionales le faltan a la ficha de un paciente (2026-12-14), para avisárselo a quien está trabajando con él (al marcar una
 * asistencia, al editar su cita o su ficha) y que lo cargue. Es solo un aviso: nunca bloquea nada y no se le manda al paciente.
 *
 * Los tres: la fecha de nacimiento, el correo y el WhatsApp (en una ficha migrada sin número). El nombre y el apellido no entran: el
 * sistema ya los exige para agendar.
 */
export function missingPatientData(p: { birthDate: Date | string | null; email: string | null; phone: string }): string[] {
  const faltan: string[] = [];
  if (!p.birthDate) faltan.push("fecha de nacimiento");
  if (!p.email) faltan.push("correo electrónico");
  if (isNoWhatsAppPhone(p.phone)) faltan.push("WhatsApp");
  return faltan;
}
