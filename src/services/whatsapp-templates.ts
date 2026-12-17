import { GRAPH_API_BASE } from "./whatsapp";
import { redactTokens } from "./whatsapp-token";

/**
 * Alta de las plantillas de WhatsApp en el WABA de una clínica.
 *
 * **Las plantillas son por WABA, no por plataforma.** En el modelo
 * multi-clínica cada clínica es dueña de su propio WhatsApp Business Account,
 * así que una plantilla aprobada en la clínica A no existe para la clínica B:
 * hay que crearla y hacerla aprobar en cada una. Hacerlo a mano en el
 * WhatsApp Manager de cada cliente no escala más allá de las primeras
 * clínicas — de ahí este archivo.
 *
 * Lo que se automatiza es la CREACIÓN; la aprobación la hace Meta y tarda
 * (de minutos a un día). Una plantilla recién creada queda en `PENDING` y no
 * se puede usar para enviar todavía: por eso el alta no espera la
 * aprobación, y `templateStatuses()` permite consultar después cómo
 * quedaron.
 *
 * El texto y la cantidad de parámetros de cada plantilla tienen que
 * coincidir EXACTAMENTE con lo que manda el código: Meta valida que la
 * cantidad de parámetros del envío sea igual a la de la plantilla aprobada,
 * y si no coinciden el mensaje se rechaza en tiempo de envío.
 */

/** Categorías de Meta que usa el catálogo. */
export type TemplateCategory = "UTILITY" | "MARKETING";

export interface TemplateDefinition {
  /** Nombre en Meta. Es el que se guarda en `Clinic.*TemplateName`. */
  name: string;
  /**
   * Categoría con la que se crea y con la que se registra el costo. Es la que Meta termina
   * aplicando (2026-11-26, Clínica Demo): las que invitan a agendar o avisan de configuración
   * quedaron en MARKETING aunque se crearan como Utilidad, y Marketing se factura distinto.
   */
  categoria: TemplateCategory;
  /** Qué manda el código con esta plantilla, para el log y la pantalla. */
  descripcion: string;
  /** El cuerpo, con `{{1}}`, `{{2}}`… en el orden en que se mandan. */
  body: string;
  /** Ejemplos de cada parámetro. Meta los exige para poder revisarla. */
  ejemplos: string[];
}

/**
 * Las plantillas que el código realmente envía. La de derivaciones
 * (`derivacion_pendiente`, al `Clinic.urgencyNotifyPhone`) se suma el 2026-12-10.
 */
