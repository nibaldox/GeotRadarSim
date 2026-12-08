/**
 * Modelo puro del PDF «Plan de monitoreo» (DESIGN §9.1) y utilidades que comparte con el CSV del plan.
 *
 * No importa jsPDF, el store ni ningún Worker: recibe las cifras ya filtradas por vigencia
 * (`planPeriodViews` y `planPeriodUnion`) y los LOS con los que se pintan los mapas.
 */
import { LOSCellState } from "../types/api";
import type { LOSResponse } from "../types/api";
import type {
  Plan, PlanCoverage, PlanPeriod, PlanPeriodId, PlanPeriodTerrain, PlanPlacement, PlanRadar, PlanRadarId,
  PlanRadarStatus, PlanRadarView,
} from "../types/plan";
import { planRadarStatus } from "../utils/planCalc";
import { metricLabel } from "../utils/qualityMetrics";
import type { QualityMetric, QualityPolicy } from "../utils/qualityMetrics";
import type { ReportModel } from "./types";
import { buildPlanGantt } from "./planGantt";
import type { PlanGanttMilestoneKind, PlanGanttStep, PlanReportGantt } from "./planGantt";
import { longDate, periodDateText } from "./planDates";

export const NO_DATA_TEXT = "Sin datos";
/** Los bloqueos que empiezan así se resuelven calculando; los demás (sin plan, sin equipos, sin terreno) no. */
export const UNCOMPUTED_PREFIX = "Falta calcular";

/** Textos de estado de §8.3 (`status.*`); los comparten la pantalla, el PDF y el CSV. */
export const PLAN_STATUS_TEXT: Readonly<Record<PlanRadarStatus, string>> = Object.freeze({
  OPERATIONAL: "Operativa",
  MINED: "Minada: reubicar",
  FILLED: "Cubierta por relleno: reubicar",
  NO_DATA: "Sin datos: reubicar",
  OUTSIDE: "Fuera del terreno: reubicar",
  NOT_INSTALLED: "Sin instalar",
});

// ---- Formatos (coma decimal; ningún valor no finito llega al texto) ----

const isFinite_ = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);
const fixedComma = (value: number, digits: number): string => value.toFixed(digits).replace(".", ",");

export function formatPlanPct(value: number | null | undefined): string {
  return isFinite_(value) ? `${fixedComma(value, 1)} %` : NO_DATA_TEXT;
}
export function formatPlanHa(areaM2: number | null | undefined): string {
  return isFinite_(areaM2) ? `${fixedComma(areaM2 / 10000, 2)} ha` : NO_DATA_TEXT;
}
/**
 * Redondeo a décimas de la pantalla y del PDF: la mitad se aleja del cero («-1,25» da «-1,3» y «1,25» da «1,3»).
 * Se redondea el valor absoluto y se restaura el signo, porque `Math.round` lleva la mitad negativa hacia +∞.
 */
export function roundTenths(value: number): number {
  const rounded = Math.sign(value) * (Math.round(Math.abs(value) * 10) / 10);
  return rounded === 0 ? 0 : rounded;
}
/** Puntos porcentuales con signo («+0,5 pp», «-2,0 pp»); el cero no lleva signo. */
export function formatPlanPoints(value: number | null | undefined): string {
  if (!isFinite_(value)) return NO_DATA_TEXT;
  const rounded = roundTenths(value);
  if (rounded === 0) return "0,0 pp";
  return `${rounded > 0 ? "+" : "-"}${fixedComma(Math.abs(rounded), 1)} pp`;
}
/** Coordenada en metros con un decimal y espacio fino entre miles («1 591,3»). */
export function formatPlanCoord(value: number | null | undefined): string {
  if (!isFinite_(value)) return NO_DATA_TEXT;
  const [whole = "0", decimals = "0"] = Math.abs(value).toFixed(1).split(".");
  const sign = value < 0 && Number(`${whole}.${decimals}`) !== 0 ? "-" : "";
  return `${sign}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0")},${decimals}`;
}
/** Número de usuario (umbral, malla) con coma decimal y sin ceros sobrantes. */
export function formatPlanNumber(value: number | null | undefined): string {
  return isFinite_(value) ? String(Number(value.toFixed(4))).replace(".", ",") : NO_DATA_TEXT;
}

