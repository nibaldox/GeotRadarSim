import { retainedPlanLos } from "../src/services/planEvaluation";
import { getLOSPerformanceMode } from "../src/services/losPerformance";
import { planEvaluationKey, usePlanStore } from "../src/store/planStore";
import { useQualityPolicyStore } from "../src/store/qualityPolicyStore";
import { useVectorStore } from "../src/store/vectorStore";
import type { LOSResponse } from "../src/types/api";
import type { PlanPeriodId, PlanRadarId } from "../src/types/plan";
import type { PlanWorkerMessage, PlanWorkerRequest } from "../src/workers/planWorker";

type CompletedLos = { period: PlanPeriodId; radar: PlanRadarId };
const completedLos: CompletedLos[] = [];
const partitionsUsed: number[] = [];
const violations: string[] = [];
addEventListener("securitypolicyviolation", (event) => {
  violations.push((event as SecurityPolicyViolationEvent).violatedDirective);
});

// Observe completed calculations at the real production worker boundary. The worker
// emits one `los` response immediately after each successful compute_los_analysis call.
globalThis.Worker = class extends Worker {
  private periods = new Map<string, PlanPeriodId>();

  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options);
    this.addEventListener("message", (event: MessageEvent<PlanWorkerMessage>) => {
      const { data } = event;
      if (data?.type === "los" && this.periods.has(data.runId)) {
        const period = this.periods.get(data.runId)!;
        completedLos.push({ period, radar: data.radarId });
        partitionsUsed.push((data as { partitionsUsed?: number }).partitionsUsed ?? 1);
      }
      if (data?.type === "done" || data?.type === "error") this.periods.delete(data.runId);
    });
  }

  postMessage(message: PlanWorkerRequest & { periodId?: PlanPeriodId }, options?: Transferable[] | StructuredSerializeOptions) {
    if (message.type === "evaluate" && Array.isArray(message.jobs)) {
      // Older versions have a fixed single current period. Parallel requests identify it themselves.
      const period = message.periodId ?? usePlanStore.getState().evaluation.periodId;
      if (!period) throw new Error("Plan LOS dispatch outside a period");
      this.periods.set(message.runId, period);
    }
    if (Array.isArray(options)) super.postMessage(message, options);
    else super.postMessage(message, options);
  }
};

function figures() {
  const { plan, results, error, evaluation } = usePlanStore.getState();
  if (!plan || error || evaluation.status !== "idle") throw new Error(error ?? "Plan is unavailable");
  return plan.periods.map(({ id, name }) => {
    const result = results.get(id);
    if (!result || result.evaluationKey !== planEvaluationKey(id)) throw new Error(`Missing current figures for ${id}`);
    const { radars, union, operationalCount } = result;
    return { id, name, radars, union, operationalCount };
  });
}

async function measure(action: () => Promise<void>) {
  const first = completedLos.length;
  const start = performance.now();
  await action();
  return {
    elapsed_ms: performance.now() - start,
    completed_los: completedLos.slice(first),
    partitions_used: partitionsUsed.slice(first),
  };
}

async function loadExample() {
  const store = usePlanStore.getState;
  const exampleLoad = await measure(() => store().loadExamplePlan());
  const { plan, error, terrains } = store();
  if (!plan || error || plan.periods.length !== 9 || plan.radars.length !== 2) {
    throw new Error(error ?? "Expected the nine-period, two-radar sample");
  }
  if (terrains.size !== 9 || [...terrains.values()].some(({ ref }) =>
    ref.resolution !== 2 || ref.rows !== 536 || ref.cols !== 680)) {
    throw new Error("Expected nine resident DEMs at 2 m (536 × 680)");
  }
  const p1 = store().results.get("P1");
  if (!p1 || p1.evaluationKey !== planEvaluationKey("P1")) throw new Error("Missing automatic P1 figures");
  return exampleLoad;
}

function prepareColdPlanLos() {
  // The real example loader evaluates P1 automatically. Drop those results and
  // retained arrays to time a full cache-cold evaluation with all DEMs already loaded.
  retainedPlanLos.clear();
  usePlanStore.setState({ results: new Map() });
}

async function loadExampleForColdPlanLos() {
  const exampleLoad = await loadExample();
  prepareColdPlanLos();
  return exampleLoad;
}

