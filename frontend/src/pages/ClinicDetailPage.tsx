import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useAuth, isPlatformUser } from "../auth/AuthContext";
import { api, ApiError } from "../api/client";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Label } from "../components/ui/label";
import { Switch } from "../components/ui/switch";
import { Checkbox } from "../components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { ErrorState } from "../components/ui/error-state";
import { PageSkeleton } from "../components/ui/skeleton";
import { formatDate, formatDateTime } from "../lib/format";
import { DateField } from "../components/ui/date-field";
import { Badge } from "../components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/ui/collapsible";

interface ClinicDetail {
  id: string;
  name: string;
  email: string;
  active: boolean;
  country: string | null;
  timezone: string;
  contactPhone: string | null;
  website: string | null;
  address: string | null;
  /** Otras señas o puntos de referencia de la dirección (opcional, una línea). */
  addressNotes?: string | null;
  googleBusinessUrl: string | null;
  privacyNoticeUrl?: string | null;
  services: string;
  whatsappPhoneNumberId: string;
  whatsappWabaId: string | null;
  facebookUrl: string | null;
  instagramUrl: string | null;
  tiktokUrl: string | null;
  billingLegalName: string | null;
  billingTaxId: string | null;
  billingAddress: string | null;
  billingPostalCode: string | null;
  billingEmail: string | null;
  urgencyNotifyEmail: string | null;
  urgencyNotifyPhone: string | null;
  minLeadMinutes: number;
  serviceNoun?: string;
  assistantName?: string | null;
  nextVisitOutreachEnabled: boolean;
  waitlistOffersEnabled: boolean;
  leadFollowUpMaxAttempts?: number;
  confirmationFollowUps?: number;
  leadFollowUpAfterMinutes?: number;
  leadFollowUpIntervalMinutes?: number;
  campaignFollowUpEnabled: boolean;
  noShowAutoContact?: boolean;
  assistantDisclosedInProfile: boolean;
  nextVisitOutreachLeadDays: number;
  reactivationMonths?: number;
  maxDormantPerDay?: number;
  plan?: { name: string; features: string[] } | null;
  _count: { users: number; professionals: number; workingHours: number };
}

/**
 * Lo que devuelve `GET /platform/clinics/:id/membership`.
 *
 * El plan viaja acá y no se lee del detalle de la clínica: es parte de la
 * membresía (un plan sin precio no se puede facturar, y un precio sin plan no
 * significa nada), y así la tarjeta se refresca sola después de guardar sin
 * quedar mostrando el plan viejo.
 */
interface MembershipView {
  planId: string | null;
  pricing: "lista" | "especial" | "exonerada" | null;
  amount: string | null;
  currency: string | null;
  billingPeriod: "mensual" | "anual" | null;
  reason: string | null;
  pricedAt: string | null;
  listPrice: { amount: string; currency: string; updatedAt: string } | null;
  listPriceStatus: "ok" | "sin_plan" | "sin_pais" | "sin_periodicidad" | "no_cargado";
  /* Tres miembros y no dos: con `{ estado: "sin_referencia" | "igual" }` junto,
     TypeScript narra la propiedad pero no descarta el miembro, así que
     `diffAmount` no existe ni después de excluir los dos estados sin diff. */
  comparacion:
    | { estado: "sin_referencia" }
    | { estado: "igual" }
    | { estado: "por_debajo" | "por_encima"; diffAmount: string; diffPercent: number };
  /** El precio de lista se tocó después de fijarle el suyo a esta clínica. */
  listaCambiadaDespues: boolean;
  currencyMismatch: { membresia: string; pais: string } | null;
  historial: Array<{
    id: string;
    changedAt: string;
    fromPricing: string | null;
    toPricing: string | null;
    fromAmount: string | null;
    toAmount: string | null;
    currency: string | null;
    reason: string | null;
    changedBy: string | null;
  }>;
}

/** Una fila de la grilla de precios de lista de un plan. */
interface PlanPriceRow {
  countryId: string;
  currency: string;
  mensual: { amount: string } | null;
  anual: { amount: string } | null;
}

interface PlanOption {
  id: string;
  name: string;
}

/** Lo que devuelve `GET /platform/clinics/:id/whatsapp/templates`. */
interface TemplateStatus {
  name: string;
  descripcion: string;
  /** `APPROVED`, `PENDING`, `REJECTED`, o `NO_CREADA` si no está en el WABA. */
  status: string;
  /** Categoría que Meta aplicó (`UTILITY`, `MARKETING`…); null si no está creada. */
  categoriaEnMeta: string | null;
  /** La que espera el catálogo y con la que se registra el costo. */
  categoriaEsperada: string;
}

interface CountryOption {
  id: string;
  name: string;
  currency: string;
  active: boolean;
  timezones: string[];
}

interface GoogleBusinessSuggestion {
  name: string | null;
  address: string | null;
  phone: string | null;
  website: string | null;
  hours: Array<{ weekday: string; startMinute: number; endMinute: number }>;
  countryCode: string | null;
  timezone: string | null;
}

const NONE = "__none__";