export const CLINIC_TEMPLATES: TemplateDefinition[] = [
  {
    name: "recordatorio_turno",
    categoria: "UTILITY",
    descripcion: "Recordatorio de cita al paciente (24hs antes, y 2hs en el plan Plus)",
    // jobs/daily-reminders.ts → [nombre, fecha, hora, servicio, profesional con su título]
    body:
      "Hola {{1}}, le recordamos su cita del {{2}} a las {{3}} para {{4}} con {{5}}. " +
      "Responda SÍ para confirmar su asistencia. Si no puede asistir, responda este mensaje y se la reprogramamos.",
    ejemplos: ["María", "18/09/2026", "09:30", "consulta", "Dr. Rodrigo López"],
  },
  {
    name: "confirmacion_pendiente",
    categoria: "UTILITY",
    descripcion: "Segundo mensaje: la tarde anterior, a quien todavía no confirmó su cita",
    // jobs/daily-reminders.ts (sendConfirmationFollowUps, 17:00 del día anterior) → [nombre, fecha, hora, profesional]
    body:
      "Hola {{1}}, todavía no recibimos su confirmación. Para reservarle su lugar en su cita del {{2}} a las {{3}} con {{4}}, responda SÍ. " +
      "Si necesita cambiarla, escríbanos y con gusto le ayudamos.",
    ejemplos: ["María", "18/09/2026", "09:30", "Dr. Rodrigo López"],
  },
  {
    name: "recordatorio_cita_hoy",
    categoria: "UTILITY",
    descripcion: "Tercer mensaje: la mañana de la cita, a quien sigue sin confirmar",
    // jobs/daily-reminders.ts (sendConfirmationFollowUps, al abrir la clínica el día de la cita) → [nombre, hora, profesional]
    body:
      "Hola {{1}}, le recordamos que hoy a las {{2}} tiene su cita con {{3}}. " +
      "Si todavía no nos confirmó su asistencia, responda SÍ para reservarle su lugar, o escríbanos si necesita cambiarla.",
    ejemplos: ["María", "09:30", "Dr. Rodrigo López"],
  },
  {
    name: "seguimiento_post_consulta",
    categoria: "UTILITY",
    descripcion: "Seguimiento al día siguiente de la visita (plan Plus)",
    // jobs/post-visit-followup.ts → [nombre, nombre de la clínica]
    body:
      "Hola {{1}}, ¿cómo se siente después de su visita a {{2}}? " +
      "Si necesita algo, responda este mensaje y nos ponemos en contacto con usted.",
    ejemplos: ["María", "Clínica Demo"],
  },
  {
    name: "cita_asignada_profesional",
    categoria: "UTILITY",
    descripcion: "Aviso al profesional cuando se le asigna una cita nueva",
    // services/professional-notifications.ts → [nombre del profesional,
    // fecha, hora, servicio, nombre del paciente]
    // Meta rechaza (subcódigo 2388293) una plantilla con demasiadas variables en
    // relación con su longitud: con 5 variables hacen falta bastantes palabras
    // alrededor. Se alargó el texto, no se tocaron los parámetros.
    body:
      "Hola {{1}}, te informamos que se agendó una cita nueva en tu agenda. " +
      "El día {{2}} a las {{3}} atenderás el servicio de {{4}} al paciente {{5}}. " +
      "Puedes revisar los detalles en tu calendario o en el panel de la clínica.",
    ejemplos: ["Dra. Gómez", "18/09/2026", "09:30", "consulta", "María López"],
  },
  {
    name: "cita_modificada_profesional",
    categoria: "UTILITY",
    descripcion: "Aviso al profesional cuando una cita de su agenda cambia de día, hora, espacio o servicio",
    // services/professional-notifications.ts → [profesional, paciente, servicio, fecha nueva, hora nueva].
    // Con 5 variables hay que rodearlas de texto (Meta rechaza pocas palabras por variable): ver `cita_asignada_profesional`.
    body:
      "Hola {{1}}, te informamos que se modificó una cita de tu agenda. La cita del paciente {{2}} para el servicio de {{3}} " +
      "ahora es el día {{4}} a las {{5}}. Puedes revisar los detalles en tu calendario o en el panel de la clínica.",
    ejemplos: ["Dra. Gómez", "María López", "consulta", "18/09/2026", "09:30"],
  },
  {
    name: "cita_cancelada_profesional",
    categoria: "UTILITY",
    descripcion: "Aviso al profesional cuando se cancela una cita de su agenda (o pasa a otro profesional)",
    // services/professional-notifications.ts → [profesional, paciente, servicio, fecha, hora] (los de la cita que se dio de baja).
    body:
      "Hola {{1}}, te informamos que se canceló una cita de tu agenda. Era la cita del paciente {{2}} para el servicio de {{3}} " +
      "del día {{4}} a las {{5}}. Puedes revisar la agenda actualizada en tu calendario o en el panel de la clínica.",
    ejemplos: ["Dra. Gómez", "María López", "consulta", "18/09/2026", "09:30"],
  },
  {
    name: "cita_modificada",
    categoria: "UTILITY",
    descripcion: "Aviso al paciente cuando la clínica cambia el día, la hora o el profesional de su cita",
    // services/patient-notifications.ts → [nombre del paciente, servicio,
    // fecha, hora, nombre del profesional]
    body:
      "Hola {{1}}, le informamos que su cita de {{2}} cambió: ahora es el {{3}} a las {{4}} con {{5}}. " +
      "Si este horario no le queda bien, responda este mensaje y buscamos otra opción.",
    ejemplos: ["María", "limpieza", "18/09/2026", "09:30", "Dra. Gómez"],
  },
  {
    name: "cita_no_asistida",
    categoria: "UTILITY",
    descripcion: "Aviso al paciente que no asistió a su cita, para ofrecerle reagendar (apagado por defecto en cada clínica: se manda al marcar «No asistió»)",
    // services/patient-notifications.ts → notifyPatientOfNoShow() → [nombre del paciente, servicio, fecha dd/mm/aaaa, nombre de la clínica]
    // Es sobre SU cita (Utilidad), sin ofertas ni cortesías de más para que Meta no la tome por Marketing.
    body:
      "Hola {{1}}, notamos que no pudo asistir a su cita de {{2}} del {{3}} en {{4}}. " +
      "Si desea reagendarla, responda este mensaje y le ayudamos a elegir otro horario.",
    ejemplos: ["María", "limpieza", "18/09/2026", "Clínica Demo"],
  },
  {
    name: "cita_cancelada",
    categoria: "UTILITY",
    descripcion: "Aviso al paciente cuando la clínica cancela su cita",
    // services/patient-notifications.ts → [nombre del paciente, servicio,
    // fecha, hora, nombre de la clínica]
    body:
      "Hola {{1}}, su cita de {{2}} del {{3}} a las {{4}} en {{5}} fue cancelada. " +
      "Responda este mensaje y le ayudamos a agendar otra.",
    ejemplos: ["María", "limpieza", "18/09/2026", "09:30", "Clínica Demo"],
  },
  {
    name: "proximo_control",
    categoria: "MARKETING",
    descripcion: "Aviso al paciente de que se acerca su próxima cita sugerida (apagado por defecto en cada clínica)",
    // jobs/next-visit-outreach.ts → [nombre del paciente, nombre de la clínica,
    // de qué es la próxima cita ("control", "limpieza")]
    // Ojo con la categoría: un mensaje que invita a sacar una cita puede ser
    // reclasificado como MARKETING (pasó con `aviso_configuracion`). Por eso el
    // texto habla de lo que le corresponde al paciente según su última visita, no
    // de una oferta, y no lleva cortesías de más. Si Meta igual la marca como
    // marketing, se pide la revisión de categoría en el WhatsApp Manager.
    body:
      "Hola {{1}}, le escribimos de {{2}}. Según su última visita, ya corresponde que agende su próximo {{3}}. " +
      "Si gusta, responda este mensaje y le proponemos horarios para su cita.",
    ejemplos: ["María", "Clínica Demo", "control"],
  },
  {
    name: "lugar_disponible",
    categoria: "UTILITY",
    descripcion: "Aviso a quien está en la lista de espera de que se liberó un lugar (apagado por defecto en cada clínica)",
    // services/waitlist.ts → onSlotFreed() → [nombre del paciente, servicio, fecha dd/mm/aaaa, hora HH:MM, nombre de la clínica]
    // Se le escribe a quien pidió que le avisaran, así que es una respuesta a un pedido suyo (Utilidad). Meta igual puede
    // reclasificarla como MARKETING (pasó con `aviso_configuracion`): si pasa, actualizar `categoria` acá para que Costos
    // registre la tarifa correcta y pedir la revisión de categoría en el WhatsApp Manager. Sin ofertas ni cortesías de más.
    body:
      "Hola {{1}}, le escribimos porque pidió que le avisáramos si se liberaba un lugar. Hay uno disponible para {{2}} " +
      "el {{3}} a las {{4}} en {{5}}. Si le sirve, responda este mensaje y se lo reservamos: se asigna a quien confirme primero.",
    ejemplos: ["María", "limpieza", "18/09/2026", "09:30", "Clínica Demo"],
  },
  {
    name: "seguimiento_campana",
    categoria: "MARKETING",
    descripcion: "Seguimiento a quien llegó por una campaña, preguntó y no agendó (apagado por defecto en cada clínica)",
    // jobs/campaign-followup.ts → [nombre del paciente, nombre de la clínica, nombre de la campaña]
    // Es lo más cercano a una promoción de todo el catálogo: Meta puede reclasificarla como MARKETING. Por
    // eso el texto habla de lo que la persona consultó y de ayudarla a elegir día y horario, sin ofertas
    // ni urgencias. Si igual la marca, se pide la revisión de categoría en el WhatsApp Manager.
    body:
      "Hola {{1}}, le escribimos de {{2}}. Hace unos días consultó por {{3}} y todavía no agendó su cita. " +
      "Si sigue interesado, responda este mensaje y le ayudamos a elegir día y horario.",
    ejemplos: ["María", "Clínica Demo", "la limpieza de verano"],
  },
  {
    name: "derivacion_pendiente",
    categoria: "UTILITY",
    descripcion: "Aviso al número de urgencias de la clínica cuando el asistente deriva un caso a una persona",
    // services/agent-turn.ts → registrarEscalamiento() → [nombre de la clínica, motivo ("Urgencia", "Consulta clínica", "Otro motivo"), link a «Por atender»]
    // Sin datos del paciente ni de salud: solo dice que hay un caso y adónde ir. Texto operativo y sin cortesías, para que Meta
    // no la tome por comercial (lo que le pasó a `aviso_configuracion`).
    body:
      "Hola, este es un aviso del asistente virtual de {{1}}. Hay un caso derivado al equipo y está esperando que alguien lo atienda: {{2}}. " +
      "Para verlo y contactar a la persona, ingresa a la sección Por atender del panel en esta dirección: {{3}} " +
      "Si ya lo atendiste, ignora este aviso.",
    ejemplos: ["Clínica Demo", "Urgencia", "https://panel.ejemplo.com/app/escalations"],
  },
  {
    name: "aviso_configuracion",
    categoria: "MARKETING",
    descripcion: "Aviso al número interno de la clínica cuando falta configuración",
    // jobs/config-alerts.ts → [nombre de la clínica, qué falta, link]
    // Con 3 variables y una frase corta Meta la rechazaba (2388293), y no puede
    // terminar en una variable. Pero una versión con cierre de cortesía
    // ("Gracias por mantener tu configuración al día") fue reclasificada por
    // Meta como MARKETING (2026-11-06). Se alargó con texto neutro y
    // operativo, sin tono comercial.
    body:
      "Hola, este es un aviso del asistente virtual de {{1}}. Detectamos un problema de configuración: {{2}} " +
      "Para resolverlo, ingresa al panel de la clínica en esta dirección: {{3}} " +
      "Si ya lo resolviste, ignora este aviso.",
    ejemplos: [
      "Clínica Demo",
      "Falta cargar el horario de atención.",
      "https://panel.ejemplo.com/working-hours",
    ],
  },
];