const two = (value: number): string => String(value).padStart(2, "0");
/** `plan-monitoreo-AAAA-MM-DD-HHMM.<ext>` en hora local. */
export function planExportFilename(now: Date, extension: "pdf" | "csv"): string {
  const date = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  return `plan-monitoreo-${date}-${two(now.getHours())}${two(now.getMinutes())}.${extension}`;
}

// ---- Vigencia (§9.1 «Firma de vigencia») y disponibilidad (R5, R6) ----

export interface PlanReportSignatureInput {
  readonly plan: Plan;
  /** Clave de evaluación vigente de cada período con terreno (`planEvaluationKey`). */
  readonly keys: ReadonlyMap<PlanPeriodId, string | null>;
  readonly policy: QualityPolicy;
  readonly metric: QualityMetric;
  /** `null` en el CSV (misma firma sin título). */
  readonly title: string | null;
}

/** `JSON.stringify([plan, claves de todos los períodos, política, métrica, título])`. */
export function planReportSignature(input: PlanReportSignatureInput): string {
  return JSON.stringify([
    input.plan, input.plan.periods.map((period) => input.keys.get(period.id) ?? null),
    { mediumMin: input.policy.mediumMin, highMin: input.policy.highMin }, input.metric, input.title,
  ]);
}

/**
 * Texto de lo que impide exportar, o `null` si el plan está completo: con terreno, calculado y vigente en cada período.
 * Una cifra no vigente nunca se exporta (ARBITRAJE-R-A1 §1.1).
 */
export function planExportBlocker(
  plan: Plan | null, terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>,
  views: ReadonlyMap<PlanPeriodId, readonly PlanRadarView[]>, unions: ReadonlyMap<PlanPeriodId, PlanCoverage | null>,
): string | null {
  if (!plan) return "Primero crea un plan.";
  if (plan.radars.length === 0) return "Agrega al menos un equipo al plan.";
  for (const period of plan.periods) {
    if (!terrains.has(period.id)) return `Falta el terreno de «${period.name}».`;
  }
  for (const period of plan.periods) {
    const periodViews = views.get(period.id);
    const operational = periodViews?.filter((view) => view.status === "OPERATIONAL") ?? [];
    if (!periodViews || periodViews.length !== plan.radars.length ||
        operational.some((view) => view.coverage === null) || (operational.length > 0 && !unions.get(period.id))) {
      return `${UNCOMPUTED_PREFIX} «${period.name}».`;
    }
  }
  return null;
}

// ---- Modelo ----

export interface PlanReportInput {
  readonly plan: Plan;
  readonly terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>;
  /** `planPeriodViews(periodId)` de cada período: solo cifras con la clave vigente. */
  readonly views: ReadonlyMap<PlanPeriodId, readonly PlanRadarView[]>;
  /** `planPeriodUnion(periodId)` de cada período. */
  readonly unions: ReadonlyMap<PlanPeriodId, PlanCoverage | null>;
  /** LOS de los equipos operativos de cada período (solo para pintar los mapas). */
  readonly los: ReadonlyMap<PlanPeriodId, ReadonlyMap<PlanRadarId, LOSResponse>>;
  readonly policy: QualityPolicy;
  readonly metric: QualityMetric;
  readonly title: string;
  readonly now: Date;
}

