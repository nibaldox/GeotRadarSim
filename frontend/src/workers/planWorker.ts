import { loadRadarWasm } from "../wasm/loader";
import { LOSCellState } from "../types/api";
import type { PlanPeriodId, PlanRadarId } from "../types/plan";
import type { OptimizerRadar } from "./optimizerWorker";
import type { LOSPerformanceMode } from "../services/losPerformance";
import { planRadarArgs, type PlanWasmLos } from "../utils/planLos";
import { LOSPartitionPool, LOSPartitionUnavailableError, losTimeNow, selectLOSPartitionCount,
  type LOSGeometryBuffers, type LOSGridArgs } from "./losParallel";
import type { LosTerrain } from "../wasm/pkg/radar_wasm";

// Debe coincidir con LOS_RUNTIME_DEADLINE_MS de losWorker sin importar ese Worker.
export const PLAN_LOS_DEADLINE_MS = 120_000;
export interface PlanWorkerRequest {
  type: "evaluate"; runId: string; values: Float64Array; rows: number; cols: number;
  min_x: number; min_y: number; resolution: number;
  periodId?: PlanPeriodId;
  performanceMode?: LOSPerformanceMode;
  jobs: readonly { radarId: PlanRadarId; x: number; y: number; z: number; radar: OptimizerRadar }[];
}
export type PlanWorkerMessage =
  | ({ type: "los"; runId: string; radarId: PlanRadarId; partitionsUsed?: number } & PlanWasmLos)
  | { type: "progress"; runId: string; done: number; total: number }
  | { type: "done"; runId: string }
  | { type: "error"; runId: string; code: "NOT_AVAILABLE" | "TIMEOUT" | "FAILED"; message: string };

type Wasm = Awaited<ReturnType<typeof loadRadarWasm>>;

const planTimeout = () => Object.assign(new RangeError("El cálculo del plan no respondió a tiempo."), {
  code: "LOS_DEADLINE_EXCEEDED",
});

export async function runPlanWorkerJob(
  request: PlanWorkerRequest, post: (message: PlanWorkerMessage, transfer?: Transferable[]) => void,
  load: () => Promise<Wasm> = loadRadarWasm,
  partitionPool?: LOSPartitionPool,
): Promise<void> {
  const { runId, values, rows, cols, min_x, min_y, resolution, jobs, performanceMode } = request;
  let wasm: Wasm;
  try { wasm = await load(); } catch {
    post({ type: "error", runId, code: "NOT_AVAILABLE",
      message: "El cálculo del plan necesita WebAssembly, que no está disponible aquí." });
    return;
  }
  const grid: LOSGridArgs = [rows, cols, min_x, min_y, resolution];
  let terrain: LosTerrain | undefined;
  let partitionUnavailable = false;
  let transferable: Float64Array | undefined = values;
  try {
    for (const [i, job] of jobs.entries()) {
      terrain ??= new wasm.LosTerrain(values, ...grid);
      const radar = planRadarArgs(job);
      let partitionsUsed = !partitionPool || performanceMode === undefined || partitionUnavailable
        ? 1 : selectLOSPartitionCount(grid, radar, performanceMode);
      const expiresAt = losTimeNow() + PLAN_LOS_DEADLINE_MS;
      let buffers: LOSGeometryBuffers | undefined;
      if (partitionsUsed > 1 && partitionPool) {
        try {
          // El DEM ya reside en WASM. El primer reparto puede transferir el original de JS.
          buffers = await partitionPool.compute({
            output: "plan", handle: terrain, values: transferable, grid, radar, count: partitionsUsed,
            expiresAt, deadline: PLAN_LOS_DEADLINE_MS, timeoutError: planTimeout,
          });
          transferable = undefined;
        } catch (error) {
          if (!(error instanceof LOSPartitionUnavailableError)) throw error;
          partitionUnavailable = true;
          partitionsUsed = 1;
          if (losTimeNow() >= expiresAt) throw planTimeout();
        }
      }
      buffers ??= terrain.compute_plan_partition(...radar, 0, 1, expiresAt, PLAN_LOS_DEADLINE_MS) as LOSGeometryBuffers;
      const { cell_states, quality, projection } = buffers;
      let visible_count = 0;
      let shadow_count = 0;
      let unknown_ray_count = 0;
      for (let index = 0; index < cell_states.length; index++) {
        const state = cell_states[index];
        if (state === LOSCellState.VISIBLE) visible_count++;
        else if (state === LOSCellState.SHADOW) shadow_count++;
        else if (state === LOSCellState.UNKNOWN_RAY) unknown_ray_count++;
      }
      if (losTimeNow() > expiresAt) throw planTimeout();
      const message: PlanWorkerMessage = { type: "los", runId, radarId: job.radarId, partitionsUsed,
        cell_states, quality, projection, visible_count, shadow_count, unknown_ray_count };
      post(message, [message.cell_states.buffer, message.quality.buffer, message.projection.buffer]);
      post({ type: "progress", runId, done: i + 1, total: jobs.length });
    }
    if (transferable) partitionPool?.dispose();
    terrain?.free();
    terrain = undefined;
    post({ type: "done", runId });
  } catch (error) {
    partitionPool?.dispose();
    if (terrain && !(error instanceof WebAssembly.RuntimeError)) {
      try { terrain.free(); } catch { /* Se conserva el error original del cálculo. */ }
    }
    const timeout = error instanceof RangeError && (error as { code?: string }).code === "LOS_DEADLINE_EXCEEDED";
    post({ type: "error", runId, code: timeout ? "TIMEOUT" : "FAILED",
      message: timeout ? "El cálculo del plan no respondió a tiempo." : "No se pudo calcular el plan." });
  }
}

const scope = globalThis as unknown as DedicatedWorkerGlobalScope;
if (typeof WorkerGlobalScope !== "undefined" && scope instanceof WorkerGlobalScope) {
  const partitionPool = new LOSPartitionPool();
  let running = false;
  scope.onmessage = async ({ data }: MessageEvent<PlanWorkerRequest>) => {
    if (data.type !== "evaluate") return;
    if (running) {
      scope.postMessage({ type: "error", runId: data.runId, code: "FAILED", message: "Hay un cálculo del plan en curso." });
      return;
    }
    running = true;
    try {
      await runPlanWorkerJob(data, (message, transfer) => scope.postMessage(message, transfer ?? []), loadRadarWasm, partitionPool);
    } finally {
      running = false;
    }
  };
}
