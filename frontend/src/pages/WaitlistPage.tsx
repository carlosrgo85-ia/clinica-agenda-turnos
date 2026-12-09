import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { api, ApiError } from "../api/client";
import { useAuth, useEffectiveClinicId } from "../auth/AuthContext";
import { ClinicScopeRequired } from "../components/shell/ClinicScopeRequired";
import { PageContainer } from "../components/shell/PageContainer";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { DateField } from "../components/ui/date-field";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { PageSkeleton } from "../components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";
import { formatDateKey } from "../lib/format";
import { DIAS_CORTOS, ESTADO_ESPERA, describirDias, describirFranja, type EsperaFila } from "../lib/waitlist";

interface PacienteHallado {
  id: string;
  name: string | null;
  phone: string;
}
interface Opciones {
  servicios: Array<{ id: string; name: string }>;
  profesionales: Array<{ id: string; name: string }>;
}

/**
 * Lista de espera: quién quiere una cita antes (o todavía no encontró lugar) y para qué servicio y cuándo. La asistente puede ver
 * a todos, filtrar por servicio o profesional y anotar a alguien nuevo (por ejemplo, un paciente que está en el consultorio y pide que
 * le avisen si se libera un lugar). El asistente de WhatsApp también anota ahí a quien se lo pide.
 *
 * **Anotarse no reserva nada.** Cuando se cancela o se mueve una cita, el sistema avisa por WhatsApp a quienes esperan ese lugar (a varios
 * a la vez: gana quien confirme primero), si el super-admin prendió los avisos de la clínica.
 */
