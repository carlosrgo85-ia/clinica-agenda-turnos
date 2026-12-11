import { randomUUID } from "node:crypto";

/**
 * Pacientes SIN WhatsApp (2026-12-11): fichas que vienen de una migración y de las que la clínica no tiene el número.
 *
 * `Patient.phone` es obligatorio y es la clave de la conversación, así que estas fichas llevan un **teléfono interno que no es un
 * número real**, `sin-whatsapp:<id>`, y nacen con las notificaciones apagadas (`notificationsOff`). Nada les escribe: los jobs respetan esa
 * opción y, como red de seguridad, `sendTextMessage()` / `sendTemplateMessage()` se niegan a mandarle algo a un teléfono así.
 * Cuando la clínica consigue el número, se edita en la ficha (`updatePatient`) y la persona pasa a funcionar como cualquiera.
 *
 * Va en un módulo sin dependencias, igual que `sandbox-phone.ts`, para usarlo desde donde haga falta.
 */
export const NO_WHATSAPP_PREFIX = "sin-whatsapp:";

export const newNoWhatsAppPhone = (): string => `${NO_WHATSAPP_PREFIX}${randomUUID()}`;
export const isNoWhatsAppPhone = (phone: string | null | undefined): boolean => !!phone && phone.startsWith(NO_WHATSAPP_PREFIX);

/** Cómo se muestra un teléfono (pantallas, reportes y exportaciones): el interno no se ve, dice «Sin WhatsApp». */
export const displayPhone = (phone: string | null | undefined): string => (isNoWhatsAppPhone(phone) ? "Sin WhatsApp" : (phone ?? ""));
