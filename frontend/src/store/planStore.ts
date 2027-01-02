import { create } from "zustand";
import type {
  Plan, PlanCoverage, PlanPeriod, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanPlacement, PlanRadar,
  PlanRadarId, PlanRadarStatus, PlanRadarView, PlacementSource, PlanTerrainRef,
} from "../types/plan";
import {
  DEFAULT_MINED_THRESHOLD_M, DEFAULT_PLAN_HEIGHT_ABOVE_GROUND_M, PLAN_MAX_PERIODS, PLAN_MAX_RADARS,
  PLAN_MAX_THRESHOLD_M, PLAN_MIN_THRESHOLD_M, PLAN_NAME_MAX,
} from "../types/plan";
import type { DTMMetadata } from "../types/api";
import { PlanDocumentError, parsePlanDocument, serializePlanDocument } from "../services/planDocument";
import {
  IMPORT_FAILED, UNSUPPORTED_FORMAT, loadPlanFileTerrain, loadPlanSampleTerrain, nextPlanInstance, terrainFileFormat,
} from "../services/planTerrains";
import { cancelPlanEvaluation, evaluatePlanPeriod, PlanEvaluationBatch, retainedPlanLos } from "../services/planEvaluation";
import { previewTerrainBounds, resolveRadar } from "../services/api";
import {
  SAMPLE_QUINQUENNIUM_ASSETS, SAMPLE_TERRAIN_BASE_RESOLUTION, sampleQuinquenniumDates, sampleTerrainResolution,
  sha256Hex,
} from "../services/sampleTerrain";
import { effectiveRadar } from "../placement/suggestPositions";
import { ANALYSIS_COLORS } from "../utils/analysisIdentity";
import { freezeRadarScan } from "../utils/scanTime";
import { validateAoiPolygon } from "../utils/aoi/aoiPolygon";
import { planAreaCache } from "../utils/planAreaCache";
import {
  planAzimuthInputs, planEvaluationKey as pureEvaluationKey, planGroundZ, planPeriodResult, planRadarStatus,
  planRadarViews,
} from "../utils/planCalc";
import {
  MAX_TERRAIN_GRID_CELLS, MAX_TERRAIN_GRID_DIMENSION, fittingTerrainResolution, formatTerrainNumber, terrainGridShape,
  validateTerrainFileSize,
} from "../utils/terrainLimits";
import type { TerrainGridShape } from "../utils/terrainLimits";
import { metricForVisualizationMode } from "../utils/qualityReport";
import type { QualityMetric, QualityPolicy } from "../utils/qualityMetrics";
import { useAnalysisStore } from "./analysisStore";
import type { TerrainKey } from "./analysisStore";
import { useAoiStore } from "./aoiStore";
import { useQualityPolicyStore } from "./qualityPolicyStore";
import { useTerrainStore } from "./terrainStore";
import { useVectorStore } from "./vectorStore";

export type PlanSampleAsset = NonNullable<PlanTerrainRef["sampleAsset"]>;
export interface PlanEvaluationState {
  status: "idle" | "running" | "error";
  runId: string | null;
  done: number;
  total: number;
  periodId: PlanPeriodId | null;
  message: string | null;
}

export interface PlanState {
  plan: Plan | null;
  /** Grillas en ejecución, fuera de localDataStore. */
  terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>;
  /** Cifras congeladas por período; solo se muestran con la clave vigente (`planEvaluationKey`). */
  results: ReadonlyMap<PlanPeriodId, PlanPeriodResult>;
  selectedPeriodId: PlanPeriodId | null;
  /**
   * Período ACTIVO en el visor; se anula al cambiar el terreno activo o al recargar el terreno del período.
   * `revision` es la del terreno del plan que se activó: los lectores usan `planViewedPeriod`, que exige que siga
   * vigente.
   */
  viewed: {
    periodId: PlanPeriodId;
    terrainKey: TerrainKey;
    revision: number;
  } | null;
  /** Una corrida: con un solo período `done/total` cuenta equipos; con varios, períodos. */
  evaluation: PlanEvaluationState;
  terrainLoading: PlanPeriodId | null;
  /** Tras abrir un JSON: períodos que esperan su archivo. */
  pendingTerrains: readonly PlanPeriodId[];
  error: string | null;
  /** Aviso no bloqueante (por ejemplo, un terreno reconstruido distinto al guardar). */
  notice: string | null;
  /** Origen del aviso: `resolution` = el de la resolución elegida para el primer terreno; otro origen = `null`. */
  noticeKind: "resolution" | null;

  newPlan: () => void;
  loadExamplePlan: () => Promise<void>;
  addPeriod: () => void;
  removePeriod: (id: PlanPeriodId) => void;
  renamePeriod: (id: PlanPeriodId, name: string) => void;
  setPeriodDate: (id: PlanPeriodId, date: string | null) => void;
  loadPeriodTerrain: (id: PlanPeriodId, file: File) => Promise<void>;
  loadPeriodSample: (id: PlanPeriodId, asset: PlanSampleAsset) => Promise<void>;
  /**
   * Salida de un período que espera su terreno guardado: olvida la huella y deja el período «Sin terreno». Si la
   * referencia era del ejemplo (SAMPLE), recarga el ejemplo de esta versión con el mismo asset.
   */
  discardPendingTerrain: (periodId: PlanPeriodId) => Promise<void>;
  /** Cierra el aviso no bloqueante; solo lo cierra el usuario o un plan nuevo, cerrado o abierto. */
  dismissNotice: () => void;
  addRadarFromCurrent: () => void;
  replaceRadarParams: (id: PlanRadarId) => void;
  removeRadar: (id: PlanRadarId) => void;
  placeRadar: (
    periodId: PlanPeriodId, radarId: PlanRadarId, target: { x: number; y: number } | "not_installed",
    source: PlacementSource,
  ) => void;
  placeRadarAtCurrentPosition: (periodId: PlanPeriodId, radarId: PlanRadarId, source?: PlacementSource) => void;
  setMinedThreshold: (meters: number) => void;
  setPeriodArea: (periodId: PlanPeriodId, area: "drawn" | null) => void;
  selectPeriod: (id: PlanPeriodId) => Promise<void>;
  viewPeriod: (id: PlanPeriodId) => Promise<void>;
  evaluatePeriod: (id: PlanPeriodId) => Promise<void>;
  evaluateAll: () => Promise<void>;
  cancelEvaluation: () => void;
  exportPlanDocument: () => { filename: string; text: string } | null;
  openPlanDocument: (text: string) => Promise<void>;
  /** §5.2: deja en el Radar los parámetros congelados del equipo; exige el período a la vista. */
  prepareSuggestionFor: (radarId: PlanRadarId) => boolean;
  clearPlan: () => void;
}

