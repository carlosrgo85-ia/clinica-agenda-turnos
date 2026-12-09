import { describe, expect, it, vi } from "vitest";

const enviados = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: async (m: Record<string, unknown>) => { enviados.push(m); } }) },
  createTransport: () => ({ sendMail: async (m: Record<string, unknown>) => { enviados.push(m); } }),
}));

import { sendProfessionalAppointmentEmail } from "../src/services/email";

/** La invitación de calendario al profesional: su título identifica al paciente (no un teléfono) y al profesional. */
describe("el correo al profesional", () => {
  it("adjunta el .ics y su título lleva paciente, servicio y profesional, como el evento espejo", async () => {
    enviados.length = 0;
    await sendProfessionalAppointmentEmail({
      clinicName: "RL Orthodontics", clinicEmail: "clinica@example.com", to: "doctor@example.com", professionalName: "Dr. Rodrigo López", appointmentId: "a1",
      start: new Date("2030-06-17T11:00:00Z"), end: new Date("2030-06-17T11:30:00Z"), fecha: "2030-06-17", hora: "11:00",
      service: "Valoración Inicial", patientName: "Atenea García", roomName: "Consultorio 2", preferredRoomUnavailable: false,
    });
    const mail = enviados[0] as { icalEvent?: { method: string; content: string }; to: string };
    expect(mail.to).toBe("doctor@example.com");
    expect(mail.icalEvent?.method).toBe("REQUEST");
    expect(mail.icalEvent?.content).toContain("SUMMARY:Atenea García — Valoración Inicial (Dr. Rodrigo López)");
  });
});
