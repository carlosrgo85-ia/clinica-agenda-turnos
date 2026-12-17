import type { Response } from "express";
import { enrichAudit } from "../services/audit";
import { StripeNotConfiguredError, type LinkResult } from "../services/billing-providers/stripe";
import { describeError } from "../services/system-events";

const LINK_MESSAGES = {
  clinica_no_encontrada: "Clínica no encontrada",
  no_facturable: "Esta clínica no tiene un precio que cobrar (exonerada o sin precio): fíjale una membresía primero.",
  ya_suscrita: "Esta clínica ya tiene una suscripción activa: para cambiar la tarjeta usa el enlace del portal.",
  sin_cliente: "Esta clínica todavía no tiene un cliente en Stripe: genera primero el enlace de pago.",
} as const;

/**
 * Contesta un pedido de enlace de Stripe (pago o portal) traduciendo cada resultado a HTTP. Lo comparten la API de plataforma y la
 * de la propia clínica para que digan lo mismo. **Un error de Stripe nunca se devuelve tal cual** (podría traer una clave).
 */
export async function respondWithBillingLink(res: Response, clinicId: string, produce: () => Promise<LinkResult>): Promise<void> {
  try {
    const r = await produce();
    if (!r.ok) {
      res.status(r.reason === "clinica_no_encontrada" ? 404 : 409).json({ error: LINK_MESSAGES[r.reason] });
      return;
    }
    enrichAudit(res, { resourceId: clinicId });
    res.json({ url: r.url });
  } catch (error) {
    if (error instanceof StripeNotConfiguredError) {
      res.status(503).json({ error: error.message });
      return;
    }
    console.error("No se pudo crear el enlace de Stripe:", describeError(error));
    res.status(502).json({ error: "Stripe no pudo crear el enlace. Intenta de nuevo." });
  }
}