const IDLE: PlanEvaluationState = { status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null };
const empty = () => ({
  plan: null, terrains: new Map<PlanPeriodId, PlanPeriodTerrain>(), results: new Map<PlanPeriodId, PlanPeriodResult>(),
  selectedPeriodId: null, viewed: null, evaluation: IDLE, terrainLoading: null,
  pendingTerrains: [] as readonly PlanPeriodId[], error: null, notice: null,
  noticeKind: null as "resolution" | null,
});

// Contadores de módulo: invalidan en bloque las tareas asíncronas de un plan reemplazado o de una corrida vencida.
let generation = 0;
let evalToken = 0;
let planInstance = 0;
let loadSequence = 0;
let viewSeq = 0;
/**
 * Cola de la corrida viva del canal de evaluación: solo los períodos que aún no empezaron; `removePeriod` los saca de
 * aquí. `done` es la promesa de la corrida: quien se suma a ella la devuelve en vez de reiniciar el canal.
 * `several`: la corrida cuenta períodos (`total`) y no equipos.
 */
interface RunQueue {
  token: number;
  pending: PlanPeriodId[];
  several: boolean;
  batch: PlanEvaluationBatch;
  done: Promise<void>;
}
let runQueue: RunQueue | null = null;

/** `command`: orden del usuario (informa errores). `auto`: de fondo (ver o seleccionar un período; sin errores). */
type EvaluateMode = "command" | "auto";

/** Corrida viva: la dueña del canal, que ninguna otra corrida, cancelación ni plan nuevo ha vencido. */
const liveRun = (): RunQueue | null => (runQueue !== null && runQueue.token === evalToken ? runQueue : null);

/**
 * Posiciones fijas del plan de ejemplo, medidas sobre los assets reales (las fija `planStore.test.ts`).
 * R1 parte de la pared este y se reubica al oeste en Año 1; R2 permanece al oeste.
 */
export const EXAMPLE_POSITIONS = Object.freeze({
  r1Initial: [2093.3, 1732.0] as const,
  r1Relocated: [1591.3, 1200.0] as const,
  r2: [1321.3, 1250.0] as const,
});

function freezeDeep<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value as Record<string, unknown>)) freezeDeep(item);
    Object.freeze(value);
  }
  return value;
}
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const NO_OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };

function liveContext(): { policy: QualityPolicy; metric: QualityMetric } {
  return {
    policy: useQualityPolicyStore.getState().policy,
    metric: metricForVisualizationMode(useVectorStore.getState().visualizationMode),
  };
}

type Slice = Pick<PlanState, "plan" | "terrains">;
function keyFor(state: Slice, periodId: PlanPeriodId, ctx = liveContext()): string | null {
  const terrain = state.terrains.get(periodId);
  if (!state.plan || !terrain) return null;
  try {
    return pureEvaluationKey(state.plan, periodId, terrain, ctx.policy, ctx.metric);
  } catch {
    return null;
  }
}
function keysFor(state: Slice): Map<PlanPeriodId, string> {
  const keys = new Map<PlanPeriodId, string>();
  const ctx = liveContext();
  for (const period of state.plan?.periods ?? []) {
    const key = keyFor(state, period.id, ctx);
    if (key !== null) keys.set(period.id, key);
  }
  return keys;
}

/** Clave de evaluación vigente de un período con terreno; null si no hay plan o terreno. */
export function planEvaluationKey(periodId: PlanPeriodId, state: Slice = usePlanStore.getState()): string | null {
  return keyFor(state, periodId);
}

/** El período a la vista solo si su terreno del plan sigue siendo el que se activó (misma revisión); si no, null. */
export function planViewedPeriod(
  state: Pick<PlanState, "viewed" | "terrains"> = usePlanStore.getState(),
): PlanState["viewed"] {
  const { viewed } = state;
  return viewed && state.terrains.get(viewed.periodId)?.key.epoch === viewed.revision ? viewed : null;
}

/** Estados geométricos (§4.2) de los equipos en un período, en el orden de `plan.radars`. */
export function planPeriodStatuses(
  periodId: PlanPeriodId, state: Slice = usePlanStore.getState(),
): readonly PlanRadarStatus[] {
  const { plan } = state;
  const period = plan?.periods.find((p) => p.id === periodId);
  if (!plan || !period) return [];
  const terrain = state.terrains.get(periodId) ?? null;
  return period.placements.map((entry) => planRadarStatus(entry.placement, terrain, plan.minedThresholdM).status);
}

interface ViewsMemo {
  plan: Plan | null;
  terrains: unknown;
  results: unknown;
  policy: QualityPolicy;
  metric: QualityMetric;
  value: readonly PlanRadarView[];
}
const viewsMemo = new Map<PlanPeriodId, ViewsMemo>();
type ViewsSlice = Pick<PlanState, "plan" | "terrains" | "results">;

/** Vistas de los equipos en un período con las claves vigentes; misma referencia mientras nada cambie. */
export function planPeriodViews(
  periodId: PlanPeriodId, state: ViewsSlice = usePlanStore.getState(),
): readonly PlanRadarView[] {
  const { plan } = state;
  if (!plan || !plan.periods.some((p) => p.id === periodId)) return [];
  const ctx = liveContext();
  const memo = viewsMemo.get(periodId);
  if (memo && memo.plan === plan && memo.terrains === state.terrains && memo.results === state.results &&
      memo.policy.mediumMin === ctx.policy.mediumMin && memo.policy.highMin === ctx.policy.highMin &&
      memo.metric === ctx.metric) return memo.value;
  const value = Object.freeze(planRadarViews(plan, periodId, state.terrains, state.results, keysFor(state)));
  viewsMemo.set(periodId, { plan, terrains: state.terrains, results: state.results, ...ctx, value });
  return value;
}

/** Unión de los equipos operativos del período, solo con la clave vigente; si no, null. */
export function planPeriodUnion(
  periodId: PlanPeriodId, state: ViewsSlice = usePlanStore.getState(),
): PlanCoverage | null {
  const result = state.results.get(periodId);
  const key = keyFor(state, periodId);
  return result && key !== null && result.evaluationKey === key ? result.union : null;
}

/** Aviso por catálogo (§6.3.7): el perfil ya no existe o su sector efectivo cambió desde que se guardó el plan. */
export function planRadarProfileNotice(
  radarId: PlanRadarId, plan: Plan | null = usePlanStore.getState().plan,
): "profile_missing" | "profile_changed" | null {
  const radar = plan?.radars.find((r) => r.id === radarId);
  if (!radar) return null;
  const profile = resolveRadar(radar.params.modelId);
  if (!profile) return "profile_missing";
  const current = effectiveRadar(profile, radar.params.overrides);
  return JSON.stringify(current) === JSON.stringify(radar.params.effective) ? null : "profile_changed";
}

