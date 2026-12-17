import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { Button } from "../ui/button";
import { formatDateTime } from "../../lib/format";

interface BillingForClinic {
  cobrable: boolean;
  pasarelaConfigurada: boolean;
  suscrita: boolean;
  estado: "sin_cobro" | "al_corriente" | "pago_fallido" | "suspendida" | "inactiva";
  tarjeta: { marca: string | null; ultimos4: string; vence: string | null } | null;
  pagadoHasta: string | null;
  primerFalloEn: string | null;
  proximoCorteEnDias: number | null;
  monto: { importe: number; moneda: string | null; periodo: string | null } | null;
}

/** Lo que ve la propia clínica (en tuteo: es el panel, no el asistente). */
const ESTADO: Record<BillingForClinic["estado"], { titulo: string; texto: string }> = {
  sin_cobro: { titulo: "Sin tarjeta registrada", texto: "Todavía no registraste una tarjeta para pagar tu membresía." },
  al_corriente: { titulo: "Al corriente", texto: "El último pago de tu membresía salió bien." },
  pago_fallido: {
    titulo: "No pudimos cobrar tu membresía",
    texto: "Vamos a reintentarlo automáticamente. Para evitar que se interrumpa el servicio, revisa o cambia tu tarjeta.",
  },
  suspendida: {
    titulo: "Mensajes automáticos suspendidos",
    texto:
      "Por falta de pago están suspendidos los recordatorios, seguimientos y avisos de tu clínica. El asistente sigue contestando a quienes escriben. Cambia tu tarjeta para reactivarlos.",
  },
  inactiva: {
    titulo: "Clínica inactiva por falta de pago",
    texto: "El asistente no está contestando a tus pacientes. Cambia tu tarjeta y se reactiva automáticamente al pagar.",
  },
};

/**
 * La membresía de Pontic desde el panel de la clínica: cómo va el pago y registrar o cambiar la tarjeta. **La tarjeta se captura en la
 * página de Stripe, nunca acá**: el botón lleva a Stripe (`redirigir`) y Pontic no ve el número.
 */
export function MembershipCard({
  clinicId,
  redirigir = (url: string) => window.location.assign(url),
}: {
  clinicId: string;
  /** A dónde mandar a la persona para pagar. Se inyecta en las pruebas. */
  redirigir?: (url: string) => void;
}) {
  const { hasPermission } = useAuth();
  const puedeGestionar = hasPermission("membresia.gestionar");
  const [vista, setVista] = useState<BillingForClinic | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelado = false;
    api
      .get<BillingForClinic>(`/dashboard/clinics/${clinicId}/billing`)
      .then((v) => !cancelado && setVista(v))
      .catch((e) => !cancelado && setError(e instanceof ApiError ? e.message : "No se pudo consultar tu membresía"));
    return () => {
      cancelado = true;
    };
  }, [clinicId]);

  // Al volver de Stripe (`?cobro=ok`) se avisa; el pago puede tardar unos segundos en reflejarse (llega por webhook).
  useEffect(() => {
    const cobro = new URLSearchParams(window.location.search).get("cobro");
    if (cobro === "ok") toast.success("Listo: tu tarjeta quedó registrada. Puede tardar unos segundos en reflejarse aquí.");
    if (cobro === "cancelado") toast.message("No se registró ninguna tarjeta.");
  }, []);

  async function ir(tipo: "checkout" | "portal") {
    setBusy(true);
    try {
      const r = await api.post<{ url: string }>(`/dashboard/clinics/${clinicId}/billing/${tipo}`);
      redirigir(r.url);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "No se pudo abrir la página de pago");
      setBusy(false);
    }
  }

  if (error) return <p className="error-text">{error}</p>;
  // Una clínica exonerada o sin precio no paga nada: no tiene nada que mostrar.
  if (!vista || !vista.cobrable) return null;
  const e = ESTADO[vista.estado];

  return (
    <section className="card" aria-labelledby="membresia-titulo" style={{ marginTop: 16 }}>
      <h2 id="membresia-titulo" style={{ marginTop: 0 }}>
        Membresía de Pontic
      </h2>
      <p style={{ marginBottom: 4 }}>
        <strong>{e.titulo}</strong>
      </p>
      <p className="muted" style={{ marginTop: 0 }}>
        {e.texto}
      </p>
      <dl className="detail-list">
        {vista.monto && (
          <>
            <dt>Monto</dt>
            <dd>
              {vista.monto.importe.toLocaleString("es-MX")} {vista.monto.moneda} {vista.monto.periodo ? `(${vista.monto.periodo}, más IVA)` : "(más IVA)"}
            </dd>
          </>
        )}
        {vista.tarjeta && (
          <>
            <dt>Tarjeta registrada</dt>
            <dd>
              {vista.tarjeta.marca ?? "Tarjeta"} terminada en {vista.tarjeta.ultimos4}
              {vista.tarjeta.vence ? ` (vence ${vista.tarjeta.vence})` : ""}
            </dd>
          </>
        )}
        {vista.pagadoHasta && (
          <>
            <dt>Pagado hasta</dt>
            <dd>{formatDateTime(vista.pagadoHasta)}</dd>
          </>
        )}
        {vista.proximoCorteEnDias !== null && vista.estado !== "al_corriente" && vista.estado !== "inactiva" && (
          <>
            <dt>Próximo paso</dt>
            <dd>En {vista.proximoCorteEnDias} día(s)</dd>
          </>
        )}
      </dl>

      {!vista.pasarelaConfigurada ? (
        <p className="muted">El pago en línea todavía no está disponible. Comunícate con quien administra tu cuenta de Pontic.</p>
      ) : puedeGestionar ? (
        <>
          <Button type="button" disabled={busy} onClick={() => ir(vista.suscrita ? "portal" : "checkout")}>
            {vista.suscrita ? "Cambiar mi tarjeta" : "Registrar mi tarjeta"}
          </Button>
          <p className="muted" style={{ fontSize: "0.9em", marginBottom: 0 }}>
            Te llevamos a la página segura de Stripe. Pontic no ve ni guarda el número de tu tarjeta.
          </p>
        </>
      ) : (
        <p className="muted">Para cambiar la tarjeta pídeselo a quien administra tu clínica.</p>
      )}
    </section>
  );
}
