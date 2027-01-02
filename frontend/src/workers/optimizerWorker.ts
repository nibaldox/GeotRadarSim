/**
 * Coarse optimizer coordinator. Each worker owns one resident WASM terrain, scores whole
 * radars and returns only coverage bitsets (plus Float32 values for projection). The
 * coordinator merges by original index before greedy selection. Page-side termination
 * cancels the whole worker tree. All workers also enforce one absolute time budget.
 */
import type { LOSPerformanceMode } from "../services/losPerformance";
import { aoiMaskCellCount, aoiMaskFingerprint } from "../utils/aoi/aoiMask";
import type { CoverageScore } from "../utils/optimizer/objective";
import type { LOSRadarArgs } from "./losParallel";
import { optimizerWorkerCount, scoreParallel } from "./optimizerParallel";
import {
  createOptimizerScorer, isLosDeadlineError, optimizerNow, OptimizerTimeout,
  type OptimizerTask, type OptimizerTerrain, type OptimizerWasm,
} from "./optimizerScoring";
import { loadRadarWasm, flattenGridForWasm } from "../wasm/loader";
import { sampleTerrainAtCoordinates } from "../utils/terrainSample";
import { prepareCoarse, type CoarsePass, type CoarseOptimizationResult } from "../utils/optimizer/optimize";
import { coarseNodeCount, type CoarseGrid } from "../utils/optimizer/coarsen";
import type { CandidateSet, LosCellOutput, LosRequest, OptimizerObjective, RadarPosition } from "../utils/optimizer/types";
import type { OptimizerAoiProfile } from "../utils/optimizer/aoi";
import type { AoiPolygon } from "../utils/aoi/aoiPolygon";
import type { QualityPolicy } from "../utils/qualityMetrics";

export { isLosDeadlineError, MAX_LOS_DEADLINE_MS, type OptimizerWasm } from "./optimizerScoring";

/** The radar fields the LOS engine reads, already with the app's overrides applied. */
export interface OptimizerRadar {
  readonly min_range_m: number;
  readonly max_range_m: number;
  readonly elevation_min_deg: number;
  readonly elevation_max_deg: number;
  readonly h_beam_width_deg: number;
  readonly scan_pattern: "RAR" | "SAR360";
  readonly azimuth_range_deg: readonly [number, number] | null;
}

export interface OptimizerJobRequest {
  /** Row-major DEM (`flattenGridForWasm`), NaN = NODATA. Transferred, never shared. */
  readonly values: Float64Array;
  readonly rows: number;
  readonly cols: number;
  readonly min_x: number;
  readonly min_y: number;
  readonly resolution: number;
  /** Effective profile of the candidates (profile + overrides, as `runLOSAnalysis` builds it). */
  readonly radar: OptimizerRadar;
  /** AOI runs: `azWidthOverride ?? h_beam_width_deg`, used for the orientation of candidates. */
  readonly azimuthWidthDeg: number;
  readonly fixed: ReadonlyArray<{ readonly position: RadarPosition; readonly radar: OptimizerRadar }>;
  readonly k: number;
  readonly objective: OptimizerObjective;
  readonly policy: QualityPolicy;
  readonly candidateSet: CandidateSet;
  readonly minSeparationM: number;
  readonly heightAboveGroundM: number;
  readonly timeBudgetS: number;
  readonly performanceMode?: LOSPerformanceMode;
  readonly aoi?: { readonly polygon: AoiPolygon; readonly profile: OptimizerAoiProfile };
  /** Plan de períodos (§5.2): máscara `rows·cols` de nodos que no pueden ser candidatos; se pasa tal cual a `optimizeCoarse`. */
  readonly excludedNodes?: Uint8Array;
  /** Tests only: force the coarse factor. */
  readonly coarseFactor?: number;
  /** R8-FIX C4: echoed in every progress message so a listener can tell runs apart. */
  readonly runId?: string;
}

export interface OptimizerJobProgress {
  readonly phase: "calibration" | "coarse_los";
  readonly done: number;
  readonly total: number;
  readonly bestValue: number | null;
}

export interface OptimizerReductions {
  max_candidates?: { from: number; to: number };
  coarse_factor?: { from: number; to: number };
}

