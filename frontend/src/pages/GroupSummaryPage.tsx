import { useEffect, useState } from "react";
import { useEffectiveClinicId } from "../auth/AuthContext";
import { api, ApiError } from "../api/client";
import { ClinicScopeRequired } from "../components/shell/ClinicScopeRequired";
import { PageContainer } from "../components/shell/PageContainer";
import { Label } from "../components/ui/label";
import { DateField } from "../components/ui/date-field";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";
import { ErrorState } from "../components/ui/error-state";
import { PageSkeleton } from "../components/ui/skeleton";
import { isoADisplay } from "../lib/date-format";

interface Fila {
  citas: number;
  atendidas: number;
  canceladas: number;
  no_asistieron: number;
  sin_confirmar: number;
  futuras: number;
  tasa_cancelacion: number | null;
}

interface Resumen {
  grupo: { id: string; name: string };
  periodo: { desde: string; hasta: string };
  totales: Fila;
  sedes: Array<Fila & { clinicId: string; clinicName: string }>;
  kpis: Array<{ clave: string; etiqueta: string; valor: number | null; formato: "numero" | "porcentaje"; ayuda?: string }>;
  notas: string[];
}

const COLUMNAS: Array<{ clave: keyof Fila; titulo: string }> = [
  { clave: "citas", titulo: "Citas" },
  { clave: "atendidas", titulo: "Atendidas" },
  { clave: "canceladas", titulo: "Canceladas" },
  { clave: "no_asistieron", titulo: "No asistieron" },
  { clave: "sin_confirmar", titulo: "Sin confirmar" },
  { clave: "futuras", titulo: "Por venir" },
  { clave: "tasa_cancelacion", titulo: "% cancelación" },
];

function mostrar(clave: keyof Fila, valor: number | null): string {
  if (valor === null) return "—";
  return clave === "tasa_cancelacion" ? `${valor} %` : String(valor);
}

/**
 * Resumen de todas las sedes del grupo: totales y un comparativo por sede. **Sin listas de pacientes**
 * (están solo dentro de cada clínica). Las definiciones son las del reporte «Resumen».
 */
export function GroupSummaryPage() {
  const clinicId = useEffectiveClinicId();
  const [desde, setDesde] = useState("");
  const [hasta, setHasta] = useState("");
  const [data, setData] = useState<Resumen | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    if (!clinicId) return;
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams();
      if (desde) q.set("desde", desde);
      if (hasta) q.set("hasta", hasta);
      setData(await api.get<Resumen>(`/dashboard/clinics/${clinicId}/group/summary?${q.toString()}`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cargar el resumen del grupo");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clinicId, desde, hasta]);

  if (!clinicId) return <ClinicScopeRequired />;

  return (
    <PageContainer>
      <h1>Resumen del grupo</h1>
      <p className="muted" style={{ marginBottom: 16 }}>
        Las cifras de todas tus sedes juntas, con las definiciones del reporte «Resumen». Aquí solo hay totales:
        el detalle de pacientes está dentro de cada clínica. Ver esta pantalla queda en la auditoría.
      </p>

      <div className="card" style={{ marginBottom: 16, display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
        <div className="field" style={{ margin: 0, flex: "0 1 170px" }}>
          <Label htmlFor="gr-desde">Desde</Label>
          <DateField id="gr-desde" value={desde} onChange={setDesde} />
        </div>
        <div className="field" style={{ margin: 0, flex: "0 1 170px" }}>
          <Label htmlFor="gr-hasta">Hasta</Label>
          <DateField id="gr-hasta" value={hasta} onChange={setHasta} />
        </div>
        <p className="muted" style={{ margin: 0 }}>Sin fechas: los últimos 30 días.</p>
      </div>

      {loading ? (
        <PageSkeleton />
      ) : error ? (
        <ErrorState message={error} onRetry={load} />
      ) : data ? (
        <>
          <h2 style={{ marginTop: 0 }}>{data.grupo.name}</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            Del {isoADisplay(data.periodo.desde)} al {isoADisplay(data.periodo.hasta)} · {data.sedes.length} sede
            {data.sedes.length === 1 ? "" : "s"}
          </p>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginBottom: 24 }}>
            {data.kpis.map((k) => (
              <div key={k.clave} className="card" style={{ margin: 0, padding: 12 }} title={k.ayuda}>
                <div className="muted" style={{ fontSize: "0.85em" }}>{k.etiqueta}</div>
                <div style={{ fontSize: "1.6em", fontWeight: 600 }}>
                  {k.valor === null ? "—" : k.formato === "porcentaje" ? `${k.valor} %` : k.valor}
                </div>
              </div>
            ))}
          </div>

          <h3>Por sede</h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Sede</TableHead>
                {COLUMNAS.map((c) => (
                  <TableHead key={c.clave}>{c.titulo}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.sedes.map((s) => (
                <TableRow key={s.clinicId}>
                  <TableCell>{s.clinicName}</TableCell>
                  {COLUMNAS.map((c) => (
                    <TableCell key={c.clave}>{mostrar(c.clave, s[c.clave])}</TableCell>
                  ))}
                </TableRow>
              ))}
              <TableRow>
                <TableCell>
                  <strong>Total</strong>
                </TableCell>
                {COLUMNAS.map((c) => (
                  <TableCell key={c.clave}>
                    <strong>{mostrar(c.clave, data.totales[c.clave])}</strong>
                  </TableCell>
                ))}
              </TableRow>
            </TableBody>
          </Table>

          {data.notas.map((n) => (
            <p key={n} className="muted" style={{ fontSize: "0.85em" }}>
              {n}
            </p>
          ))}
        </>
      ) : null}
    </PageContainer>
  );
}