function moveLastRadar() {
  // The last period has no subsequent placements to update through copy propagation.
  const store = usePlanStore.getState;
  const { plan } = store();
  if (!plan) throw new Error("Missing benchmark plan");
  const last = plan.periods[plan.periods.length - 1]!;
  const radar = plan.radars[0]!;
  const position = last.placements.find((entry) => entry.radarId === radar.id)?.placement;
  if (last.id !== "P9" || radar.id !== "R1" || position?.kind !== "installed") {
    throw new Error("Missing benchmark placement");
  }
  store().placeRadar(last.id, radar.id, { x: position.x + 2, y: position.y }, "manual");
  if (store().error) throw new Error(store().error!);
}

function planLosEnvironment() {
  return {
    csp_violations: violations,
    hardware_concurrency: navigator.hardwareConcurrency,
    performance_mode: getLOSPerformanceMode(),
  };
}

type EvaluationPhase = "cold" | "thresholds" | "metric" | "radar_move";
async function benchmarkEvaluationPhase(name: EvaluationPhase) {
  if (name === "thresholds" && !useQualityPolicyStore.getState().setPolicy({ mediumMin: 0.4, highMin: 0.8 })) {
    throw new Error("Invalid quality thresholds");
  }
  if (name === "metric") useVectorStore.getState().setVisualizationMode("SENSITIVITY");
  if (name === "radar_move") moveLastRadar();
  const phase = await measure(() => usePlanStore.getState().evaluateAll());
  return { phase, figures: figures() };
}

function retainedPlanLosBytes() {
  // abd6e9f predates the getter. Its TS-private counter remains a normal JS property.
  const cache = retainedPlanLos as unknown as { retainedBytes?: number; total?: number };
  const bytes = cache.retainedBytes ?? cache.total;
  if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 0) {
    throw new Error("Missing retained LOS byte count");
  }
  return bytes;
}

async function hashLayer(layer: Uint8Array | Float32Array | undefined) {
  if (!layer || !(layer.buffer instanceof ArrayBuffer)) throw new Error("Missing retained LOS layer");
  const bytes = new Uint8Array(layer.buffer, layer.byteOffset, layer.byteLength);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashLos({ cell_states, flat_quality_grid, flat_projection_grid }: LOSResponse) {
  return {
    states_sha256: await hashLayer(cell_states),
    incidence_sha256: await hashLayer(flat_quality_grid),
    projection_sha256: await hashLayer(flat_projection_grid),
  };
}

async function hashRetainedPlanGrids() {
  const { plan } = usePlanStore.getState();
  if (!plan) throw new Error("Missing benchmark plan");
  const periods = [];
  for (const { id } of plan.periods) {
    const key = planEvaluationKey(id);
    const entry = key && retainedPlanLos.get(id, key);
    if (!entry || !entry.union) throw new Error(`Missing retained union for ${id}`);
    const radars = [];
    for (const radar of plan.radars) {
      const los = entry.los.get(radar.id);
      if (!los) throw new Error(`Missing retained LOS for ${id}/${radar.id}`);
      radars.push({ id: radar.id, ...await hashLos(los) });
    }
    periods.push({ id, radars, union: await hashLos(entry.union) });
  }
  return periods;
}

async function benchmarkPlanLos() {
  const exampleLoad = await loadExampleForColdPlanLos();
  const cold = await benchmarkEvaluationPhase("cold");
  const thresholds = await benchmarkEvaluationPhase("thresholds");
  const metric = await benchmarkEvaluationPhase("metric");
  const radarMove = await benchmarkEvaluationPhase("radar_move");
  return {
    phases: { example_load: exampleLoad, cold: cold.phase, thresholds: thresholds.phase, metric: metric.phase, radar_move: radarMove.phase },
    figures: { cold: cold.figures, thresholds: thresholds.figures, metric: metric.figures, radar_move: radarMove.figures },
    ...planLosEnvironment(),
  };
}

async function benchmarkColdPlanLos() {
  return { ...await benchmarkEvaluationPhase("cold"), csp_violations: violations };
}

Object.assign(window, {
  benchmarkPlanLos, loadExampleForColdPlanLos, benchmarkColdPlanLos, loadExample, prepareColdPlanLos,
  planLosEnvironment, benchmarkEvaluationPhase, retainedPlanLosBytes, hashRetainedPlanGrids,
});