export type OptimizerJobStatus = CoarseOptimizationResult["status"] | "BUDGET_EXCEEDED";

export interface OptimizerJobResult {
  readonly status: OptimizerJobStatus;
  readonly coarse: CoarseOptimizationResult | null;
  readonly reduced: OptimizerReductions;
  readonly shortlistPerStep: number;
  /** Spanish explanation of the reductions (empty when none). */
  readonly reductionNote: string;
  readonly timing: { calibration_ms: number; estimated_s: number; elapsed_s: number; workers?: number };
}

export interface OptimizerJobDeps {
  readonly wasm: OptimizerWasm;
  /** Milliseconds; injectable for the budget tests. */
  readonly now: () => number;
  readonly onProgress?: (progress: OptimizerJobProgress) => void;
}

export const DEFAULT_SHORTLIST_PER_STEP = 3;
/** Raising f stops once the coarse grid would fall under this many nodes per axis. */
const MIN_COARSE_AXIS_NODES = 8;

/** Copy of `services/api.ts` normalizeAzimuthRange (importing api.ts would pull its Workers in). Differential test in optimizerWorker.test.ts. */
export function normalizeAzimuthRangeForWorker(center: number, width: number): [number, number] | null {
  if (!Number.isFinite(center)) throw new RangeError("El centro del azimut debe ser un número finito.");
  if (!Number.isFinite(width) || width <= 0) throw new RangeError("La apertura del azimut debe ser un número finito mayor que 0.");
  if (width >= 360) return null;
  const normalizeAngle = (angle: number): number => {
    const normalized = ((angle % 360) + 360) % 360;
    return normalized > 180 ? normalized - 360 : normalized;
  };
  const normalizedCenter = normalizeAngle(center);
  const halfWidth = width / 2;
  return [normalizeAngle(normalizedCenter - halfWidth), normalizeAngle(normalizedCenter + halfWidth)];
}

/** Candidate radar with an AOI azimuth centre, exactly as the app applies `azCenterOverride`. */
export function radarWithAzimuthCenter(radar: OptimizerRadar, center: number, width: number): OptimizerRadar {
  return { ...radar, azimuth_range_deg: normalizeAzimuthRangeForWorker(center, width), scan_pattern: "RAR" };
}

interface WasmLosOut {
  cell_states: Uint8Array;
  quality: Float32Array;
  projection: Float32Array;
}

function unflatten(values: Float64Array, rows: number, cols: number): number[][] {
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 2 || cols < 2 || values.length !== rows * cols) {
    throw new RangeError("Optimizer DEM dimensions do not match its values");
  }
  const grid: number[][] = new Array(rows);
  for (let r = 0; r < rows; r++) grid[r] = Array.from(values.subarray(r * cols, (r + 1) * cols));
  return grid;
}

/** LOS of one radar on one grid through WASM `compute_los` (the app's engine). */
export function wasmLos(
  wasm: OptimizerWasm,
  flat: Float64Array,
  grid: { rows: number; cols: number; min_x: number; min_y: number; resolution: number },
  position: RadarPosition,
  radar: OptimizerRadar,
  deadlineMs: number,
): LosCellOutput {
  const out = wasm.compute_los(
    flat, grid.rows, grid.cols, grid.min_x, grid.min_y, grid.resolution,
    ...radarArgs(position, radar), deadlineMs,
  ) as WasmLosOut;
  return { cell_states: out.cell_states, flat_quality_grid: out.quality, flat_projection_grid: out.projection };
}

function radarArgs(position: RadarPosition, radar: OptimizerRadar): LOSRadarArgs {
  const range = radar.azimuth_range_deg;
  const limited = radar.scan_pattern !== "SAR360" && !!range;
  return [
    position.x, position.y, position.z, radar.min_range_m, radar.max_range_m,
    radar.elevation_min_deg, radar.elevation_max_deg,
    limited, limited ? range[0] : Number.NaN, limited ? range[1] : Number.NaN,
  ];
}