export type TemplateOutcome = "creada" | "ya_existia" | "error";

export interface TemplateResult {
  name: string;
  outcome: TemplateOutcome;
  /** El id que devolvió Meta, si se creó. */
  id?: string;
  /** Estado de revisión (`PENDING`, `APPROVED`, `REJECTED`), si Meta lo informó. */
  status?: string;
  error?: string;
}

interface WabaCreds {
  wabaId: string;
  /** Token descifrado — usar `clinicWhatsAppCreds()` para obtenerlo. */
  token: string;
}

/**
 * Crea en el WABA de la clínica las plantillas que le falten.
 *
 * Idempotente: una plantilla que ya existe devuelve `ya_existia` en vez de
 * fallar, así que se puede volver a correr sobre una clínica ya dada de alta
 * (por ejemplo si una quedó rechazada y se corrigió el texto, o si se sumó
 * una plantilla nueva al catálogo).
 *
 * Nunca lanza: devuelve el resultado de cada una. El alta de la clínica no
 * puede fallar porque Meta esté caído — la clínica ya está creada y sirve
 * para todo lo demás.
 */
export async function ensureClinicTemplates(
  creds: WabaCreds,
  languageCode = "es"
): Promise<TemplateResult[]> {
  const results: TemplateResult[] = [];

  for (const template of CLINIC_TEMPLATES) {
    results.push(await createTemplate(creds, template, languageCode));
  }

  return results;
}