export interface PlanReportRow {
  readonly number: number;
  readonly label: string;
  readonly color: string;
  readonly modelName: string;
  readonly status: PlanRadarStatus;
  readonly statusText: string;
  readonly position: { readonly x: number; readonly y: number } | null;
  readonly visiblePct: number | null;
  readonly usefulPct: number | null;
  readonly usefulAreaM2: number | null;
  readonly areaUsefulPct: number | null;
  readonly lossPts: number | null;
  /** «Se mina en «Año 1»», solo para un equipo que hoy está operativo. */
  readonly warning: string | null;
}
export interface PlanReportPin {
  readonly label: string;
  readonly color: string;
  readonly x: number;
  readonly y: number;
  readonly muted: boolean;
}
export interface PlanReportPeriod {
  readonly index: number;
  readonly name: string;
  /** «{período} · {fecha}», o solo el nombre si no hay fecha. */
  readonly heading: string;
  readonly rows: readonly PlanReportRow[];
  readonly operationalCount: number;
  readonly relocateCount: number;
  readonly union: PlanCoverage | null;
  readonly pins: readonly PlanReportPin[];
  readonly crosses: readonly { readonly x: number; readonly y: number }[];
  readonly area: readonly { readonly x: number; readonly y: number }[] | null;
  /** Adaptación del período para `renderReportRaster(map, { kind: "union" })`. */
  readonly map: ReportModel;
}
export interface PlanReportTimelineRow {
  readonly label: string;
  readonly color: string;
  readonly cells: readonly string[];
}
export interface PlanReportModel {
  readonly title: string;
  readonly subtitle: string;
  readonly createdAtIso: string;
  readonly pageCount: number;
  readonly relocations: number;
  readonly cover: { readonly figures: readonly (readonly [string, string])[] };
  readonly timeline: {
    readonly head: readonly string[];
    readonly rows: readonly PlanReportTimelineRow[];
    readonly events: readonly string[];
  };
  /** Carta Gantt de los equipos (desde la página 2 del PDF; una hoja por cada `gantt.pages`). */
  readonly gantt: PlanReportGantt;
  readonly periods: readonly PlanReportPeriod[];
  readonly figures: { readonly head: readonly string[]; readonly rows: readonly (readonly string[])[] };
  readonly annex: readonly { readonly title: string; readonly paragraphs: readonly string[] }[];
}

const REASON: Partial<Record<PlanRadarStatus, string>> = {
  MINED: "la posición se mina",
  FILLED: "la posición queda cubierta por relleno",
  NO_DATA: "la posición queda sin datos",
  OUTSIDE: "la posición queda fuera del terreno",
};
/** Motivo corto de una reubicación, bajo su rombo en la carta Gantt; dice lo mismo que `REASON`. */
const GANTT_REASON: Partial<Record<PlanRadarStatus, string>> = {
  MINED: "Se mina", FILLED: "Cubierta por relleno", NO_DATA: "Sin datos del terreno", OUTSIDE: "Fuera del terreno",
};
const GANTT_REASON_PLANNED = "Cambio planificado";
const UNRESOLVED: Partial<Record<PlanRadarStatus, string>> = {
  MINED: "la posición queda minada",
  FILLED: "la posición queda cubierta por relleno",
  NO_DATA: "la posición queda sin datos",
  OUTSIDE: "la posición queda fuera del terreno",
};
const WARNING: Partial<Record<PlanRadarStatus, string>> = {
  MINED: "Se mina en",
  NO_DATA: "Queda sin datos en",
  OUTSIDE: "Queda fuera en",
  FILLED: "Se cubre en",
};
const SHORT: Record<PlanRadarStatus, string> = {
  OPERATIONAL: "Operativa",
  MINED: "Minada",
  FILLED: "Cubierta",
  NO_DATA: "Sin datos",
  OUTSIDE: "Fuera",
  NOT_INSTALLED: "Sin instalar",
};

type Point = { x: number; y: number };
const position = (placement: PlanPlacement): Point | null => {
  if (placement.kind !== "installed") return null;
  return isFinite_(placement.x) && isFinite_(placement.y) ? { x: placement.x, y: placement.y } : null;
};
/** Las coordenadas de una barra de la carta Gantt («E 1 591,3 · N 1 200,0»); `null` sin posición finita. */
const ganttWhere = (placement: PlanPlacement): string | null => {
  const p = position(placement);
  return p ? `E ${formatPlanCoord(p.x)} · N ${formatPlanCoord(p.y)}` : null;
};
const where = (p: Point | null): string =>
  p ? `Este ${formatPlanCoord(p.x)}, Norte ${formatPlanCoord(p.y)}` : `Este ${NO_DATA_TEXT}, Norte ${NO_DATA_TEXT}`;

/** Elevaciones del período en una sola matriz plana; el hueco de datos queda en `NaN`. */
function periodElevations(terrain: PlanPeriodTerrain): Float32Array {
  const { rows, cols } = terrain.ref;
  const elevations = new Float32Array(rows * cols);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const z = terrain.grid[r]![c]!;
      elevations[r * cols + c] = Number.isFinite(z) ? z : Number.NaN;
    }
  }
  return elevations;
}

/** Suma el LOS de un equipo operativo al conteo de equipos que ven cada celda. */
function addRadarVisibility(
  result: LOSResponse, visibleCount: Uint8Array, cellStates: Uint8Array,
): void {
  for (let i = 0; i < cellStates.length; i++) {
    const state = result.cell_states[i];
    if (state === LOSCellState.NODATA) cellStates[i] = LOSCellState.NODATA;
    else if (state === LOSCellState.VISIBLE) visibleCount[i] = Math.min(255, visibleCount[i]! + 1);
  }
}

