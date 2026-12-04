import { loadRadarWasm } from "../wasm/loader";
import type { PlanRadarId } from "../types/plan";
import type { OptimizerRadar } from "./optimizerWorker";
import type { PlanWasmLos } from "../utils/planLos";

// Debe coincidir con LOS_RUNTIME_DEADLINE_MS de losWorker sin importar ese Worker.
export const PLAN_LOS_DEADLINE_MS = 120_000;
export interface PlanWorkerRequest {
  type: "evaluate"; runId: string; values: Float64Array; rows: number; cols: number;
  min_x: number; min_y: number; resolution: number;
  jobs: readonly { radarId: PlanRadarId; x: number; y: number; z: number; radar: OptimizerRadar }[];
}
export type PlanWorkerMessage =
  | ({ type: "los"; runId: string; radarId: PlanRadarId } & PlanWasmLos)
  | { type: "progress"; runId: string; done: number; total: number }
  | { type: "done"; runId: string }
  | { type: "error"; runId: string; code: "NOT_AVAILABLE" | "TIMEOUT" | "FAILED"; message: string };

type Wasm = Awaited<ReturnType<typeof loadRadarWasm>>;
export async function runPlanWorkerJob(
  request: PlanWorkerRequest, post: (message: PlanWorkerMessage, transfer?: Transferable[]) => void,
  load: () => Promise<Wasm> = loadRadarWasm,
): Promise<void> {
  let wasm: Wasm;
  try { wasm = await load(); } catch {
    post({ type: "error", runId: request.runId, code: "NOT_AVAILABLE",
      message: "El cálculo del plan necesita WebAssembly, que no está disponible aquí." });
    return;
  }
  try {
    for (let i = 0; i < request.jobs.length; i++) {
      const job = request.jobs[i]!;
      const radar = job.radar;
      const range = radar.azimuth_range_deg;
      const limited = radar.scan_pattern !== "SAR360" && !!range;
      const result = wasm.compute_los_analysis(request.values, request.rows, request.cols,
        request.min_x, request.min_y, request.resolution, job.x, job.y, job.z,
        radar.min_range_m, radar.max_range_m, radar.elevation_min_deg, radar.elevation_max_deg,
        limited, limited ? range![0] : NaN, limited ? range![1] : NaN, PLAN_LOS_DEADLINE_MS);
      const message: PlanWorkerMessage = { type: "los", runId: request.runId, radarId: job.radarId,
        cell_states: result.cell_states, quality: result.quality, projection: result.projection,
        visible_count: result.visible_count, shadow_count: result.shadow_count,
        unknown_ray_count: result.unknown_ray_count };
      post(message, [message.cell_states.buffer, message.quality.buffer, message.projection.buffer]);
      post({ type: "progress", runId: request.runId, done: i + 1, total: request.jobs.length });
    }
    post({ type: "done", runId: request.runId });
  } catch (error) {
    const timeout = error instanceof RangeError && (error as { code?: string }).code === "LOS_DEADLINE_EXCEEDED";
    post({ type: "error", runId: request.runId, code: timeout ? "TIMEOUT" : "FAILED",
      message: timeout ? "El cálculo del plan no respondió a tiempo." : "No se pudo calcular el plan." });
  }
}

const scope = globalThis as unknown as DedicatedWorkerGlobalScope;
if (typeof WorkerGlobalScope !== "undefined" && scope instanceof WorkerGlobalScope) {
  scope.onmessage = (event: MessageEvent<PlanWorkerRequest>) => {
    if (event.data.type === "evaluate") void runPlanWorkerJob(event.data, (message, transfer) => {
      scope.postMessage(message, transfer ?? []);
    });
  };
}
