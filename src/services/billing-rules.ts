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

/**
 * Cuántos días después de la fecha «pagado hasta» se da por vencida una clínica a la que nadie le avisó que falló (la pasarela no
 * mandó el evento, o paga por transferencia y no pagó). Es la red de seguridad: sin ella, un webhook perdido deja a la clínica
 * «al corriente» para siempre. Margen para que alcancen los reintentos de la pasarela y la demora de un webhook.
 */
export const OVERDUE_GRACE_DAYS = 2;

/** A los cuántos días del primer fallo se suspende lo que inicia la clínica. */
export const SUSPEND_AFTER_DAYS = 7;
/** A los cuántos días del primer fallo la clínica queda inactiva. */
export const INACTIVATE_AFTER_DAYS = 14;

export type DunningState = "pago_fallido" | "suspendida" | "inactiva";

/** Los avisos de una racha de fallos, en orden: cambia el texto con la etapa y se repite una vez al día dentro de cada una. */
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
 * El aviso que corresponde mandar ahora, o null si hoy ya se mandó uno.
 *
 * **Mientras la clínica no paga se avisa todos los días** (decidido el 2026-12-17) —por correo, a la clínica y con copia a los
 * administradores— y además **siempre al cambiar de etapa**. El de `inactiva` es el último: la inactivación se avisa UNA vez
 * (completa, con lo que pasó y cómo reactivarla) y después no se sigue escribiendo todos los días a quien ya no tiene el servicio.
 * Si el job estuvo caído manda el aviso vigente, no los atrasados. `dayKey` dice a qué día pertenece un instante (el de la
 * plataforma, no el del servidor): así «todos los días» no depende de a qué hora corra el job.
 */
export function noticeDue(
  firstFailureAt: Date,
  lastNotice: string | null,
  lastNoticeAt: Date | null,
  now: Date,
  dayKey: (d: Date) => string
): NoticeStage | null {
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
  if (toca === "inactiva") return lastNotice === "inactiva" ? null : toca;
  if (toca !== lastNotice) return toca;
  if (!lastNoticeAt || dayKey(lastNoticeAt) !== dayKey(now)) return toca;
  return null;
}

/** Cuántos días faltan para el siguiente corte (suspensión o inactivación), o null si ya está inactiva. */
export function daysToNextCut(firstFailureAt: Date, now: Date): number | null {
  const dias = daysSince(firstFailureAt, now);
  if (dias >= INACTIVATE_AFTER_DAYS) return null;
  return (dias >= SUSPEND_AFTER_DAYS ? INACTIVATE_AFTER_DAYS : SUSPEND_AFTER_DAYS) - dias;
}

/** Con cuántos días de anticipación se avisa que la tarjeta registrada está por vencer. */
export const CARD_EXPIRY_WARNING_DAYS = 30;

/**
 * Cuántos días le quedan a una tarjeta: vale hasta el último día de su mes de vencimiento. Negativo si ya venció. Devuelve null si
 * el mes o el año no son válidos.
 */
export function cardDaysLeft(expMonth: number, expYear: number, now: Date): number | null {
  if (!Number.isInteger(expMonth) || expMonth < 1 || expMonth > 12 || !Number.isInteger(expYear) || expYear < 2000) return null;
  const finDelMes = Date.UTC(expYear, expMonth, 1); // primer instante del mes siguiente
  return Math.floor((finDelMes - now.getTime()) / DAY_MS);
}

/** «2027-03»: identifica el vencimiento para el que ya se avisó, así el aviso no se repite. */
export const cardExpiryKey = (expMonth: number, expYear: number) => `${expYear}-${String(expMonth).padStart(2, "0")}`;

/** A una clínica se le cobra solo si tiene un precio que pagar: la exonerada y la que aún no tiene precio quedan fuera. */
export function isBillable(clinic: { membershipPricing: "lista" | "especial" | "exonerada" | null }): boolean {
  return clinic.membershipPricing === "lista" || clinic.membershipPricing === "especial";
}
