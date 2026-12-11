/** Una ficha migrada sin número lleva un teléfono interno `sin-whatsapp:…` (ver `src/services/no-whatsapp.ts`): no se muestra, dice «Sin WhatsApp». */
export const NO_WHATSAPP_PREFIX = "sin-whatsapp:";

export const sinWhatsapp = (phone: string | null | undefined): boolean => !!phone && phone.startsWith(NO_WHATSAPP_PREFIX);

export const mostrarTelefono = (phone: string | null | undefined): string => (sinWhatsapp(phone) ? "Sin WhatsApp" : (phone ?? ""));
