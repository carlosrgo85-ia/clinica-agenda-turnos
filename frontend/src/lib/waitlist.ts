/** `GET .../waitlist`. */
export interface EsperaFila {
  id: string;
  patientId: string;
  patientName: string;
  patientPhone: string;
  serviceName: string;
  professionalId: string | null;
  professionalName: string | null;
  /** YYYY-MM-DD */
  validFrom: string;
  validUntil: string;
  /** 0 = domingo … 6 = sábado. Vacío = cualquiera. */
  weekdays: number[];
  timeFrom: string | null;
  timeTo: string | null;
  note: string | null;
  /** Su cita actual, la que quiere adelantar (ISO), si tiene una vigente. */
  forAppointmentAt: string | null;
  /** Por qué terminó sin cumplirse, si terminó. */
  closeReason: "quitada" | "vigencia" | "llego_su_cita" | null;
  status: "activa" | "cumplida" | "cancelada" | "vencida";
  source: "asistente" | "panel";
  createdAt: string;
  pendingOffers: number;
  totalOffers: number;
}

export const DIAS_CORTOS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

/** "Lun, Mié" o "Cualquier día". */
export function describirDias(weekdays: number[]): string {
  return weekdays.length === 0 ? "Cualquier día" : weekdays.map((d) => DIAS_CORTOS[d]).join(", ");
}

/** "15:00 a 19:00" o "Cualquier hora". */
export function describirFranja(desde: string | null, hasta: string | null): string {
  return desde && hasta ? `${desde} a ${hasta === "24:00" ? "24:00" : hasta}` : "Cualquier hora";
}

export const ESTADO_ESPERA: Record<EsperaFila["status"], string> = {
  activa: "Esperando",
  cumplida: "Tomó un lugar",
  cancelada: "Quitada",
  vencida: "Vencida",
};

/** Por qué una espera cerrada no se cumplió, en palabras de la asistente. */
export const MOTIVO_DE_CIERRE: Record<NonNullable<EsperaFila["closeReason"]>, string> = {
  quitada: "La quitó el personal o la persona",
  vigencia: "Pasó la fecha hasta la que le servía",
  llego_su_cita: "Llegó su cita original sin que se pudiera adelantar",
};