function radarParams(
  modelId: string, overrides: PlanRadar["params"]["overrides"], scanTimeOverride: number | null,
): PlanRadar["params"] | null {
  const profile = resolveRadar(modelId);
  if (!profile) return null;
  return {
    modelId: profile.model_id, modelName: profile.display_name, overrides: { ...overrides },
    scan: freezeRadarScan(profile, scanTimeOverride), effective: effectiveRadar(profile, overrides),
  };
}

function currentRadarParams(): PlanRadar["params"] | null {
  const analysis = useAnalysisStore.getState();
  if (analysis.selectedRadarId === null) return null;
  return radarParams(analysis.selectedRadarId, {
    rangeMin: analysis.rangeMinOverride, rangeMax: analysis.rangeMaxOverride, elMin: analysis.elMinOverride,
    elMax: analysis.elMaxOverride, azCenter: analysis.azCenterOverride, azWidth: analysis.azWidthOverride,
  }, analysis.scanTimeOverride);
}

const isCopyOf = (candidate: PlanPlacement, original: PlanPlacement): boolean =>
  candidate.kind === "installed" && original.kind === "installed" && candidate.source === "copied" &&
  candidate.installedInPeriodId === original.installedInPeriodId && candidate.x === original.x &&
  candidate.y === original.y;