/**
 * Adapta un período al `ReportModel` que entiende `renderReportRaster`: terreno de la grilla del período y una unión
 * cuyo conteo por celda es la cantidad de equipos operativos que la ven. Solo se llenan los campos que lee el raster
 * de unión (estados NODATA y VISIBLE y `visibleCount`); el resto son valores neutros que el PDF nunca muestra.
 */
function periodMapModel(
  plan: Plan, period: PlanPeriod, terrain: PlanPeriodTerrain, views: readonly PlanRadarView[],
  los: ReadonlyMap<PlanRadarId, LOSResponse> | undefined, input: PlanReportInput,
): ReportModel {
  const { rows, cols, resolution, bounds } = terrain.ref;
  const size = rows * cols;
  const elevations = periodElevations(terrain);
  const visibleCount = new Uint8Array(size);
  const cellStates = new Uint8Array(size).fill(LOSCellState.OUT_OF_RANGE);
  plan.radars.forEach((radar, k) => {
    if (views[k]?.status !== "OPERATIONAL") return;
    const result = los?.get(radar.id);
    if (!result || result.cell_states.length !== size || result.grid_rows !== rows || result.grid_cols !== cols) {
      throw new RangeError(`Falta el cálculo de «${period.name}» para dibujar su mapa.`);
    }
    addRadarVisibility(result, visibleCount, cellStates);
  });
  for (let i = 0; i < size; i++) {
    if (!Number.isFinite(elevations[i]!)) cellStates[i] = LOSCellState.NODATA;
    else if (visibleCount[i]! > 0 && cellStates[i] !== LOSCellState.NODATA) cellStates[i] = LOSCellState.VISIBLE;
  }
  const neutral = {
    visiblePct: null, visibleAreaM2: 0, usefulPct: null, usefulAreaM2: null, bandsPct: null, aoi: null,
  };
  return {
    version: 1, createdAtIso: input.now.toISOString(), title: input.title,
    terrain: { terrainId: "", epoch: 0, rows, cols, resolution, bounds: { ...bounds }, elevations },
    policy: input.policy, metric: input.metric, qualityModel: null, radars: [],
    scan: { status: "no-visible", scope: "visible", networkSeconds: null, slowestIndex: null },
    union: { cellStates, visibleCount, qualityValues: null, metrics: neutral, overlapAreaM2: 0 },
    aoi: null, provenance: { generation: 0, sourceAnalysisIds: [] },
  };
}

function warningFor(
  plan: Plan, view: PlanRadarView, placement: PlanPlacement,
  terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>,
): string | null {
  if (view.status !== "OPERATIONAL" || placement.kind !== "installed") return null;
  const name = (id: PlanPeriodId): string => plan.periods.find((p) => p.id === id)?.name ?? "";
  if (view.unusable.kind === "unknown") return `Sin terreno de «${name(view.unusable.missingPeriodId)}»`;
  if (view.unusable.kind !== "from") return null;
  const later = terrains.get(view.unusable.periodId);
  const status = planRadarStatus(placement, later ?? null, plan.minedThresholdM).status;
  return `${WARNING[status] ?? "Deja de servir en"} «${name(view.unusable.periodId)}»`;
}

/** Cifras de un equipo en un período: ningún valor no finito llega a la fila. */
function reportRow(
  plan: Plan, radar: PlanRadar, view: PlanRadarView, placement: PlanPlacement,
  terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>,
): PlanReportRow {
  const coverage = view.coverage;
  return {
    number: radar.number, label: `Equipo ${radar.number}`, color: radar.color, modelName: radar.params.modelName,
    status: view.status, statusText: PLAN_STATUS_TEXT[view.status], position: position(placement),
    visiblePct: isFinite_(coverage?.visiblePct) ? coverage!.visiblePct : null,
    usefulPct: isFinite_(coverage?.usefulPct) ? coverage!.usefulPct : null,
    usefulAreaM2: isFinite_(coverage?.usefulAreaM2) ? coverage!.usefulAreaM2 : null,
    areaUsefulPct: isFinite_(coverage?.areaUsefulPct) ? coverage!.areaUsefulPct : null,
    lossPts: isFinite_(view.usefulLossPts) ? view.usefulLossPts : null,
    warning: warningFor(plan, view, placement, terrains),
  };
}

