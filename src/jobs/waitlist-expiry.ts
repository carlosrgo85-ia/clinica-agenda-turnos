import { expireWaitlist } from "../services/waitlist";
import { trackedCron } from "./tracked-cron";

/**
 * Cierra lo vencido de la lista de espera: las esperas cuya vigencia pasó, las de quien quería adelantar una cita que ya llegó (`vencida`) y los avisos de
 * lugares que ya pasaron sin que nadie los tomara. No escribe a nadie. Es la red de seguridad para que la lista del panel no junte esperas viejas.
 * `trackedCron` ya trae el try/catch y el latido de Monitoreo.
 */
export function scheduleWaitlistExpiry(): void {
  trackedCron("waitlist-expiry", "50 * * * *", async () => {
    const { esperas, ofertas, llegoSuCita } = await expireWaitlist(new Date());
    if (esperas > 0 || ofertas > 0) console.info(JSON.stringify({ evento: "lista_de_espera_cerrada", esperas, ofertas, llegoSuCita }));
  });
}