async function createTemplate(
  creds: WabaCreds,
  template: TemplateDefinition,
  languageCode: string
): Promise<TemplateResult> {
  try {
    const response = await fetch(`${GRAPH_API_BASE}/${creds.wabaId}/message_templates`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: template.name,
        category: template.categoria,
        language: languageCode,
        components: [
          {
            type: "BODY",
            text: template.body,
            example: { body_text: [template.ejemplos] },
          },
        ],
      }),
    });

    const payload = (await response.json().catch(() => ({}))) as {
      id?: string;
      status?: string;
      error?: {
        message?: string;
        error_subcode?: number;
        code?: number;
        /**
         * El motivo de verdad. `message` suele ser el genérico "Invalid
         * parameter" y estos dos campos dicen qué falló ("las variables no
         * pueden ir al final del texto", "ya existe en este idioma"...).
         */
        error_user_title?: string;
        error_user_msg?: string;
      };
    };

    if (response.ok) {
      return { name: template.name, outcome: "creada", id: payload.id, status: payload.status };
    }

    const detalle = [payload.error?.error_user_title, payload.error?.error_user_msg]
      .filter(Boolean)
      .join(": ");

    // Ya existe en ese idioma: no es un error para nosotros, la clínica ya la
    // tiene, que es justo lo que queremos. Meta lo contesta como
    // "Invalid parameter" genérico (code 100), así que se reconoce por el
    // subcódigo o por el texto del motivo, no por `message`.
    if (
      payload.error?.error_subcode === 2388024 ||
      /already exist|ya existe/i.test(`${payload.error?.message ?? ""} ${detalle}`)
    ) {
      return { name: template.name, outcome: "ya_existia" };
    }

    return {
      name: template.name,
      outcome: "error",
      error:
        redactTokens(
          [payload.error?.message, detalle, payload.error?.error_subcode && `(subcódigo ${payload.error.error_subcode})`]
            .filter(Boolean)
            .join(" — ")
        ) || `Meta devolvió ${response.status}`,
    };
  } catch (error) {
    return {
      name: template.name,
      outcome: "error",
      error: error instanceof Error ? redactTokens(error.message) : "Error desconocido",
    };
  }
}

