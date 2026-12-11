import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { api, ApiError } from "../../api/client";
import { Button } from "../ui/button";
import { DateField } from "../ui/date-field";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { nombreProfesional, type AgendaOpciones } from "../../lib/agenda-rules";

const SIN_ESPACIO = "__sin_espacio__";

interface Visita {
  professionalId: string;
  dateKey: string;
  roomName: string | null;
  tramos: Array<{ desde: string; hasta: string }>;
}

interface Props {
  clinicId: string;
  opciones: AgendaOpciones;
  /** Lo que se sabe del lugar donde se hizo clic en la Agenda. */
  inicial?: { professionalId?: string; date: string };
  hoy: string;
  onCerrar: () => void;
  onGuardado: () => void;
}

const formatoFecha = (dateKey: string) => {
  const [a, m, d] = dateKey.split("-");
  return `${d}/${m}/${a}`;
};

/**
 * Programar las visitas de un profesional VISITANTE: las fechas y horarios en que atiende en la clínica. Mientras no tenga una visita
 * ese día no se le ofrece ni se le agenda nada. Quitar o acortar una visita con citas agendadas pide confirmación y no las cancela.
 */
export function VisitDialog(props: Props) {
  const { clinicId, opciones } = props;
  const visitantes = opciones.profesionales.filter((p) => p.visitingOnly);

  const [professionalId, setProfessionalId] = useState(
    visitantes.find((p) => p.id === props.inicial?.professionalId)?.id ?? visitantes[0]?.id ?? ""
  );
  const [date, setDate] = useState(props.inicial?.date ?? props.hoy);
  const [desde1, setDesde1] = useState("");
  const [hasta1, setHasta1] = useState("");
  const [desde2, setDesde2] = useState("");
  const [hasta2, setHasta2] = useState("");
  const [roomId, setRoomId] = useState(SIN_ESPACIO);
  const [error, setError] = useState<string | null>(null);
  const [confirmar, setConfirmar] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [visitas, setVisitas] = useState<Visita[]>([]);

  const cargar = useCallback(async () => {
    if (!professionalId) return;
    try {
      const r = await api.get<{ visitas: Visita[] }>(
        `/dashboard/clinics/${clinicId}/visits?desde=${props.hoy}&professionalId=${professionalId}`
      );
      setVisitas(r.visitas);
    } catch {
      setVisitas([]);
    }
  }, [clinicId, professionalId, props.hoy]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const nombre = nombreProfesional(visitantes.find((p) => p.id === professionalId) ?? { name: "—", title: null });
  const tramo2Parcial = Boolean(desde2) !== Boolean(hasta2);
  const valido =
    professionalId && date && desde1 && hasta1 && hasta1 > desde1 && !tramo2Parcial && (!desde2 || (hasta2 > desde2 && desde2 >= hasta1));

  async function guardar(e: FormEvent | null, force = false) {
    e?.preventDefault();
    setError(null);
    setGuardando(true);
    try {
      const tramos = [{ desde: desde1, hasta: hasta1 }, ...(desde2 && hasta2 ? [{ desde: desde2, hasta: hasta2 }] : [])];
      await api.put(`/dashboard/clinics/${clinicId}/professionals/${professionalId}/visits`, {
        dateKey: date,
        tramos,
        roomId: roomId === SIN_ESPACIO ? null : roomId,
        force,
      });
      toast.success(
        `Visita programada: ${nombre}, el ${formatoFecha(date)} de ${tramos.map((t) => `${t.desde} a ${t.hasta}`).join(" y ")}. El asistente ya puede ofrecerle citas en ese horario.`,
        { duration: 8000 }
      );
      setConfirmar(null);
      await cargar();
      props.onGuardado();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.body.requiereConfirmacion) {
        setConfirmar(err.message);
      } else {
        setError(err instanceof ApiError ? err.message : "No se pudo guardar la visita");
      }
    } finally {
      setGuardando(false);
    }
  }

  async function quitar(v: Visita, force = false) {
    setError(null);
    try {
      await api.delete(`/dashboard/clinics/${clinicId}/professionals/${v.professionalId}/visits/${v.dateKey}${force ? "?force=true" : ""}`);
      toast.success(`Visita del ${formatoFecha(v.dateKey)} quitada.`);
      await cargar();
      props.onGuardado();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.body.requiereConfirmacion) {
        if (window.confirm(`${err.message}\n\n¿Quitar la visita de todos modos?`)) await quitar(v, true);
      } else {
        setError(err instanceof ApiError ? err.message : "No se pudo quitar la visita");
      }
    }
  }

  return (
    <Dialog open onOpenChange={(abierto) => !abierto && props.onCerrar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Agregar visita</DialogTitle>
        </DialogHeader>

        {visitantes.length === 0 ? (
          <p>
            Todavía no hay profesionales visitantes. Márcalo en <strong>Recursos → Profesionales → Editar → «Profesional visitante»</strong>.
          </p>
        ) : (
          <form onSubmit={(e) => guardar(e)}>
            <div className="field">
              <Label htmlFor="visita-prof">Profesional visitante</Label>
              <Select value={professionalId} onValueChange={(v) => v && setProfessionalId(v)}>
                <SelectTrigger id="visita-prof">
                  <SelectValue>{nombre}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {visitantes.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {nombreProfesional(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="field">
              <Label htmlFor="visita-fecha">Día de la visita</Label>
              <DateField id="visita-fecha" value={date} onChange={setDate} />
            </div>

            <div style={{ display: "flex", gap: 12 }}>
              <div className="field" style={{ flex: 1 }}>
                <Label htmlFor="visita-desde">Desde</Label>
                <Input id="visita-desde" type="time" step={900} value={desde1} onChange={(e) => setDesde1(e.target.value)} />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <Label htmlFor="visita-hasta">Hasta</Label>
                <Input id="visita-hasta" type="time" step={900} value={hasta1} onChange={(e) => setHasta1(e.target.value)} />
              </div>
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <div className="field" style={{ flex: 1 }}>
                <Label htmlFor="visita-desde2">Segundo tramo, desde (opcional)</Label>
                <Input id="visita-desde2" type="time" step={900} value={desde2} onChange={(e) => setDesde2(e.target.value)} />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <Label htmlFor="visita-hasta2">Hasta</Label>
                <Input id="visita-hasta2" type="time" step={900} value={hasta2} onChange={(e) => setHasta2(e.target.value)} />
              </div>
            </div>

            <div className="field">
              <Label htmlFor="visita-espacio">Espacio que va a usar (opcional)</Label>
              <Select value={roomId} onValueChange={(v) => v && setRoomId(v)}>
                <SelectTrigger id="visita-espacio">
                  <SelectValue>
                    {roomId === SIN_ESPACIO ? "Cualquiera disponible" : opciones.espacios.find((s) => s.id === roomId)?.name}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={SIN_ESPACIO}>Cualquiera disponible</SelectItem>
                  {opciones.espacios.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <p className="muted" style={{ fontSize: "0.85em" }}>
              Es una preferencia: si ese espacio está ocupado a esa hora, se le asigna otro libre. Cargar una visita en un día que ya tiene
              una la reemplaza.
            </p>
            {valido && (
              <p role="note" style={{ fontSize: "0.9em", background: "var(--warning-bg, #fff6e5)", borderRadius: 8, padding: "8px 12px" }}>
                <strong>Aviso:</strong> el asistente de WhatsApp podrá ofrecer y asignar citas a {nombre} el {formatoFecha(date)} solo de {desde1} a{" "}
                {hasta1}
                {desde2 && hasta2 ? ` y de ${desde2} a ${hasta2}` : ""}. Fuera de ese horario no se le ofrece nada.
              </p>
            )}

            {confirmar && (
              <div role="alert" className="error-text" style={{ marginBottom: 8 }}>
                <p style={{ margin: "0 0 6px" }}>{confirmar}</p>
                <Button type="button" variant="outline" disabled={guardando} onClick={() => guardar(null, true)}>
                  Guardar de todos modos
                </Button>
              </div>
            )}
            {error && <p className="error-text">{error}</p>}

            {visitas.length > 0 && (
              <div className="field">
                <Label>Visitas programadas de {nombre}</Label>
                <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                  {visitas.map((v) => (
                    <li key={v.dateKey}>
                      {formatoFecha(v.dateKey)}: {v.tramos.map((t) => `${t.desde}–${t.hasta}`).join(", ")}
                      {v.roomName ? ` · ${v.roomName}` : ""}{" "}
                      <button type="button" className="link-button" onClick={() => quitar(v)}>
                        Quitar
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={props.onCerrar}>
                Cerrar
              </Button>
              <Button type="submit" disabled={guardando || !valido}>
                Guardar visita
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
