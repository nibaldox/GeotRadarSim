import { loadRadarWasm } from "../wasm/loader";
import { LOSCellState } from "../types/api";
import type { PlanPeriodId, PlanRadarId } from "../types/plan";
import type { OptimizerRadar } from "./optimizerWorker";
import type { LOSPerformanceMode } from "../services/losPerformance";
import { planRadarArgs, type PlanWasmLos } from "../utils/planLos";
import { LOSPartitionPool, LOSPartitionUnavailableError, losTimeNow, mergeLOSPartitions, selectLOSPartitionCount,
  type LOSGridArgs } from "./losParallel";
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
  try {
    for (const [i, job] of jobs.entries()) {
      const radar = planRadarArgs(job);
      let partitionsUsed = !partitionPool || performanceMode === undefined || partitionUnavailable
        ? 1 : selectLOSPartitionCount(grid, radar, performanceMode);
      let result: PlanWasmLos;
      if (partitionsUsed === 1 || !partitionPool) {
        result = terrain ? terrain.compute_analysis(...radar, PLAN_LOS_DEADLINE_MS)
          : wasm.compute_los_analysis(values, ...grid, ...radar, PLAN_LOS_DEADLINE_MS);
      } else {
        terrain ??= new wasm.LosTerrain(values, ...grid);
        const expiresAt = losTimeNow() + PLAN_LOS_DEADLINE_MS;
        try {
          const partitions = await partitionPool.compute(
            terrain, undefined, grid, radar, partitionsUsed, expiresAt, PLAN_LOS_DEADLINE_MS, planTimeout,
          );
          const buffers = mergeLOSPartitions(partitions, rows * cols, false);
          // El plan solo consume los tres conteos. Evita construir puntos, zonas e incidencia f64 de la unión.
          let visible_count = 0;
          let shadow_count = 0;
          let unknown_ray_count = 0;
          for (const state of buffers.cell_states) {
            if (state === LOSCellState.VISIBLE) visible_count++;
            else if (state === LOSCellState.SHADOW) shadow_count++;
            else if (state === LOSCellState.UNKNOWN_RAY) unknown_ray_count++;
          }
          if (losTimeNow() > expiresAt) throw planTimeout();
          result = { ...buffers, visible_count, shadow_count, unknown_ray_count };
        } catch (error) {
          if (!(error instanceof LOSPartitionUnavailableError)) throw error;
          partitionUnavailable = true;
          partitionsUsed = 1;
          const remaining = expiresAt - losTimeNow();
          if (remaining <= 0) throw planTimeout();
          result = terrain.compute_analysis(...radar, remaining);
        }
      }
      const message: PlanWorkerMessage = { type: "los", runId, radarId: job.radarId, partitionsUsed,
        cell_states: result.cell_states, quality: result.quality, projection: result.projection,
        visible_count: result.visible_count, shadow_count: result.shadow_count,
        unknown_ray_count: result.unknown_ray_count };
      post(message, [message.cell_states.buffer, message.quality.buffer, message.projection.buffer]);
      post({ type: "progress", runId, done: i + 1, total: jobs.length });
    }
    if (!terrain) partitionPool?.dispose();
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