/**
 * Estado de revisión de las plantillas en el WABA de la clínica.
 *
 * Sirve para la pantalla de alta: crear una plantilla no alcanza, hay que
 * ver que Meta la haya aprobado antes de prometerle a la clínica que los
 * recordatorios funcionan. Una en `REJECTED` es la causa típica de "el
 * recordatorio no le llegó a nadie".
 */
export async function templateStatuses(
  creds: WabaCreds
): Promise<Array<{ name: string; status: string; category?: string }>> {
  const response = await fetch(
    `${GRAPH_API_BASE}/${creds.wabaId}/message_templates?fields=name,status,category&limit=100`,
    { headers: { Authorization: `Bearer ${creds.token}` } }
  );

  if (!response.ok) {
    throw new Error(`No se pudieron leer las plantillas: ${redactTokens(await response.text())}`);
  }

  const payload = (await response.json()) as {
    data?: Array<{ name: string; status: string; category?: string }>;
  };
  return payload.data ?? [];
}

/**
 * El texto de una plantilla con sus parámetros puestos. Sirve para dejar en el
 * historial de la conversación lo que se le mandó al paciente: cuando responde,
 * el asistente tiene que saber a qué está contestando.
 */
export function renderTemplateBody(name: string, params: string[]): string | null {
  const plantilla = CLINIC_TEMPLATES.find((t) => t.name === name);
  if (!plantilla) return null;
  return plantilla.body.replace(/\{\{(\d+)\}\}/g, (_, n: string) => params[Number(n) - 1] ?? "");
}

/** Categoría de facturación (clave de tarifa) con la que se registra el envío de una plantilla del catálogo. */
export function templateCostCategory(name: string | undefined): "utility" | "marketing" {
  const plantilla = CLINIC_TEMPLATES.find((t) => t.name === name);
  return plantilla?.categoria === "MARKETING" ? "marketing" : "utility";
}
