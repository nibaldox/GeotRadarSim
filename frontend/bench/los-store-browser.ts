import { retainedPlanLos } from "../src/services/planEvaluation";
import { getLOSPerformanceMode, setLOSPerformanceMode } from "../src/services/losPerformance";
import { useAnalysisStore } from "../src/store/analysisStore";
import { EXAMPLE_POSITIONS, planEvaluationKey, usePlanStore } from "../src/store/planStore";
import { useTerrainStore } from "../src/store/terrainStore";
import type { LOSResponse } from "../src/types/api";
import { sha256Hex } from "../src/services/sampleTerrain";

type Scenario = "plan" | "multi_long" | "single_short" | "multi_short";
const workerEvents: { kind: "create" | "reply"; worker: number; at: number; parts?: number }[] = [];
const violations: string[] = [];
let nextWorker = 0;

addEventListener("securitypolicyviolation", (event) => violations.push((event as SecurityPolicyViolationEvent).violatedDirective));
globalThis.Worker = class extends Worker {
  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options);
    const worker = ++nextWorker;
    workerEvents.push({ kind: "create", worker, at: performance.now() });
    // Register before the app installs its handler, to include its processing in the publication delay.
    this.addEventListener("message", ({ data }) => {
      const parts = data?.type === "los" ? data.partitionsUsed ?? 1
        : data?.engine_used === "wasm" && !data?.error ? data.worker_count ?? 1 : undefined;
      if (parts !== undefined) workerEvents.push({ kind: "reply", worker, parts, at: performance.now() });
    });
  }
};

function requireValue<T>(value: T, message: string): asserts value is NonNullable<T> {
  if (!value) throw new Error(message);
}

async function hashView(values: ArrayBufferView) {
  return sha256Hex(Uint8Array.from(new Uint8Array(values.buffer, values.byteOffset, values.byteLength)));
}

async function fingerprint(result: LOSResponse) {
  const { worker_count: _parts, cell_states, flat_quality_grid, flat_projection_grid, quality_grid, shadow_grid,
    ...scalars } = result;
  requireValue(flat_quality_grid, "Missing LOS incidence layer");
  requireValue(flat_projection_grid, "Missing LOS projection layer");
  // The flat arrays retain exact bit patterns. Encode the materialized number grid as f64 and the shadow grid as bytes.
  return {
    ...scalars,
    states: await hashView(cell_states),
    incidence: await hashView(flat_quality_grid),
    projection: await hashView(flat_projection_grid),
    shadow: await hashView(Uint8Array.from(shadow_grid.flat(), Number)),
    quality: quality_grid && await hashView(Float64Array.from(quality_grid.flat())),
  };
}

async function measurePublication<T>(action: () => Promise<unknown>, subscribe: (listener: () => void) => () => void,
  published: () => T | null, failure: () => string | null) {
  const firstEvent = workerEvents.length;
  let unsubscribe = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const publication = new Promise<{ result: T; at: number }>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error("The store did not publish within 155 seconds")), 155_000);
    unsubscribe = subscribe(() => {
      const result = published();
      if (result) resolve({ result, at: performance.now() });
      else {
        const error = failure();
        if (error) reject(new Error(error));
      }
    });
  });
  try {
    const start = performance.now();
    const [{ result, at }] = await Promise.all([publication, action()]);
    const events = workerEvents.slice(firstEvent);
    const replies = events.filter((event) => event.kind === "reply");
    const lastReply = replies[replies.length - 1];
    requireValue(lastReply, "No successful LOS worker response");
    return {
      result,
      elapsed_ms: at - start,
      after_last_los_reply_ms: at - lastReply.at,
      coordinators_created: events.filter((event) => event.kind === "create").length,
      replies: replies.map(({ worker, parts, at }) => ({ worker, parts, elapsed_ms: at - start })),
    };
  } finally {
    clearTimeout(timer);
    unsubscribe();
  }
}

