import { useEffect, useState, type FormEvent } from "react";
import { Stethoscope } from "lucide-react";
import { toast } from "sonner";
import { useAuth, useEffectiveClinicId } from "../auth/AuthContext";
import { ClinicScopeRequired } from "../components/shell/ClinicScopeRequired";
import { api, ApiError } from "../api/client";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Switch } from "../components/ui/switch";
import { Checkbox } from "../components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { Badge } from "../components/ui/badge";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { PageSkeleton } from "../components/ui/skeleton";
import { CheckList } from "../components/CheckList";

/** Los 11 colores de evento de Google Calendar: id (`colorId`), nombre y el tono aproximado. */
const COLORES_GOOGLE = [
  { id: "1", label: "Lavanda", hex: "#7986cb" },
  { id: "2", label: "Salvia", hex: "#33b679" },
  { id: "3", label: "Uva", hex: "#8e24aa" },
  { id: "4", label: "Flamenco", hex: "#e67c73" },
  { id: "5", label: "Banana", hex: "#f6bf26" },
  { id: "6", label: "Mandarina", hex: "#f4511e" },
  { id: "7", label: "Pavo real", hex: "#039be5" },
  { id: "8", label: "Grafito", hex: "#616161" },
  { id: "9", label: "Arándano", hex: "#3f51b5" },
  { id: "10", label: "Albahaca", hex: "#0b8043" },
  { id: "11", label: "Tomate", hex: "#d50000" },
];
const SIN_COLOR = "__sin_color__";

interface Titulo {
  id: string;
  name: string;
}

interface Profesional {
  id: string;
  name: string;
  titleId: string | null;
  /** El nombre del título, ya resuelto por el backend. */
  title: string | null;
  active: boolean;
  preferredRoomId: string | null;
  preferredRoomName: string | null;
  contactEmail: string | null;
  whatsappPhone: string | null;
  notifyByEmail: boolean;
  notifyByWhatsapp: boolean;
  /** De qué avisa (además del canal): citas nuevas, cambios y cancelaciones. */
  notifyOnCreate: boolean;
  notifyOnChange: boolean;
  notifyOnCancel: boolean;
  /** Color con el que marca sus citas en un calendario compartido (colorId de Google). */
  calendarColorId: string | null;
  /** Visitante: no está fijo en la clínica; solo atiende en las visitas que se le programan desde la Agenda. */
  visitingOnly: boolean;
  /** Los servicios que realiza. Vacío = no hace nada: no se le agenda. */
  servicios: Array<{ id: string; name: string; active: boolean }>;
  turnosFuturos: number;
}

interface Espacio {
  id: string;
  name: string;
  active: boolean;
  turnosFuturos: number;
}

interface Equipo extends Espacio {
  type: string;
  inactiveReason: string | null;
}

/** Lo que devuelve `GET .../group-info`: el grupo de la clínica y los doctores de otras sedes. `group: null` = clínica sin grupo. */
interface GrupoInfo {
  group: { id: string; name: string; defaultTravelMinutes: number } | null;
  clinics: Array<{ id: string; name: string }>;
  pairs: Array<{ clinicAId: string; clinicBId: string; minutes: number }>;
  candidates: Array<{
    id: string;
    name: string;
    clinicId: string;
    clinicName: string;
    linkedClinicNames: string[];
    linkedHere: boolean;
    contactEmail: string | null;
    whatsappPhone: string | null;
  }>;
  /** Por ficha de ESTA clínica: en qué otras sedes está la misma persona. */
  links: Record<string, string[]>;
  canConfigureTravel: boolean;
}

interface Recursos {
  /** Los servicios activos del catálogo. Vacío = la clínica no tiene catálogo. */
  serviciosDisponibles: Array<{ id: string; name: string }>;
  /** Los títulos que la plataforma le habilitó a esta clínica. */
  titulos: Titulo[];
  profesionales: Profesional[];
  espacios: Espacio[];
  equipos: Equipo[];
}

/** "Sin espacio fijo" no puede ser "": Radix lo usa para "sin selección". */
const SIN_ESPACIO = "__ninguno__";
/** Mismo motivo: "sin título" necesita un valor propio, no el string vacío. */
const SIN_TITULO = "__sin_titulo__";

/**
 * Lo que la clínica tiene para atender: profesionales, espacios y equipos.
 *
 * Hasta acá no había forma de cargarlos desde la interfaz —solo el script de
 * alta o SQL directo—, así que una clínica que contrataba un profesional no
 * podía darlo de alta, y una sin ningún espacio veía rechazar todos los
 * turnos.
 *
 * **Nada se borra, se desactiva**: los turnos históricos los referencian, y
 * borrarlos dejaría la agenda pasada sin poder explicarse.
 */
