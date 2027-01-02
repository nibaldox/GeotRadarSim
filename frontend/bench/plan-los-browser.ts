import { retainedPlanLos } from "../src/services/planEvaluation";
import { getLOSPerformanceMode } from "../src/services/losPerformance";
import { planEvaluationKey, usePlanStore } from "../src/store/planStore";
import { useQualityPolicyStore } from "../src/store/qualityPolicyStore";
import { useVectorStore } from "../src/store/vectorStore";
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
  const { plan, error } = store();
  if (!plan || error || plan.periods.length !== 9 || plan.radars.length !== 2) {
    throw new Error(error ?? "Expected the nine-period, two-radar sample");
  }
  const p1 = store().results.get("P1");
  if (!p1 || p1.evaluationKey !== planEvaluationKey("P1")) throw new Error("Missing automatic P1 figures");

  // The real example loader evaluates P1 automatically. Drop those results and
  // retained arrays to time a full cache-cold evaluation with all DEMs already loaded.
  retainedPlanLos.clear();
  usePlanStore.setState({ results: new Map() });
  return { exampleLoad, plan };
}

async function benchmarkPlanLos() {
  const store = usePlanStore.getState;
  const { exampleLoad, plan } = await loadExample();
  const cold = await measure(() => store().evaluateAll());
  const coldFigures = figures();

  if (!useQualityPolicyStore.getState().setPolicy({ mediumMin: 0.4, highMin: 0.8 })) {
    throw new Error("Invalid quality thresholds");
  }
  const thresholds = await measure(() => store().evaluateAll());
  const thresholdsFigures = figures();

  useVectorStore.getState().setVisualizationMode("SENSITIVITY");
  const metric = await measure(() => store().evaluateAll());
  const metricFigures = figures();

  // The last period has no subsequent placements to update through copy propagation.
  const last = plan.periods[plan.periods.length - 1]!;
  const radar = plan.radars[0]!;
  const position = last.placements.find((entry) => entry.radarId === radar.id)?.placement;
  if (last.id !== "P9" || radar.id !== "R1" || position?.kind !== "installed") {
    throw new Error("Missing benchmark placement");
  }
  store().placeRadar(last.id, radar.id, { x: position.x + 2, y: position.y }, "manual");
  if (store().error) throw new Error(store().error!);
  const radarMove = await measure(() => store().evaluateAll());

  return {
    phases: { example_load: exampleLoad, cold, thresholds, metric, radar_move: radarMove },
    figures: { cold: coldFigures, thresholds: thresholdsFigures, metric: metricFigures, radar_move: figures() },
    csp_violations: violations,
    hardware_concurrency: navigator.hardwareConcurrency,
    performance_mode: getLOSPerformanceMode(),
  };
}

async function benchmarkColdPlanLos() {
  const phase = await measure(() => usePlanStore.getState().evaluateAll());
  return { phase, figures: figures(), csp_violations: violations };
}

Object.assign(window, { benchmarkPlanLos, loadExampleForColdPlanLos: loadExample, benchmarkColdPlanLos });
