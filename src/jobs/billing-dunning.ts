import { advanceAllDunning } from "../services/billing";
import { trackedCron } from "./tracked-cron";

/**
 * Avanza el ciclo de cobro de las clínicas con un pago fallido (`services/billing.ts`): suspende lo que inicia la clínica
 * a los 7 días, la inactiva a los 14 y manda el aviso que toque. Corre cada hora de 8 a 18 y no repite nada (cada aviso
 * queda marcado y las transiciones son idempotentes), así que un SMTP caído a las 8 se reintenta a las 9.
 */
export function scheduleBillingDunning(): void {
  trackedCron("billing-dunning", "30 8-18 * * *", async () => {
    await advanceAllDunning();
  });
}
