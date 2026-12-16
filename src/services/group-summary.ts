import { prisma } from "../db/client";
import { buildReport, parseReportFilters, type ReportKpi } from "./reports";

/**
 * Resumen consolidado de un grupo de clínicas (2026-12-15, fase 3).
 *
 * **Solo totales y un comparativo por sede**: ninguna lista, ningún nombre, ningún teléfono. Las
 * listas con datos de pacientes (quiénes no volvieron, el detalle de una cancelación) requieren
 * revisión legal antes de mostrarlas a nivel de grupo (`docs/legal/pendientes-antes-de-publicar.md`),
 * y siguen estando solo dentro de cada clínica.
 *
 * Se arma con el MISMO reporte «resumen» de cada clínica (cada una con su zona horaria), así que
 * las definiciones no se pueden desviar de las que ya ve la clínica.
 */

/** Los indicadores que se suman entre sedes: todos son conteos del reporte «resumen». */
export const GROUP_COUNT_KPIS = [
  { clave: "citas", etiqueta: "Citas del período" },
  { clave: "atendidas", etiqueta: "Atendidas" },
  { clave: "canceladas", etiqueta: "Canceladas" },
  { clave: "no_asistieron", etiqueta: "No asistieron" },
  { clave: "sin_confirmar", etiqueta: "Sin confirmar" },
  { clave: "futuras", etiqueta: "Todavía por venir" },
] as const;

export interface GroupSummaryRow {
  clinicId: string;
  clinicName: string;
  citas: number;
  atendidas: number;
  canceladas: number;
  no_asistieron: number;
  sin_confirmar: number;
  futuras: number;
  /** Canceladas sobre todas las citas; null si no hubo citas. */
  tasa_cancelacion: number | null;
}

export interface GroupSummary {
  grupo: { id: string; name: string };
  periodo: { desde: string; hasta: string };
  totales: ReturnType<typeof totalizar>;
  sedes: GroupSummaryRow[];
  kpis: ReportKpi[];
  notas: string[];
}

function valor(kpis: ReportKpi[], clave: string): number {
  return kpis.find((k) => k.clave === clave)?.valor ?? 0;
}

/** Porcentaje con un decimal, o null si no hay base. Pura. */
export function porcentaje(parte: number, total: number): number | null {
  return total > 0 ? Math.round((parte / total) * 1000) / 10 : null;
}

/** Suma las filas por sede y recalcula la tasa con los totales (no promedia porcentajes). Pura. */
export function totalizar(filas: GroupSummaryRow[]) {
  const suma = (k: "citas" | "atendidas" | "canceladas" | "no_asistieron" | "sin_confirmar" | "futuras") =>
    filas.reduce((acc, f) => acc + f[k], 0);
  const citas = suma("citas");
  const canceladas = suma("canceladas");
  return {
    citas,
    atendidas: suma("atendidas"),
    canceladas,
    no_asistieron: suma("no_asistieron"),
    sin_confirmar: suma("sin_confirmar"),
    futuras: suma("futuras"),
    tasa_cancelacion: porcentaje(canceladas, citas),
  };
}

export type GroupSummaryFailure = "sin_grupo" | "fechas_invalidas";

export async function buildGroupSummary(params: {
  /** Cualquier clínica del grupo: de ahí sale el grupo. */
  clinicId: string;
  query: Record<string, unknown>;
  /** Solo las sedes a las que el usuario accede. */
  canAccessClinic: (clinicId: string) => boolean;
  now?: Date;
}): Promise<{ ok: true; summary: GroupSummary } | { ok: false; reason: GroupSummaryFailure; error?: string }> {
  const origen = await prisma.clinic.findUnique({
    where: { id: params.clinicId },
    select: {
      group: {
        select: { id: true, name: true, clinics: { where: { active: true }, select: { id: true, name: true, timezone: true }, orderBy: { name: "asc" } } },
      },
    },
  });
  const group = origen?.group;
  if (!group) return { ok: false, reason: "sin_grupo" };

  const sedes = group.clinics.filter((c) => params.canAccessClinic(c.id));
  const filas: GroupSummaryRow[] = [];
  let periodo: { desde: string; hasta: string } | null = null;

  for (const sede of sedes) {
    // Cada sede interpreta las fechas en SU zona horaria.
    const parsed = parseReportFilters(params.query, sede, params.now);
    if (!parsed.ok) return { ok: false, reason: "fechas_invalidas", error: parsed.error };
    periodo ??= { desde: parsed.filters.fromKey, hasta: parsed.filters.toKey };
    const r = await buildReport({ kind: "resumen", clinic: sede, filters: parsed.filters, now: params.now });
    const citas = valor(r.kpis, "citas");
    const canceladas = valor(r.kpis, "canceladas");
    filas.push({
      clinicId: sede.id,
      clinicName: sede.name,
      citas,
      atendidas: valor(r.kpis, "atendidas"),
      canceladas,
      no_asistieron: valor(r.kpis, "no_asistieron"),
      sin_confirmar: valor(r.kpis, "sin_confirmar"),
      futuras: valor(r.kpis, "futuras"),
      tasa_cancelacion: porcentaje(canceladas, citas),
    });
  }

  const totales = totalizar(filas);
  const kpis: ReportKpi[] = [
    ...GROUP_COUNT_KPIS.map(
      (k): ReportKpi => ({ clave: k.clave, etiqueta: k.etiqueta, valor: totales[k.clave], formato: "numero" })
    ),
    {
      clave: "tasa_cancelacion",
      etiqueta: "Tasa de cancelación",
      valor: totales.tasa_cancelacion,
      formato: "porcentaje",
      ayuda: "Canceladas sobre todas las citas del período, de todas las sedes juntas.",
    },
  ];

  return {
    ok: true,
    summary: {
      grupo: { id: group.id, name: group.name },
      periodo: periodo ?? { desde: "", hasta: "" },
      totales,
      sedes: filas,
      kpis,
      notas: [
        "Las definiciones son las del reporte «Resumen» de cada clínica. Esta vista solo muestra totales: las listas de pacientes están dentro de cada clínica.",
        ...(sedes.length < group.clinics.length ? ["Solo se incluyen las sedes a las que tienes acceso."] : []),
      ],
    },
  };
}
