import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useAuth, isPlatformUser } from "../auth/AuthContext";
import { api, ApiError } from "../api/client";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Badge } from "../components/ui/badge";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { PageSkeleton } from "../components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";

interface GroupRow {
  id: string;
  name: string;
  additionalClinicDiscountPct: number | null;
  clinics: { id: string; name: string; active: boolean }[];
  users: { id: string; email: string; name: string; active: boolean; invitacionPendiente: boolean }[];
}

interface ClinicOption {
  id: string;
  name: string;
  groupId?: string | null;
}

/**
 * Grupos de clínicas: un dueño con varias. Es un vínculo (el usuario del grupo entra a todas sus
 * clínicas y elige sede) y una regla pública de precio (descuento fijo para la 2.ª clínica en
 * adelante). **No mezcla datos**: cada clínica sigue con su contrato, su membresía y sus pacientes.
 */
export function PlatformGroupsPage() {
  const { user, hasPermission } = useAuth();
  const canEdit = hasPermission("clinicas.editar");
  const canCreate = hasPermission("clinicas.crear");

  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [clinics, setClinics] = useState<ClinicOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nombre, setNombre] = useState("");
  const [descuento, setDescuento] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [g, c] = await Promise.all([
        api.get<GroupRow[]>("/platform/groups"),
        api.get<ClinicOption[]>("/platform/clinics"),
      ]);
      setGroups(g);
      setClinics(c);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudieron cargar los grupos");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  if (user && !isPlatformUser(user)) {
    return <p className="muted">Esta pantalla es de plataforma — un usuario de clínica no tiene acceso.</p>;
  }

  async function run(accion: () => Promise<unknown>, exito: string) {
    setBusy(true);
    try {
      await accion();
      toast.success(exito);
      await load();
      return true;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "No se pudo guardar");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function crear(e: FormEvent) {
    e.preventDefault();
    const pct = descuento.trim() === "" ? null : Number(descuento);
    const ok = await run(
      () => api.post("/platform/groups", { name: nombre.trim(), additionalClinicDiscountPct: pct }),
      "Grupo creado."
    );
    if (ok) {
      setNombre("");
      setDescuento("");
    }
  }

  const enGrupo = new Set(groups.flatMap((g) => g.clinics.map((c) => c.id)));
  const libres = clinics.filter((c) => !enGrupo.has(c.id));

  return (
    <div>
      <h1>Grupos de clínicas</h1>
      <p className="muted">
        Para un dueño con varias clínicas: su usuario de grupo entra a todas y elige sede, y las clínicas
        adicionales tienen un descuento fijo. Cada clínica conserva su contrato, su membresía y sus datos.
      </p>

      {canCreate && (
        <form className="card" onSubmit={crear} style={{ margin: "16px 0 24px", maxWidth: 520 }}>
          <h2>Nuevo grupo</h2>
          <div className="field">
            <Label htmlFor="grupo-nombre">Nombre</Label>
            <Input id="grupo-nombre" value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Ej. Clínicas Dr. Pérez" />
          </div>
          <div className="field">
            <Label htmlFor="grupo-descuento">Descuento de la 2.ª clínica en adelante (%)</Label>
            <Input
              id="grupo-descuento"
              type="number"
              min={0}
              max={90}
              step={1}
              value={descuento}
              onChange={(e) => setDescuento(e.target.value)}
              placeholder="0 a 90, vacío = sin descuento"
            />
          </div>
          <Button type="submit" disabled={busy || nombre.trim().length < 2} style={{ marginTop: 12 }}>
            Crear grupo
          </Button>
        </form>
      )}

      {loading ? (
        <PageSkeleton />
      ) : error ? (
        <ErrorState message={error} onRetry={load} />
      ) : groups.length === 0 ? (
        <EmptyState title="Todavía no hay grupos" description="Crea uno para vincular las clínicas de un mismo dueño." />
      ) : (
        groups.map((g) => (
          <GroupCard key={g.id} group={g} libres={libres} canEdit={canEdit} busy={busy} run={run} />
        ))
      )}
    </div>
  );
}