export function ClinicDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user, hasPermission, setViewingClinic } = useAuth();
  const canEdit = hasPermission("clinicas.editar");

  const [clinic, setClinic] = useState<ClinicDetail | null>(null);
  const [plans, setPlans] = useState<PlanOption[]>([]);
  const [countries, setCountries] = useState<CountryOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fetchingGoogle, setFetchingGoogle] = useState(false);

  /**
   * WhatsApp vive en un estado aparte del resto del formulario aunque se
   * guarde con el mismo botón: el token es una credencial que no se puede
   * mostrar (se guarda cifrada y no vuelve por la API), así que su campo
   * arranca siempre vacío y "vacío" significa "no lo cambies" — no es un
   * valor precargado que se edita, como todos los demás.
   */
  const [waForm, setWaForm] = useState({ whatsappPhoneNumberId: "", whatsappWabaId: "", whatsappToken: "" });
  const [templates, setTemplates] = useState<TemplateStatus[] | null>(null);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [templatesBusy, setTemplatesBusy] = useState(false);

  const [form, setForm] = useState({
    name: "",
    email: "",
    timezone: "",
    country: NONE,
    active: true,
    contactPhone: "",
    website: "",
    address: "",
    addressNotes: "",
    googleBusinessUrl: "",
    privacyNoticeUrl: "",
    services: "",
    facebookUrl: "",
    instagramUrl: "",
    tiktokUrl: "",
    billingLegalName: "",
    billingTaxId: "",
    billingAddress: "",
    billingPostalCode: "",
    billingEmail: "",
    urgencyNotifyEmail: "",
    urgencyNotifyPhone: "",
    minLeadMinutes: "60",
    serviceNoun: "servicio",
    assistantName: "",
    nextVisitOutreachEnabled: false,
    waitlistOffersEnabled: true,
    leadFollowUpMaxAttempts: "2",
    confirmationFollowUps: "0",
    leadFollowUpAfterMinutes: "90",
    leadFollowUpIntervalMinutes: "120",
    campaignFollowUpEnabled: false,
    noShowAutoContact: false,
    assistantDisclosedInProfile: false,
    nextVisitOutreachLeadDays: "14",
    reactivationMonths: "6",
    maxDormantPerDay: "15",
  });

  /** ¿El plan de la clínica incluye esta funcionalidad? (Decide si se puede prender el interruptor.) */
  const enPlan = (feature: string) => clinic?.plan?.features.includes(feature) ?? false;

  /** Tras cambiar la membresía: solo se refresca el plan, sin pisar lo que haya escrito en el formulario. */
  async function refreshPlan() {
    if (!id) return;
    try {
      const fresh = await api.get<ClinicDetail>(`/platform/clinics/${id}`);
      setClinic((c) => (c ? { ...c, plan: fresh.plan ?? null } : fresh));
    } catch {
      /* si falla, se verá el plan anterior hasta recargar */
    }
  }

  async function load() {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const [clinicData, plansData, countriesData] = await Promise.all([
        api.get<ClinicDetail>(`/platform/clinics/${id}`),
        api.get<PlanOption[]>("/platform/plans"),
        api.get<CountryOption[]>("/platform/countries"),
      ]);
      setClinic(clinicData);
      setPlans(plansData);
      setCountries(countriesData.filter((c) => c.active));
      setForm({
        name: clinicData.name,
        email: clinicData.email,
        timezone: clinicData.timezone,
        country: clinicData.country ?? NONE,
        active: clinicData.active,
        contactPhone: clinicData.contactPhone ?? "",
        website: clinicData.website ?? "",
        address: clinicData.address ?? "",
        addressNotes: clinicData.addressNotes ?? "",
        googleBusinessUrl: clinicData.googleBusinessUrl ?? "",
        privacyNoticeUrl: clinicData.privacyNoticeUrl ?? "",
        services: clinicData.services,
        facebookUrl: clinicData.facebookUrl ?? "",
        instagramUrl: clinicData.instagramUrl ?? "",
        tiktokUrl: clinicData.tiktokUrl ?? "",
        billingLegalName: clinicData.billingLegalName ?? "",
        billingTaxId: clinicData.billingTaxId ?? "",
        billingAddress: clinicData.billingAddress ?? "",
        billingPostalCode: clinicData.billingPostalCode ?? "",
        billingEmail: clinicData.billingEmail ?? "",
        urgencyNotifyEmail: clinicData.urgencyNotifyEmail ?? "",
        urgencyNotifyPhone: clinicData.urgencyNotifyPhone ?? "",
        minLeadMinutes: String(clinicData.minLeadMinutes ?? 0),
        serviceNoun: clinicData.serviceNoun ?? "servicio",
        assistantName: clinicData.assistantName ?? "",
        nextVisitOutreachEnabled: clinicData.nextVisitOutreachEnabled ?? false,
        waitlistOffersEnabled: clinicData.waitlistOffersEnabled ?? true,
        leadFollowUpMaxAttempts: String(clinicData.leadFollowUpMaxAttempts ?? 2),
        confirmationFollowUps: String(clinicData.confirmationFollowUps ?? 0),
        leadFollowUpAfterMinutes: String(clinicData.leadFollowUpAfterMinutes ?? 90),
        leadFollowUpIntervalMinutes: String(clinicData.leadFollowUpIntervalMinutes ?? 120),
        campaignFollowUpEnabled: clinicData.campaignFollowUpEnabled ?? false,
        noShowAutoContact: clinicData.noShowAutoContact ?? false,
        assistantDisclosedInProfile: clinicData.assistantDisclosedInProfile ?? false,
        nextVisitOutreachLeadDays: String(clinicData.nextVisitOutreachLeadDays ?? 14),
        reactivationMonths: String(clinicData.reactivationMonths ?? 6),
        maxDormantPerDay: String(clinicData.maxDormantPerDay ?? 15),
      });
      // El token nunca se prefilla: la API no lo devuelve, y en blanco
      // significa "dejá el que ya está".
      setWaForm({ whatsappPhoneNumberId: clinicData.whatsappPhoneNumberId ?? "", whatsappWabaId: clinicData.whatsappWabaId ?? "", whatsappToken: "" });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cargar la clínica");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (user && !isPlatformUser(user)) {
    return <p className="muted">Esta pantalla es de plataforma — un usuario de clínica no tiene acceso.</p>;
  }
  if (loading) return <PageSkeleton />;
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!clinic || !id) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    // Un campo vacío o con decimales llegaría como NaN/1,5: se frena acá con un
    // mensaje, en vez de dejar que el servidor lo rechace sin decir cuál campo.
    const lead = Number(form.minLeadMinutes);
    if (form.minLeadMinutes.trim() === "" || !Number.isInteger(lead) || lead < 0 || lead > 10080) {
      setFormError("La anticipación mínima tiene que ser un número entero de minutos, entre 0 y 10080.");
      return;
    }
    const dias = Number(form.nextVisitOutreachLeadDays);
    if (form.nextVisitOutreachLeadDays.trim() === "" || !Number.isInteger(dias) || dias < 0 || dias > 90) {
      setFormError("Los días de anticipación del contacto tienen que ser un entero entre 0 y 90.");
      return;
    }
    const meses = Number(form.reactivationMonths);
    if (form.reactivationMonths.trim() === "" || !Number.isInteger(meses) || meses < 1 || meses > 60) {
      setFormError("El intervalo de reactivación tiene que ser un entero de meses, entre 1 y 60.");
      return;
    }
    const topeMuyVencidos = Number(form.maxDormantPerDay);
    if (form.maxDormantPerDay.trim() === "" || !Number.isInteger(topeMuyVencidos) || topeMuyVencidos < 0 || topeMuyVencidos > 200) {
      setFormError("El tope diario de pacientes muy vencidos tiene que ser un entero entre 0 y 200.");
      return;
    }
    const seguimientosConfirmacion = Number(form.confirmationFollowUps);
    if (form.confirmationFollowUps.trim() === "" || !Number.isInteger(seguimientosConfirmacion) || seguimientosConfirmacion < 0 || seguimientosConfirmacion > 2) {
      setFormError("Los seguimientos de confirmación tienen que ser un entero entre 0 y 2.");
      return;
    }
    const intentos = Number(form.leadFollowUpMaxAttempts);
    const seguimientoEspera = Number(form.leadFollowUpAfterMinutes);
    const seguimientoIntervalo = Number(form.leadFollowUpIntervalMinutes);
    if (form.leadFollowUpMaxAttempts.trim() === "" || !Number.isInteger(intentos) || intentos < 0 || intentos > 5) {
      setFormError("Los intentos de seguimiento a interesados tienen que ser un entero entre 0 y 5.");
      return;
    }
    if (form.leadFollowUpAfterMinutes.trim() === "" || !Number.isInteger(seguimientoEspera) || seguimientoEspera < 15 || seguimientoEspera > 720) {
      setFormError("La espera antes del primer seguimiento tiene que ser un entero de minutos entre 15 y 720.");
      return;
    }
    if (form.leadFollowUpIntervalMinutes.trim() === "" || !Number.isInteger(seguimientoIntervalo) || seguimientoIntervalo < 30 || seguimientoIntervalo > 720) {
      setFormError("La espera entre seguimientos tiene que ser un entero de minutos entre 30 y 720.");
      return;
    }
    const palabra = form.serviceNoun.trim();
    if (palabra === "" || palabra.length > 30) {
      setFormError("La palabra para lo que se agenda no puede estar vacía ni pasar de 30 caracteres.");
      return;
    }
    setSubmitting(true);
    try {
      await api.put(`/platform/clinics/${id}`, {
        name: form.name,
        email: form.email,
        timezone: form.timezone,
        country: form.country === NONE ? null : form.country,
        active: form.active,
        contactPhone: form.contactPhone || null,
        website: form.website || null,
        address: form.address || null,
        addressNotes: form.addressNotes.trim() || null,
        googleBusinessUrl: form.googleBusinessUrl || null,
        privacyNoticeUrl: form.privacyNoticeUrl.trim() || null,
        services: form.services,
        whatsappWabaId: waForm.whatsappWabaId || null,
        // Solo si se cambió: así guardar otra cosa no revalida un identificador que no se tocó.
        ...(clinic && waForm.whatsappPhoneNumberId.trim() !== clinic.whatsappPhoneNumberId
          ? { whatsappPhoneNumberId: waForm.whatsappPhoneNumberId.trim() }
          : {}),
        // El token va solo si se escribió uno nuevo: en blanco significa
        // "dejá el que ya está". El backend además ignora el string vacío,
        // así que no hay forma de borrar la credencial sin querer.
        ...(waForm.whatsappToken.trim() ? { whatsappToken: waForm.whatsappToken.trim() } : {}),
        facebookUrl: form.facebookUrl || null,
        instagramUrl: form.instagramUrl || null,
        tiktokUrl: form.tiktokUrl || null,
        billingLegalName: form.billingLegalName || null,
        billingTaxId: form.billingTaxId || null,
        billingAddress: form.billingAddress || null,
        billingPostalCode: form.billingPostalCode || null,
        billingEmail: form.billingEmail || null,
        urgencyNotifyEmail: form.urgencyNotifyEmail || null,
        urgencyNotifyPhone: form.urgencyNotifyPhone || null,
        minLeadMinutes: Number(form.minLeadMinutes),
        serviceNoun: palabra,
        // Vacío = sin nombre (se presenta solo como «el asistente virtual»).
        assistantName: form.assistantName.trim() || null,
        nextVisitOutreachEnabled: form.nextVisitOutreachEnabled,
        waitlistOffersEnabled: form.waitlistOffersEnabled,
        leadFollowUpMaxAttempts: intentos,
        confirmationFollowUps: seguimientosConfirmacion,
        leadFollowUpAfterMinutes: seguimientoEspera,
        leadFollowUpIntervalMinutes: seguimientoIntervalo,
        campaignFollowUpEnabled: form.campaignFollowUpEnabled,
        noShowAutoContact: form.noShowAutoContact,
        assistantDisclosedInProfile: form.assistantDisclosedInProfile,
        nextVisitOutreachLeadDays: dias,
        reactivationMonths: meses,
        maxDormantPerDay: topeMuyVencidos,
      });
      toast.success(
        waForm.whatsappToken.trim()
          ? "Clínica actualizada. El token nuevo quedó guardado cifrado."
          : "Clínica actualizada."
      );
      await load();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "No se pudo guardar la clínica";
      setFormError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleFetchGoogle() {
    if (!form.googleBusinessUrl.trim()) {
      toast.error("Pega primero el link de Google de la clínica.");
      return;
    }
    setFetchingGoogle(true);
    try {
      const suggestion = await api.post<GoogleBusinessSuggestion>(`/platform/google-business/preview`, {
        url: form.googleBusinessUrl.trim(),
      });
      // El país solo se completa si Google detectó uno que ya tenemos
      // cargado en "Países" — si no, se deja lo que ya tenía la clínica.
      const matchedCountry = countries.find((c) => c.id === suggestion.countryCode);
      setForm((f) => ({
        ...f,
        address: suggestion.address ?? f.address,
        contactPhone: suggestion.phone ?? f.contactPhone,
        website: suggestion.website ?? f.website,
        ...(matchedCountry
          ? { country: matchedCountry.id, timezone: suggestion.timezone ?? f.timezone }
          : {}),
      }));
      toast.success("Datos de Google cargados en el formulario — revisa y guarda los cambios.");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "No se pudieron traer los datos de Google");
    } finally {
      setFetchingGoogle(false);
    }
  }

  function handleEnter() {
    if (!clinic) return;
    setViewingClinic({ id: clinic.id, name: clinic.name });
    // Se aterriza en la Agenda (lo primero de "Día a día", lo que se mira al abrir una clínica) y no en el buscador de
    // Citas. El aviso se cierra solo: la franja de arriba ya dice en qué clínica se está mientras se navega.
    toast.success(`Estás dentro de ${clinic.name}.`, {
      description: "Ahora puedes ir a cualquier opción del menú.",
    });
    navigate("/calendar");
  }

  async function handleLoadTemplates() {
    setTemplatesBusy(true);
    setTemplatesError(null);
    try {
      setTemplates(await api.get<TemplateStatus[]>(`/platform/clinics/${id}/whatsapp/templates`));
    } catch (err) {
      setTemplatesError(err instanceof ApiError ? err.message : "No se pudieron leer las plantillas");
    } finally {
      setTemplatesBusy(false);
    }
  }

  async function handleCreateTemplates() {
    setTemplatesBusy(true);
    setTemplatesError(null);
    try {
      await api.post(`/platform/clinics/${id}/whatsapp/templates`, {});
      toast.success("Plantillas enviadas a Meta. Quedan pendientes de aprobación.");
      setTemplates(await api.get<TemplateStatus[]>(`/platform/clinics/${id}/whatsapp/templates`));
    } catch (err) {
      setTemplatesError(err instanceof ApiError ? err.message : "No se pudieron crear las plantillas");
    } finally {
      setTemplatesBusy(false);
    }
  }

  /*
   * El orden de los campos sigue al del alta ("Nueva clínica" en
   * ClinicsPage): primero exactamente lo que se pide al crear una clínica y
   * en la misma secuencia, y recién después lo que solo existe acá (estado,
   * redes, facturación, urgencias). Cuando los dos formularios divergen, el
   * que da de alta una clínica no encuentra después dónde editar lo que acaba
   * de cargar.
   *
   * La membresía NO está en este formulario: tiene su propia tarjeta y su
   * propio endpoint, por lo mismo que los títulos — sus reglas son cruzadas
   * (modalidad ↔ monto ↔ motivo ↔ periodicidad ↔ país), y un rechazo por el
   * motivo faltante no puede bloquear el guardado de la dirección.
   */
  return (
    <div>
      <h1>{clinic.name}</h1>

      <div className="card" style={{ marginBottom: 16 }}>
        <h4 style={{ marginTop: 0 }}>Resumen operativo</h4>
        <p className="muted">
          {clinic._count.users} usuario(s) · {clinic._count.professionals} profesional(es) ·{" "}
          {clinic._count.workingHours > 0 ? "horario cargado" : "sin horario cargado"}
        </p>
        <Button onClick={handleEnter}>Entrar a esta clínica</Button>
      </div>

      <form className="card" style={{ marginBottom: 16 }} onSubmit={handleSubmit}>
        <h4 style={{ marginTop: 0 }}>Datos de la clínica</h4>

        <div className="field">
          <Label htmlFor="detail-privacy-url">Link del aviso de privacidad de la clínica</Label>
          <p className="muted" style={{ marginTop: 0, marginBottom: 6 }}>
            La clínica es la responsable de los datos de sus pacientes y tiene que tener su propio aviso de privacidad publicado
            (que mencione al asistente virtual). El asistente manda este link una sola vez, en la primera respuesta a cada persona
            ("Le dejamos el aviso de privacidad de la clínica…"). Tiene que ser https. Si lo dejas vacío, no se manda
            ningún aviso.
          </p>
          <Input
            id="detail-privacy-url"
            placeholder="https://clinica.com/aviso-de-privacidad"
            disabled={!canEdit}
            value={form.privacyNoticeUrl}
            onChange={(e) => setForm((f) => ({ ...f, privacyNoticeUrl: e.target.value }))}
          />
        </div>

        <div className="field">
          <div className="checkbox-field">
            <Checkbox
              id="detail-disclosed-in-profile"
              disabled={!canEdit}
              checked={form.assistantDisclosedInProfile}
              onCheckedChange={(v) => setForm((f) => ({ ...f, assistantDisclosedInProfile: v === true }))}
            />
            <Label htmlFor="detail-disclosed-in-profile">
              El perfil de WhatsApp Business ya dice que se atiende con un asistente virtual
            </Label>
          </div>
          <p className="muted" style={{ fontSize: "0.9em", margin: "4px 0 8px" }}>
            Apagado por defecto: el asistente se presenta ("Le atiende el asistente virtual de…") en la primera respuesta de cada
            persona. Prende esto <strong>solo después de cargar y comprobar</strong> en WhatsApp Manager → Perfil que la descripción
            lo dice (por ejemplo: "Atención por WhatsApp con un asistente virtual. Si prefiere hablar con una persona, indíquelo.").
            Con esto prendido ya no se presenta en el chat. La política de uso del modelo de IA exige avisar que es una IA, al
            comienzo del chat o en la interfaz del producto; que el perfil cuente como "interfaz" no está confirmado con el
            proveedor del modelo: es una decisión tomada bajo ese riesgo, por clínica.
          </p>
        </div>

        <div className="field">
          <Label htmlFor="detail-google-url">Link de la clínica en Google</Label>
          <p className="muted" style={{ marginTop: 0, marginBottom: 6 }}>
            El link de la ficha en Google Maps (o uno corto tipo share.google/…). "Traer datos" sugiere dirección,
            teléfono, sitio web y horario en el formulario — no guarda nada solo, revisa y guarda los cambios.
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <Input
              id="detail-google-url"
              placeholder="https://share.google/…"
              disabled={!canEdit}
              value={form.googleBusinessUrl}
              onChange={(e) => setForm((f) => ({ ...f, googleBusinessUrl: e.target.value }))}
              style={{ flex: 1 }}
            />
            {canEdit && (
              <Button type="button" variant="outline" disabled={fetchingGoogle} onClick={handleFetchGoogle}>
                {fetchingGoogle ? "Trayendo…" : "Traer datos de Google"}
              </Button>
            )}
          </div>
        </div>

        <div className="field">
          <Label htmlFor="detail-name">Nombre</Label>
          <Input
            id="detail-name"
            required
            disabled={!canEdit}
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
          />
        </div>

        <div className="field">
          <Label htmlFor="detail-email">Email</Label>
          <Input
            id="detail-email"
            type="email"
            required
            disabled={!canEdit}
            value={form.email}
            onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
          />
        </div>

        <div style={{ display: "flex", gap: 12 }}>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-phone">Teléfono de contacto</Label>
            <Input
              id="detail-phone"
              disabled={!canEdit}
              value={form.contactPhone}
              onChange={(e) => setForm((f) => ({ ...f, contactPhone: e.target.value }))}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-website">Sitio web</Label>
            <Input
              id="detail-website"
              placeholder="https://…"
              disabled={!canEdit}
              value={form.website}
              onChange={(e) => setForm((f) => ({ ...f, website: e.target.value }))}
            />
          </div>
        </div>

        <div className="field">
          <Label htmlFor="detail-address">Dirección</Label>
          <Input
            id="detail-address"
            disabled={!canEdit}
            value={form.address}
            onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
          />
        </div>

        <div className="field">
          <Label htmlFor="detail-address-notes">Otras señas o puntos de referencia (opcional)</Label>
          <Input
            id="detail-address-notes"
            maxLength={300}
            placeholder="Ej. Entre Av. Chapultepec y Durango, frente al banco, edificio azul, cuarto piso"
            disabled={!canEdit}
            value={form.addressNotes}
            onChange={(e) => setForm((f) => ({ ...f, addressNotes: e.target.value }))}
          />
          <p className="muted" style={{ fontSize: "0.9em", margin: 0 }}>
            Ayuda a quien llega y no encuentra el lugar con la dirección sola. Se le manda al paciente junto con la ubicación («Referencias: …») y el asistente la usa
            si le preguntan cómo llegar. Una línea, hasta 300 caracteres.
          </p>
        </div>

        <div style={{ display: "flex", gap: 12 }}>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-phone-id">WhatsApp phone number ID</Label>
            <Input
              id="detail-phone-id"
              inputMode="numeric"
              value={waForm.whatsappPhoneNumberId}
              disabled={!canEdit}
              onChange={(e) => setWaForm((f) => ({ ...f, whatsappPhoneNumberId: e.target.value }))}
            />
            <p className="muted" style={{ fontSize: "0.85em", marginTop: 4 }}>
              Es con lo que el webhook identifica a esta clínica. Se cambia cuando la clínica pasa del
              número de pruebas de Meta a su número real (otro WABA, otro identificador). Desde que se
              guarda, los mensajes del número anterior dejan de llegar a esta clínica.
            </p>
          </div>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-waba">WhatsApp WABA ID</Label>
            <Input
              id="detail-waba"
              value={waForm.whatsappWabaId}
              disabled={!canEdit}
              onChange={(e) => setWaForm((f) => ({ ...f, whatsappWabaId: e.target.value }))}
            />
            <p className="muted" style={{ fontSize: "0.85em", marginTop: 4 }}>
              El WhatsApp Business Account de la clínica. Hace falta para crear y consultar sus
              plantillas — son por WABA, así que cada clínica tiene las suyas.
            </p>
          </div>
        </div>

        <div className="field">
          <Label htmlFor="detail-wa-token">WhatsApp token</Label>
          <Input
            id="detail-wa-token"
            type="password"
            /* Sin esto el gestor de contraseñas del navegador autocompleta el
               campo, y "Guardar cambios" mandaría esa basura como token. */
            autoComplete="new-password"
            placeholder="Dejar en blanco para no cambiarlo"
            value={waForm.whatsappToken}
            disabled={!canEdit}
            onChange={(e) => setWaForm((f) => ({ ...f, whatsappToken: e.target.value }))}
          />
          <p className="muted" style={{ fontSize: "0.85em", marginTop: 4 }}>
            Se guarda cifrado y no se vuelve a mostrar. Pega uno nuevo aquí para rotarlo — el de
            prueba de Meta vence cada ~24hs. No lo edites por SQL: quedaría sin cifrar y el
            servidor no podría usarlo.
          </p>
        </div>

        <div style={{ display: "flex", gap: 12 }}>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-country">País</Label>
            <Select
              value={form.country}
              onValueChange={(v) => {
                // Radix a veces dispara `onValueChange("")` solo (sin que el
                // usuario haya elegido nada) cuando el `value` seteado por
                // código todavía no matchea ningún `SelectItem` montado — acá
                // ningún país real tiene id vacío, así que un `v` vacío nunca
                // es una elección real y se ignora.
                if (!v) return;
                const timezones = countries.find((c) => c.id === v)?.timezones ?? [];
                // Si la zona actual sigue siendo válida para el país nuevo, se
                // mantiene (evita pedirle de nuevo algo que ya estaba bien). Si
                // no, se limpia — mejor forzar una elección explícita que
                // adivinar una zona nueva en silencio.
                setForm((f) => ({ ...f, country: v, timezone: timezones.includes(f.timezone) ? f.timezone : "" }));
              }}
              disabled={!canEdit}
            >
              <SelectTrigger id="detail-country">
                {/* Hijo explícito: si no, Radix no muestra un valor precargado por
                    "Traer datos de Google" hasta que el usuario abre este dropdown. */}
                <SelectValue placeholder="Sin configurar">
                  {form.country === NONE ? undefined : countries.find((c) => c.id === form.country)?.name}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Sin configurar</SelectItem>
                {countries.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-timezone">Zona horaria</Label>
            <Select
              value={form.timezone}
              onValueChange={(v) => v && setForm((f) => ({ ...f, timezone: v }))}
              disabled={!canEdit}
            >
              {/* Sin sumar `form.country === NONE` acá: alternar `disabled` justo cuando se
                  completa el valor (ej. por "Traer datos de Google") hace que Radix
                  resetee el valor a "" solo. Sin país, la lista de opciones ya queda vacía. */}
              <SelectTrigger id="detail-timezone">
                <SelectValue placeholder={form.country === NONE ? "Elige un país primero" : "Elegir zona…"}>
                  {form.timezone || undefined}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {form.timezone && !(countries.find((c) => c.id === form.country)?.timezones ?? []).includes(form.timezone) && (
                  <SelectItem value={form.timezone}>{form.timezone} (actual)</SelectItem>
                )}
                {(countries.find((c) => c.id === form.country)?.timezones ?? []).map((tz) => (
                  <SelectItem key={tz} value={tz}>
                    {tz}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="field">
          <Label htmlFor="detail-services">Servicios (texto para el prompt)</Label>
          <Textarea
            id="detail-services"
            required
            rows={3}
            disabled={!canEdit}
            value={form.services}
            onChange={(e) => setForm((f) => ({ ...f, services: e.target.value }))}
          />
          <p className="muted" style={{ fontSize: "0.85em", marginTop: 4 }}>
            Solo se usa si la clínica no cargó el catálogo de la pantalla "Servicios": con catálogo,
            el asistente lee ese (nombre y duración) y este texto queda de respaldo.
          </p>
        </div>

        <h4>Estado</h4>
        <div className="checkbox-field">
          <Switch
            checked={form.active}
            disabled={!canEdit}
            onCheckedChange={(checked) => setForm((f) => ({ ...f, active: checked }))}
          />
          <Label>Activa</Label>
        </div>
        <p className="muted" style={{ fontSize: "0.85em", marginTop: 4 }}>
          Una clínica inactiva sigue existiendo, pero el webhook descarta los mensajes que llegan a
          su número: el asistente deja de contestarle a sus pacientes.
        </p>

        <h4>Redes sociales</h4>
        <p className="muted" style={{ marginTop: -8 }}>
          Link o handle de referencia — sin credenciales. Contexto para el asistente y base para los canales de
          Facebook/Instagram/TikTok cuando existan.
        </p>
        <div style={{ display: "flex", gap: 12 }}>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-facebook">Facebook</Label>
            <Input
              id="detail-facebook"
              disabled={!canEdit}
              value={form.facebookUrl}
              onChange={(e) => setForm((f) => ({ ...f, facebookUrl: e.target.value }))}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-instagram">Instagram</Label>
            <Input
              id="detail-instagram"
              disabled={!canEdit}
              value={form.instagramUrl}
              onChange={(e) => setForm((f) => ({ ...f, instagramUrl: e.target.value }))}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-tiktok">TikTok</Label>
            <Input
              id="detail-tiktok"
              disabled={!canEdit}
              value={form.tiktokUrl}
              onChange={(e) => setForm((f) => ({ ...f, tiktokUrl: e.target.value }))}
            />
          </div>
        </div>

        <h4>Facturación</h4>
        <div style={{ display: "flex", gap: 12 }}>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-legal-name">Razón social</Label>
            <Input
              id="detail-legal-name"
              disabled={!canEdit}
              value={form.billingLegalName}
              onChange={(e) => setForm((f) => ({ ...f, billingLegalName: e.target.value }))}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-tax-id">CUIT / RFC</Label>
            <Input
              id="detail-tax-id"
              disabled={!canEdit}
              value={form.billingTaxId}
              onChange={(e) => setForm((f) => ({ ...f, billingTaxId: e.target.value }))}
            />
          </div>
        </div>
        <div style={{ display: "flex", gap: 12 }}>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-billing-address">Dirección de facturación</Label>
            <Input
              id="detail-billing-address"
              disabled={!canEdit}
              value={form.billingAddress}
              onChange={(e) => setForm((f) => ({ ...f, billingAddress: e.target.value }))}
            />
          </div>
          <div className="field" style={{ flex: "0 0 160px" }}>
            <Label htmlFor="detail-billing-postal-code">Código postal</Label>
            <Input
              id="detail-billing-postal-code"
              disabled={!canEdit}
              inputMode="numeric"
              maxLength={12}
              value={form.billingPostalCode}
              onChange={(e) => setForm((f) => ({ ...f, billingPostalCode: e.target.value }))}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-billing-email">Email de facturación</Label>
            <Input
              id="detail-billing-email"
              type="email"
              disabled={!canEdit}
              value={form.billingEmail}
              onChange={(e) => setForm((f) => ({ ...f, billingEmail: e.target.value }))}
            />
          </div>
        </div>

        <h4>Avisos de urgencias</h4>
        <p className="muted" style={{ marginTop: 0 }}>
          A dónde avisar cuando el asistente deriva una urgencia a una persona. Va aparte del mail
          general: tiene que llegarle a quien está de guardia, no a quien administra el sistema.
        </p>
        <div style={{ display: "flex", gap: 12 }}>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-urgency-email">Email para urgencias</Label>
            <Input
              id="detail-urgency-email"
              type="email"
              placeholder="Si queda vacío se usa el email de la clínica"
              disabled={!canEdit}
              value={form.urgencyNotifyEmail}
              onChange={(e) => setForm((f) => ({ ...f, urgencyNotifyEmail: e.target.value }))}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <Label htmlFor="detail-urgency-phone">WhatsApp para urgencias</Label>
            <Input
              id="detail-urgency-phone"
              disabled={!canEdit}
              value={form.urgencyNotifyPhone}
              onChange={(e) => setForm((f) => ({ ...f, urgencyNotifyPhone: e.target.value }))}
            />
            <p className="muted" style={{ fontSize: "0.9em", margin: 0 }}>
              Cuando el asistente deriva un caso, además del mail se le avisa a este número por la plantilla
              <code> derivacion_pendiente</code> (sin datos del paciente: solo dice que hay un caso y el link a «Por atender»).
              Meta tiene que aprobarla en el WABA de esta clínica: corre «Crear las que falten» en las plantillas y espera la
              aprobación; mientras tanto el aviso falla y queda en Monitoreo. Con el número vacío, solo sale el mail.
            </p>
          </div>
        </div>

        <div className="field" style={{ marginTop: 12 }}>
          <Label htmlFor="detail-assistant-name">Nombre del asistente (opcional)</Label>
          <Input
            id="detail-assistant-name"
            maxLength={30}
            placeholder="Ej. Andy"
            disabled={!canEdit}
            value={form.assistantName}
            onChange={(e) => setForm((f) => ({ ...f, assistantName: e.target.value }))}
          />
          <p className="muted" style={{ fontSize: "0.9em", margin: 0 }}>
            Cómo se presenta el asistente: «Le atiende <strong>Andy</strong>, el asistente virtual de la clínica». <strong>Siempre dice que es un asistente
            virtual</strong>: el nombre no lo hace pasar por una persona (la política de uso del modelo lo exige). Solo letras, espacios, apóstrofo, punto o guion.
            Vacío = «Le atiende el asistente virtual de la clínica».
          </p>
        </div>

        <div className="field" style={{ marginTop: 12 }}>
          <Label htmlFor="detail-service-noun">Cómo se llama lo que se agenda</Label>
          <Input
            id="detail-service-noun"
            maxLength={30}
            disabled={!canEdit}
            value={form.serviceNoun}
            onChange={(e) => setForm((f) => ({ ...f, serviceNoun: e.target.value }))}
          />
          <p className="muted" style={{ fontSize: "0.9em", margin: 0 }}>
            La palabra con que el asistente nombra, ante el paciente, lo que se agenda: "tratamiento" en una
            clínica dental, "servicio" en un spa, "atención", etc. Solo cambia cómo habla el asistente: el
            catálogo de Servicios y sus nombres no se tocan.
          </p>
        </div>

        <div className="field" style={{ marginTop: 12 }}>
          <Label htmlFor="detail-min-lead">Anticipación mínima para reservar (minutos)</Label>
          <Input
            id="detail-min-lead"
            type="number"
            min={0}
            max={10080}
            step={1}
            disabled={!canEdit}
            value={form.minLeadMinutes}
            onChange={(e) => setForm((f) => ({ ...f, minLeadMinutes: e.target.value }))}
          />
          <p className="muted" style={{ fontSize: "0.9em", margin: 0 }}>
            Por defecto 60 (una hora). Cada clínica puede tener el suyo: 120 = 2 horas, 1440 = 1 día, 0 =
            sin mínimo (se puede reservar para dentro de un minuto). El asistente no ofrece ni agenda
            horarios más cercanos; desde la Agenda una asistente sí puede saltárselo confirmando.
          </p>
        </div>

        <div className="field" style={{ marginTop: 12 }}>
          <div className="checkbox-field">
            <Checkbox
              id="detail-waitlist"
              disabled={!canEdit}
              checked={form.waitlistOffersEnabled}
              onCheckedChange={(v) => setForm((f) => ({ ...f, waitlistOffersEnabled: v === true }))}
            />
            <Label htmlFor="detail-waitlist">Avisar a la lista de espera cuando se libera un lugar</Label>
          </div>
          <p className="muted" style={{ fontSize: "0.9em", margin: "4px 0 8px" }}>
            Encendido por defecto: solo le escribe a quien pidió que le avisaran. Va por la plantilla <code>lugar_disponible</code>, que Meta tiene
            que aprobar en el WABA de esta clínica (y puede reclasificarla como Marketing): <strong>mientras no esté aprobada el aviso falla</strong> y
            queda un evento en Monitoreo; revisa su estado en "Plantillas de WhatsApp". Con esto apagado la lista de espera igual funciona (anotar, ver
            y quitar); solo no se manda ningún aviso. Se avisa a varios a la vez y gana quien confirme primero.
          </p>
        </div>

        <div className="field" style={{ marginTop: 12 }}>
          <Label htmlFor="detail-confirmation-followups">Seguimientos de confirmación de la cita (0 a 2)</Label>
          <Input
            id="detail-confirmation-followups"
            type="number"
            min={0}
            max={2}
            step={1}
            disabled={!canEdit}
            value={form.confirmationFollowUps}
            onChange={(e) => setForm((f) => ({ ...f, confirmationFollowUps: e.target.value }))}
          />
          <p className="muted" style={{ fontSize: "0.9em", margin: "4px 0 8px" }}>
            A quien no confirmó su cita: <strong>0</strong> = solo el recordatorio (el primero sale a las 9:00 del día anterior);{" "}
            <strong>1</strong> = además un segundo a las 17:00 del día anterior (plantilla <code>confirmacion_pendiente</code>); <strong>2</strong> = además
            un tercero al abrir la clínica el día de la cita (plantilla <code>recordatorio_cita_hoy</code>). Nunca cancela la cita ni libera el lugar.
            <strong> Meta tiene que aprobar esas plantillas en el WABA de esta clínica</strong> antes de subirlo de 0 (revisa «Plantillas de WhatsApp»);
            mientras no estén aprobadas el envío falla y queda un evento en Monitoreo. Mide en Reportes → Confirmaciones si conviene dejar dos o tres mensajes.
          </p>
        </div>

        <div className="field" style={{ marginTop: 12 }}>
          <Label htmlFor="detail-lead-attempts">Seguimiento a interesados que dejaron de contestar: intentos</Label>
          <Input
            id="detail-lead-attempts"
            type="number"
            min={0}
            max={5}
            step={1}
            disabled={!canEdit || !enPlan("seguimiento_interesados")}
            value={form.leadFollowUpMaxAttempts}
            onChange={(e) => setForm((f) => ({ ...f, leadFollowUpMaxAttempts: e.target.value }))}
          />
          <Label htmlFor="detail-lead-after">Minutos de espera antes del primero</Label>
          <Input
            id="detail-lead-after"
            type="number"
            min={15}
            max={720}
            step={1}
            disabled={!canEdit || !enPlan("seguimiento_interesados")}
            value={form.leadFollowUpAfterMinutes}
            onChange={(e) => setForm((f) => ({ ...f, leadFollowUpAfterMinutes: e.target.value }))}
          />
          <Label htmlFor="detail-lead-interval">Minutos de espera entre un seguimiento y el siguiente</Label>
          <Input
            id="detail-lead-interval"
            type="number"
            min={30}
            max={720}
            step={1}
            disabled={!canEdit || !enPlan("seguimiento_interesados")}
            value={form.leadFollowUpIntervalMinutes}
            onChange={(e) => setForm((f) => ({ ...f, leadFollowUpIntervalMinutes: e.target.value }))}
          />
          <p className="muted" style={{ fontSize: "0.9em", margin: "4px 0 8px" }}>
            Por defecto 2 intentos, el primero a los 90 minutos y el siguiente 120 minutos después. 0 intentos lo apaga. Es para quien escribió
            por su cuenta y no agendó: se le escribe con un mensaje normal (sin plantilla, no necesita aprobación de Meta) <strong>solo mientras la
            ventana de 24 horas de WhatsApp siga abierta</strong>, de 9 a 18 hora de la clínica. Desde el segundo intento se le pregunta si prefiere que
            dejemos de escribirle; si dice que sí, no se le vuelve a escribir para ofrecerle citas. No se le escribe a quien ya tiene una cita, tiene
            una derivación pendiente o pidió que no lo contactemos.
          </p>
          {!enPlan("seguimiento_interesados") && (
            <p className="muted" role="note" style={{ fontSize: "0.9em", margin: "0 0 8px" }}>
              <strong>No está incluido en el plan{clinic.plan ? ` «${clinic.plan.name}»` : ""}</strong> de esta clínica (es del plan Plus): mientras
              tanto no se les escribe. Cambia el plan en la tarjeta de membresía para activarlo.
            </p>
          )}
        </div>

        <div className="field" style={{ marginTop: 12 }}>
          <div className="checkbox-field">
            <Checkbox
              id="detail-outreach"
              disabled={!canEdit || !enPlan("contacto_proxima_cita")}
              checked={form.nextVisitOutreachEnabled}
              onCheckedChange={(v) => setForm((f) => ({ ...f, nextVisitOutreachEnabled: v === true }))}
            />
            <Label htmlFor="detail-outreach">
              Escribirles a los pacientes cuando se acerca su próxima cita sugerida
            </Label>
          </div>
          <p className="muted" style={{ fontSize: "0.9em", margin: "4px 0 8px" }}>
            Apagado por defecto. Va por la plantilla <code>proximo_control</code>, que Meta tiene que aprobar en el WABA
            de esta clínica (y puede reclasificarla como Marketing): revisa su estado en "Plantillas de WhatsApp" antes de
            prenderlo. Solo les escribe a quienes no tienen ya un turno ni pidieron que no los contactemos, de a un mensaje
            por sugerencia.
          </p>
          {!enPlan("contacto_proxima_cita") && (
            <p className="muted" role="note" style={{ fontSize: "0.9em", margin: "0 0 8px" }}>
              <strong>No está incluido en el plan{clinic.plan ? ` «${clinic.plan.name}»` : ""}</strong> de esta clínica (es del plan Plus).
              Cambia el plan en la tarjeta de membresía para poder prenderlo.
            </p>
          )}
          <Label htmlFor="detail-outreach-dias">Días de anticipación a la fecha sugerida</Label>
          <Input
            id="detail-outreach-dias"
            type="number"
            min={0}
            max={90}
            step={1}
            disabled={!canEdit}
            value={form.nextVisitOutreachLeadDays}
            onChange={(e) => setForm((f) => ({ ...f, nextVisitOutreachLeadDays: e.target.value }))}
            style={{ maxWidth: 140 }}
          />

          <h4 style={{ marginTop: 16 }}>Reactivación de pacientes migrados</h4>
          <Label htmlFor="detail-reactivacion-meses">Meses después de su última visita para sugerirles la próxima cita</Label>
          <Input
            id="detail-reactivacion-meses"
            type="number"
            min={1}
            max={60}
            step={1}
            disabled={!canEdit}
            value={form.reactivationMonths}
            onChange={(e) => setForm((f) => ({ ...f, reactivationMonths: e.target.value }))}
            style={{ maxWidth: 140 }}
          />
          <p className="muted" style={{ fontSize: "0.9em", margin: "4px 0 8px" }}>
            Solo para la carga de pacientes migrados (<code>scripts/suggest-next-visits.ts</code>): última visita + estos meses. Cada rubro tiene su
            ritmo (un control dental, 6; un tratamiento mensual, 1). No cambia a los pacientes que se atienden de aquí en adelante.
          </p>
          <Label htmlFor="detail-reactivacion-tope">Pacientes «muy vencidos» (más de un año sin venir) que se contactan por día, como máximo</Label>
          <Input
            id="detail-reactivacion-tope"
            type="number"
            min={0}
            max={200}
            step={1}
            disabled={!canEdit}
            value={form.maxDormantPerDay}
            onChange={(e) => setForm((f) => ({ ...f, maxDormantPerDay: e.target.value }))}
            style={{ maxWidth: 140 }}
          />
          <p className="muted" style={{ fontSize: "0.9em", margin: "4px 0 0" }}>
            Van después de a quienes les toca ahora. Empieza bajo (15) y súbelo si responden bien y Meta no baja la calidad del número. 0 = no se les
            escribe.
          </p>
        </div>

        <div className="field" style={{ marginTop: 12 }}>
          <div className="checkbox-field">
            <Checkbox
              id="detail-campaign-followup"
              disabled={!canEdit || !enPlan("seguimiento_campanas")}
              checked={form.campaignFollowUpEnabled}
              onCheckedChange={(v) => setForm((f) => ({ ...f, campaignFollowUpEnabled: v === true }))}
            />
            <Label htmlFor="detail-campaign-followup">
              Hacerles seguimiento a quienes llegaron por una campaña y no agendaron
            </Label>
          </div>
          <p className="muted" style={{ fontSize: "0.9em", margin: "4px 0 8px" }}>
            Apagado por defecto. Va por la plantilla <code>seguimiento_campana</code>, que Meta tiene que aprobar en el WABA
            de esta clínica (y puede reclasificarla como Marketing): revisa su estado en "Plantillas de WhatsApp" antes de
            prenderlo. Cuántas veces y cada cuánto lo define cada campaña (con un tope de 5 intentos), y no se le escribe a
            quien ya agendó ni a quien pidió que no lo contactemos.
          </p>
          {!enPlan("seguimiento_campanas") && (
            <p className="muted" role="note" style={{ fontSize: "0.9em", margin: "0 0 8px" }}>
              <strong>No está incluido en el plan{clinic.plan ? ` «${clinic.plan.name}»` : ""}</strong> de esta clínica (es del plan Plus).
              Cambia el plan en la tarjeta de membresía para poder prenderlo.
            </p>
          )}
        </div>

        <div className="field" style={{ marginTop: 12 }}>
          <div className="checkbox-field">
            <Checkbox
              id="detail-noshow-auto"
              disabled={!canEdit}
              checked={form.noShowAutoContact}
              onCheckedChange={(v) => setForm((f) => ({ ...f, noShowAutoContact: v === true }))}
            />
            <Label htmlFor="detail-noshow-auto">
              Al marcar «No asistió», avisarle al paciente solo y ofrecerle reagendar
            </Label>
          </div>
          <p className="muted" style={{ fontSize: "0.9em", margin: "4px 0 0" }}>
            Apagado por defecto. Va por la plantilla <code>cita_no_asistida</code>, que Meta tiene que aprobar en el WABA de esta clínica
            (revisa su estado en «Plantillas de WhatsApp» antes de prenderlo). Un solo aviso por cita; no se le escribe a quien tiene «Sin
            notificaciones» o «No contactar». Con esto apagado, el personal lo hace con el botón «Avisar al paciente» de cada cita.
          </p>
        </div>

        {formError && <p className="error-text">{formError}</p>}
        {canEdit && (
          <Button type="submit" disabled={submitting} style={{ marginTop: 12 }}>
            {submitting ? "Guardando…" : "Guardar cambios"}
          </Button>
        )}
      </form>

      <Membresia clinicId={id} country={clinic.country} plans={plans} canEdit={canEdit} onSaved={refreshPlan} />

      <NumeroDeWhatsApp clinicId={id} />

      <CobroMembresia clinicId={id} canEdit={canEdit} />

      <NotasDeVoz clinicId={id} />

      <TitulosHabilitados clinicId={id} canEdit={canEdit} />

      {/*
        * Las plantillas van en su propia tarjeta y no adentro del formulario:
        * sus botones no guardan la clínica, le hablan a Meta.
        */}
      <div className="card">
        <h4 style={{ marginTop: 0 }}>Plantillas de WhatsApp</h4>
        {!clinic.whatsappWabaId ? (
          <p className="muted">
            Carga el WABA ID aquí arriba y guarda para poder crear y consultar las plantillas de esta
            clínica.
          </p>
        ) : (
          <>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button type="button" variant="outline" disabled={templatesBusy} onClick={handleLoadTemplates}>
                {templatesBusy ? "Consultando…" : "Ver estado en Meta"}
              </Button>
              {canEdit && (
                <Button type="button" variant="outline" disabled={templatesBusy} onClick={handleCreateTemplates}>
                  Crear las que falten
                </Button>
              )}
            </div>
            {templatesError && <p className="error-text">{templatesError}</p>}
            {templates && (
              <ul style={{ marginTop: 12, paddingLeft: 18 }}>
                {templates.map((t) => (
                  <li key={t.name} style={{ marginBottom: 6 }}>
                    <code>{t.name}</code> — <strong>{t.status}</strong>
                    {t.categoriaEnMeta && (
                      <>
                        {" · "}
                        {t.categoriaEnMeta === "MARKETING" ? "Marketing" : t.categoriaEnMeta === "UTILITY" ? "Utilidad" : t.categoriaEnMeta}
                        {t.categoriaEnMeta !== t.categoriaEsperada && (
                          <span className="error-text"> (el catálogo espera {t.categoriaEsperada === "MARKETING" ? "Marketing" : "Utilidad"}: el costo estimado no coincidirá)</span>
                        )}
                      </>
                    )}
                    <div className="muted" style={{ fontSize: "0.85em" }}>{t.descripcion}</div>
                  </li>
                ))}
              </ul>
            )}
            <p className="muted" style={{ fontSize: "0.85em", marginTop: 8 }}>
              Crear no es aprobar: quedan en <code>PENDING</code> hasta que Meta las revise, y
              recién ahí se pueden usar para mandar recordatorios.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

/** Cómo se lee cada modalidad en pantalla. */
const MODALIDADES: Record<string, { label: string; ayuda: string }> = {
  lista: {
    label: "Precio de lista",
    ayuda:
      "Se copia el precio de lista del plan para el país de la clínica. Desde ese momento es su precio: " +
      "un aumento de la lista no la va a mover.",
  },
  especial: {
    label: "Precio especial",
    ayuda:
      "Precio negociado, distinto al de lista. Exige un motivo: sin él es indistinguible de un error de tipeo.",
  },
  exonerada: {
    label: "Exonerada",
    ayuda:
      "No se le cobra. Conserva el plan y todas sus funcionalidades — exonerar no es sacarle el plan. Exige un motivo.",
  },
};

/**
 * Qué le cobra la plataforma a esta clínica.
 *
 * En su propia tarjeta y con su propio botón, aparte del formulario grande,
 * por el mismo motivo que los títulos: sus reglas son cruzadas (modalidad ↔
 * monto ↔ motivo ↔ periodicidad ↔ país ↔ existencia de precio de lista), y un
 * rechazo por el motivo faltante no puede bloquear el guardado de la
 * dirección.
 *
 * Las tres cosas que la pantalla tiene que explicar, porque son las que no se
 * deducen mirando un monto:
 *
 * 1. **El precio es una copia**, no una referencia: cambiar la lista no mueve
 *    a esta clínica, y por eso se muestra la comparación con la lista de hoy.
 * 2. **"Exonerada" no es costo cero** — es un estado propio, distinto de
 *    "todavía no le pusimos precio", y conserva el plan.
 * 3. **Por qué no hay lista con la que comparar**, cuando no hay
 *    (`listPriceStatus`), en vez de mostrar un guion y dejar al admin
 *    adivinando.
 */
function Membresia(props: {
  clinicId: string;
  country: string | null;
  plans: PlanOption[];
  canEdit: boolean;
  onSaved?: () => void;
}) {
  const [view, setView] = useState<MembershipView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  const [pricing, setPricing] = useState<string>(NONE);
  const [planId, setPlanId] = useState<string>(NONE);
  const [billingPeriod, setBillingPeriod] = useState<"mensual" | "anual">("mensual");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");

  /** Qué le corresponde por su grupo de clínicas (solo sugiere: se aplica con el botón). */
  const [grupo, setGrupo] = useState<{
    aplica: boolean;
    porcentaje?: number;
    planId?: string;
    billingPeriod?: "mensual" | "anual";
    precioDeLista?: string;
    montoSugerido?: string;
    moneda?: string;
    motivo?: string;
  } | null>(null);

  /** La grilla del plan elegido, para poder mostrar el precio de lista ANTES de guardar. */
  const [gridPlanId, setGridPlanId] = useState<string | null>(null);
  const [grid, setGrid] = useState<PlanPriceRow[] | null>(null);
  const [gridFallo, setGridFallo] = useState(false);

  async function load() {
    setError(null);
    try {
      const data = await api.get<MembershipView>(`/platform/clinics/${props.clinicId}/membership`);
      setView(data);
      setPricing(data.pricing ?? NONE);
      setPlanId(data.planId ?? NONE);
      setBillingPeriod(data.billingPeriod ?? "mensual");
      setAmount(data.pricing === "especial" ? (data.amount ?? "") : "");
      setReason(data.reason ?? "");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cargar la membresía");
    }
  }

  useEffect(() => {
    load();
    api
      .get<NonNullable<typeof grupo>>(`/platform/clinics/${props.clinicId}/group-price`)
      .then(setGrupo)
      .catch(() => setGrupo(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.clinicId]);

  async function aplicarPrecioDeGrupo() {
    if (!grupo?.aplica || !grupo.planId || !grupo.billingPeriod || !grupo.montoSugerido || !grupo.motivo) return;
    setFormError(null);
    setGuardando(true);
    try {
      await api.put(`/platform/clinics/${props.clinicId}/membership`, {
        pricing: "especial",
        planId: grupo.planId,
        billingPeriod: grupo.billingPeriod,
        amount: grupo.montoSugerido,
        reason: grupo.motivo,
      });
      toast.success("Precio de grupo aplicado.");
      await load();
      props.onSaved?.();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "No se pudo aplicar el precio de grupo";
      setFormError(message);
      toast.error(message);
    } finally {
      setGuardando(false);
    }
  }

  /*
   * El precio de lista del plan ELEGIDO (que puede no ser el que la clínica
   * tiene hoy). Se trae para poder decir "vas a copiar ARS 18.000" antes de
   * guardar, y para avisar que falta cargarlo en vez de dejar que el backend
   * lo rechace con un 409 después de completar todo el formulario.
   */
  useEffect(() => {
    if (pricing !== "lista" || planId === NONE || gridPlanId === planId) return;
    let vigente = true;
    api
      .get<{ filas: PlanPriceRow[] }>(`/platform/plans/${planId}/prices`)
      .then((data) => {
        if (!vigente) return;
        setGrid(data.filas);
        setGridPlanId(planId);
        setGridFallo(false);
      })
      .catch(() => {
        // Se distingue de "no hay precio cargado": son dos cosas distintas y
        // decir la equivocada manda al admin a cargar un precio que ya existe.
        if (!vigente) return;
        setGrid(null);
        setGridFallo(true);
      });
    return () => {
      vigente = false;
    };
  }, [pricing, planId, gridPlanId]);

  async function guardar() {
    setFormError(null);
    setGuardando(true);
    try {
      const body =
        pricing === NONE
          ? // "Sin precio definido" conserva el plan si hay uno elegido: sacarle
            // el precio a una clínica no puede apagarle de paso las
            // funcionalidades que tiene contratadas.
            { pricing: null, planId: planId === NONE ? null : planId }
          : pricing === "exonerada"
            ? { pricing, planId, reason }
            : pricing === "lista"
              ? { pricing, planId, billingPeriod }
              : { pricing, planId, billingPeriod, amount, reason };

      await api.put(`/platform/clinics/${props.clinicId}/membership`, body);
      toast.success("Membresía actualizada.");
      // Se recarga en vez de usar lo que devolvió el PUT: ese cuerpo no trae el
      // historial, y la fila del cambio que se acaba de hacer es justo lo que
      // hay que ver abajo.
      await load();
      props.onSaved?.();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "No se pudo guardar la membresía";
      setFormError(message);
      toast.error(message);
    } finally {
      setGuardando(false);
    }
  }

  if (error) {
    return (
      <div className="card">
        <h4 style={{ marginTop: 0 }}>Membresía</h4>
        <ErrorState message={error} onRetry={load} />
      </div>
    );
  }
  if (!view) {
    return (
      <div className="card">
        <h4 style={{ marginTop: 0 }}>Membresía</h4>
        <p className="muted">Cargando…</p>
      </div>
    );
  }

  const filaDelPais = grid?.find((f) => f.countryId === props.country) ?? null;
  const listaElegida = filaDelPais?.[billingPeriod]?.amount ?? null;
  const planDe = (id: string | null) => props.plans.find((p) => p.id === id)?.name ?? null;

  const razonesSinLista: Record<MembershipView["listPriceStatus"], string> = {
    ok: "",
    sin_plan: "esta clínica no tiene plan asignado",
    sin_pais: "esta clínica no tiene país cargado",
    sin_periodicidad: "su membresía no tiene periodicidad (una exoneración no la necesita)",
    no_cargado: "nadie cargó el precio de ese plan para su país y periodicidad",
  };

  return (
    <div className="card">
      <h4 style={{ marginTop: 0 }}>Membresía</h4>

      {/* Estado actual, antes del formulario: es lo que se viene a mirar. */}
      <p style={{ marginTop: 0 }}>
        {view.pricing === null ? (
          <>
            <strong>Sin precio definido.</strong>{" "}
            <span className="muted">
              {view.planId
                ? `Tiene el plan ${planDe(view.planId) ?? view.planId} y sus funcionalidades, pero todavía no se le fijó qué paga.`
                : "No tiene plan ni precio."}
            </span>
          </>
        ) : view.pricing === "exonerada" ? (
          <>
            <strong>Exonerada</strong> — no se le cobra, y conserva el plan{" "}
            {planDe(view.planId) ?? "asignado"} con todas sus funcionalidades.
          </>
        ) : (
          <>
            <strong>
              {view.currency} {view.amount}
            </strong>{" "}
            {view.billingPeriod === "anual" ? "por año" : "por mes"} — plan{" "}
            {planDe(view.planId) ?? "—"}, {MODALIDADES[view.pricing].label.toLowerCase()}
          </>
        )}
      </p>

      {view.reason && (
        <p className="muted" style={{ marginTop: 0 }}>
          Motivo: {view.reason}
        </p>
      )}
      {view.pricedAt && (
        <p className="muted" style={{ fontSize: "0.85em", marginTop: 0 }}>
          Fijado el {formatDateTime(view.pricedAt)}.
        </p>
      )}

      {/* La comparación con la lista de HOY: es referencia, no lo que paga. */}
      {view.pricing !== null && view.pricing !== "exonerada" && (
        <p className="muted" style={{ fontSize: "0.9em" }}>
          {view.listPriceStatus !== "ok" || !view.listPrice ? (
            <>Sin precio de lista con el que comparar: {razonesSinLista[view.listPriceStatus]}.</>
          ) : view.comparacion.estado === "igual" ? (
            <>
              Igual al precio de lista de hoy ({view.listPrice.currency} {view.listPrice.amount}).
            </>
          ) : view.comparacion.estado === "sin_referencia" ? (
            <>Sin precio de lista con el que comparar.</>
          ) : (
            <>
              Precio de lista de hoy: {view.listPrice.currency} {view.listPrice.amount} — esta clínica está{" "}
              {view.comparacion.estado === "por_debajo" ? "por debajo" : "por encima"} en{" "}
              {view.comparacion.diffAmount} ({view.comparacion.diffPercent}%).
            </>
          )}
        </p>
      )}

      {grupo?.aplica && props.canEdit && (
        <div className="card" style={{ margin: "12px 0" }}>
          <p style={{ marginTop: 0 }}>
            <strong>Precio de grupo:</strong> esta clínica es adicional dentro de su grupo, así que le corresponde{" "}
            {grupo.porcentaje} % menos que el precio de lista ({grupo.moneda} {grupo.precioDeLista}):{" "}
            <strong>
              {grupo.moneda} {grupo.montoSugerido}
            </strong>{" "}
            {grupo.billingPeriod === "anual" ? "por año" : "por mes"}.
          </p>
          <Button type="button" variant="outline" disabled={guardando} onClick={aplicarPrecioDeGrupo}>
            Aplicar precio de grupo
          </Button>
        </div>
      )}

      {view.listaCambiadaDespues && (
        <p className="muted" style={{ fontSize: "0.9em" }}>
          El precio de lista cambió después de que se le fijó el suyo. <strong>No se le tocó nada</strong>:
          si corresponde actualizarlo, hay que volver a elegir "precio de lista" aquí abajo.
        </p>
      )}
      {view.currencyMismatch && (
        <p className="error-text">
          Su precio está en {view.currencyMismatch.membresia} y el país de la clínica factura en{" "}
          {view.currencyMismatch.pais}. La moneda queda congelada con el acuerdo: hay que volver a fijar el
          precio para pasarlo a la moneda nueva.
        </p>
      )}

      {props.canEdit && (
        <>
          <div style={{ display: "flex", gap: 12, marginTop: 16 }}>
            <div className="field" style={{ flex: 1 }}>
              <Label htmlFor="membresia-modalidad">Modalidad</Label>
              <Select value={pricing} onValueChange={(v) => v && setPricing(v)}>
                <SelectTrigger id="membresia-modalidad">
                  <SelectValue>
                    {pricing === NONE ? "Sin precio definido" : MODALIDADES[pricing].label}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Sin precio definido</SelectItem>
                  <SelectItem value="lista">Precio de lista</SelectItem>
                  <SelectItem value="especial">Precio especial</SelectItem>
                  <SelectItem value="exonerada">Exonerada</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <Label htmlFor="membresia-plan">Plan</Label>
              <Select value={planId} onValueChange={(v) => v && setPlanId(v)}>
                <SelectTrigger id="membresia-plan">
                  <SelectValue>{planId === NONE ? "Sin plan" : (planDe(planId) ?? planId)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Sin plan</SelectItem>
                  {props.plans.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {pricing !== NONE && pricing !== "exonerada" && (
              <div className="field" style={{ flex: 1 }}>
                <Label htmlFor="membresia-periodo">Periodicidad</Label>
                <Select
                  value={billingPeriod}
                  onValueChange={(v) => v && setBillingPeriod(v as "mensual" | "anual")}
                >
                  <SelectTrigger id="membresia-periodo">
                    <SelectValue>{billingPeriod === "anual" ? "Anual" : "Mensual"}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="mensual">Mensual</SelectItem>
                    <SelectItem value="anual">Anual</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          <p className="muted" style={{ fontSize: "0.9em", marginTop: 0 }}>
            {pricing === NONE
              ? planId === NONE
                ? "Queda sin plan y sin precio: pierde las funcionalidades del plan."
                : "Conserva el plan y sus funcionalidades; queda pendiente definir qué paga."
              : MODALIDADES[pricing].ayuda}
          </p>

          {pricing === "lista" && (
            <p className="muted" style={{ fontSize: "0.9em" }}>
              {planId === NONE ? (
                "Elige un plan para ver su precio de lista."
              ) : !props.country ? (
                "La clínica no tiene país cargado, así que no hay moneda en la que expresar el precio. Carga el país arriba y guarda primero."
              ) : listaElegida ? (
                <>
                  Se va a copiar: {filaDelPais?.currency} {listaElegida} ({billingPeriod}).
                </>
              ) : gridFallo ? (
                "No se pudieron leer los precios de ese plan, así que aquí no se puede mostrar cuál se va a copiar."
              ) : (
                <>
                  Ese plan no tiene precio {billingPeriod} cargado para el país de la clínica. Cárgalo en
                  Catálogos → Planes → Precios, o usa un precio especial.
                </>
              )}
            </p>
          )}

          {pricing === "especial" && (
            <div className="field">
              <Label htmlFor="membresia-monto">Monto</Label>
              <Input
                id="membresia-monto"
                inputMode="decimal"
                placeholder="15000.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>
          )}

          {(pricing === "especial" || pricing === "exonerada") && (
            <div className="field">
              <Label htmlFor="membresia-motivo">Motivo</Label>
              <Textarea
                id="membresia-motivo"
                rows={2}
                placeholder={
                  pricing === "exonerada"
                    ? "Convenio de colaboración, clínica piloto…"
                    : "Precio acordado en la negociación de…"
                }
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <p className="muted" style={{ fontSize: "0.85em", marginTop: 4 }}>
                Queda en el historial con quién lo cambió. Es lo que se va a leer el día que alguien
                pregunte por qué esta clínica paga distinto que la de al lado.
              </p>
            </div>
          )}

          {formError && <p className="error-text">{formError}</p>}
          <Button type="button" disabled={guardando} onClick={guardar} style={{ marginTop: 12 }}>
            {guardando ? "Guardando…" : "Guardar membresía"}
          </Button>
        </>
      )}

      {view.historial.length > 0 && (
        <>
          <h4>Historial</h4>
          <ul style={{ paddingLeft: 18, margin: 0 }}>
            {view.historial.map((h) => (
              <li key={h.id} style={{ marginBottom: 6 }}>
                {formatDateTime(h.changedAt)} —{" "}
                {describirCambio(h.fromPricing, h.fromAmount, h.toPricing, h.toAmount, h.currency)}
                {h.changedBy && <span className="muted"> · {h.changedBy}</span>}
                {h.reason && <div className="muted" style={{ fontSize: "0.85em" }}>{h.reason}</div>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * Una línea del historial en castellano.
 *
 * Se arma con la modalidad Y el monto porque ninguno de los dos alcanza solo:
 * "15000 → 15000" esconde el paso de lista a especial (que es justo la
 * decisión que se quiere poder auditar), y "lista → especial" esconde cuánto
 * cambió.
 */
function describirCambio(
  fromPricing: string | null,
  fromAmount: string | null,
  toPricing: string | null,
  toAmount: string | null,
  currency: string | null
): string {
  const lado = (pricing: string | null, monto: string | null) => {
    if (pricing === null) return "sin precio definido";
    if (pricing === "exonerada") return "exonerada";
    const etiqueta = MODALIDADES[pricing]?.label.toLowerCase() ?? pricing;
    return monto ? `${etiqueta} de ${currency ?? ""} ${monto}`.trim() : etiqueta;
  };
  return `${lado(fromPricing, fromAmount)} → ${lado(toPricing, toAmount)}`;
}

/**
 * Con qué títulos de profesional trabaja esta clínica.
 *
 * En su propia tarjeta y con su propio botón, aparte del formulario grande,
 * por dos motivos: quitar un título que la clínica está usando se rechaza, y
 * si viviera adentro del formulario ese rechazo bloquearía el guardado de
 * todo lo demás. Además el catálogo es de la plataforma — acá solo se elige
 * de él.
 */
function TitulosHabilitados(props: { clinicId: string; canEdit: boolean }) {
  const [catalogo, setCatalogo] = useState<Array<{ id: string; name: string; active: boolean }>>([]);
  const [habilitados, setHabilitados] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  async function load() {
    try {
      const [titulos, asignados] = await Promise.all([
        api.get<Array<{ id: string; name: string; active: boolean }>>("/platform/titles"),
        api.get<{ habilitados: string[] }>(`/platform/clinics/${props.clinicId}/titles`),
      ]);
      setCatalogo(titulos);
      setHabilitados(asignados.habilitados);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudieron cargar los títulos");
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.clinicId]);

  async function guardar() {
    setError(null);
    setGuardando(true);
    try {
      await api.put(`/platform/clinics/${props.clinicId}/titles`, { titleIds: habilitados });
      toast.success("Títulos habilitados actualizados.");
      await load();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "No se pudieron guardar los títulos";
      setError(message);
      toast.error(message);
      // Se recarga para volver a mostrar lo que realmente quedó guardado: si
      // el backend rechazó quitar uno en uso, el tilde tiene que volver.
      await load();
    } finally {
      setGuardando(false);
    }
  }

  // Un título inactivo en el catálogo no se puede habilitar, pero si esta
  // clínica ya lo tenía se muestra igual — si no, desaparecería de la
  // pantalla sin explicación.
  const visibles = catalogo.filter((t) => t.active || habilitados.includes(t.id));

  return (
    <div className="card">
      <h4 style={{ marginTop: 0 }}>Títulos de profesional</h4>
      <p className="muted" style={{ fontSize: "0.9em", marginTop: 0 }}>
        Con cuáles trabaja esta clínica. Es lo único que va a ofrecer el desplegable al cargar un
        profesional en "Recursos". El catálogo se administra en "Títulos".
      </p>

      {visibles.length === 0 ? (
        <p className="muted">
          El catálogo está vacío. Carga títulos en la pantalla "Títulos" para poder habilitarlos aquí.
        </p>
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 20px" }}>
          {visibles.map((t) => (
            <div className="checkbox-field" key={t.id} style={{ flex: "0 0 auto" }}>
              <Checkbox
                id={`titulo-${t.id}`}
                disabled={!props.canEdit || !t.active}
                checked={habilitados.includes(t.id)}
                onCheckedChange={(checked) =>
                  setHabilitados((prev) =>
                    checked ? [...prev, t.id] : prev.filter((id) => id !== t.id)
                  )
                }
              />
              <Label htmlFor={`titulo-${t.id}`}>
                {t.name}
                {!t.active && <span className="muted"> (inactivo)</span>}
              </Label>
            </div>
          ))}
        </div>
      )}

      {error && <p className="error-text">{error}</p>}
      {props.canEdit && visibles.length > 0 && (
        <Button type="button" disabled={guardando} onClick={guardar} style={{ marginTop: 12 }}>
          {guardando ? "Guardando…" : "Guardar títulos"}
        </Button>
      )}
    </div>
  );
}


interface NumeroStatus {
  numero: string | null;
  nombreVerificado: string | null;
  estadoDelNombre: string | null;
  nombreNuevo: string | null;
  estadoDelNombreNuevo: string | null;
  calidad: string | null;
  estado: string | null;
  nivelDeMensajes: string | null;
  plataforma: string | null;
}

const ESTADO_DEL_NOMBRE: Record<string, string> = {
  APPROVED: "Aprobado",
  AVAILABLE_WITHOUT_REVIEW: "Disponible (sin revisión pendiente)",
  PENDING_REVIEW: "En revisión",
  DECLINED: "Rechazado",
  EXPIRED: "Vencido",
  NONE: "Sin solicitud",
};

/**
 * El número de WhatsApp de la clínica en Meta (solo lectura): qué nombre visible tiene aplicado hoy, si hay un cambio de nombre en trámite, y su
 * calidad. Sirve para saber si un cambio de nombre ya se aplicó sin entrar al Explorador de la API Graph. No muestra el token.
 */
function NumeroDeWhatsApp({ clinicId }: { clinicId: string }) {
  const [estado, setEstado] = useState<NumeroStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [pin, setPin] = useState("");
  const [registrando, setRegistrando] = useState(false);

  /** El paso que Meta pide DESPUÉS de aprobar un cambio de nombre (hay 14 días): registrar el número con el PIN de verificación en dos pasos. */
  const registrar = async () => {
    if (!/^\d{6}$/.test(pin)) {
      toast.error("El PIN tiene que ser de 6 dígitos.");
      return;
    }
    if (
      !window.confirm(
        "Se va a registrar el número en Meta con ese PIN para aplicar el nombre nuevo. Si el número ya tiene un PIN de verificación en dos pasos, tiene que ser ese mismo; " +
          "si no tiene, este queda como su PIN (anótalo). ¿Continuar?"
      )
    )
      return;
    setRegistrando(true);
    try {
      await api.post(`/platform/clinics/${clinicId}/whatsapp/register`, { pin });
      setPin("");
      toast.success("Número registrado. Meta puede tardar unos minutos en aplicar el nombre: vuelve a consultar.");
      consultar();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "No se pudo registrar el número");
    } finally {
      setRegistrando(false);
    }
  };

  const consultar = () => {
    setError(null);
    setCargando(true);
    api
      .get<NumeroStatus>(`/platform/clinics/${clinicId}/whatsapp/number-status`)
      .then(setEstado)
      .catch((e) => setError(e instanceof ApiError ? e.message : "No se pudo consultar"))
      .finally(() => setCargando(false));
  };

  const etiqueta = (v: string | null) => (v ? (ESTADO_DEL_NOMBRE[v] ?? v) : "—");
  return (
    <div className="card">
      <h4 style={{ marginTop: 0 }}>Número de WhatsApp en Meta</h4>
      <p className="muted" style={{ fontSize: "0.9em", marginTop: 0 }}>
        Consulta a Meta (solo lectura) cómo está el número: el nombre visible que ya tiene aplicado, si hay un cambio de nombre en trámite y la calidad.
      </p>
      {error && <p className="error-text">{error}</p>}
      {estado && (
        <table style={{ marginBottom: 8 }}>
          <tbody>
            <tr><td className="muted">Número</td><td>{estado.numero ?? "—"}</td></tr>
            <tr><td className="muted">Nombre visible aplicado</td><td><strong>{estado.nombreVerificado ?? "—"}</strong></td></tr>
            <tr><td className="muted">Estado de ese nombre</td><td>{etiqueta(estado.estadoDelNombre)}</td></tr>
            {estado.nombreNuevo && (
              <tr><td className="muted">Cambio de nombre en trámite</td><td><strong>{estado.nombreNuevo}</strong> · {etiqueta(estado.estadoDelNombreNuevo)}</td></tr>
            )}
            <tr><td className="muted">Calidad del número</td><td>{estado.calidad ?? "—"}</td></tr>
            <tr><td className="muted">Estado del número</td><td>{estado.estado ?? "—"}</td></tr>
            {estado.nivelDeMensajes && <tr><td className="muted">Nivel de mensajes</td><td>{estado.nivelDeMensajes}</td></tr>}
          </tbody>
        </table>
      )}
      <Button type="button" variant="outline" size="sm" disabled={cargando} onClick={consultar}>
        {cargando ? "Consultando…" : estado ? "Volver a consultar" : "Consultar en Meta"}
      </Button>
      {estado && estado.nombreNuevo && estado.nombreNuevo !== estado.nombreVerificado && (
        <p role="note" style={{ fontSize: "0.9em", background: "var(--warning-bg, #fff6e5)", borderRadius: 8, padding: "8px 12px" }}>
          <strong>El nombre nuevo («{estado.nombreNuevo}») todavía NO está aplicado:</strong> los pacientes siguen viendo «{estado.nombreVerificado ?? "—"}».{" "}
          {estado.estadoDelNombreNuevo === "PENDING_REVIEW"
            ? "Meta lo tiene en revisión: hay que esperar su respuesta."
            : estado.estadoDelNombreNuevo === "DECLINED" || estado.estadoDelNombreNuevo === "EXPIRED"
              ? "Meta lo rechazó o venció: hay que repetir la solicitud (cuidando el límite de 10 cambios cada 30 días)."
              : "Meta no tiene nada en revisión, pero no se aplicó: lo más probable es que espere la verificación del negocio. Vuelve a consultar cuando esté aprobada; si ya lo está y sigue igual, abre un caso con el soporte de Meta."}
        </p>
      )}
      {estado && estado.nombreNuevo && estado.nombreNuevo !== estado.nombreVerificado && estado.estadoDelNombreNuevo !== "PENDING_REVIEW" && (
        <div className="field" style={{ maxWidth: 360 }}>
          <Label htmlFor="registro-pin">PIN de verificación en dos pasos (6 dígitos)</Label>
          <div style={{ display: "flex", gap: 8 }}>
            <Input
              id="registro-pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              placeholder="••••••"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
            />
            <Button type="button" disabled={registrando || pin.length !== 6} onClick={registrar}>
              {registrando ? "Registrando…" : "Registrar y aplicar el nombre"}
            </Button>
          </div>
          <p className="muted" style={{ fontSize: "0.85em", margin: "4px 0 0" }}>
            Meta pide este paso después de aprobar el nombre y da <strong>14 días</strong> desde la aprobación. Si el número ya tiene un PIN de dos pasos, escribe ese; si
            no tiene, el que pongas queda como su PIN. El PIN no se guarda en Pontic.
          </p>
        </div>
      )}
      {estado && (!estado.nombreNuevo || estado.nombreNuevo === estado.nombreVerificado) && (
        <p className="muted" style={{ fontSize: "0.9em", marginBottom: 0 }}>
          Si el «nombre visible aplicado» ya es el que esperabas, <strong>el cambio ya está hecho en Meta</strong>: lo que se ve en el celular depende de cómo
          lo muestra WhatsApp (mira desde un teléfono que no tenga el número guardado; si ya estaba guardado con otro nombre, se sigue viendo ese). Meta
          permite 10 cambios de nombre cada 30 días.
        </p>
      )}
    </div>
  );
}

interface VoiceStatus {
  enabled: boolean;
  speechConfigured: boolean;
  speechProblem: string | null;
  planIncludes: boolean;
  planName: string | null;
  missing: string[];
}

/**
 * ¿Entiende las notas de voz esta clínica? Necesita DOS cosas —Google configurado en el servidor y la función en su plan— y si falta cualquiera el audio recibe
 * el aviso de «no puedo escuchar» sin ningún error a la vista. Esta tarjeta dice cuál falta (no muestra ninguna credencial).
 */
function NotasDeVoz({ clinicId }: { clinicId: string }) {
  const [estado, setEstado] = useState<VoiceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const cargar = () => {
    setError(null);
    api
      .get<VoiceStatus>(`/platform/clinics/${clinicId}/voice-status`)
      .then(setEstado)
      .catch((e) => setError(e instanceof ApiError ? e.message : "No se pudo consultar"));
  };
  useEffect(cargar, [clinicId]);

  return (
    <div className="card">
      <h4 style={{ marginTop: 0 }}>Notas de voz de WhatsApp</h4>
      {error ? (
        <p className="error-text">{error}</p>
      ) : !estado ? (
        <p className="muted">Consultando…</p>
      ) : estado.enabled ? (
        <p>
          <strong>Activa.</strong> Las notas de voz de los pacientes se transcriben a texto (plan «{estado.planName}»). Cada transcripción se factura por segundo de audio: carga la
          tarifa en Costos.
        </p>
      ) : (
        <>
          <p>
            <strong>Inactiva.</strong> Cuando un paciente manda una nota de voz, el asistente le pide que la escriba. Falta:
          </p>
          <ul>
            {estado.missing.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </>
      )}
      <Button type="button" variant="outline" size="sm" onClick={cargar}>
        Volver a comprobar
      </Button>
      <p className="muted" style={{ fontSize: "0.9em", marginBottom: 0 }}>
        Después de crear o cambiar la variable en Render hay que esperar a que el servicio web se reinicie. Cuando llega un audio con la función inactiva queda un aviso en
        Monitoreo («Llegó una nota de voz y la transcripción no está activa»).
      </p>
    </div>
  );
}


interface BillingView {
  cobrable: boolean;
  /** Stripe está configurado en el servidor (hay clave): sin eso los enlaces de cobro no se pueden generar. */
  pasarelaConfigurada: boolean;
  /** Ya tiene una suscripción activa en la pasarela. */
  suscrita: boolean;
  estado: "sin_cobro" | "al_corriente" | "pago_fallido" | "suspendida" | "inactiva";
  proveedor: string | null;
  tarjeta: { marca: string | null; ultimos4: string; vence: string | null } | null;
  pagadoHasta: string | null;
  primerFalloEn: string | null;
  fallos: number;
  suspendidaEn: string | null;
  inactivadaEn: string | null;
  proximoCorteEnDias: number | null;
  monto: { importe: number; moneda: string | null; periodo: string | null } | null;
  eventos: { id: string; tipo: string; en: string; importe: number | null; moneda: string | null }[];
}

const ESTADO_COBRO: Record<BillingView["estado"], { texto: string; explicacion: string | null; variante: "secondary" | "outline" | "destructive" }> = {
  sin_cobro: { texto: "Sin cobro automático", explicacion: "Todavía no se registró ningún cobro de esta clínica.", variante: "outline" },
  al_corriente: { texto: "Al corriente", explicacion: null, variante: "secondary" },
  pago_fallido: {
    texto: "Pago fallido (en reintentos)",
    explicacion: "Todo sigue funcionando. A los 7 días del primer fallo se suspenden los mensajes automáticos.",
    variante: "outline",
  },
  suspendida: {
    texto: "Mensajes automáticos suspendidos",
    explicacion: "No salen recordatorios, seguimientos ni avisos de la clínica; el asistente sigue contestando. A los 14 días del primer fallo queda inactiva.",
    variante: "destructive",
  },
  inactiva: {
    texto: "Inactiva por falta de pago",
    explicacion: "El asistente no contesta. Se reactiva sola cuando se registra un pago.",
    variante: "destructive",
  },
};

const TIPO_EVENTO: Record<string, string> = {
  pago_exitoso: "Pago recibido",
  pago_manual: "Pago registrado a mano",
  pago_fallido: "Cobro fallido",
  suspension: "Mensajes automáticos suspendidos",
  inactivacion: "Clínica inactivada",
  reactivacion: "Clínica reactivada",
  suscripcion_cancelada: "Suscripción cancelada",
  tarjeta_actualizada: "Tarjeta actualizada",
  requiere_autenticacion: "El banco pidió confirmar el cobro",
  reembolso: "Reembolso",
  contracargo: "Contracargo (la clínica desconoció un cobro)",
  aviso: "Aviso enviado",
};

const PROVEEDOR: Record<string, string> = { stripe: "Stripe", manual: "A mano (transferencia)" };

const filaDeEvento = (e: BillingView["eventos"][number]) =>
  `${formatDateTime(e.en)} — ${TIPO_EVENTO[e.tipo] ?? e.tipo}${e.importe !== null ? ` (${e.importe.toLocaleString("es-MX")} ${e.moneda ?? ""})` : ""}`;

/**
 * El cobro de la membresía de la clínica (`services/billing.ts`). Pensado para no crecer: un resumen de dos líneas, los 5 hechos importantes y el
 * historial completo (paginado, con los avisos enviados aparte) en un diálogo. Registrar un pago a mano queda plegado: es lo raro.
 */
function CobroMembresia({ clinicId, canEdit }: { clinicId: string; canEdit: boolean }) {
  const [vista, setVista] = useState<BillingView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hasta, setHasta] = useState("");
  const [importe, setImporte] = useState("");
  const [busy, setBusy] = useState(false);
  const [enlace, setEnlace] = useState<{ url: string; para: "pago" | "portal" } | null>(null);
  const [pagoAbierto, setPagoAbierto] = useState(false);
  const [historialAbierto, setHistorialAbierto] = useState(false);

  async function generarEnlace(tipo: "checkout-link" | "portal-link") {
    setBusy(true);
    setEnlace(null);
    try {
      const r = await api.post<{ url: string }>(`/platform/clinics/${clinicId}/billing/${tipo}`);
      setEnlace({ url: r.url, para: tipo === "checkout-link" ? "pago" : "portal" });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "No se pudo generar el enlace");
    } finally {
      setBusy(false);
    }
  }

  const cargar = () => {
    setError(null);
    api
      .get<BillingView>(`/platform/clinics/${clinicId}/billing`)
      .then(setVista)
      .catch((e) => setError(e instanceof ApiError ? e.message : "No se pudo consultar el cobro"));
  };
  useEffect(cargar, [clinicId]);

  async function registrarPago() {
    setBusy(true);
    try {
      await api.post(`/platform/clinics/${clinicId}/billing/payment`, {
        paidThrough: hasta || null,
        ...(importe.trim() ? { amount: Number(importe) } : {}),
      });
      toast.success("Pago registrado.");
      setHasta("");
      setImporte("");
      setPagoAbierto(false);
      cargar();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "No se pudo registrar el pago");
    } finally {
      setBusy(false);
    }
  }

  const resumen = vista
    ? [
        vista.monto
          ? `${vista.monto.importe.toLocaleString("es-MX")} ${vista.monto.moneda ?? ""}${vista.monto.periodo === "anual" ? "/año" : "/mes"} + IVA`
          : null,
        vista.tarjeta
          ? `${(vista.tarjeta.marca ?? "Tarjeta").replace(/^./, (c) => c.toUpperCase())} ${vista.tarjeta.ultimos4}${vista.tarjeta.vence ? ` (vence ${vista.tarjeta.vence})` : ""}`
          : null,
        vista.pagadoHasta ? `pagado hasta ${formatDate(vista.pagadoHasta)}` : null,
        vista.proveedor ? `cobra ${PROVEEDOR[vista.proveedor] ?? vista.proveedor}` : null,
      ].filter((x): x is string => !!x)
    : [];

  return (
    <div className="card">
      <h4 style={{ marginTop: 0 }}>Cobro de la membresía</h4>
      {error ? (
        <p className="error-text">{error}</p>
      ) : !vista ? (
        <p className="muted">Consultando…</p>
      ) : !vista.cobrable ? (
        <p className="muted">Esta clínica no tiene un precio que cobrar (exonerada o todavía sin precio): no entra al ciclo de cobro.</p>
      ) : (
        <>
          <p style={{ margin: "0 0 4px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <Badge variant={ESTADO_COBRO[vista.estado].variante}>{ESTADO_COBRO[vista.estado].texto}</Badge>
            {resumen.length > 0 && <span>{resumen.join(" · ")}</span>}
          </p>
          {ESTADO_COBRO[vista.estado].explicacion && (
            <p className="muted" style={{ margin: "4px 0" }}>
              {ESTADO_COBRO[vista.estado].explicacion}
              {vista.primerFalloEn ? ` Primer cobro fallido: ${formatDateTime(vista.primerFalloEn)} (${vista.fallos} intento(s)).` : ""}
              {vista.proximoCorteEnDias !== null ? ` Próximo paso en ${vista.proximoCorteEnDias} día(s).` : ""}
            </p>
          )}

          {canEdit && (
            <div style={{ margin: "12px 0" }}>
              {!vista.pasarelaConfigurada ? (
                <p className="muted" style={{ marginTop: 0 }}>
                  Stripe todavía no está configurado en el servidor (falta la clave): hasta entonces los pagos se registran a mano.
                </p>
              ) : vista.suscrita ? (
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => generarEnlace("portal-link")}>
                  Enlace para cambiar la tarjeta
                </Button>
              ) : (
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => generarEnlace("checkout-link")}>
                  Generar enlace de pago
                </Button>
              )}
              {enlace && (
                <div style={{ marginTop: 8 }}>
                  <Label htmlFor="enlace-cobro">
                    {enlace.para === "pago"
                      ? "Envíaselo a la clínica: al registrar su tarjeta se cobra el primer período (vence en 24 horas)"
                      : "Enlace al portal de Stripe (dura pocos minutos)"}
                  </Label>
                  <div style={{ display: "flex", gap: 8 }}>
                    <Input id="enlace-cobro" readOnly value={enlace.url} onFocus={(e) => e.currentTarget.select()} />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => navigator.clipboard?.writeText(enlace.url).then(() => toast.success("Enlace copiado."))}
                    >
                      Copiar
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {canEdit && (
            <Collapsible open={pagoAbierto} onOpenChange={setPagoAbierto}>
              <CollapsibleTrigger asChild>
                <Button type="button" variant="ghost" size="sm" aria-expanded={pagoAbierto}>
                  {pagoAbierto ? "▾" : "▸"} Registrar un pago a mano
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <p className="muted" style={{ margin: "4px 0 8px" }}>
                  Para quien paga por transferencia, o para regularizar a una clínica suspendida.
                </p>
                <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 8 }}>
                  <div>
                    <Label htmlFor="pago-hasta">Pagado hasta (opcional)</Label>
                    <DateField id="pago-hasta" value={hasta} onChange={setHasta} />
                  </div>
                  <div>
                    <Label htmlFor="pago-importe">Importe (opcional)</Label>
                    <Input id="pago-importe" type="number" min={0} step="0.01" value={importe} onChange={(e) => setImporte(e.target.value)} style={{ maxWidth: 140 }} />
                  </div>
                  <Button type="button" variant="outline" disabled={busy} onClick={registrarPago}>
                    Registrar un pago
                  </Button>
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}

          {vista.eventos.length > 0 && (
            <>
              <h5 style={{ margin: "12px 0 4px" }}>Últimos hechos</h5>
              <ul style={{ paddingLeft: 18, margin: "0 0 4px" }}>
                {vista.eventos.map((e) => (
                  <li key={e.id}>{filaDeEvento(e)}</li>
                ))}
              </ul>
              <Button type="button" variant="ghost" size="sm" onClick={() => setHistorialAbierto(true)}>
                Ver historial completo
              </Button>
              <HistorialCobro clinicId={clinicId} abierto={historialAbierto} onCerrar={() => setHistorialAbierto(false)} />
            </>
          )}
        </>
      )}
    </div>
  );
}

/** El historial completo del cobro: paginado (de a 20) y con los avisos enviados aparte, porque son uno por día mientras la clínica no paga. */
function HistorialCobro({ clinicId, abierto, onCerrar }: { clinicId: string; abierto: boolean; onCerrar: () => void }) {
  const [eventos, setEventos] = useState<BillingView["eventos"]>([]);
  const [siguiente, setSiguiente] = useState<string | null>(null);
  const [avisos, setAvisos] = useState(false);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pedir(cursor: string | null, reemplazar: boolean) {
    setCargando(true);
    setError(null);
    try {
      const q = new URLSearchParams({ limit: "20" });
      if (cursor) q.set("before", cursor);
      if (avisos) q.set("avisos", "1");
      const r = await api.get<{ eventos: BillingView["eventos"]; siguiente: string | null }>(`/platform/clinics/${clinicId}/billing/events?${q}`);
      setEventos((previos) => (reemplazar ? r.eventos : [...previos, ...r.eventos]));
      setSiguiente(r.siguiente);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "No se pudo cargar el historial");
    } finally {
      setCargando(false);
    }
  }

  // Al abrir, o al cambiar «incluir avisos», se empieza de nuevo desde lo más reciente.
  useEffect(() => {
    if (abierto) void pedir(null, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abierto, avisos, clinicId]);

  return (
    <Dialog open={abierto} onOpenChange={(o) => !o && onCerrar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Historial de cobro</DialogTitle>
          <DialogDescription>Lo más reciente primero.</DialogDescription>
        </DialogHeader>
        <label style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
          <Checkbox checked={avisos} onCheckedChange={(v) => setAvisos(v === true)} aria-label="Incluir los avisos enviados" />
          <span>Incluir los avisos enviados (uno por día mientras no paga)</span>
        </label>
        {error && <p className="error-text">{error}</p>}
        {eventos.length === 0 && !cargando && !error ? (
          <p className="muted">Todavía no hay hechos de cobro.</p>
        ) : (
          <ul style={{ paddingLeft: 18, maxHeight: 360, overflowY: "auto" }}>
            {eventos.map((e) => (
              <li key={e.id}>{filaDeEvento(e)}</li>
            ))}
          </ul>
        )}
        {siguiente && (
          <Button type="button" variant="outline" size="sm" disabled={cargando} onClick={() => pedir(siguiente, false)}>
            Cargar más
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