/** Un paso de la línea de tiempo de un equipo: su celda, el evento que genera (si lo hay) y si es una reubicación. */
interface TimelineStep {
  readonly cell: string;
  readonly event: string | null;
  readonly relocation: boolean;
  /** Lo mismo que dice `event`, para la carta Gantt: una sola clasificación. */
  readonly milestone: PlanGanttMilestoneKind | null;
  /** El motivo corto de la reubicación (misma clasificación que `event`); `null` en los demás pasos. */
  readonly ganttReason: string | null;
  /** El estado corto de la posición que deja una reubicación («Minada»), si ya no servía; `null` en los demás casos. */
  readonly ganttLeftStatus: string | null;
}

/** Instalar, reubicar, retirar, o posición que deja de servir sin reubicación. */
function timelineStep(
  radarLabel: string, period: PlanPeriod, terrain: PlanPeriodTerrain, threshold: number,
  placement: PlanPlacement, before: PlanPlacement | null, view: PlanRadarView, previousView: PlanRadarView | null,
): TimelineStep {
  const here = position(placement);
  const newLocation = placement.kind === "installed" &&
    (!before || before.kind !== "installed" || before.installedInPeriodId !== placement.installedInPeriodId);
  if (placement.kind === "not_installed") {
    const retired = before?.kind === "installed";
    const event = retired ? `${radarLabel}: retirar en «${period.name}»` : null;
    return {
      cell: SHORT.NOT_INSTALLED, event, relocation: false, milestone: retired ? "retire" : null, ganttReason: null,
      ganttLeftStatus: null,
    };
  }
  if (newLocation && before?.kind === "installed") {
    const beforeStatus = planRadarStatus(before, terrain, threshold).status;
    const reason = REASON[beforeStatus] ?? "cambio planificado";
    return {
      cell: "Reubicar", relocation: true, milestone: "relocate",
      event: `${radarLabel}: reubicar antes de «${period.name}» (${reason}) → ${where(here)}`,
      ganttReason: GANTT_REASON[beforeStatus] ?? GANTT_REASON_PLANNED,
      ganttLeftStatus: beforeStatus === "OPERATIONAL" ? null : SHORT[beforeStatus],
    };
  }
  if (newLocation) {
    const event = `${radarLabel}: instalar en «${period.name}» → ${where(here)}`;
    return {
      cell: "Instalar", event, relocation: false, milestone: "install", ganttReason: null, ganttLeftStatus: null,
    };
  }
  const unusable = UNRESOLVED[view.status];
  const pending = !!unusable && (!previousView || previousView.status === "OPERATIONAL");
  return {
    cell: SHORT[view.status], relocation: false, milestone: pending ? "pending" : null, ganttReason: null,
    ganttLeftStatus: null,
    event: pending ? `${radarLabel}: ${unusable} en «${period.name}»; falta planificar su reubicación` : null,
  };
}

/** Una × donde estaba el equipo en el período anterior, si esa posición ya no sirve y el equipo se movió. */
function crossFor(
  placement: PlanPlacement, before: PlanPlacement | null, terrain: PlanPeriodTerrain, threshold: number,
): Point | null {
  if (before?.kind !== "installed") return null;
  const moved = placement.kind !== "installed" || placement.x !== before.x || placement.y !== before.y;
  if (!moved || planRadarStatus(before, terrain, threshold).status === "OPERATIONAL") return null;
  return position(before);
}

