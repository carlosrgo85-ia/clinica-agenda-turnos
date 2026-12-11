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
import { formatDateKey, formatDateTime } from "../lib/format";
import { DIAS_CORTOS, ESTADO_ESPERA, MOTIVO_DE_CIERRE, describirDias, describirFranja, type EsperaFila } from "../lib/waitlist";
import { mostrarTelefono } from "../lib/phone-display";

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
  const [editando, setEditando] = useState<EsperaFila | null>(null);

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
          <strong>Los avisos automáticos están apagados en esta clínica</strong> (el administrador de la plataforma los apagó). Mientras tanto la lista
          sirve para llevar el registro y avisar a mano.
        </p>
      )}

      {puedeGestionar && (
        <div style={{ marginBottom: 16 }}>
          {anotando || editando ? (
            <FormularioEspera
              key={editando?.id ?? "nueva"}
              clinicId={clinicId}
              opciones={opciones}
              editar={editando}
              onCerrar={() => {
                setAnotando(false);
                setEditando(null);
              }}
              onGuardada={async () => {
                setAnotando(false);
                setEditando(null);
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
                    {f.forAppointmentAt && <div className="muted">Quiere adelantar su cita del {formatDateTime(f.forAppointmentAt)}</div>}
                    {f.note && <div className="muted">{f.note}</div>}
                  </TableCell>
                  <TableCell>
                    <Badge variant={f.status === "activa" ? "default" : "secondary"}>{ESTADO_ESPERA[f.status]}</Badge>
                    <div className="muted">{f.source === "asistente" ? "Por WhatsApp" : "Cargada en el panel"}</div>
                    {f.closeReason && f.status !== "cumplida" && <div className="muted">{MOTIVO_DE_CIERRE[f.closeReason]}</div>}
                  </TableCell>
                  <TableCell>
                    {f.totalOffers === 0 ? "—" : `${f.totalOffers}${f.pendingOffers > 0 ? ` (${f.pendingOffers} sin responder)` : ""}`}
                  </TableCell>
                  <TableCell>
                    {puedeGestionar && f.status === "activa" && (
                      <div style={{ display: "flex", gap: 8 }}>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setAnotando(false);
                            setEditando(f);
                            window.scrollTo({ top: 0, behavior: "smooth" });
                          }}
                        >
                          Editar
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => quitar(f)}>
                          Quitar
                        </Button>
                      </div>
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

/** Anotar a alguien (sin `editar`) o editar una espera activa (con `editar`: la persona no cambia). */
function FormularioEspera({
  clinicId,
  opciones,
  editar,
  onCerrar,
  onGuardada,
}: {
  clinicId: string;
  opciones: Opciones;
  editar: EsperaFila | null;
  onCerrar: () => void;
  onGuardada: () => Promise<void>;
}) {
  const [busqueda, setBusqueda] = useState("");
  const [hallados, setHallados] = useState<PacienteHallado[]>([]);
  const [paciente, setPaciente] = useState<PacienteHallado | null>(
    editar ? { id: editar.patientId, name: editar.patientName, phone: editar.patientPhone } : null
  );
  const [servicio, setServicio] = useState(editar?.serviceName ?? "");
  const [profesional, setProfesional] = useState(editar?.professionalId ?? "");
  const [hasta, setHasta] = useState(editar?.validUntil ?? "");
  const [dias, setDias] = useState<number[]>(editar?.weekdays ?? []);
  const [desdeHora, setDesdeHora] = useState(editar?.timeFrom ?? "");
  const [hastaHora, setHastaHora] = useState(editar?.timeTo === "24:00" ? "23:59" : (editar?.timeTo ?? ""));
  const [nota, setNota] = useState(editar?.note ?? "");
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
      const cuerpo = {
        serviceName: servicio,
        professionalId: profesional || null,
        // Al editar se conserva desde cuándo valía; al anotar rige desde hoy.
        ...(editar ? { validFrom: editar.validFrom } : {}),
        validUntil: hasta || null,
        weekdays: dias,
        timeFrom: desdeHora || null,
        // «24:00» (todo el resto del día) no se puede mostrar en un campo de hora: se ve como 23:59, y si no se toca se conserva el original.
        timeTo: editar?.timeTo === "24:00" && hastaHora === "23:59" ? "24:00" : hastaHora || null,
        note: nota.trim() || null,
      };
      if (editar) {
        await api.put(`/dashboard/clinics/${clinicId}/waitlist/${editar.id}`, cuerpo);
        toast.success("Espera actualizada.");
      } else {
        await api.post(`/dashboard/clinics/${clinicId}/waitlist`, { patientId: paciente.id, ...cuerpo });
        toast.success("Anotado en la lista de espera.");
      }
      await onGuardada();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo anotar");
    } finally {
      setGuardando(false);
    }
  }

  return (
    <form className="card" onSubmit={guardar}>
      <h2 style={{ marginTop: 0 }}>{editar ? "Editar la espera" : "Anotar a alguien en la lista de espera"}</h2>

      <div className="field">
        <Label htmlFor="espera-paciente">Paciente</Label>
        {paciente ? (
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <span>
              <strong>{paciente.name ?? "Sin nombre"}</strong>
              <span className="muted"> · {mostrarTelefono(paciente.phone)}</span>
            </span>
            {!editar && (
              <Button type="button" variant="outline" size="sm" onClick={() => setPaciente(null)}>
                Cambiar
              </Button>
            )}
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
                      {p.name ?? "Sin nombre"} <span className="muted">· {mostrarTelefono(p.phone)}</span>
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
          <p className="muted" style={{ fontSize: "0.85em", margin: "4px 0 0" }}>Vacío = 60 días (máximo 180).</p>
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
          {guardando ? "Guardando…" : editar ? "Guardar cambios" : "Anotar"}
        </Button>
        <Button type="button" variant="outline" onClick={onCerrar}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
