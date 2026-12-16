import { useEffect, useState, type FormEvent } from "react";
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

interface GroupRow {
  id: string;
  name: string;
  additionalClinicDiscountPct: number | null;
  clinics: { id: string; name: string; active: boolean }[];
  users: { id: string; email: string; name: string; active: boolean }[];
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

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <h2>{group.name}</h2>

      <div className="field" style={{ maxWidth: 320 }}>
        <Label htmlFor={`pct-${group.id}`}>Descuento de la 2.ª clínica en adelante (%)</Label>
        <div style={{ display: "flex", gap: 8 }}>
          <Input id={`pct-${group.id}`} type="number" min={0} max={90} step={1} value={pct} onChange={(e) => setPct(e.target.value)} disabled={!canEdit} />
          {canEdit && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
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

      <h3 style={{ marginTop: 16 }}>Clínicas</h3>
      {group.clinics.length === 0 ? (
        <p className="muted">Sin clínicas todavía.</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0 }}>
          {group.clinics.map((c, i) => (
            <li key={c.id} style={{ display: "flex", gap: 8, alignItems: "center", padding: "4px 0" }}>
              <span>{c.name}</span>
              {i === 0 && <Badge variant="secondary">Principal</Badge>}
              {!c.active && <Badge variant="outline">Inactiva</Badge>}
              {canEdit && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => run(() => api.delete(`/platform/groups/${group.id}/clinics/${c.id}`), `${c.name} salió del grupo.`)}
                >
                  Sacar
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && libres.length > 0 && (
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          <select aria-label="Clínica a agregar" value={clinicaId} onChange={(e) => setClinicaId(e.target.value)}>
            <option value="">Agregar una clínica…</option>
            {libres.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="outline"
            disabled={busy || !clinicaId}
            onClick={() => run(() => api.put(`/platform/groups/${group.id}/clinics/${clinicaId}`), "Clínica agregada.").then(() => setClinicaId(""))}
          >
            Agregar
          </Button>
        </div>
      )}

      <h3 style={{ marginTop: 16 }}>Usuarios del grupo</h3>
      {group.users.length === 0 ? (
        <p className="muted">Sin usuarios: nadie entra a todas las clínicas todavía.</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0 }}>
          {group.users.map((u) => (
            <li key={u.id}>
              {u.name} · {u.email} {!u.active && <Badge variant="outline">Inactivo</Badge>}
            </li>
          ))}
        </ul>
      )}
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