function taskFor(request: OptimizerJobRequest, req: LosRequest, index: number): OptimizerTask {
  const radar = req.subject.kind === "fixed"
    ? request.fixed[req.subject.index]!.radar
    : req.azimuthCenterDeg === undefined ? request.radar
      : radarWithAzimuthCenter(request.radar, req.azimuthCenterDeg, request.azimuthWidthDeg);
  return { index, radar: radarArgs(req.position, radar) };
}

function terrainFor(pass: CoarsePass, request: OptimizerJobRequest, expiresAt: number): OptimizerTerrain {
  const { grid, rows, cols, bounds, resolution, factor } = pass.grid;
  let targets: Uint32Array | undefined;
  if (pass.aoi) {
    const mask = pass.aoi.mask;
    targets = new Uint32Array(aoiMaskCellCount(mask));
    for (let i = 0, next = 0; i < mask.length; i++) if (mask[i]) targets[next++] = i;
  }
  return {
    values: factor === 1 ? request.values : flattenGridForWasm(grid),
    grid: [rows, cols, bounds.min_x, bounds.min_y, resolution],
    targets, objective: request.objective, policy: request.policy, expiresAt,
  };
}

function reductionNote(reduced: OptimizerReductions): string {
  const notes: string[] = [];
  if (reduced.max_candidates) notes.push(`se redujeron los candidatos de ${reduced.max_candidates.from} a ${reduced.max_candidates.to}`);
  if (reduced.coarse_factor) notes.push(`la grilla gruesa pasó del factor ${reduced.coarse_factor.from} al ${reduced.coarse_factor.to}`);
  return notes.length > 0 ? `Para respetar el presupuesto de tiempo, ${notes.join(" y ")}.` : "";
}

/** The shortlist is informational. Only chosen positions, at most k, get verified by the viewer. */
function planBudget(
  request: OptimizerJobRequest, terrain: OptimizerTerrain, n0: number, f0: number,
  tc: number, elapsedMs: number, parallel: boolean,
) {
  const reduced: OptimizerReductions = {};
  const budget = request.timeBudgetS * 1000;
  function schedule(n: number, factor: number, actual = terrain, elapsed = elapsedMs) {
    const rows = coarseNodeCount(request.rows, factor);
    const cols = coarseNodeCount(request.cols, factor);
    const resolution = request.resolution * factor;
    // While sizing a different grid use the measured AOI fraction. After thinning, use
    // the actual target and candidate counts, which can differ from both upper bounds.
    const share = actual.targets ? actual.targets.length / actual.values.length : 1;
    const targets = actual.targets ? Math.round(rows * cols * share) : undefined;
    const jobs = request.fixed.length + n - Number(n === n0 && factor === f0);
    const workers = parallel && jobs > 1 ? optimizerWorkerCount(
      { rows, cols, resolution, targets }, jobs, request.radar.max_range_m,
      request.azimuthWidthDeg, request.performanceMode ?? "auto",
    ) : 1;
    const waves = Math.ceil(jobs / workers);
    const coarseMs = waves * tc * share * (f0 / factor) ** 3;
    const fineMs = Math.min(n, request.k) * tc * f0 ** 3;
    return { workers, estimatedMs: elapsed + coarseMs + fineMs };
  }
  let n = n0;
  let f = f0;
  // At most 160 candidates. Re-evaluate the dispatch budget for each smaller set.
  while (n > request.k && schedule(n, f).estimatedMs > budget) n--;
  if (n < n0) reduced.max_candidates = { from: n0, to: n };
  const limit = request.coarseFactor ?? Math.floor((Math.min(request.rows, request.cols) - 1) / (MIN_COARSE_AXIS_NODES - 1));
  while (f < limit && schedule(n, f).estimatedMs > budget) f++;
  if (f !== f0) reduced.coarse_factor = { from: f0, to: f };
  return { n, f, reduced, schedule };
}

class OptimizerRun {
  private readonly started: number;
  private readonly deadline: number;
  private readonly expiresAt: number;
  private engine?: ReturnType<typeof createOptimizerScorer>;
  private reduced: OptimizerReductions = {};
  private tc = 0;
  private estimatedS = 0;