function GroupCard({
  group,
  libres,
  canEdit,
  busy,
  run,
}: {
  group: GroupRow;
  libres: ClinicOption[];
  canEdit: boolean;
  busy: boolean;
  run: (accion: () => Promise<unknown>, exito: string) => Promise<boolean>;
}) {
  const [pct, setPct] = useState(group.additionalClinicDiscountPct?.toString() ?? "");
  const [clinicaId, setClinicaId] = useState("");
  const [email, setEmail] = useState("");
  const [nombre, setNombre] = useState("");
  const [aSacar, setASacar] = useState<{ id: string; name: string } | null>(null);
  const [aDesactivar, setADesactivar] = useState<{ id: string; name: string } | null>(null);
  const { setViewingClinic } = useAuth();
  const navigate = useNavigate();
  const principal = group.clinics[0];
  const pendientes = group.users.filter((u) => u.invitacionPendiente && u.active).length;
  const pctGuardado = group.additionalClinicDiscountPct?.toString() ?? "";

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h2 style={{ marginBottom: 4 }}>{group.name}</h2>
          <p className="muted" style={{ margin: 0 }}>
            {group.clinics.length} {group.clinics.length === 1 ? "clínica" : "clínicas"} · {group.users.length}{" "}
            {group.users.length === 1 ? "usuario" : "usuarios"}
            {pendientes > 0 && ` (${pendientes} con invitación pendiente)`}
            {group.additionalClinicDiscountPct ? ` · ${group.additionalClinicDiscountPct} % de descuento en las adicionales` : ""}
          </p>
        </div>
        {principal && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              // El resumen se ve «dentro» de una sede del grupo: se entra a la principal, como con «Entrar a esta clínica».
              setViewingClinic({ id: principal.id, name: principal.name });
              navigate("/group-summary");
            }}
          >
            Ver resumen del grupo
          </Button>
        )}
      </div>

      <div className="field" style={{ maxWidth: 320 }}>
        <Label htmlFor={`pct-${group.id}`}>Descuento de la 2.ª clínica en adelante (%)</Label>
        <div style={{ display: "flex", gap: 8 }}>
          <Input id={`pct-${group.id}`} type="number" min={0} max={90} step={1} value={pct} onChange={(e) => setPct(e.target.value)} disabled={!canEdit} />
          {canEdit && (
            <Button
              type="button"
              variant="outline"
              disabled={busy || pct === pctGuardado}
              onClick={() =>
                run(
                  () => api.put(`/platform/groups/${group.id}`, { additionalClinicDiscountPct: pct.trim() === "" ? null : Number(pct) }),
                  "Descuento guardado."
                )
              }
            >
              Guardar
            </Button>
          )}
        </div>
        <p className="muted" style={{ fontSize: 13 }}>
          La clínica más antigua del grupo paga el precio normal. En el detalle de cada una se ve el precio sugerido.
        </p>
      </div>

      <h3 style={{ marginTop: 16 }}>Clínicas ({group.clinics.length})</h3>
      <Table aria-label={`Clínicas de ${group.name}`}>
        <TableHeader>
          <TableRow>
            <TableHead>Clínica</TableHead>
            <TableHead>Rol</TableHead>
            <TableHead>Precio de membresía</TableHead>
            {canEdit && <TableHead style={{ textAlign: "right" }}>Acciones</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {group.clinics.length === 0 && (
            <TableRow>
              <TableCell colSpan={canEdit ? 4 : 3} className="muted">
                Sin clínicas todavía.
              </TableCell>
            </TableRow>
          )}
          {group.clinics.map((c, i) => (
            <TableRow key={c.id}>
              <TableCell>
                <Link to={`/platform/clinics/${c.id}`}>{c.name}</Link> {!c.active && <Badge variant="outline">Inactiva</Badge>}
              </TableCell>
              <TableCell>{i === 0 ? <Badge variant="secondary">Principal</Badge> : "Adicional"}</TableCell>
              <TableCell>
                {i === 0
                  ? "Precio normal"
                  : group.additionalClinicDiscountPct
                    ? `${group.additionalClinicDiscountPct} % de descuento`
                    : "Sin descuento"}
              </TableCell>
              {canEdit && (
                <TableCell style={{ textAlign: "right" }}>
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setASacar({ id: c.id, name: c.name })}>
                    Sacar
                  </Button>
                </TableCell>
              )}
            </TableRow>
          ))}
          {canEdit && libres.length > 0 && (
            <TableRow>
              <TableCell colSpan={3}>
                <Select value={clinicaId} onValueChange={(v) => v && setClinicaId(v)}>
                  <SelectTrigger aria-label="Clínica a agregar">
                    <SelectValue placeholder="Agregar una clínica…">
                      {libres.find((c) => c.id === clinicaId)?.name ?? "Agregar una clínica…"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {libres.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </TableCell>
              <TableCell style={{ textAlign: "right" }}>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || !clinicaId}
                  onClick={() => run(() => api.put(`/platform/groups/${group.id}/clinics/${clinicaId}`), "Clínica agregada.").then(() => setClinicaId(""))}
                >
                  Agregar
                </Button>
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>

      <AlertDialog open={aSacar !== null} onOpenChange={(abierto) => !abierto && setASacar(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Sacar «{aSacar?.name}» del grupo?</AlertDialogTitle>
            <AlertDialogDescription>
              Los usuarios del grupo perderán el acceso a esta clínica al instante y sus doctores vinculados dejarán de ocuparse entre
              sedes. La clínica conserva sus datos y su contrato; si vuelve a tener un precio de grupo, hay que revisar su membresía.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const c = aSacar;
                setASacar(null);
                if (c) run(() => api.delete(`/platform/groups/${group.id}/clinics/${c.id}`), `${c.name} salió del grupo.`);
              }}
            >
              Sacar del grupo
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <h3 style={{ marginTop: 16 }}>Usuarios del grupo</h3>
      <Table aria-label={`Usuarios de ${group.name}`}>
        <TableHeader>
          <TableRow>
            <TableHead>Nombre</TableHead>
            <TableHead>Correo</TableHead>
            <TableHead>Estado</TableHead>
            {canEdit && <TableHead style={{ textAlign: "right" }}>Acciones</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {group.users.length === 0 && (
            <TableRow>
              <TableCell colSpan={canEdit ? 4 : 3} className="muted">
                Sin usuarios: nadie entra a todas las clínicas todavía.
              </TableCell>
            </TableRow>
          )}
          {group.users.map((u) => (
            <TableRow key={u.id}>
              <TableCell>{u.name}</TableCell>
              <TableCell>{u.email}</TableCell>
              <TableCell>
                {!u.active ? (
                  <Badge variant="outline">Inactivo</Badge>
                ) : u.invitacionPendiente ? (
                  <Badge variant="outline">Invitación pendiente</Badge>
                ) : (
                  <Badge variant="secondary">Activo</Badge>
                )}
              </TableCell>
              {canEdit && (
                <TableCell style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                  {u.active && u.invitacionPendiente && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => run(() => api.post(`/platform/groups/${group.id}/users/${u.id}/invitation`), `Invitación reenviada a ${u.email}.`)}
                    >
                      Reenviar invitación
                    </Button>
                  )}
                  {u.active ? (
                    <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setADesactivar({ id: u.id, name: u.name })}>
                      Desactivar
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => run(() => api.put(`/platform/groups/${group.id}/users/${u.id}`, { active: true }), `${u.name} quedó activo.`)}
                    >
                      Activar
                    </Button>
                  )}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <AlertDialog open={aDesactivar !== null} onOpenChange={(abierto) => !abierto && setADesactivar(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Desactivar a {aDesactivar?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Dejará de poder entrar a todas las clínicas del grupo en su siguiente pedido (una sesión abierta se cae). No se borra nada: queda su
              historial y se puede volver a activar.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const u = aDesactivar;
                setADesactivar(null);
                if (u) run(() => api.put(`/platform/groups/${group.id}/users/${u.id}`, { active: false }), `${u.name} quedó desactivado.`);
              }}
            >
              Desactivar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {canEdit && (
        <form
          style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            run(() => api.post(`/platform/groups/${group.id}/users`, { name: nombre, email }), "Usuario creado: se le envió la invitación.").then(() => {
              setNombre("");
              setEmail("");
            });
          }}
        >
          <Input aria-label="Nombre" placeholder="Nombre" value={nombre} onChange={(e) => setNombre(e.target.value)} style={{ maxWidth: 200 }} />
          <Input aria-label="Correo" type="email" placeholder="correo@dueno.com" value={email} onChange={(e) => setEmail(e.target.value)} style={{ maxWidth: 260 }} />
          <Button type="submit" variant="outline" disabled={busy || !nombre.trim() || !email.trim()}>
            Crear usuario del grupo
          </Button>
        </form>
      )}
    </div>
  );
}