export function WaitlistPage() {
  const clinicId = useEffectiveClinicId();
  const { hasPermission } = useAuth();
  const puedeGestionar = hasPermission("espera.gestionar");

  const [filas, setFilas] = useState<EsperaFila[] | null>(null);
  const [avisosAutomaticos, setAvisosAutomaticos] = useState(true);
  const [opciones, setOpciones] = useState<Opciones>({ servicios: [], profesionales: [] });
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [servicio, setServicio] = useState("");
  const [profesional, setProfesional] = useState("");
  const [estado, setEstado] = useState<"activa" | "todas">("activa");
  const [anotando, setAnotando] = useState(false);

  const cargar = useCallback(async () => {
    if (!clinicId) return;
    setError(null);
    const params = new URLSearchParams({ status: estado });
    if (q.trim()) params.set("q", q.trim());
    if (servicio) params.set("service", servicio);
    if (profesional) params.set("professionalId", profesional);
    try {
      const r = await api.get<{ esperas: EsperaFila[]; avisosAutomaticos: boolean }>(
        `/dashboard/clinics/${clinicId}/waitlist?${params.toString()}`
      );
      setFilas(r.esperas);
      setAvisosAutomaticos(r.avisosAutomaticos);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cargar la lista de espera");
    }
  }, [clinicId, estado, q, servicio, profesional]);

  useEffect(() => {
    const espera = setTimeout(cargar, 250);
    return () => clearTimeout(espera);
  }, [cargar]);

  useEffect(() => {
    if (!clinicId) return;
    api
      .get<Opciones>(`/dashboard/clinics/${clinicId}/agenda-options`)
      .then((r) => setOpciones({ servicios: r.servicios, profesionales: r.profesionales }))
      .catch(() => setOpciones({ servicios: [], profesionales: [] }));
  }, [clinicId]);

  async function quitar(fila: EsperaFila) {
    if (!clinicId) return;
    try {
      await api.delete(`/dashboard/clinics/${clinicId}/waitlist/${fila.id}`);
      toast.success("Quitada de la lista de espera.");
      await cargar();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "No se pudo quitar");
    }
  }

  if (!clinicId) return <ClinicScopeRequired />;

  return (
    <PageContainer>
      <h1>Lista de espera</h1>
      <p className="muted" style={{ marginBottom: 16 }}>
        Quienes quieren una cita antes de la que hay, o todavía no encontraron lugar. Anotarse no reserva nada: cuando se cancela o se mueve una
        cita, se avisa por WhatsApp a quienes esperan ese lugar y gana quien confirme primero.
      </p>

      {!avisosAutomaticos && (
        <p className="muted" role="note" style={{ marginBottom: 16 }}>
          <strong>Los avisos automáticos están apagados en esta clínica</strong> (los prende el administrador de la plataforma cuando la plantilla de
          WhatsApp está aprobada). Mientras tanto la lista sirve para llevar el registro y avisar a mano.
        </p>
      )}

      {puedeGestionar && (
        <div style={{ marginBottom: 16 }}>
          {anotando ? (
            <NuevaEspera
              clinicId={clinicId}
              opciones={opciones}
              onCerrar={() => setAnotando(false)}
              onCreada={async () => {
                setAnotando(false);
                await cargar();
              }}
            />
          ) : (
            <Button onClick={() => setAnotando(true)}>Anotar a alguien</Button>
          )}
        </div>
      )}

      <div className="card" style={{ marginBottom: 16, display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
        <div className="field" style={{ margin: 0, flex: "2 1 220px" }}>
          <Label htmlFor="espera-q">Buscar</Label>
          <Input id="espera-q" placeholder="Nombre o teléfono" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="field" style={{ margin: 0, flex: "1 1 180px" }}>
          <Label htmlFor="espera-servicio">Servicio</Label>
          <select id="espera-servicio" className="input" value={servicio} onChange={(e) => setServicio(e.target.value)}>
            <option value="">Todos</option>
            {opciones.servicios.map((s) => (
              <option key={s.id} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field" style={{ margin: 0, flex: "1 1 180px" }}>
          <Label htmlFor="espera-prof">Profesional</Label>
          <select id="espera-prof" className="input" value={profesional} onChange={(e) => setProfesional(e.target.value)}>
            <option value="">Todos</option>
            {opciones.profesionales.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div className="checkbox-field" style={{ margin: 0 }}>
          <Checkbox id="espera-todas" checked={estado === "todas"} onCheckedChange={(v) => setEstado(v === true ? "todas" : "activa")} />
          <Label htmlFor="espera-todas">Incluir las que ya terminaron</Label>
        </div>
      </div>

      {error && !filas ? (
        <ErrorState message={error} onRetry={cargar} />
      ) : !filas ? (
        <PageSkeleton />
      ) : filas.length === 0 ? (
        <EmptyState title="No hay nadie en la lista de espera" description="Cuando alguien pida que le avisen si se libera un lugar, aparece acá." />
      ) : (
        <div className="card" style={{ overflowX: "auto" }}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Paciente</TableHead>
                <TableHead>Servicio</TableHead>
                <TableHead>Le sirve</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead>Avisos</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filas.map((f) => (
                <TableRow key={f.id}>
                  <TableCell>
                    <Link to={`/patients/${f.patientId}`}>{f.patientName}</Link>
                    <div className="muted">{f.patientPhone}</div>
                  </TableCell>
                  <TableCell>
                    {f.serviceName}
                    <div className="muted">{f.professionalName ? `Con ${f.professionalName}` : "Cualquier profesional"}</div>
                  </TableCell>
                  <TableCell>
                    {formatDateKey(f.validFrom)} al {formatDateKey(f.validUntil)}
                    <div className="muted">
                      {describirDias(f.weekdays)} · {describirFranja(f.timeFrom, f.timeTo)}
                    </div>
                    {f.note && <div className="muted">{f.note}</div>}
                  </TableCell>
                  <TableCell>
                    <Badge variant={f.status === "activa" ? "default" : "secondary"}>{ESTADO_ESPERA[f.status]}</Badge>
                    <div className="muted">{f.source === "asistente" ? "Por WhatsApp" : "Cargada en el panel"}</div>
                  </TableCell>
                  <TableCell>
                    {f.totalOffers === 0 ? "—" : `${f.totalOffers}${f.pendingOffers > 0 ? ` (${f.pendingOffers} sin responder)` : ""}`}
                  </TableCell>
                  <TableCell>
                    {puedeGestionar && f.status === "activa" && (
                      <Button variant="outline" size="sm" onClick={() => quitar(f)}>
                        Quitar
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </PageContainer>
  );
}

function NuevaEspera({
  clinicId,
  opciones,
  onCerrar,
  onCreada,
}: {
  clinicId: string;
  opciones: Opciones;
  onCerrar: () => void;
  onCreada: () => Promise<void>;
}) {
  const [busqueda, setBusqueda] = useState("");
  const [hallados, setHallados] = useState<PacienteHallado[]>([]);
  const [paciente, setPaciente] = useState<PacienteHallado | null>(null);
  const [servicio, setServicio] = useState("");
  const [profesional, setProfesional] = useState("");
  const [hasta, setHasta] = useState("");
  const [dias, setDias] = useState<number[]>([]);
  const [desdeHora, setDesdeHora] = useState("");
  const [hastaHora, setHastaHora] = useState("");
  const [nota, setNota] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (paciente || busqueda.trim().length < 2) {
      setHallados([]);
      return;
    }
    let cancelado = false;
    const espera = setTimeout(() => {
      api
        .get<{ pacientes: PacienteHallado[] }>(`/dashboard/clinics/${clinicId}/patients/search?q=${encodeURIComponent(busqueda.trim())}`)
        .then((r) => !cancelado && setHallados(r.pacientes))
        .catch(() => !cancelado && setHallados([]));
    }, 250);
    return () => {
      cancelado = true;
      clearTimeout(espera);
    };
  }, [busqueda, clinicId, paciente]);

  const franjaIncompleta = Boolean(desdeHora) !== Boolean(hastaHora);

  async function guardar(e: FormEvent) {
    e.preventDefault();
    if (!paciente) return;
    setGuardando(true);
    setError(null);
    try {
      await api.post(`/dashboard/clinics/${clinicId}/waitlist`, {
        patientId: paciente.id,
        serviceName: servicio,
        professionalId: profesional || null,
        validUntil: hasta || null,
        weekdays: dias,
        timeFrom: desdeHora || null,
        timeTo: hastaHora || null,
        note: nota.trim() || null,
      });
      toast.success("Anotado en la lista de espera.");
      await onCreada();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo anotar");
    } finally {
      setGuardando(false);
    }
  }

  return (
    <form className="card" onSubmit={guardar}>
      <h2 style={{ marginTop: 0 }}>Anotar a alguien en la lista de espera</h2>

      <div className="field">
        <Label htmlFor="espera-paciente">Paciente</Label>
        {paciente ? (
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <span>
              <strong>{paciente.name ?? "Sin nombre"}</strong>
              <span className="muted"> · {paciente.phone}</span>
            </span>
            <Button type="button" variant="outline" size="sm" onClick={() => setPaciente(null)}>
              Cambiar
            </Button>
          </div>
        ) : (
          <>
            <Input
              id="espera-paciente"
              placeholder="Busca por nombre o teléfono"
              autoComplete="off"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
            />
            {hallados.length > 0 && (
              <ul className="agenda-resultados">
                {hallados.map((p) => (
                  <li key={p.id}>
                    <button type="button" onClick={() => setPaciente(p)}>
                      {p.name ?? "Sin nombre"} <span className="muted">· {p.phone}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="muted" style={{ fontSize: "0.85em", margin: "4px 0 0" }}>
              El paciente tiene que existir: se carga desde <Link to="/patients">Pacientes</Link>.
            </p>
          </>
        )}
      </div>

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <div className="field" style={{ flex: "1 1 220px" }}>
          <Label htmlFor="espera-svc">Servicio</Label>
          <select id="espera-svc" className="input" value={servicio} onChange={(e) => setServicio(e.target.value)}>
            <option value="" disabled>
              Elige un servicio
            </option>
            {opciones.servicios.map((s) => (
              <option key={s.id} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field" style={{ flex: "1 1 220px" }}>
          <Label htmlFor="espera-pro">Profesional</Label>
          <select id="espera-pro" className="input" value={profesional} onChange={(e) => setProfesional(e.target.value)}>
            <option value="">Cualquiera</option>
            {opciones.profesionales.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field" style={{ flex: "0 1 180px" }}>
          <Label htmlFor="espera-hasta">Le sirve hasta</Label>
          <DateField id="espera-hasta" value={hasta} onChange={setHasta} />
          <p className="muted" style={{ fontSize: "0.85em", margin: "4px 0 0" }}>Vacío = 60 días.</p>
        </div>
      </div>

      <div className="field">
        <Label>Días que le sirven</Label>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          {DIAS_CORTOS.map((d, i) => (
            <label key={d} className="checkbox-field" style={{ margin: 0 }}>
              <Checkbox
                checked={dias.includes(i)}
                onCheckedChange={(v) => setDias((prev) => (v === true ? [...prev, i].sort() : prev.filter((x) => x !== i)))}
              />
              {d}
            </label>
          ))}
        </div>
        <p className="muted" style={{ fontSize: "0.85em", margin: "4px 0 0" }}>Sin marcar = cualquier día.</p>
      </div>

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <div className="field" style={{ flex: "0 1 140px" }}>
          <Label htmlFor="espera-desde-h">Desde las</Label>
          <Input id="espera-desde-h" type="time" value={desdeHora} onChange={(e) => setDesdeHora(e.target.value)} />
        </div>
        <div className="field" style={{ flex: "0 1 140px" }}>
          <Label htmlFor="espera-hasta-h">Hasta las</Label>
          <Input id="espera-hasta-h" type="time" value={hastaHora} onChange={(e) => setHastaHora(e.target.value)} />
        </div>
        <div className="field" style={{ flex: "1 1 240px" }}>
          <Label htmlFor="espera-nota">Nota (opcional)</Label>
          <Input id="espera-nota" maxLength={200} placeholder="Ej. prefiere por la tarde" value={nota} onChange={(e) => setNota(e.target.value)} />
        </div>
      </div>
      <p className="muted" style={{ fontSize: "0.85em" }}>
        La franja horaria es opcional (los dos campos o ninguno). La nota la ve solo el personal; no se le manda al asistente.
      </p>

      {franjaIncompleta && <p className="error-text">Completa la hora de inicio y la de fin, o deja las dos vacías.</p>}
      {error && <p className="error-text">{error}</p>}
      <div style={{ display: "flex", gap: 8 }}>
        <Button type="submit" disabled={guardando || !paciente || !servicio || franjaIncompleta}>
          {guardando ? "Guardando…" : "Anotar"}
        </Button>
        <Button type="button" variant="outline" onClick={onCerrar}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
