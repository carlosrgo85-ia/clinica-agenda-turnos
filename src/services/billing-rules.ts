/**
 * Reglas puras del ciclo de cobro de la membresía (decididas el 2026-12-17): qué le pasa a una clínica según cuánto
 * hace que falló su primer cobro. Sin base de datos ni red, para poder probarlas con fechas exactas.
 *
 * Línea de tiempo (días desde el primer pago fallido):
 *
 *   día 0   falla el cobro            → `pago_fallido` (todo sigue funcionando) + aviso
 *   días 3, 5 y 7 reintentos de la pasarela (los hace ella; acá solo se refleja el resultado)
 *   día 5   aviso: «en 2 días se suspende»
 *   día 7   `suspendida`: se apaga lo que INICIA la clínica (recordatorios, seguimientos, avisos);
 *           el asistente sigue contestando a quien escribe
 *   día 12  aviso: «en 2 días se inactiva»
 *   día 14  `inactiva`: `Clinic.active` pasa a false (el asistente deja de contestar)
 *
 * Pagar en cualquier punto la devuelve a `al_corriente` y deshace lo que hayamos apagado.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

/** A los cuántos días del primer fallo se suspende lo que inicia la clínica. */
export const SUSPEND_AFTER_DAYS = 7;
/** A los cuántos días del primer fallo la clínica queda inactiva. */
export const INACTIVATE_AFTER_DAYS = 14;

export type DunningState = "pago_fallido" | "suspendida" | "inactiva";

/** Los avisos de una racha de fallos, en orden. Cada uno se manda una sola vez. */
export const NOTICE_STAGES = ["fallo", "suspension_proxima", "suspendida", "inactivacion_proxima", "inactiva"] as const;
export type NoticeStage = (typeof NOTICE_STAGES)[number];

/** Días enteros transcurridos desde el primer fallo (nunca negativo). */
export function daysSince(firstFailureAt: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - firstFailureAt.getTime()) / DAY_MS));
}

/** En qué estado debe estar una clínica con un cobro fallido desde `firstFailureAt`. */
export function dunningStateFor(firstFailureAt: Date, now: Date): DunningState {
  const dias = daysSince(firstFailureAt, now);
  if (dias >= INACTIVATE_AFTER_DAYS) return "inactiva";
  if (dias >= SUSPEND_AFTER_DAYS) return "suspendida";
  return "pago_fallido";
}

/**
 * El aviso que corresponde mandar ahora, o null si ya se mandó o todavía no toca. Devuelve siempre el MÁS AVANZADO que
 * ya toca: si el job estuvo caído y se saltó etapas, no se mandan los intermedios atrasados.
 */
export function noticeDue(firstFailureAt: Date, lastNotice: string | null, now: Date): NoticeStage | null {
  const dias = daysSince(firstFailureAt, now);
  const toca: NoticeStage =
    dias >= INACTIVATE_AFTER_DAYS
      ? "inactiva"
      : dias >= INACTIVATE_AFTER_DAYS - 2
        ? "inactivacion_proxima"
        : dias >= SUSPEND_AFTER_DAYS
          ? "suspendida"
          : dias >= SUSPEND_AFTER_DAYS - 2
            ? "suspension_proxima"
            : "fallo";
  const yaMandado = lastNotice ? NOTICE_STAGES.indexOf(lastNotice as NoticeStage) : -1;
  return NOTICE_STAGES.indexOf(toca) > yaMandado ? toca : null;
}

/** Cuántos días faltan para el siguiente corte (suspensión o inactivación), o null si ya está inactiva. */
export function daysToNextCut(firstFailureAt: Date, now: Date): number | null {
  const dias = daysSince(firstFailureAt, now);
  if (dias >= INACTIVATE_AFTER_DAYS) return null;
  return (dias >= SUSPEND_AFTER_DAYS ? INACTIVATE_AFTER_DAYS : SUSPEND_AFTER_DAYS) - dias;
}

/** A una clínica se le cobra solo si tiene un precio que pagar: la exonerada y la que aún no tiene precio quedan fuera. */
export function isBillable(clinic: { membershipPricing: "lista" | "especial" | "exonerada" | null }): boolean {
  return clinic.membershipPricing === "lista" || clinic.membershipPricing === "especial";
}