async function runPlan() {
  const plan = usePlanStore.getState();
  plan.newPlan();
  await plan.loadPeriodSample("P1", "base");
  for (const [index, point] of [EXAMPLE_POSITIONS.r1Initial, EXAMPLE_POSITIONS.r2].entries()) {
    plan.addRadarFromCurrent();
    plan.placeRadar("P1", index === 0 ? "R1" : "R2", { x: point[0], y: point[1] }, "manual");
  }
  const before = usePlanStore.getState();
  const terrain = before.terrains.get("P1");
  if (before.error || terrain?.ref.resolution !== 2 || terrain.ref.rows !== 536 || terrain.ref.cols !== 680 ||
      before.results.size !== 0 || workerEvents.length !== 0) {
    throw new Error(before.error ?? "Expected a 2 m DEM with no prior LOS run");
  }

  const { result, ...timing } = await measurePublication(() => plan.evaluatePeriod("P1"), usePlanStore.subscribe,
    () => usePlanStore.getState().results.get("P1") ?? null, () => usePlanStore.getState().error);
  const { evaluationKey } = result;
  if (result.operationalCount !== 2 || evaluationKey !== planEvaluationKey("P1") || usePlanStore.getState().error) {
    throw new Error("Expected a current two-radar P1 figure");
  }
  const retained = retainedPlanLos.get("P1", evaluationKey);
  requireValue(retained, "Missing retained Plan LOS");
  requireValue(retained.union, "Missing retained Plan union");
  return {
    ...timing,
    parity: {
      grid: terrain.ref.gridSha256,
      result,
      radars: await Promise.all([...retained.los].map(async ([id, los]) => [id, await fingerprint(los)])),
      union: await fingerprint(retained.union),
    },
  };
}

async function runViewer(scenario: Exclude<Scenario, "plan">) {
  const analysis = useAnalysisStore.getState();
  await useTerrainStore.getState().loadSamplePit();
  const { metadata, grid, error } = useTerrainStore.getState();
  if (error || !grid || metadata?.resolution !== 2 || metadata.grid_rows !== 536 || metadata.grid_cols !== 680) {
    throw new Error(error ?? "Expected a 2 m viewer DEM");
  }
  const single = scenario === "single_short";
  analysis.setOverrides({ rangeMax: scenario === "multi_long" ? 2500 : 100, azCenter: -117, azWidth: 150 });
  const positions: readonly (readonly [number, number])[] = single ? [[366, 536]] : [[366, 536], [365, 537]];
  for (const [row, col] of positions) {
    const z = grid[row]?.[col];
    if (z === undefined || !Number.isFinite(z)) throw new Error("Missing candidate elevation");
    analysis.setRadarPosition({ x: metadata.bounds.min_x + col * metadata.resolution,
      y: metadata.bounds.min_y + row * metadata.resolution, z: z + 2 });
    if (!single) {
      analysis.deployCurrentRadar();
      // Production deployment IDs use milliseconds. Let the next deployment get its own identity.
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  }

  const { terrain_id } = metadata;
  const { result, ...timing } = await measurePublication(
    () => single ? analysis.runAnalysis(terrain_id) : analysis.runMultiAnalysis(terrain_id),
    useAnalysisStore.subscribe,
    () => single ? useAnalysisStore.getState().losResult : useAnalysisStore.getState().unifiedLos,
    () => useAnalysisStore.getState().error,
  );
  const state = useAnalysisStore.getState();
  const sources = single ? state.history.map((entry) => entry.result) : state.deployedRadars.map((radar) => radar.result);
  if (state.error || state.loading || state.multiLoading || state.activeSnapshot?.radars.length !== positions.length ||
      sources.length !== positions.length || !sources.every((los) => los?.engine_used === "wasm" && !los.engine_fallback)) {
    throw new Error(state.error ?? "Expected a complete WASM viewer analysis");
  }
  return {
    ...timing,
    parity: {
      result: await fingerprint(result),
      sources: await Promise.all(sources.map((los) => fingerprint(los!))),
    },
  };
}

async function benchmarkLOSStore(scenario: Scenario) {
  setLOSPerformanceMode("auto");
  useTerrainStore.getState().setPreferredResolution(2);
  await useAnalysisStore.getState().loadRadars();
  useAnalysisStore.getState().selectRadar("groundprobe-ssr-fx");
  const output = scenario === "plan" ? await runPlan() : await runViewer(scenario);
  return { ...output, violations, hardware_concurrency: navigator.hardwareConcurrency,
    device_memory_gib: (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null,
    performance_mode: getLOSPerformanceMode() };
}

Object.assign(window, { benchmarkLOSStore });