export function ResourcesPage() {
  const clinicId = useEffectiveClinicId();
  const { hasPermission } = useAuth();
  const canEdit = hasPermission("recursos.editar");

  const [data, setData] = useState<Recursos | null>(null);
  const [grupo, setGrupo] = useState<GrupoInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Alta de un profesional: el mismo diálogo que la edición, con todos sus datos (visitante, calendario compartido, avisos) ANTES de guardar.
  const [creando, setCreando] = useState(false);
  const [nuevoEspacio, setNuevoEspacio] = useState("");
  const [nuevoEquipo, setNuevoEquipo] = useState({ name: "", type: "" });
  const [editando, setEditando] = useState<Profesional | null>(null);
  // El equipo que se está por dar de baja: primero se pide el motivo.
  const [dandoDeBaja, setDandoDeBaja] = useState<Equipo | null>(null);
  const [motivoDeBaja, setMotivoDeBaja] = useState("");

  async function load() {
    if (!clinicId) return;
    setLoading(true);
    setError(null);
    try {
      setData(await api.get<Recursos>(`/dashboard/clinics/${clinicId}/resources`));
      // Solo informativo: si falla, la pantalla funciona igual que una clínica sin grupo.
      api
        .get<GrupoInfo>(`/dashboard/clinics/${clinicId}/group-info`)
        .then((g) => setGrupo(g.group ? g : null))
        .catch(() => setGrupo(null));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudieron cargar los recursos");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clinicId]);

  if (!clinicId) return <ClinicScopeRequired />;
  if (loading) return <PageSkeleton />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  const espaciosActivos = (data?.espacios ?? []).filter((e) => e.active);
  const titulos = data?.titulos ?? [];
  const catalogo = data?.serviciosDisponibles ?? [];
  const serviciosItems = catalogo.map((sv) => ({ id: sv.id, label: sv.name }));

  async function guardar(accion: () => Promise<unknown>, exito: string) {
    try {
      await accion();
      toast.success(exito);
      await load();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "No se pudo guardar");
    }
  }

  function crearEspacio(e: FormEvent) {
    e.preventDefault();
    const name = nuevoEspacio.trim();
    if (!name) return;
    guardar(
      () => api.post(`/dashboard/clinics/${clinicId}/rooms`, { name }),
      `"${name}" agregado.`
    ).then(() => setNuevoEspacio(""));
  }

  function crearEquipo(e: FormEvent) {
    e.preventDefault();
    const name = nuevoEquipo.name.trim();
    const type = nuevoEquipo.type.trim();
    if (!name || !type) return;
    guardar(
      () => api.post(`/dashboard/clinics/${clinicId}/resources`, { name, type }),
      `"${name}" agregado.`
    ).then(() => setNuevoEquipo({ name: "", type: "" }));
  }

  return (
    <div>
      <h1>Recursos</h1>
      <p className="muted">
        Con esto atiende la clínica. Un recurso desactivado deja de asignarse a citas nuevas, pero
        los que ya tiene agendados no se tocan.
      </p>

      <Tabs defaultValue="profesionales">
        <TabsList>
          <TabsTrigger value="profesionales">Profesionales</TabsTrigger>
          <TabsTrigger value="espacios">Espacios</TabsTrigger>
          <TabsTrigger value="equipos">Equipos críticos</TabsTrigger>
        </TabsList>

        <TabsContent value="profesionales">
          {grupo?.group && grupo.canConfigureTravel && canEdit && (
            <TrasladoEntreSedes clinicId={clinicId} grupo={grupo} onGuardado={load} />
          )}
          {canEdit && (
            <div style={{ marginBottom: 12 }}>
              <Button type="button" onClick={() => setCreando(true)}>
                Agregar profesional
              </Button>
            </div>
          )}

          <p className="muted" style={{ fontSize: "0.85em" }}>
            El espacio habitual es una preferencia, no una reserva: si está ocupado a esa hora se le
            asigna otro libre y la cita queda marcado para que se sepa por qué.
            {titulos.length === 0 && (
              <>
                {" "}
                Esta clínica todavía no tiene títulos habilitados —los habilita el equipo de la
                plataforma—, así que los profesionales se cargan sin título.
              </>
            )}
          </p>

          {(data?.profesionales ?? []).length === 0 ? (
            <EmptyState
              icon={Stethoscope}
              title="Todavía no hay profesionales"
              description="Sin al menos uno cargado no se puede agendar ninguna cita."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Profesional</TableHead>
                  <TableHead>Servicios que realiza</TableHead>
                  <TableHead>Espacio habitual</TableHead>
                  <TableHead>Avisos por</TableHead>
                  <TableHead style={{ whiteSpace: "nowrap" }}>Citas futuras</TableHead>
                  <TableHead>Activo</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {(data?.profesionales ?? []).map((p) => (
                  <TableRow key={p.id}>
                    <TableCell style={{ whiteSpace: "nowrap", verticalAlign: "middle" }}>
                      <div style={{ fontWeight: 600 }}>{p.title ? `${p.title} ${p.name}` : p.name}</div>
                      {p.visitingOnly && (
                        <Badge variant="outline" style={{ marginTop: 4 }}>
                          Visitante
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell style={{ verticalAlign: "middle" }}>
                      {p.servicios.length > 0 ? (
                        // Con catálogos grandes la lista entera ocupaba varias líneas por profesional: se muestran los primeros y el resto
                        // queda a un «+N» (con la lista completa al pasar el mouse); todos se ven y se editan en «Editar».
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
                          {p.servicios.slice(0, 4).map((sv) => (
                            <Badge key={sv.id} variant="outline">
                              {sv.name}
                            </Badge>
                          ))}
                          {p.servicios.length > 4 && (
                            <Badge variant="secondary" title={p.servicios.map((sv) => sv.name).join(", ")} style={{ cursor: "help" }}>
                              +{p.servicios.length - 4} más
                            </Badge>
                          )}
                        </div>
                      ) : catalogo.length > 0 ? (
                        <span className="error-text">
                          Ninguno: no se le agenda nada
                        </span>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell style={{ verticalAlign: "middle" }}>
                      <Select
                        value={p.preferredRoomId ?? SIN_ESPACIO}
                        disabled={!canEdit}
                        onValueChange={(v) =>
                          v &&
                          guardar(
                            () =>
                              api.put(`/dashboard/clinics/${clinicId}/professionals/${p.id}`, {
                                preferredRoomId: v === SIN_ESPACIO ? null : v,
                              }),
                            "Espacio habitual actualizado."
                          )
                        }
                      >
                        <SelectTrigger style={{ width: 190, textAlign: "left", fontSize: "0.92em", whiteSpace: "nowrap" }} aria-label="Espacio habitual">
                          <SelectValue>
                            {p.preferredRoomName ?? "Cualquiera disponible"}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={SIN_ESPACIO}>Cualquiera disponible</SelectItem>
                          {espaciosActivos.map((e) => (
                            <SelectItem key={e.id} value={e.id}>
                              {e.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell>
                      {p.notifyByEmail || p.notifyByWhatsapp ? (
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          {p.notifyByEmail && <Badge variant="outline">Email</Badge>}
                          {p.notifyByWhatsapp && <Badge variant="outline">WhatsApp</Badge>}
                        </div>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {p.turnosFuturos > 0 ? <Badge variant="outline">{p.turnosFuturos}</Badge> : <span className="muted">—</span>}
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={p.active}
                        disabled={!canEdit}
                        onCheckedChange={(active) =>
                          guardar(
                            () =>
                              api.put(`/dashboard/clinics/${clinicId}/professionals/${p.id}`, {
                                active,
                              }),
                            active ? `"${p.name}" activado.` : `"${p.name}" desactivado.`
                          )
                        }
                      />
                    </TableCell>
                    <TableCell>
                      {canEdit && (
                        <Button variant="outline" size="sm" onClick={() => setEditando(p)}>
                          Editar
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </TabsContent>

        <TabsContent value="espacios">
          {canEdit && (
            <form
              className="card"
              onSubmit={crearEspacio}
              style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}
            >
              <div className="field" style={{ marginBottom: 0, flex: "1 1 260px" }}>
                <Label htmlFor="espacio-nombre">Nombre</Label>
                <Input
                  id="espacio-nombre"
                  placeholder="Ej. Consultorio 3"
                  value={nuevoEspacio}
                  onChange={(e) => setNuevoEspacio(e.target.value)}
                />
              </div>
              <Button type="submit">Agregar</Button>
            </form>
          )}

          <p className="muted" style={{ fontSize: "0.85em" }}>
            Los consultorios o salas donde se atiende. Sin ninguno cargado, todos las citas se
            rechazan por falta de espacio.
          </p>

          <ListaSimple
            items={data?.espacios ?? []}
            vacio="Todavía no hay espacios"
            descripcionVacio="Sin al menos uno cargado no se puede agendar ninguna cita."
            canEdit={canEdit}
            onToggle={(id, active, name) =>
              guardar(
                () => api.put(`/dashboard/clinics/${clinicId}/rooms/${id}`, { active }),
                active ? `"${name}" activado.` : `"${name}" desactivado.`
              )
            }
          />
        </TabsContent>

        <TabsContent value="equipos">
          {canEdit && (
            <form
              className="card"
              onSubmit={crearEquipo}
              style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}
            >
              <div className="field" style={{ marginBottom: 0, flex: "1 1 220px" }}>
                <Label htmlFor="equipo-nombre">Nombre</Label>
                <Input
                  id="equipo-nombre"
                  placeholder="Ej. Láser diodo #1"
                  value={nuevoEquipo.name}
                  onChange={(e) => setNuevoEquipo((f) => ({ ...f, name: e.target.value }))}
                />
              </div>
              <div className="field" style={{ marginBottom: 0, flex: "1 1 200px" }}>
                <Label htmlFor="equipo-tipo">Tipo</Label>
                <Input
                  id="equipo-tipo"
                  placeholder="Ej. laser_diodo"
                  value={nuevoEquipo.type}
                  onChange={(e) => setNuevoEquipo((f) => ({ ...f, type: e.target.value }))}
                />
              </div>
              <Button type="submit">Agregar</Button>
            </form>
          )}

          <p className="muted" style={{ fontSize: "0.85em" }}>
            Los equipos de los que depende un servicio y que la clínica <strong>no tiene
            repetidos</strong>: un motor de implantes, un láser. Cargarlos aquí agrega una
            validación más al agendar — si el único motor ya está ocupado a esa hora, no se ofrece
            ni se acepta otra colocación de implante, aunque el profesional y el consultorio estén
            libres.
            <br />
            El <strong>tipo</strong> agrupa las unidades intercambiables (dos motores iguales
            comparten tipo) y es lo que cada servicio elige en "Equipo requerido". Un servicio que
            pida un tipo que no existe nunca va a tener horarios disponibles. Si ningún servicio
            depende de un equipo escaso, esto queda vacío.
          </p>

          {(data?.equipos ?? []).length === 0 ? (
            <EmptyState
              icon={Stethoscope}
              title="Todavía no hay equipos críticos"
              description="Solo hace falta si algún servicio depende de un equipo que la clínica no tiene repetido."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nombre</TableHead>
                  <TableHead>Tipo</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead>Citas por delante</TableHead>
                  <TableHead>En servicio</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(data?.equipos ?? []).map((eq) => (
                  <TableRow key={eq.id}>
                    <TableCell>{eq.name}</TableCell>
                    <TableCell>
                      <code>{eq.type}</code>
                    </TableCell>
                    <TableCell>
                      {eq.active ? (
                        <Badge variant="outline">En servicio</Badge>
                      ) : (
                        <>
                          <Badge variant="destructive">Fuera de servicio</Badge>
                          <div className="muted" style={{ fontSize: "0.85em" }}>
                            {eq.inactiveReason ?? "sin motivo cargado"}
                          </div>
                        </>
                      )}
                    </TableCell>
                    <TableCell>
                      {eq.turnosFuturos > 0 ? (
                        <Badge variant="outline">{eq.turnosFuturos}</Badge>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={eq.active}
                        disabled={!canEdit}
                        onCheckedChange={(active) => {
                          // Darlo de baja pide el motivo; reactivarlo es directo.
                          if (!active) {
                            setDandoDeBaja(eq);
                            setMotivoDeBaja("");
                            return;
                          }
                          guardar(
                            () =>
                              api.put(`/dashboard/clinics/${clinicId}/resources/${eq.id}`, {
                                active: true,
                              }),
                            `"${eq.name}" volvió a estar en servicio.`
                          );
                        }}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </TabsContent>
      </Tabs>

      {dandoDeBaja && (
        <Dialog open onOpenChange={(abierto) => !abierto && setDandoDeBaja(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Dar de baja "{dandoDeBaja.name}"</DialogTitle>
            </DialogHeader>

            <p className="muted">
              Mientras esté fuera de servicio, <strong>ningún servicio que lo requiera se va a
              poder agendar</strong>. Si un paciente pide uno, el asistente no le va a ofrecer
              horarios: le avisa que alguien de la clínica lo va a contactar y la conversación
              aparece en "Por atender" con este motivo.
            </p>

            <div className="field">
              <Label htmlFor="motivo-baja">Motivo</Label>
              <Input
                id="motivo-baja"
                placeholder="Ej. Motor dañado, en reparación"
                value={motivoDeBaja}
                onChange={(e) => setMotivoDeBaja(e.target.value)}
              />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDandoDeBaja(null)}>
                Cancelar
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={async () => {
                  const eq = dandoDeBaja;
                  setDandoDeBaja(null);
                  await guardar(
                    () =>
                      api.put(`/dashboard/clinics/${clinicId}/resources/${eq.id}`, {
                        active: false,
                        inactiveReason: motivoDeBaja,
                      }),
                    `"${eq.name}" quedó fuera de servicio.`
                  );
                }}
              >
                Dar de baja
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {creando && (
        <EditarProfesional
          modo="crear"
          grupo={grupo}
          profesional={PROFESIONAL_NUEVO}
          espacios={espaciosActivos}
          titulos={titulos}
          servicios={serviciosItems}
          onCerrar={() => setCreando(false)}
          onGuardar={async (datos) => {
            const nombre = String(datos.name ?? "");
            await guardar(() => api.post(`/dashboard/clinics/${clinicId}/professionals`, datos), `"${nombre}" agregado.`);
            setCreando(false);
          }}
        />
      )}

      {editando && (
        <EditarProfesional
          grupo={grupo}
          clinicId={clinicId}
          onVinculoCambiado={load}
          profesional={editando}
          espacios={espaciosActivos}
          titulos={titulos}
          servicios={serviciosItems}
          onCerrar={() => setEditando(null)}
          onGuardar={async (cambios) => {
            await guardar(
              () =>
                api.put(`/dashboard/clinics/${clinicId}/professionals/${editando.id}`, cambios),
              "Datos actualizados."
            );
            setEditando(null);
          }}
        />
      )}
    </div>
  );
}

/** Un profesional en blanco, con los mismos valores por defecto que la base (avisos apagados; si se marca un medio, avisa de todo). */
const PROFESIONAL_NUEVO: Profesional = {
  id: "",
  name: "",
  titleId: null,
  title: null,
  active: true,
  preferredRoomId: null,
  preferredRoomName: null,
  contactEmail: null,
  whatsappPhone: null,
  notifyByEmail: false,
  notifyByWhatsapp: false,
  notifyOnCreate: true,
  notifyOnChange: true,
  notifyOnCancel: true,
  calendarColorId: null,
  visitingOnly: false,
  servicios: [],
  turnosFuturos: 0,
};

/**
 * Los datos completos de un profesional.
 *
 * En un diálogo y no inline en la tabla: son siete campos, y dos de ellos
 * (los avisos) necesitan la explicación de al lado para que no se activen
 * sin entender qué implican.
 */
function EditarProfesional(props: {
  /** `crear`: el alta de un profesional nuevo (mismos campos que la edición, todos antes de guardar). */
  modo?: "crear" | "editar";
  profesional: Profesional;
  espacios: Espacio[];
  titulos: Titulo[];
  /** El catálogo asignable. Vacío = sin catálogo, no se pide nada. */
  servicios: Array<{ id: string; label: string }>;
  /** El grupo de la clínica, para vincular al doctor con su ficha de otra sede. */
  grupo?: GrupoInfo | null;
  clinicId?: string;
  onVinculoCambiado?: () => void;
  onCerrar: () => void;
  onGuardar: (cambios: Record<string, unknown>) => void;
}) {
  // «Ya trabaja en otra sede del grupo»: al elegir una ficha se prellena y se manda `linkToProfessionalId`.
  const [vincularCon, setVincularCon] = useState<string>("");
  // Solo a quien todavía no tiene ficha aquí: vincular dos fichas de la misma persona en una clínica no se permite.
  const candidatos = (props.grupo?.candidates ?? []).filter((c) => !c.linkedHere);
  const [serviceIds, setServiceIds] = useState<string[]>(
    props.profesional.servicios.map((sv) => sv.id)
  );
  const [errorServicios, setErrorServicios] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: props.profesional.name,
    titleId: props.profesional.titleId ?? SIN_TITULO,
    preferredRoomId: props.profesional.preferredRoomId ?? SIN_ESPACIO,
    contactEmail: props.profesional.contactEmail ?? "",
    whatsappPhone: props.profesional.whatsappPhone ?? "",
    notifyByEmail: props.profesional.notifyByEmail,
    notifyByWhatsapp: props.profesional.notifyByWhatsapp,
    notifyOnCreate: props.profesional.notifyOnCreate,
    notifyOnChange: props.profesional.notifyOnChange,
    notifyOnCancel: props.profesional.notifyOnCancel,
    calendarColorId: props.profesional.calendarColorId ?? SIN_COLOR,
    visitingOnly: props.profesional.visitingOnly,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) return;
    if (props.servicios.length > 0 && serviceIds.length === 0) {
      setErrorServicios("Un profesional necesita al menos un servicio: sin ninguno no se le agenda nada.");
      return;
    }
    props.onGuardar({
      ...(props.modo === "crear" && vincularCon ? { linkToProfessionalId: vincularCon } : {}),
      ...(props.servicios.length > 0 ? { serviceIds } : {}),
      name: form.name.trim(),
      titleId: form.titleId === SIN_TITULO ? null : form.titleId,
      preferredRoomId: form.preferredRoomId === SIN_ESPACIO ? null : form.preferredRoomId,
      contactEmail: form.contactEmail.trim(),
      whatsappPhone: form.whatsappPhone.trim(),
      notifyByEmail: form.notifyByEmail,
      notifyByWhatsapp: form.notifyByWhatsapp,
      notifyOnCreate: form.notifyOnCreate,
      notifyOnChange: form.notifyOnChange,
      notifyOnCancel: form.notifyOnCancel,
      calendarColorId: form.calendarColorId === SIN_COLOR ? null : form.calendarColorId,
      visitingOnly: form.visitingOnly,
    });
  }

  return (
    <Dialog open onOpenChange={(abierto) => !abierto && props.onCerrar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {props.modo === "crear"
              ? "Nuevo profesional"
              : props.profesional.title
                ? `${props.profesional.title} ${props.profesional.name}`
                : props.profesional.name}
          </DialogTitle>
        </DialogHeader>

        {props.modo === "crear" && candidatos.length > 0 && (
          <div className="field">
            <Label htmlFor="vincular-sede">¿Ya trabaja en otra sede del grupo?</Label>
            <select
              id="vincular-sede"
              value={vincularCon}
              onChange={(e) => {
                const id = e.target.value;
                setVincularCon(id);
                const c = candidatos.find((x) => x.id === id);
                if (c) {
                  setForm((f) => ({
                    ...f,
                    name: c.name,
                    contactEmail: c.contactEmail ?? f.contactEmail,
                    whatsappPhone: c.whatsappPhone ?? f.whatsappPhone,
                  }));
                }
              }}
            >
              <option value="">No, es un profesional nuevo</option>
              {candidatos.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} — {c.clinicName}
                </option>
              ))}
            </select>
            <p className="muted" style={{ fontSize: "0.85em" }}>
              Es la misma persona: se vinculan sus agendas. Si tiene una cita en la otra sede, aquí no se le agenda ese
              rato más el tiempo de traslado. Los servicios, el horario y el espacio se definen para esta sede.
            </p>
          </div>
        )}

        {props.modo !== "crear" && props.grupo?.group && props.clinicId && (
          <VinculoDeSedes
            clinicId={props.clinicId}
            profesionalId={props.profesional.id}
            grupo={props.grupo}
            onCambiado={props.onVinculoCambiado}
          />
        )}

        <form onSubmit={submit}>
          <div className="field">
            <Label htmlFor="edit-titulo">Título</Label>
            <Select
              value={form.titleId}
              onValueChange={(v) => v && setForm((f) => ({ ...f, titleId: v }))}
            >
              <SelectTrigger id="edit-titulo">
                <SelectValue>
                  {form.titleId === SIN_TITULO
                    ? "Sin título"
                    : props.titulos.find((t) => t.id === form.titleId)?.name ??
                      props.profesional.title}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={SIN_TITULO}>Sin título</SelectItem>
                {props.titulos.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="field">
            <Label htmlFor="edit-nombre">Nombre</Label>
            <Input
              id="edit-nombre"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </div>

          <div className="field">
            <Label htmlFor="edit-espacio">Espacio habitual</Label>
            <Select
              value={form.preferredRoomId}
              onValueChange={(v) => v && setForm((f) => ({ ...f, preferredRoomId: v }))}
            >
              <SelectTrigger id="edit-espacio">
                <SelectValue>
                  {form.preferredRoomId === SIN_ESPACIO
                    ? "Cualquiera disponible"
                    : props.espacios.find((e) => e.id === form.preferredRoomId)?.name}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={SIN_ESPACIO}>Cualquiera disponible</SelectItem>
                {props.espacios.map((e) => (
                  <SelectItem key={e.id} value={e.id}>
                    {e.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {props.servicios.length > 0 && (
            <div className="field">
              <Label>Servicios que realiza</Label>
              <CheckList
                idPrefix="edit-prof-serv"
                items={props.servicios}
                value={serviceIds}
                onChange={(v) => {
                  setServiceIds(v);
                  setErrorServicios(null);
                }}
              />
              {errorServicios && <p className="error-text">{errorServicios}</p>}
            </div>
          )}

          <div className="field">
            <div className="checkbox-field">
              <Checkbox
                id="edit-visitante"
                checked={form.visitingOnly}
                onCheckedChange={(v) => setForm((f) => ({ ...f, visitingOnly: v === true }))}
              />
              <Label htmlFor="edit-visitante">Profesional visitante (no está fijo en la clínica)</Label>
            </div>
            <p className="muted" style={{ fontSize: "0.9em", margin: "4px 0 0" }}>
              Solo atiende en las fechas que le programes desde la Agenda («Agregar visita»); el resto del tiempo no se le
              ofrece ni se le agenda nada. Si lo marcas, deja de seguir el horario semanal de la clínica.
              {props.modo !== "crear" && props.profesional.turnosFuturos > 0 && !props.profesional.visitingOnly
                ? ` Ojo: ya tiene ${props.profesional.turnosFuturos} turnos por delante; no se cancelan, pero hay que programarle visitas para poder agendar más.`
                : ""}
            </p>
          </div>

          <h4>Calendario compartido</h4>
          <div className="field">
            <Label htmlFor="edit-color">Color de sus citas en el calendario</Label>
            <Select
              value={form.calendarColorId}
              onValueChange={(v) => v && setForm((f) => ({ ...f, calendarColorId: v }))}
            >
              <SelectTrigger id="edit-color">
                <SelectValue>
                  {form.calendarColorId === SIN_COLOR
                    ? "No usar el color"
                    : COLORES_GOOGLE.find((c) => c.id === form.calendarColorId)?.label}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={SIN_COLOR}>No usar el color</SelectItem>
                {COLORES_GOOGLE.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    <span
                      aria-hidden
                      style={{
                        display: "inline-block",
                        width: 10,
                        height: 10,
                        borderRadius: "50%",
                        background: c.hex,
                        marginRight: 8,
                      }}
                    />
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="muted" style={{ fontSize: "0.85em", marginTop: 4 }}>
              Solo para clínicas que llevan a todos sus profesionales en un mismo calendario de Google. Un evento
              de ese calendario que Pontic no creó se atribuye a este profesional si (a) su nombre aparece en el
              título, (b) tiene este color o (c) su correo de arriba está entre los invitados. Si ninguna pista
              coincide, el evento bloquea a todo el equipo. De esos eventos solo se guarda el horario.
            </p>
          </div>

          <h4>Avisos de sus citas</h4>
          <p className="muted" style={{ marginTop: -8, fontSize: "0.85em" }}>
            Opcionales y apagados por default. Sirven para enterarse sin tener que mirar la agenda. Sin ningún medio marcado no
            se le avisa nada.
          </p>

          <div className="field">
            <Label htmlFor="edit-email">Email</Label>
            <Input
              id="edit-email"
              type="email"
              value={form.contactEmail}
              onChange={(e) => setForm((f) => ({ ...f, contactEmail: e.target.value }))}
            />
            <div className="checkbox-field" style={{ marginTop: 6 }}>
              <Checkbox
                id="edit-notif-email"
                checked={form.notifyByEmail}
                onCheckedChange={(v) => setForm((f) => ({ ...f, notifyByEmail: v === true }))}
              />
              <Label htmlFor="edit-notif-email">Avisarle por email</Label>
            </div>
          </div>

          <div className="field">
            <Label htmlFor="edit-wsp">WhatsApp</Label>
            <Input
              id="edit-wsp"
              placeholder="Ej. 5215512345678"
              value={form.whatsappPhone}
              onChange={(e) => setForm((f) => ({ ...f, whatsappPhone: e.target.value }))}
            />
            <div className="checkbox-field" style={{ marginTop: 6 }}>
              <Checkbox
                id="edit-notif-wsp"
                checked={form.notifyByWhatsapp}
                onCheckedChange={(v) => setForm((f) => ({ ...f, notifyByWhatsapp: v === true }))}
              />
              <Label htmlFor="edit-notif-wsp">Avisarle por WhatsApp</Label>
            </div>
            <p className="muted" style={{ fontSize: "0.85em", marginTop: 4 }}>
              Necesita que Meta apruebe en el WhatsApp de la clínica las plantillas{" "}
              <code>cita_asignada_profesional</code>, <code>cita_modificada_profesional</code> y{" "}
              <code>cita_cancelada_profesional</code>. Se crean con «Crear las que falten» en el detalle de la clínica y
              quedan pendientes hasta que Meta las apruebe; mientras tanto el aviso no llega (la cita se crea igual).
            </p>
          </div>

          <div className="field">
            <Label>Avisarle de</Label>
            {[
              { key: "notifyOnCreate", label: "Citas nuevas" },
              { key: "notifyOnChange", label: "Cambios (día, hora, espacio, servicio o profesional)" },
              { key: "notifyOnCancel", label: "Cancelaciones" },
            ].map((t) => (
              <div className="checkbox-field" style={{ marginTop: 6 }} key={t.key}>
                <Checkbox
                  id={`edit-${t.key}`}
                  checked={form[t.key as "notifyOnCreate" | "notifyOnChange" | "notifyOnCancel"]}
                  onCheckedChange={(v) => setForm((f) => ({ ...f, [t.key]: v === true }))}
                />
                <Label htmlFor={`edit-${t.key}`}>{t.label}</Label>
              </div>
            ))}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onCerrar}>
              Cancelar
            </Button>
            <Button type="submit">{props.modo === "crear" ? "Agregar" : "Guardar"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Espacios y equipos se listan igual; lo único que cambia es la columna de tipo. */
function ListaSimple(props: {
  items: Array<Espacio & { type?: string }>;
  vacio: string;
  descripcionVacio: string;
  canEdit: boolean;
  conTipo?: boolean;
  onToggle: (id: string, active: boolean, name: string) => void;
}) {
  if (props.items.length === 0) {
    return (
      <EmptyState icon={Stethoscope} title={props.vacio} description={props.descripcionVacio} />
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Nombre</TableHead>
          {props.conTipo && <TableHead>Tipo</TableHead>}
          <TableHead>Citas por delante</TableHead>
          <TableHead>Activo</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {props.items.map((item) => (
          <TableRow key={item.id}>
            <TableCell>{item.name}</TableCell>
            {props.conTipo && (
              <TableCell>
                <code>{item.type}</code>
              </TableCell>
            )}
            <TableCell>
              {item.turnosFuturos > 0 ? <Badge variant="outline">{item.turnosFuturos}</Badge> : "—"}
            </TableCell>
            <TableCell>
              <Switch
                checked={item.active}
                disabled={!props.canEdit}
                onCheckedChange={(active) => props.onToggle(item.id, active, item.name)}
              />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}


/** En la edición: en qué otras sedes está la misma persona, y vincular o quitar el vínculo. */
function VinculoDeSedes(props: {
  clinicId: string;
  profesionalId: string;
  grupo: GrupoInfo;
  onCambiado?: () => void;
}) {
  const [elegido, setElegido] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const vinculadoCon = props.grupo.links[props.profesionalId] ?? [];

  async function correr(accion: () => Promise<unknown>, exito: string) {
    setOcupado(true);
    try {
      await accion();
      toast.success(exito);
      props.onCambiado?.();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "No se pudo guardar");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <div className="field">
      <Label>Otras sedes del grupo</Label>
      {vinculadoCon.length > 0 ? (
        <>
          <p style={{ margin: "4px 0" }}>
            Es la misma persona que en: <strong>{vinculadoCon.join(", ")}</strong>. Lo que tenga allá (más el traslado)
            la ocupa aquí.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={ocupado}
            onClick={() =>
              correr(
                () => api.delete(`/dashboard/clinics/${props.clinicId}/professionals/${props.profesionalId}/link`),
                "Vínculo quitado."
              )
            }
          >
            Quitar el vínculo
          </Button>
        </>
      ) : props.grupo.candidates.some((c) => !c.linkedHere) ? (
        <div style={{ display: "flex", gap: 8 }}>
          <select aria-label="Vincular con otra sede" value={elegido} onChange={(e) => setElegido(e.target.value)}>
            <option value="">Vincular con su ficha en otra sede…</option>
            {props.grupo.candidates.filter((c) => !c.linkedHere).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} — {c.clinicName}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={ocupado || !elegido}
            onClick={() =>
              correr(
                () =>
                  api.put(`/dashboard/clinics/${props.clinicId}/professionals/${props.profesionalId}/link`, {
                    withProfessionalId: elegido,
                  }),
                "Vinculado."
              )
            }
          >
            Vincular
          </Button>
        </div>
      ) : (
        <p className="muted" style={{ margin: "4px 0" }}>
          Solo trabaja en esta sede.
        </p>
      )}
    </div>
  );
}

/** Minutos de traslado entre las sedes del grupo: uno por defecto y, si hace falta, uno por par de sedes. */
function TrasladoEntreSedes(props: { clinicId: string; grupo: GrupoInfo; onGuardado: () => void }) {
  const { grupo } = props;
  const [porDefecto, setPorDefecto] = useState(String(grupo.group?.defaultTravelMinutes ?? 30));
  const otras = grupo.clinics.filter((c) => c.id !== props.clinicId);
  const valorDe = (otra: string) =>
    grupo.pairs.find(
      (p) => (p.clinicAId === props.clinicId && p.clinicBId === otra) || (p.clinicAId === otra && p.clinicBId === props.clinicId)
    )?.minutes;
  const [pares, setPares] = useState<Record<string, string>>(
    Object.fromEntries(otras.map((c) => [c.id, valorDe(c.id) === undefined ? "" : String(valorDe(c.id))]))
  );
  const [guardando, setGuardando] = useState(false);

  async function guardar() {
    setGuardando(true);
    try {
      await api.put(`/dashboard/clinics/${props.clinicId}/group/travel-times`, {
        defaultMinutes: Number(porDefecto),
        pairs: otras.map((c) => ({
          clinicAId: props.clinicId,
          clinicBId: c.id,
          minutes: pares[c.id]?.trim() === "" ? null : Number(pares[c.id]),
        })),
      });
      toast.success("Traslado entre sedes guardado.");
      props.onGuardado();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "No se pudo guardar");
    } finally {
      setGuardando(false);
    }
  }

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <h3 style={{ marginTop: 0 }}>Traslado entre sedes</h3>
      <p className="muted" style={{ fontSize: "0.9em" }}>
        Un doctor que atiende en varias sedes del grupo no se agenda en una si en la otra tiene una cita y no alcanza el
        tiempo para llegar. Se cuenta antes y después de cada cita.
      </p>
      <div className="field" style={{ maxWidth: 260 }}>
        <Label htmlFor="traslado-default">Minutos entre sedes (por defecto)</Label>
        <Input id="traslado-default" type="number" min={0} max={480} value={porDefecto} onChange={(e) => setPorDefecto(e.target.value)} />
      </div>
      {otras.map((c) => (
        <div className="field" key={c.id} style={{ maxWidth: 360 }}>
          <Label htmlFor={`traslado-${c.id}`}>Hasta {c.name} (minutos)</Label>
          <Input
            id={`traslado-${c.id}`}
            type="number"
            min={0}
            max={480}
            placeholder={`Vacío = ${porDefecto || 30} (el del grupo)`}
            value={pares[c.id] ?? ""}
            onChange={(e) => setPares((p) => ({ ...p, [c.id]: e.target.value }))}
          />
        </div>
      ))}
      <Button type="button" variant="outline" disabled={guardando} onClick={guardar}>
        Guardar traslado
      </Button>
    </div>
  );
}