function validDate(date: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

const sameBounds = (a: PlanTerrainRef["bounds"], b: PlanTerrainRef["bounds"]): boolean =>
  a.min_x === b.min_x && a.min_y === b.min_y && a.max_x === b.max_x && a.max_y === b.max_y &&
  a.min_z === b.min_z && a.max_z === b.max_z;

const quote = (name: string): string => `«${name}»`;
const SAME_RESOLUTION = "Todos los períodos deben tener la misma resolución.";
const MAX_CELLS_TEXT = `${formatTerrainNumber(MAX_TERRAIN_GRID_CELLS)} celdas`;
const MAX_AXIS_TEXT = `${formatTerrainNumber(MAX_TERRAIN_GRID_DIMENSION)} nodos por lado`;

/** Aviso del primer terreno: el paréntesis nombra el tope que impedía la preferida. */
const resolutionNotice = (period: string, preferred: number, chosen: number, shape: TerrainGridShape): string =>
  `El terreno de «${period}» no cabe a ${formatTerrainNumber(preferred)} m `
  + `(máximo ${shape.limit === "axis" ? MAX_AXIS_TEXT : MAX_CELLS_TEXT}): `
  + `se importó a ${formatTerrainNumber(chosen)} m. Todos los períodos del plan usan esa resolución.`;

/** Error de un período que no cabe a la resolución ya fijada por el plan. */
const fixedResolutionError = (period: string, resolution: number, shape: TerrainGridShape): string => {
  const need = shape.limit === "axis"
    ? `${formatTerrainNumber(shape.cols)} × ${formatTerrainNumber(shape.rows)} nodos `
      + `y el máximo es ${formatTerrainNumber(MAX_TERRAIN_GRID_DIMENSION)} por lado`
    : `${formatTerrainNumber(shape.cols)} × ${formatTerrainNumber(shape.rows)} = ${formatTerrainNumber(shape.cells)} `
      + `celdas y el máximo es ${formatTerrainNumber(MAX_TERRAIN_GRID_CELLS)}`;
  return `«${period}»: a la resolución del plan (${formatTerrainNumber(resolution)} m) este terreno necesita ${need}. `
    + "Todos los períodos usan la resolución del primer terreno cargado.";
};

const REBUILT = "El terreno se reconstruyó distinto que al guardar; las cifras se recalculan.";
const notTheSaved = (name: string): string => `Este archivo no es el terreno guardado para ${quote(name)}.`;
const sampleChanged = (name: string): string =>
  `El terreno de ejemplo guardado para ${quote(name)} no coincide con el de esta versión; usa «Usar otro terreno».`;
/** Un problema al abrir el plan, con el nombre del período al que pertenece. */
const openProblem = (name: string, problem: string): string =>
  problem === notTheSaved(name) ? sampleChanged(name) : `${name}: ${problem}`;

/**
 * Ver un período del plan no pide confirmación mientras el historial de análisis esté vacío: ver otro terreno borra el
 * historial (D16). Lo comparten `useViewPeriodRequest` y la carga del «Plan de ejemplo» (D23), que lo lee en el momento.
 */
export function canViewPeriodWithoutConfirm(): boolean {
  return useAnalysisStore.getState().history.length === 0;
}

/** Sin `crypto.subtle` no hay SHA-256 para verificar ni recargar terrenos; el panel muestra este mismo texto. */
export const NEEDS_SECURE_CONTEXT_TEXT =
  "El plan necesita un contexto seguro (https o localhost) para verificar los terrenos.";

export const usePlanStore = create<PlanState>((set, get) => {
  const fail = (message: string): void => {
    set({ error: message });
  };

  /** Aplica un plan nuevo y descarta las cifras que ya no corresponden a su clave. */
  const commit = (plan: Plan, extra: Partial<PlanState> = {}): void => {
    freezeDeep(plan);
    const terrains = extra.terrains ?? get().terrains;
    const keys = keysFor({ plan, terrains });
    const results = new Map<PlanPeriodId, PlanPeriodResult>();
    for (const [id, result] of extra.results ?? get().results) {
      if (keys.get(id) === result.evaluationKey) results.set(id, result);
    }
    set({ ...extra, plan, terrains, results, error: null });
  };

  const cancelRunEvaluation = (): void => {
    evalToken++;
    const previous = runQueue;
    runQueue = null;
    cancelPlanEvaluation();
    previous?.batch.dispose();
  };

  const resetRuntime = (): void => {
    generation++;
    cancelRunEvaluation();
    retainedPlanLos.clear();
    planAreaCache.clear();
    viewsMemo.clear();
  };

  const planResolution = (plan: Plan, except: PlanPeriodId | null = null): number | null =>
    plan.periods.find((p) => p.terrainRef && p.id !== except)?.terrainRef?.resolution ?? null;

  /** Publica el resultado solo si su clave sigue siendo la vigente. */
  const publish = (periodId: PlanPeriodId, result: PlanPeriodResult): boolean => {
    if (planEvaluationKey(periodId) !== result.evaluationKey) return false;
    set({ results: new Map(get().results).set(periodId, result) });
    return true;
  };

  /** Períodos de `ids` sin cifra vigente; solo en modo `command` se informa de los que no se pueden calcular. */
  const withoutFigure = (ids: readonly PlanPeriodId[], mode: EvaluateMode): PlanPeriodId[] => {
    const todo: PlanPeriodId[] = [];
    for (const id of ids) {
      const state = get();
      const period = state.plan?.periods.find((p) => p.id === id);
      if (!state.plan || !period) {
        if (mode === "command") fail("Período inexistente.");
      } else if (!state.terrains.has(id)) {
        if (mode === "command") fail(`Carga el terreno de ${quote(period.name)} para calcularlo.`);
      } else {
        const key = planEvaluationKey(id);
        if (key === null || state.results.get(id)?.evaluationKey !== key) todo.push(id);
      }
    }
    return todo;
  };

  /**
   * Suma `todo` a la corrida viva y devuelve su promesa; null si no hay corrida viva o, en modo `command`, si traería
   * períodos que la corrida no cubre (entonces el comando la reemplaza, como siempre).
   */
  const joinLiveRun = (todo: readonly PlanPeriodId[], mode: EvaluateMode): Promise<void> | null => {
    const live = liveRun();
    if (!live) return null;
    const current = get().evaluation.periodId;
    const added: PlanPeriodId[] = [];
    for (const id of todo) {
      if (id !== current && !live.pending.includes(id) && !added.includes(id)) added.push(id);
    }
    if (mode === "command" && added.length > 0) return null;
    live.pending.push(...added);
    const { evaluation } = get();
    if (added.length > 0 && live.several && evaluation.total > 0) {
      set({ evaluation: { ...evaluation, total: evaluation.total + added.length } });
    }
    return live.done;
  };

  /** Recorre la cola de la corrida `queue` empezando por `first`; deja siempre un estado terminal. */
  const runEvaluation = async (queue: RunQueue, first: PlanPeriodId, gen: number): Promise<void> => {
    const { token, several } = queue;
    const stale = (): boolean => token !== evalToken || gen !== generation;
    const runId = `plan-eval-${token}`;
    let completed = 0;
    try {
      for (let id: PlanPeriodId | undefined = first; id !== undefined; id = queue.pending.shift()) {
        const { plan, terrains } = get();
        const terrain = terrains.get(id);
        const period = plan?.periods.find((p) => p.id === id);
        if (stale()) return;
        // Un período que desapareció o perdió su terreno con la corrida en vuelo no se calcula; la corrida sigue.
        if (!plan || !terrain || !period) {
          completed++;
          continue;
        }
        const { policy, metric } = liveContext();
        const operational = period.placements.some(({ placement }) => placement.kind === "installed" &&
          planRadarStatus(placement, terrain, plan.minedThresholdM).status === "OPERATIONAL");
        set({ evaluation: { ...get().evaluation, periodId: id, done: several ? completed : 0 } });
        if (stale()) return;
        let result: PlanPeriodResult | null;
        if (!operational) {
          result = planPeriodResult(plan, id, new Map([[id, terrain]]), new Map(), new Map(), policy, metric);
        } else {
          const output = await evaluatePlanPeriod({
            plan, periodId: id, terrain, policy, metric, batch: queue.batch, pending: queue.pending,
            currentKey: () => (stale() ? null : planEvaluationKey(id)),
            onProgress: several ? undefined : (done, total) => {
              if (!stale()) set({ evaluation: { ...get().evaluation, done, total } });
            },
          });
          result = output ? output.result : null;
        }
        if (stale()) return;
        if (!result || !publish(id, result)) return;
        completed++;
      }
    } catch (error) {
      if (stale()) return;
      const message = error instanceof Error ? error.message : "No se pudo calcular el plan.";
      set({ evaluation: { ...IDLE, status: "error", runId, message }, error: message });
    } finally {
      queue.batch.dispose();
      if (runQueue === queue) runQueue = null;
      // Toda salida de la corrida dueña deja un estado terminal: nunca `running` tras resolverse la promesa.
      if (!stale() && get().evaluation.status === "running") set({ evaluation: IDLE });
    }
  };

  /**
   * Evalúa los períodos dados, en orden y de a uno (una sola corrida activa en el canal). Con una corrida viva,
   * `auto` se suma a ella; `command` también si no trae nada que la corrida no cubra. Si no, empieza una nueva.
   */
  const evaluate = (ids: readonly PlanPeriodId[], mode: EvaluateMode): Promise<void> => {
    const todo = withoutFigure(ids, mode);
    if (todo.length === 0) return Promise.resolve();
    const joined = joinLiveRun(todo, mode);
    if (joined) return joined;
    const gen = generation;
    cancelRunEvaluation();
    const token = evalToken;
    const several = todo.length > 1;
    const queue: RunQueue = { token, pending: todo.slice(1), several, done: Promise.resolve(),
      batch: new PlanEvaluationBatch() };
    runQueue = queue;
    set({ evaluation: { status: "running", runId: `plan-eval-${token}`, done: 0, total: several ? todo.length : 0,
      periodId: todo[0]!, message: null }, error: null });
    queue.done = runEvaluation(queue, todo[0]!, gen);
    return queue.done;
  };

  /** §6.4: acepta o rechaza el terreno que entrega el usuario (o un SAMPLE) frente a lo archivado. */
  const adopt = (periodId: PlanPeriodId, terrain: PlanPeriodTerrain): string | null => {
    const state = get();
    const plan = state.plan!;
    const period = plan.periods.find((p) => p.id === periodId)!;
    const archived = state.pendingTerrains.includes(periodId) ? period.terrainRef : null;
    let notice = state.notice;
    if (archived) {
      if (archived.fileSha256 !== terrain.ref.fileSha256) return notTheSaved(period.name);
      if (archived.rows !== terrain.ref.rows || archived.cols !== terrain.ref.cols ||
          archived.resolution !== terrain.ref.resolution || !sameBounds(archived.bounds, terrain.ref.bounds)) {
        return `El terreno no tiene las dimensiones guardadas para ${quote(period.name)}.`;
      }
      if (archived.gridSha256 !== terrain.ref.gridSha256) notice = REBUILT;
    }
    const resolution = planResolution(plan, periodId);
    if (resolution !== null && resolution !== terrain.ref.resolution) return SAME_RESOLUTION;
    const terrains = new Map(state.terrains).set(periodId, terrain);
    const periods = plan.periods.map((p) => (p.id === periodId ? { ...p, terrainRef: terrain.ref } : p));
    // Un terreno nuevo del período visto vence la vista en el mismo set: el visor sigue mostrando la grilla anterior.
    commit({ ...plan, periods }, { terrains, notice, terrainLoading: null,
      ...(notice !== state.notice ? { noticeKind: null } : {}),
      pendingTerrains: state.pendingTerrains.filter((id) => id !== periodId),
      ...(state.viewed?.periodId === periodId ? { viewed: null } : {}) });
    return null;
  };

  /** Contexto de una carga: lo que la función `load` necesita saber y el aviso que deja si todo sale bien. */
  interface TerrainLoadContext {
    periodName: string;
    /** El período espera su terreno guardado (plan reabierto): misma malla, no se previsualiza. */
    archived: boolean;
    /** Resolución libre: aún ningún otro período del plan tiene terreno, así que este fija la resolución. */
    free: boolean;
    /** Aviso de resolución para publicar solo si el terreno se acepta. */
    notice: string | null;
    /** Terreno de archivo en modo libre: al aceptarse, reemplaza o cierra el aviso de resolución anterior. */
    replacesResolutionNotice: boolean;
  }

  const loadTerrain = async (
    periodId: PlanPeriodId,
    load: (resolution: number, instance: number, context: TerrainLoadContext) => Promise<PlanPeriodTerrain>,
    firstResolution: number,
  ): Promise<void> => {
    const plan = get().plan;
    if (!plan) return fail("Primero crea un plan.");
    const period = plan.periods.find((p) => p.id === periodId);
    if (!period) return fail("Período inexistente.");
    if (get().terrainLoading !== null) return fail("Espera a que termine la carga del terreno.");
    const gen = generation;
    const sequence = ++loadSequence;
    const archived = get().pendingTerrains.includes(periodId) ? period.terrainRef : null;
    const fixed = planResolution(plan, periodId);
    const resolution = archived?.resolution ?? fixed ?? firstResolution;
    const context: TerrainLoadContext = {
      periodName: period.name, archived: archived !== null, free: archived === null && fixed === null,
      notice: null, replacesResolutionNotice: false,
    };
    set({ terrainLoading: periodId, error: null });
    try {
      const terrain = await load(resolution, planInstance, context);
      if (gen !== generation || sequence !== loadSequence) return;
      // Quitaron el período mientras cargaba: se descarta el resultado, sin error ni aviso.
      if (!get().plan?.periods.some((p) => p.id === periodId)) {
        set({ terrainLoading: null });
        return;
      }
      const problem = adopt(periodId, terrain);
      set({ terrainLoading: null });
      if (problem) {
        fail(problem);
      } else if (context.notice) {
        set({ notice: context.notice, noticeKind: "resolution" });
      } else if (context.replacesResolutionNotice && get().noticeKind === "resolution") {
        set({ notice: null, noticeKind: null });
      }
    } catch (error) {
      if (gen !== generation || sequence !== loadSequence) return;
      set({ terrainLoading: null, error: error instanceof Error ? error.message : "No se pudo cargar el terreno." });
    }
  };

  const hasRoomForRadar = (plan: Plan): boolean => {
    if (plan.radars.length < PLAN_MAX_RADARS && plan.nextRadarNumber <= PLAN_MAX_RADARS) return true;
    fail("Un plan admite hasta 8 equipos; los números no se reutilizan.");
    return false;
  };

  return {
    ...empty(),

    newPlan: () => {
      resetRuntime();
      planInstance = nextPlanInstance();
      set({
        ...empty(), selectedPeriodId: "P1",
        plan: freezeDeep({
          name: "Plan de monitoreo", minedThresholdM: DEFAULT_MINED_THRESHOLD_M, radars: [], nextRadarNumber: 1,
          nextPeriodNumber: 2,
          periods: [{ id: "P1", name: "Actual", date: null, terrainRef: null, areas: [], placements: [] }],
        }),
      });
    },

    loadExamplePlan: async () => {
      const profile = resolveRadar("groundprobe-ssr-fx");
      if (!profile) return fail("No se encontró el perfil del equipo de ejemplo.");
      resetRuntime();
      const gen = generation;
      planInstance = nextPlanInstance();
      const instance = planInstance;
      set({ ...empty(), terrainLoading: "P1" });
      const assets = ["base" as const, ...SAMPLE_QUINQUENNIUM_ASSETS.map((a) => a.key)];
      const names = ["Actual", ...SAMPLE_QUINQUENNIUM_ASSETS.map((a) => a.label)];
      const terrains = new Map<PlanPeriodId, PlanPeriodTerrain>();
      try {
        for (const [i, asset] of assets.entries()) {
          const id: PlanPeriodId = `P${i + 1}`;
          set({ terrainLoading: id });
          const terrain = await loadPlanSampleTerrain(asset, SAMPLE_TERRAIN_BASE_RESOLUTION, instance, id);
          if (gen !== generation) return;
          terrains.set(id, terrain);
        }
      } catch (error) {
        if (gen !== generation) return;
        set({ terrainLoading: null, error: error instanceof Error ? error.message : "No se pudo cargar el ejemplo." });
        return;
      }
      const dates = sampleQuinquenniumDates(new Date());
      const params = radarParams(profile.model_id, NO_OVERRIDES, null)!;
      const radars: PlanRadar[] = [1, 2].map((number) => ({
        id: `R${number}` as PlanRadarId, number, color: ANALYSIS_COLORS[number - 1]!, params,
      }));
      const install = (id: PlanPeriodId, x: number, y: number, source: PlacementSource): PlanPlacement => {
        const ground = planGroundZ(terrains.get(id)!, x, y);
        if (ground.kind !== "ok") throw new RangeError("La posición del ejemplo no tiene datos.");
        return { kind: "installed", x, y, heightAboveGroundM: DEFAULT_PLAN_HEIGHT_ABOVE_GROUND_M,
          installGroundZ: ground.z, installedInPeriodId: id, azCenterDeg: null, source };
      };
      const copy = (placement: PlanPlacement): PlanPlacement =>
        placement.kind === "installed" ? { ...placement, source: "copied" } : placement;
      const r1First = install("P1", ...EXAMPLE_POSITIONS.r1Initial, "suggested");
      const r1Moved = install("P5", ...EXAMPLE_POSITIONS.r1Relocated, "manual");
      const r2First = install("P1", ...EXAMPLE_POSITIONS.r2, "manual");
      const r1ByPeriod = [r1First, copy(r1First), copy(r1First), copy(r1First), r1Moved, copy(r1Moved), copy(r1Moved), copy(r1Moved), copy(r1Moved)];
      const r2ByPeriod = names.map((_, i) => i === 0 ? r2First : copy(r2First));
      const periods: PlanPeriod[] = names.map((name, i) => {
        const id: PlanPeriodId = `P${i + 1}`;
        return { id, name, date: dates[i]!, terrainRef: terrains.get(id)!.ref, areas: [], placements: [
          { radarId: "R1", placement: r1ByPeriod[i]! },
          { radarId: "R2", placement: r2ByPeriod[i]! },
        ] };
      });
      commit(
        { name: "Plan de ejemplo", minedThresholdM: DEFAULT_MINED_THRESHOLD_M, radars, periods,
          nextPeriodNumber: 10, nextRadarNumber: 3 },
        { terrains, results: new Map(), selectedPeriodId: "P1", viewed: null, evaluation: IDLE, pendingTerrains: [],
          notice: null, noticeKind: null, terrainLoading: null },
      );
      // D23: con el historial vacío en este momento (no al empezar la carga), el visor muestra «Actual». Un plan
      // reemplazado durante la carga o durante la vista no muestra, no evalúa ni recibe error de este flujo.
      const current = (): boolean => gen === generation && planInstance === instance;
      let viewError: string | null = null;
      if (current() && canViewPeriodWithoutConfirm()) {
        await get().viewPeriod("P1");
        if (!current()) return;
        if (get().viewed === null) viewError = get().error;
      }
      await evaluate(["P1"], "command");
      // `evaluate` limpia el error al empezar: si falló la vista y la evaluación no trajo uno propio, el de la vista queda.
      if (viewError !== null && current() && get().error === null) set({ error: viewError });
    },

    addPeriod: () => {
      const plan = get().plan;
      if (!plan) return fail("Primero crea un plan.");
      if (plan.periods.length >= PLAN_MAX_PERIODS || plan.nextPeriodNumber > 99) {
        return fail(`Un plan admite hasta ${PLAN_MAX_PERIODS} períodos.`);
      }
      const last = plan.periods[plan.periods.length - 1]!;
      const id: PlanPeriodId = `P${plan.nextPeriodNumber}`;
      const period: PlanPeriod = {
        id, name: `Período ${plan.nextPeriodNumber}`, date: null, terrainRef: null,
        areas: last.areas.map((area) => ({ ...area, vertices: area.vertices.map((v) => ({ ...v })) })),
        placements: last.placements.map(({ radarId, placement }) => ({
          radarId, placement: placement.kind === "installed" ? { ...placement, source: "copied" as const } : placement,
        })),
      };
      commit({ ...plan, nextPeriodNumber: plan.nextPeriodNumber + 1, periods: [...plan.periods, period] });
    },

    removePeriod: (id) => {
      const state = get();
      const plan = state.plan;
      if (!plan) return fail("Primero crea un plan.");
      const index = plan.periods.findIndex((p) => p.id === id);
      if (index < 0) return fail("Período inexistente.");
      if (plan.periods.length <= 1) return fail("Un plan necesita al menos un período.");
      const next = plan.periods[index + 1];
      const nextTerrain = next ? state.terrains.get(next.id) : undefined;
      // Una instalación hecha en el período quitado pasa al siguiente, con la cota de su terreno.
      const reinstall = (placement: PlanPlacement): PlanPlacement => {
        if (placement.kind !== "installed" || placement.installedInPeriodId !== id) return placement;
        const ground = nextTerrain ? planGroundZ(nextTerrain, placement.x, placement.y) : null;
        if (!next || !ground || ground.kind !== "ok") return { kind: "not_installed" };
        return { ...placement, installedInPeriodId: next.id, installGroundZ: ground.z };
      };
      const periods = plan.periods.filter((p) => p.id !== id).map((p) => ({
        ...p, placements: p.placements.map((e) => ({ radarId: e.radarId, placement: reinstall(e.placement) })),
      }));
      const terrains = new Map(state.terrains);
      terrains.delete(id);
      const running = state.evaluation.periodId === id;
      let evaluation = running ? IDLE : state.evaluation;
      if (running) {
        cancelRunEvaluation();
      } else if (runQueue?.token === evalToken) {
        // Un período pendiente de la corrida sale de la cola; la corrida sigue con los restantes.
        const at = runQueue.pending.indexOf(id);
        if (at >= 0) {
          runQueue.pending.splice(at, 1);
          // Solo una corrida de varios períodos cuenta períodos en `total`; con un período cuenta equipos.
          if (runQueue.several && evaluation.total > 0) evaluation = { ...evaluation, total: evaluation.total - 1 };
        }
      }
      retainedPlanLos.delete(id);
      commit({ ...plan, periods }, {
        terrains, pendingTerrains: state.pendingTerrains.filter((p) => p !== id),
        selectedPeriodId: state.selectedPeriodId === id
          ? (next ?? plan.periods[index - 1]!).id : state.selectedPeriodId,
        viewed: state.viewed?.periodId === id ? null : state.viewed,
        evaluation,
      });
    },

    renamePeriod: (id, name) => {
      const plan = get().plan;
      const clean = typeof name === "string" ? name.trim() : "";
      if (!plan || !plan.periods.some((p) => p.id === id)) return fail("Período inexistente.");
      if (clean.length < 1 || clean.length > PLAN_NAME_MAX || CONTROL.test(clean)) {
        return fail("El nombre debe tener entre 1 y 60 caracteres.");
      }
      commit({ ...plan, periods: plan.periods.map((p) => (p.id === id ? { ...p, name: clean } : p)) });
    },

    setPeriodDate: (id, date) => {
      const plan = get().plan;
      if (!plan || !plan.periods.some((p) => p.id === id)) return fail("Período inexistente.");
      if (date !== null && (typeof date !== "string" || !validDate(date))) {
        return fail("La fecha debe tener el formato AAAA-MM-DD.");
      }
      commit({ ...plan, periods: plan.periods.map((p) => (p.id === id ? { ...p, date } : p)) });
    },

    loadPeriodTerrain: (id, file) => loadTerrain(id, async (preferred, instance, context) => {
      // El tamaño se valida antes de la primera lectura.
      validateTerrainFileSize(file.size);
      let resolution = preferred;
      // Con terreno guardado no se previsualiza (mismo SHA-256 ⇒ misma malla). Si no, la extensión decide la
      // resolución ANTES de leer `bytes`, para no sumar picos de memoria.
      if (!context.archived) {
        if (!terrainFileFormat(file)) throw new Error(UNSUPPORTED_FORMAT);
        let span: { x: number; y: number };
        try {
          span = (await previewTerrainBounds(file)).span;
        } catch (error) {
          console.warn(IMPORT_FAILED, error);
          throw new Error(IMPORT_FAILED);
        }
        const shape = terrainGridShape(span.x, span.y, preferred);
        if (context.free) {
          context.replacesResolutionNotice = true;
          let chosen: number;
          try {
            chosen = fittingTerrainResolution(span.x, span.y, preferred);
          } catch (error) {
            throw new Error(`«${context.periodName}»: ${error instanceof RangeError ? error.message : String(error)}`);
          }
          // Sin malla a la preferida (`shape === null`) `chosen === preferred`: decide el importador.
          if (shape && chosen > preferred) {
            context.notice = resolutionNotice(context.periodName, preferred, chosen, shape);
          }
          resolution = chosen;
        } else if (shape && !shape.fits) {
          throw new Error(fixedResolutionError(context.periodName, preferred, shape));
        }
      }
      // Pasos de lectura: la vista previa lee el archivo; aquí se leen `bytes` para el SHA y para pasárselos a
      // `loadPlanFileTerrain`, pero la importación (`uploadSTL`/`uploadDXF`) vuelve a leer el archivo. La lectura
      // única queda para un cambio posterior.
      const bytes = await file.arrayBuffer();
      const state = get();
      const archived = state.pendingTerrains.includes(id) ? state.plan?.periods.find((p) => p.id === id) : undefined;
      // Rechazo barato antes de importar: el SHA debe ser el guardado (§6.4).
      if (archived?.terrainRef && (await sha256Hex(bytes)) !== archived.terrainRef.fileSha256) {
        throw new Error(notTheSaved(archived.name));
      }
      return loadPlanFileTerrain(file, resolution, instance, id, bytes);
    }, useTerrainStore.getState().preferredResolution),

    loadPeriodSample: (id, asset) => loadTerrain(
      id, (resolution, instance) => loadPlanSampleTerrain(asset, resolution, instance, id),
      sampleTerrainResolution(useTerrainStore.getState().preferredResolution),
    ),

    discardPendingTerrain: async (periodId) => {
      const state = get();
      const plan = state.plan;
      if (!plan) return fail("Primero crea un plan.");
      if (!state.pendingTerrains.includes(periodId)) return fail("Este período no espera un terreno guardado.");
      if (state.terrainLoading !== null) return fail("Espera a que termine la carga del terreno.");
      // El asset se lee antes de anular `terrainRef`.
      const saved = plan.periods.find((p) => p.id === periodId)?.terrainRef;
      const asset = saved?.format === "SAMPLE" ? saved.sampleAsset : null;
      // Recargar la muestra exige el SHA-256: sin `crypto.subtle` se falla antes de tocar el plan, para no perder la huella.
      if (asset && (typeof crypto === "undefined" || !crypto.subtle)) return fail(NEEDS_SECURE_CONTEXT_TEXT);
      const periods = plan.periods.map((p) => (p.id === periodId ? { ...p, terrainRef: null } : p));
      commit({ ...plan, periods }, { pendingTerrains: state.pendingTerrains.filter((id) => id !== periodId) });
      if (asset) await get().loadPeriodSample(periodId, asset);
    },

    dismissNotice: () => {
      set({ notice: null, noticeKind: null });
    },

    addRadarFromCurrent: () => {
      const plan = get().plan;
      if (!plan) return fail("Primero crea un plan.");
      if (!hasRoomForRadar(plan)) return;
      const params = currentRadarParams();
      if (!params) return fail("Elige un radar antes de agregarlo al plan.");
      const number = plan.nextRadarNumber;
      const radar: PlanRadar = { id: `R${number}` as PlanRadarId, number, color: ANALYSIS_COLORS[number - 1]!, params };
      commit({
        ...plan, radars: [...plan.radars, radar], nextRadarNumber: number + 1,
        periods: plan.periods.map((p) => ({
          ...p, placements: [...p.placements, { radarId: radar.id, placement: { kind: "not_installed" as const } }],
        })),
      });
    },

    replaceRadarParams: (id) => {
      const plan = get().plan;
      if (!plan || !plan.radars.some((r) => r.id === id)) return fail("Equipo inexistente.");
      const params = currentRadarParams();
      if (!params) return fail("Elige un radar antes de reemplazar los parámetros.");
      commit({ ...plan, radars: plan.radars.map((r) => (r.id === id ? { ...r, params } : r)) });
    },

    removeRadar: (id) => {
      const plan = get().plan;
      if (!plan || !plan.radars.some((r) => r.id === id)) return fail("Equipo inexistente.");
      commit({
        ...plan, radars: plan.radars.filter((r) => r.id !== id),
        periods: plan.periods.map((p) => ({ ...p, placements: p.placements.filter((e) => e.radarId !== id) })),
      });
    },

    placeRadar: (periodId, radarId, target, source) => {
      const state = get();
      const plan = state.plan;
      if (!plan) return fail("Primero crea un plan.");
      const pIndex = plan.periods.findIndex((p) => p.id === periodId);
      const rIndex = plan.radars.findIndex((r) => r.id === radarId);
      if (pIndex < 0 || rIndex < 0) return fail("Período o equipo inexistente.");
      const old = plan.periods[pIndex]!.placements[rIndex]!.placement;
      let next: PlanPlacement;
      if (target === "not_installed") {
        next = { kind: "not_installed" };
      } else {
        const terrain = state.terrains.get(periodId);
        if (!terrain) return fail("Carga el terreno de este período antes de colocar un equipo.");
        const { x, y } = target;
        if (![x, y].every((v) => Number.isFinite(v) && Math.abs(v) <= 1e8)) return fail("La posición no es válida.");
        const ground = planGroundZ(terrain, x, y);
        if (ground.kind !== "ok") return fail("La posición está fuera del terreno o sin datos.");
        next = {
          kind: "installed", x, y, installGroundZ: ground.z, installedInPeriodId: periodId, source, azCenterDeg: null,
          heightAboveGroundM: old.kind === "installed" ? old.heightAboveGroundM : DEFAULT_PLAN_HEIGHT_ABOVE_GROUND_M,
        };
      }
      // Las copias consecutivas de la posición anterior siguen a la nueva; una colocación propia corta la cadena.
      let following = true;
      const periods = plan.periods.map((period, j) => {
        let placement: PlanPlacement | null = null;
        if (j === pIndex) {
          placement = next;
        } else if (j > pIndex && following) {
          if (isCopyOf(period.placements[rIndex]!.placement, old)) {
            placement = next.kind === "installed" ? { ...next, source: "copied" } : next;
          } else {
            following = false;
          }
        }
        if (!placement) return period;
        const chosen = placement;
        const placements = period.placements.map((entry, k) => (
          k === rIndex ? { radarId: entry.radarId, placement: chosen } : entry
        ));
        return { ...period, placements };
      });
      commit({ ...plan, periods });
    },

    placeRadarAtCurrentPosition: (periodId, radarId, source = "manual") => {
      const position = useAnalysisStore.getState().radarPosition;
      if (!position) return fail("Elige primero una posición en el visor.");
      get().placeRadar(periodId, radarId, { x: position.x, y: position.y }, source);
    },

    setMinedThreshold: (meters) => {
      const plan = get().plan;
      if (!plan) return fail("Primero crea un plan.");
      if (typeof meters !== "number" || !Number.isFinite(meters) || meters < PLAN_MIN_THRESHOLD_M ||
          meters > PLAN_MAX_THRESHOLD_M) return fail("El umbral debe estar entre 0,1 y 50 m.");
      commit({ ...plan, minedThresholdM: meters });
    },

    setPeriodArea: (periodId, area) => {
      const state = get();
      const plan = state.plan;
      if (!plan || !plan.periods.some((p) => p.id === periodId)) return fail("Período inexistente.");
      let areas: PlanPeriod["areas"] = [];
      if (area === "drawn") {
        const aoi = useAoiStore.getState();
        const viewed = planViewedPeriod(state);
        if (!viewed || viewed.periodId !== periodId || !aoi.polygon || !aoi.terrainKey ||
            aoi.terrainKey.terrain_id !== viewed.terrainKey.terrain_id ||
            aoi.terrainKey.epoch !== viewed.terrainKey.epoch) {
          return fail("Dibuja el área con este período a la vista.");
        }
        try {
          const vertices = validateAoiPolygon(aoi.polygon).vertices.map((v) => ({ x: v.x, y: v.y }));
          areas = [{ name: "Área a monitorear", vertices }];
        } catch {
          return fail("El área no es válida.");
        }
      }
      commit({ ...plan, periods: plan.periods.map((p) => (p.id === periodId ? { ...p, areas } : p)) });
    },

    selectPeriod: (id) => {
      const plan = get().plan;
      if (!plan || !plan.periods.some((p) => p.id === id)) {
        fail("Período inexistente.");
        return Promise.resolve();
      }
      set({ selectedPeriodId: id, error: null });
      return evaluate([id], "auto");
    },

    viewPeriod: async (id) => {
      const state = get();
      const terrain = state.terrains.get(id);
      if (!state.plan || !terrain) return fail("Carga el terreno de este período para verlo.");
      const gen = generation;
      const seq = ++viewSeq;
      const { ref } = terrain;
      const metadata: Omit<DTMMetadata, "terrain_id"> = {
        bounds: { ...ref.bounds }, resolution: ref.resolution, grid_rows: ref.rows, grid_cols: ref.cols,
      };
      const outcome = await useTerrainStore.getState().activatePlanPeriodTerrain({
        grid: terrain.grid as number[][], metadata,
      });
      // Una finalización vieja (otra vista empezó después) sale sin escribir viewed, error ni aviso.
      if (gen !== generation || seq !== viewSeq) return;
      const active = useTerrainStore.getState().terrainKey;
      if (outcome.outcome === "activated" && outcome.terrainKey && active &&
          active.terrain_id === outcome.terrainKey.terrain_id && active.epoch === outcome.terrainKey.epoch &&
          get().terrains.get(id) === terrain) {
        const shown = {
          periodId: id, terrainKey: { ...outcome.terrainKey }, revision: terrain.key.epoch,
        };
        set({ viewed: shown, error: null });
        // La cifra del período se calcula con la misma evaluación que «Calcular»; la cobertura del visor no la espera.
        void evaluate([id], "auto");
      } else {
        set({
          viewed: null,
          error: outcome.outcome === "superseded"
            ? "Otra carga de terreno reemplazó a la del período." : "No se pudo mostrar el período.",
        });
      }
    },

    evaluatePeriod: (id) => evaluate([id], "command"),
    evaluateAll: () => evaluate(get().plan?.periods.map((p) => p.id) ?? [], "command"),
    cancelEvaluation: () => {
      cancelRunEvaluation();
      set({ evaluation: IDLE });
    },

    exportPlanDocument: () => {
      const plan = get().plan;
      if (!plan) {
        fail("Primero crea un plan.");
        return null;
      }
      if (typeof crypto === "undefined" || !crypto.subtle) {
        fail("Guardar el plan necesita un contexto seguro (https o localhost).");
        return null;
      }
      const now = new Date();
      const two = (n: number): string => String(n).padStart(2, "0");
      const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
      try {
        const clock = `${two(now.getHours())}${two(now.getMinutes())}`;
        const savedAt = `${day}T${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}`;
        const text = serializePlanDocument(plan, savedAt);
        set({ error: null });
        return { filename: `plan-monitoreo-${day}-${clock}.json`, text };
      } catch (error) {
        fail(error instanceof PlanDocumentError ? error.message : "No se pudo guardar el plan.");
        return null;
      }
    },

    openPlanDocument: async (text) => {
      let plan: Plan;
      try {
        plan = parsePlanDocument(text);
      } catch (error) {
        return fail(
          error instanceof PlanDocumentError ? error.message : "El archivo no es un plan válido de GeotRadarSim.",
        );
      }
      resetRuntime();
      const gen = generation;
      planInstance = nextPlanInstance();
      const instance = planInstance;
      const pending = plan.periods.filter((p) => p.terrainRef).map((p) => p.id);
      set({ ...empty(), plan: freezeDeep(plan), selectedPeriodId: plan.periods[0]!.id, pendingTerrains: pending });
      // Los problemas se juntan y se publican al final: el `commit` de un período posterior no puede borrarlos.
      const problems: string[] = [];
      for (const period of plan.periods) {
        const ref = period.terrainRef;
        if (!ref || ref.format !== "SAMPLE" || !ref.sampleAsset) continue;
        set({ terrainLoading: period.id });
        try {
          const terrain = await loadPlanSampleTerrain(ref.sampleAsset, ref.resolution, instance, period.id);
          if (gen !== generation) return;
          const problem = adopt(period.id, terrain);
          set({ terrainLoading: null });
          if (problem) problems.push(openProblem(period.name, problem));
        } catch (error) {
          if (gen !== generation) return;
          set({ terrainLoading: null });
          const message = error instanceof Error ? error.message : "No se pudo cargar el terreno.";
          problems.push(openProblem(period.name, message));
        }
      }
      if (problems.length > 0) fail(problems.join(" "));
    },

    prepareSuggestionFor: (radarId) => {
      const state = get();
      const radar = state.plan?.radars.find((r) => r.id === radarId);
      const terrain = useTerrainStore.getState().terrainKey;
      const viewed = planViewedPeriod(state);
      if (!radar) {
        fail("Equipo inexistente.");
        return false;
      }
      if (!viewed || !terrain || terrain.terrain_id !== viewed.terrainKey.terrain_id ||
          terrain.epoch !== viewed.terrainKey.epoch) {
        fail("Pon un período a la vista antes de sugerir una ubicación.");
        return false;
      }
      if (!resolveRadar(radar.params.modelId)) {
        fail("Perfil no instalado en este equipo.");
        return false;
      }
      // Mismo sector que usan el canal del plan y «Analizar en el visor»: el azimut de la colocación manda.
      const placement = state.plan?.periods.find((p) => p.id === viewed.periodId)
        ?.placements.find((entry) => entry.radarId === radar.id)?.placement;
      const azimuth = placement ? planAzimuthInputs(radar, placement) : null;
      const overrides = azimuth === null ? radar.params.overrides
        : { ...radar.params.overrides, azCenter: azimuth.centerDeg, azWidth: azimuth.widthDeg };
      const analysis = useAnalysisStore.getState();
      analysis.selectRadar(radar.params.modelId);
      analysis.setOverrides(overrides);
      analysis.setScanTimeOverride(radar.params.scan?.overridden ? radar.params.scan.timeMin : null);
      set({ error: null });
      return true;
    },

    clearPlan: () => {
      resetRuntime();
      set(empty());
    },
  };
});

useTerrainStore.subscribe((state) => {
  const viewed = usePlanStore.getState().viewed;
  if (viewed && (state.loading || !state.terrainKey || state.terrainKey.terrain_id !== viewed.terrainKey.terrain_id ||
      state.terrainKey.epoch !== viewed.terrainKey.epoch)) usePlanStore.setState({ viewed: null });
});