/** La línea de tiempo y los períodos del informe; acumula celdas y eventos equipo por equipo, período por período. */
interface BuiltTimeline {
  periods: PlanReportPeriod[];
  timeline: PlanReportModel["timeline"];
  relocations: number;
  /** Un paso por período de cada equipo, en el orden del plan. */
  ganttSteps: PlanGanttStep[][];
}
function buildTimeline(input: PlanReportInput): BuiltTimeline {
  const { plan, terrains, views, unions } = input;
  const periods: PlanReportPeriod[] = [];
  const cells: string[][] = plan.radars.map((radar) => [`Equipo ${radar.number}`]);
  const events: string[] = [];
  const ganttSteps: PlanGanttStep[][] = plan.radars.map(() => []);
  let relocations = 0;
  plan.periods.forEach((period, i) => {
    const terrain = terrains.get(period.id)!;
    const periodViews = views.get(period.id)!;
    const previous = i > 0 ? plan.periods[i - 1]! : null;
    const previousViews = previous ? views.get(previous.id)! : null;
    const rows: PlanReportRow[] = [];
    const pins: PlanReportPin[] = [];
    const crosses: Point[] = [];
    plan.radars.forEach((radar, k) => {
      const view = periodViews[k]!;
      const placement = period.placements[k]!.placement;
      const before = previous ? previous.placements[k]!.placement : null;
      const label = `Equipo ${radar.number}`;
      rows.push(reportRow(plan, radar, view, placement, terrains));
      const here = position(placement);
      if (here) {
        const muted = view.status !== "OPERATIONAL";
        pins.push({ label, color: radar.color, x: here.x, y: here.y, muted });
      }
      const previousView = previousViews?.[k] ?? null;
      const step = timelineStep(label, period, terrain, plan.minedThresholdM, placement, before, view, previousView);
      cells[k]!.push(step.cell);
      ganttSteps[k]!.push({
        installed: placement.kind === "installed",
        operational: view.status === "OPERATIONAL",
        milestone: step.milestone,
        where: ganttWhere(placement),
        statusText: placement.kind === "installed" && view.status !== "OPERATIONAL" ? SHORT[view.status] : null,
        reason: step.ganttReason,
        cota: placement.kind === "installed" && isFinite_(placement.installGroundZ) ? placement.installGroundZ : null,
        leftStatus: step.ganttLeftStatus,
      });
      if (step.event !== null) events.push(step.event);
      if (step.relocation) relocations++;
      const cross = crossFor(placement, before, terrain, plan.minedThresholdM);
      if (cross) crosses.push(cross);
    });
    const date = periodDateText(period.date);
    periods.push({
      index: i, name: period.name, heading: date ? `${period.name} · ${date}` : period.name, rows,
      operationalCount: rows.filter((row) => row.status === "OPERATIONAL").length,
      relocateCount: rows.filter((row) => row.status !== "OPERATIONAL" && row.status !== "NOT_INSTALLED").length,
      union: unions.get(period.id) ?? null, pins, crosses,
      area: period.areas[0] ? period.areas[0].vertices.map((v) => ({ x: v.x, y: v.y })) : null,
      map: periodMapModel(plan, period, terrain, periodViews, input.los.get(period.id), input),
    });
  });
  const timeline = {
    head: ["Equipo", ...periods.map((p) => p.name)],
    rows: plan.radars.map((radar, k) => ({ label: `Equipo ${radar.number}`, color: radar.color, cells: cells[k]! })),
    events,
  };
  return { periods, timeline, relocations, ganttSteps };
}

/** La carta Gantt: períodos y equipos del plan, con los pasos que ya clasificó `buildTimeline`. */
function buildGantt(plan: Plan, ganttSteps: readonly (readonly PlanGanttStep[])[]): PlanReportGantt {
  return buildPlanGantt({
    periods: plan.periods.map((period) => ({ name: period.name, date: period.date })),
    radars: plan.radars.map((radar, k) => ({
      label: `Equipo ${radar.number}`, color: radar.color, steps: ganttSteps[k]!,
    })),
  });
}

/** Tabla «Cifras por período»: la red es la unión de los equipos operativos de cada período. */
function buildFigures(plan: Plan, periods: readonly PlanReportPeriod[]): PlanReportModel["figures"] {
  const rows = periods.map((p, i) => {
    const union = p.union;
    const hasArea = plan.periods[i]!.areas.length > 0;
    return [
      p.name, String(p.operationalCount), String(p.relocateCount), formatPlanPct(union?.usefulPct),
      formatPlanHa(union?.usefulAreaM2), hasArea ? formatPlanPct(union?.areaUsefulPct) : "Sin área",
      formatPlanPct(union?.visiblePct),
    ];
  });
  const head = ["Período", "Equipos operativos", "Por reubicar", "Cobertura útil de la red", "Área útil",
    "Cobertura del área", "Visibilidad"];
  return { head, rows };
}

