import { csvText } from "./exportEngine";
import { PLAN_STATUS_TEXT } from "../report/planReport";
import type { PlanReportInput } from "../report/planReport";
import type { PlanCoverage } from "../types/plan";
import { metricLabel } from "../utils/qualityMetrics";

/** Columnas y orden de DESIGN §9.2. */
export const PLAN_CSV_COLUMNS = [
  "periodo_orden", "periodo", "fecha", "equipo", "modelo", "estado", "este_m", "norte_m", "cota_instalacion_m",
  "cota_terreno_m", "cambio_cota_m", "altura_antena_m", "instalado_en", "se_inutiliza_en", "visibilidad_pct",
  "cobertura_util_pct", "area_util_ha", "cobertura_area_pct", "cambio_desde_instalacion_pp", "tiempo_escaneo_min",
] as const;

export type PlanCsvInput = Pick<PlanReportInput, "plan" | "views" | "unions" | "policy" | "metric" | "now">;

const finite = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);
/** Dos decimales con punto; una cifra no finita (o `null`) deja la celda vacía, nunca `NaN` ni `Infinity`. */
function fixed2(value: number | null | undefined): string {
  if (!finite(value)) return "";
  const text = value.toFixed(2);
  return text === "-0.00" ? "0.00" : text;
}
const plain = (value: number | null | undefined): string => (finite(value) ? String(value) : "");
const pad = (value: number): string => String(value).padStart(2, "0");

/** CSV editable del plan: una fila por período × equipo y una fila «Red (unión)» por período. */
export function buildPlanCsv(input: PlanCsvInput): string {
  const { plan, views, unions, policy, metric, now } = input;
  const nameOf = (id: string): string => plan.periods.find((period) => period.id === id)?.name ?? "";
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const stamp = `${day} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const rows: string[] = [
    "# GeotRadarSim — Plan de monitoreo",
    `# Generado,${csvText(stamp)}`,
    `# Plan,${csvText(plan.name)}`,
    `# Umbral de minado m,${plain(plan.minedThresholdM)}`,
    `# Métrica del índice,${csvText(metricLabel(metric))}`,
    `# Umbrales de clasificación,media >= ${policy.mediumMin}; alta >= ${policy.highMin} (provisional; no certificado)`,
    PLAN_CSV_COLUMNS.join(","),
  ];
  const coverageCells = (coverage: PlanCoverage | null | undefined): string[] => [
    fixed2(coverage?.visiblePct), fixed2(coverage?.usefulPct),
    finite(coverage?.usefulAreaM2) ? fixed2(coverage!.usefulAreaM2! / 10_000) : "", fixed2(coverage?.areaUsefulPct),
  ];
  plan.periods.forEach((period, index) => {
    const periodViews = views.get(period.id);
    if (!periodViews || periodViews.length !== plan.radars.length) {
      throw new RangeError(`Faltan las cifras de «${period.name}».`);
    }
    const lead = [String(index + 1), csvText(period.name), csvText(period.date ?? "")];
    plan.radars.forEach((radar, k) => {
      const view = periodViews[k]!;
      const placement = period.placements[k]!.placement;
      const installed = placement.kind === "installed" ? placement : null;
      rows.push([
        ...lead, csvText(`Equipo ${radar.number}`), csvText(radar.params.modelName),
        csvText(PLAN_STATUS_TEXT[view.status]), fixed2(installed?.x), fixed2(installed?.y),
        fixed2(installed?.installGroundZ), fixed2(view.groundZ), fixed2(view.deltaZ),
        plain(installed?.heightAboveGroundM), csvText(installed ? nameOf(installed.installedInPeriodId) : ""),
        csvText(view.unusable.kind === "from" ? nameOf(view.unusable.periodId) : ""),
        ...coverageCells(view.coverage), fixed2(view.usefulLossPts), plain(radar.params.scan?.timeMin),
      ].join(","));
    });
    const blanks = (n: number): string[] => Array<string>(n).fill("");
    rows.push([
      ...lead, csvText("Red (unión)"), ...blanks(10), ...coverageCells(unions.get(period.id)), ...blanks(2),
    ].join(","));
  });
  return rows.join("\n");
}
