/**
 * El estado que se le muestra a quien mira la Agenda (2026-12-15), calculado de lo que ya tiene la cita: `status`, `attendedAt` y la hora.
 *
 * - `pendiente`: agendada, todavía no pasó su hora.
 * - `por_marcar`: ya pasó su hora y nadie la marcó atendida ni «no asistió» (lo que más se olvida).
 * - `atendida`: una persona confirmó que el paciente vino.
 * - `atendida_auto`: el sistema la dio por atendida a las 24 h SIN confirmar (no prueba que el paciente fue).
 * - `no_asistio`: una persona marcó que el paciente no fue.
 */
export type EstadoDeCita = "pendiente" | "por_marcar" | "atendida" | "atendida_auto" | "no_asistio" | "cancelada";

export interface EstadoVisible {
  clave: EstadoDeCita;
  icono: string;
  etiqueta: string;
}

export function estadoDeCita(cita: { status: string; attendedAt?: string | null; endTime: string }, ahora: number = Date.now()): EstadoVisible {
  if (cita.status === "no_asistio") return { clave: "no_asistio", icono: "✗", etiqueta: "No asistió" };
  if (cita.status === "cancelado") return { clave: "cancelada", icono: "–", etiqueta: "Cancelada" };
  if (cita.status === "atendido") {
    return cita.attendedAt
      ? { clave: "atendida", icono: "✓", etiqueta: "Atendida" }
      : { clave: "atendida_auto", icono: "✓", etiqueta: "Atendida (auto)" };
  }
  return new Date(cita.endTime).getTime() <= ahora
    ? { clave: "por_marcar", icono: "!", etiqueta: "Por marcar" }
    : { clave: "pendiente", icono: "", etiqueta: "Pendiente" };
}