  constructor(private readonly request: OptimizerJobRequest, private readonly deps: OptimizerJobDeps) {
    if (!Number.isFinite(request.timeBudgetS) || request.timeBudgetS <= 0) throw new RangeError("Time budget must be > 0");
    this.started = deps.now();
    this.deadline = this.started + request.timeBudgetS * 1000;
    this.expiresAt = optimizerNow() + request.timeBudgetS * 1000;
  }

  private checkBudget() {
    if (this.deps.now() >= this.deadline) throw new OptimizerTimeout();
  }

  private result(coarse: CoarseOptimizationResult | null, workers = 1): OptimizerJobResult {
    const elapsed = this.deps.now() - this.started;
    if (elapsed > this.request.timeBudgetS * 1000) coarse = null;
    return {
      status: coarse?.status ?? "BUDGET_EXCEEDED", coarse,
      reduced: this.reduced, shortlistPerStep: DEFAULT_SHORTLIST_PER_STEP, reductionNote: reductionNote(this.reduced),
      timing: { calibration_ms: this.tc, estimated_s: this.estimatedS, elapsed_s: elapsed / 1000, workers },
    };
  }

  fail(error: unknown): OptimizerJobResult {
    if (!(error instanceof OptimizerTimeout) && !isLosDeadlineError(error)) throw error;
    return this.result(null);
  }

  dispose() {
    this.engine?.dispose();
    this.engine = undefined;
  }

  prepare(parallel: boolean) {
    const { request, deps } = this;
    const source = {
      grid: unflatten(request.values, request.rows, request.cols),
      bounds: { min_x: request.min_x, min_y: request.min_y }, resolution: request.resolution,
    };
    const base = {
      source, k: request.k, objective: request.objective, policy: request.policy, candidateSet: request.candidateSet,
      minSeparationM: request.minSeparationM, heightAboveGroundM: request.heightAboveGroundM,
      fixed: request.fixed.map((f) => f.position), aoi: request.aoi, excludedNodes: request.excludedNodes,
      sampleCoarseSurface: (grid: CoarseGrid, x: number, y: number) =>
        sampleTerrainAtCoordinates(grid.grid, grid.bounds, grid.resolution, x, y),
    };
    let pass = prepareCoarse({ ...base, coarseFactor: request.coarseFactor });
    if (!("requests" in pass)) {
      deps.onProgress?.({ phase: "calibration", done: 0, total: 1, bestValue: null });
      return this.result(pass);
    }

    // Calibrate an actual candidate, even when fixed radars have very different profiles.
    this.checkBudget();
    let terrain = terrainFor(pass, request, this.expiresAt);
    this.engine = createOptimizerScorer(deps.wasm, terrain);
    const first = request.fixed.length;
    const sample = taskFor(request, pass.requests[first]!, first);
    const t0 = deps.now();
    const calibration = this.engine.score(sample.radar, true);
    this.tc = Math.max(0, deps.now() - t0);
    deps.onProgress?.({ phase: "calibration", done: 1, total: 1, bestValue: null });
    this.checkBudget();

    const n0 = pass.requests.length - first;
    const plan = planBudget(request, terrain, n0, pass.grid.factor, this.tc, deps.now() - this.started, parallel);
    this.reduced = plan.reduced;
    const reuse = !plan.reduced.max_candidates && !plan.reduced.coarse_factor;
    if (!reuse) {
      // Changing the thinning or the grid can move the first position, invalidate its score and alter the AOI.
      this.dispose();
      pass = prepareCoarse({ ...base, coarseFactor: plan.f, candidateParams: { maxCandidates: plan.n } });
      if (!("requests" in pass)) return this.result(pass);
      this.checkBudget();
      terrain = terrainFor(pass, request, this.expiresAt);
      this.engine = createOptimizerScorer(deps.wasm, terrain);
    }
    const current = pass;
    const engine = this.engine;
    const tasks = current.requests.map((req, index) => taskFor(request, req, index));
    const total = tasks.length;
    const scores = new Array<CoverageScore>(total);
    let done = 0;
    let bestValue: number | null = null;
    const accept = (index: number, score: CoverageScore) => {
      if (scores[index]) throw new Error("Duplicate coarse score");
      scores[index] = score;
      if (index >= first && (bestValue === null || score.value > bestValue)) bestValue = score.value;
      done++;
      deps.onProgress?.({ phase: "coarse_los", done, total, bestValue });
    };
    if (reuse) {
      accept(first, calibration);
      tasks.splice(first, 1);
    }
    const evaluate = ({ index, radar }: OptimizerTask) => {
      this.checkBudget();
      accept(index, engine.score(radar));
    };
    const finish = (used: number) => {
      if (done !== total) throw new Error("Missing coarse scores");
      return this.result(current.finish(scores, engine.aoi), used);
    };
    const aoiKey = engine.aoi ? aoiMaskFingerprint(engine.aoi.mask) : undefined;
    const { workers, estimatedMs } = plan.schedule(total - first, current.grid.factor, terrain, deps.now() - this.started);
    this.estimatedS = estimatedMs / 1000;
    const work = { terrain, tasks, workers, aoiKey, evaluate, accept };
    return { work, finish };
  }
}

