import { Router } from "express";
import { handleStripeEvent, StripeNotConfiguredError, verifyWebhook } from "../services/billing-providers/stripe";
import { describeError, recordSystemEvent, SYSTEM_EVENT_KINDS } from "../services/system-events";

/**
 * Avisos de la pasarela de pagos (Stripe). Ruta PÚBLICA: la protege la firma, no una sesión. Se monta en `src/index.ts` con
 * `express.raw` ANTES del parser de JSON, porque la firma se verifica contra el cuerpo exacto que mandó Stripe.
 *
 * - Firma inválida o ausente → 400 (y no se procesa nada).
 * - Evento que no nos importa o que no es de una clínica de Pontic → 200 (para que Stripe no insista).
 * - Falla al procesarlo → 500 y un evento en Monitoreo: Stripe reintenta, y aplicar el evento es idempotente.
 */
export const billingWebhookRouter = Router();

billingWebhookRouter.post("/stripe", async (req, res) => {
  let event;
  try {
    event = verifyWebhook(req.body, req.get("stripe-signature"));
  } catch (error) {
    if (error instanceof StripeNotConfiguredError) {
      res.status(503).json({ error: "Stripe no está configurado." });
      return;
    }
    res.status(400).json({ error: "Firma inválida." });
    return;
  }

  try {
    const resultado = await handleStripeEvent(event);
    res.json({ received: true, ...resultado });
  } catch (error) {
    console.error(`Error procesando el evento de Stripe ${event.id} (${event.type}):`, describeError(error));
    await recordSystemEvent({
      kind: SYSTEM_EVENT_KINDS.COBRO_WEBHOOK,
      clinicId: null,
      message: `Evento ${event.type} (${event.id}) no procesado: ${describeError(error)}`,
    });
    res.status(500).json({ error: "No se pudo procesar el evento." });
  }
});