/** Anexo «Cómo leer el plan»: cómo leer, definiciones, limitaciones y procedencia. */
function buildAnnex(
  input: PlanReportInput, terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>,
): PlanReportModel["annex"] {
  const { plan } = input;
  const provenance = plan.periods.map((period) => {
    const ref = period.terrainRef ?? terrains.get(period.id)!.ref;
    const source = ref.format === "SAMPLE" ? "terreno de ejemplo sintético" : "archivo del usuario";
    const grid = `malla ${ref.cols} × ${ref.rows} celdas de ${formatPlanNumber(ref.resolution)} m`;
    return `${period.name}: ${grid} (${source})`;
  });
  return [
    { title: "Cómo leer", paragraphs: [
      "Los azules del mapa muestran cuántos equipos operativos ven cada zona: cuanto más oscuro, más equipos.",
      "Un pin de color marca un equipo; si su posición ya no sirve en ese período, se dibuja con trazo suave.",
      "Una × gris marca la posición que tenía un equipo en el período anterior y que dejó de servir.",
      "El contorno negro es el área a monitorear. Las coordenadas están en metros y el norte queda arriba.",
      "En la carta Gantt, cada fila es una ubicación, con su cota y sus coordenadas. La barra muestra qué equipo la "
        + "ocupa y por cuánto tiempo; la flecha marca cada traslado, con su motivo. El rayado marca una ubicación "
        + "que se dejó porque ya no servía, con la foto en que dejó de servir; el plan no la vuelve a evaluar después. "
        + "«Libre» indica que la ubicación queda desocupada hasta que llega otro equipo. Un rombo de color "
        + "marca una instalación, un rombo oscuro una reubicación, que debe hacerse antes de esa fecha, la × un retiro "
        + "y el triángulo una reubicación que falta planificar."] },
    { title: "Definiciones", paragraphs: [
      "Cota de instalación: altura del terreno en la posición del equipo cuando se instaló.",
      "Umbral de minado: cuánto puede cambiar la altura del terreno respecto de la cota de instalación antes de que "
        + "la posición deje de servir.",
      "Cobertura útil: proporción del terreno que alcanza el umbral de calidad elegido.",
      "Puntos porcentuales (pp): diferencia entre dos porcentajes; de 20 % a 18 % son -2\u00a0pp."] },
    { title: "Limitaciones", paragraphs: [
      "Es un cálculo geométrico: no simula señal ni detección, y la sugerencia de ubicación no garantiza la mejor "
        + "posición.",
      "Trabaja con coordenadas en el marco del archivo, sin datum.",
      "Las topografías futuras son supuestos de quien hace el plan, no mediciones."] },
    { title: "Procedencia", paragraphs: [
      ...provenance,
      `Umbral de minado: ${formatPlanNumber(plan.minedThresholdM)} m.`,
      `Política: nivel medio desde ${formatPlanNumber(input.policy.mediumMin)}; `
        + `nivel alto desde ${formatPlanNumber(input.policy.highMin)}.`,
      `Métrica: ${metricLabel(input.metric)}.`] },
  ];
}

export function buildPlanReportModel(input: PlanReportInput): PlanReportModel {
  const { plan, terrains, views, unions } = input;
  const blocker = planExportBlocker(plan, terrains, views, unions);
  if (blocker) throw new RangeError(blocker);
  const { periods, timeline, relocations, ganttSteps } = buildTimeline(input);
  const gantt = buildGantt(plan, ganttSteps);
  const first = periods[0]!;
  const last = periods[periods.length - 1]!;
  const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
  const nPeriods = plural(periods.length, "período", "períodos");
  const counts = `${nPeriods} · ${plural(plan.radars.length, "equipo", "equipos")}`;
  const network = `${formatPlanPct(first.union?.usefulPct)} → ${formatPlanPct(last.union?.usefulPct)}`;
  return {
    title: input.title,
    subtitle: `${counts} · ${longDate(input.now)}`,
    createdAtIso: input.now.toISOString(),
    // Portada, línea de tiempo, cifras y anexo, más una página por período y una por cada hoja de la carta Gantt.
    pageCount: periods.length + 4 + gantt.pages,
    relocations,
    cover: { figures: [
      [String(periods.length), "Períodos"], [String(plan.radars.length), "Equipos"],
      [String(relocations), "Reubicaciones planificadas"], [network, "Cobertura útil de la red"]] },
    timeline,
    gantt,
    periods,
    figures: buildFigures(plan, periods),
    annex: buildAnnex(input, terrains),
  };
}