/** Synchronous entry point for parity and injected-clock tests. */
export function runOptimizerJob(request: OptimizerJobRequest, deps: OptimizerJobDeps): OptimizerJobResult {
  const run = new OptimizerRun(request, deps);
  try {
    const pass = run.prepare(false);
    if (!("work" in pass)) return pass;
    pass.work.tasks.forEach(pass.work.evaluate);
    return pass.finish(1);
  } catch (error) {
    return run.fail(error);
  } finally {
    run.dispose();
  }
}

export async function runOptimizerJobParallel(request: OptimizerJobRequest, deps: OptimizerJobDeps): Promise<OptimizerJobResult> {
  const run = new OptimizerRun(request, deps);
  try {
    const pass = run.prepare(true);
    if (!("work" in pass)) return pass;
    if (pass.work.workers > 1) return pass.finish(await scoreParallel(pass.work));
    pass.work.tasks.forEach(pass.work.evaluate);
    return pass.finish(1);
  } catch (error) {
    return run.fail(error);
  } finally {
    run.dispose();
  }
}

// ---------------------------------------------------------------------------
// Worker protocol

export type OptimizerWorkerMessage =
  | { type: "progress"; runId: string | null; progress: OptimizerJobProgress }
  | { type: "result"; result: OptimizerJobResult }
  | { type: "error"; code: "NOT_AVAILABLE" | "OPTIMIZER_FAILED"; message: string };

export const WASM_NOT_AVAILABLE_MESSAGE = "El motor de cálculo WebAssembly no se pudo iniciar; el optimizador de posiciones no está disponible.";

/** Message handler (exported for tests); `post` is the Worker's `postMessage`. */
export async function handleOptimizerMessage(
  request: OptimizerJobRequest,
  post: (message: OptimizerWorkerMessage) => void,
  loadWasm: () => Promise<OptimizerWasm> = loadRadarWasm,
  now: () => number = () => performance.now(),
): Promise<void> {
  let wasm: OptimizerWasm;
  try {
    wasm = await loadWasm();
  } catch {
    post({ type: "error", code: "NOT_AVAILABLE", message: WASM_NOT_AVAILABLE_MESSAGE });
    return;
  }
  try {
    let lastPost = Number.NEGATIVE_INFINITY;
    const result = await runOptimizerJobParallel(request, {
      wasm,
      now,
      onProgress: (progress) => {
        const t = now();
        if (progress.done === progress.total || t - lastPost >= 200) {
          lastPost = t;
          post({ type: "progress", runId: request.runId ?? null, progress });
        }
      },
    });
    post({ type: "result", result });
  } catch (error) {
    post({ type: "error", code: "OPTIMIZER_FAILED", message: error instanceof RangeError ? "Los datos de entrada del optimizador no son válidos." : "El optimizador falló." });
  }
}

declare const WorkerGlobalScope: { new (): unknown } | undefined;
if (typeof WorkerGlobalScope !== "undefined" && typeof self !== "undefined" && self instanceof (WorkerGlobalScope as unknown as typeof Object)) {
  const scope = self as unknown as { onmessage: ((e: MessageEvent) => void) | null; postMessage: (m: unknown) => void };
  scope.onmessage = (event: MessageEvent) => {
    void handleOptimizerMessage(event.data as OptimizerJobRequest, (m) => scope.postMessage(m));
  };
}
