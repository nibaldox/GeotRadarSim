/** One coarse DEM and scoring policy per worker. Only the reduced score crosses threads. */
import { scoreLosOutput, type CoverageScore } from "../utils/optimizer/objective";
import type { OptimizerObjective } from "../utils/optimizer/types";
import type { QualityPolicy } from "../utils/qualityMetrics";
import type { LosTerrain } from "../wasm/pkg/radar_wasm";
import type { LOSGeometryBuffers, LOSGridArgs, LOSRadarArgs } from "./losParallel";

export const MAX_LOS_DEADLINE_MS = 120_000;

/** The injected clock tests can supply only compute_los, the full-grid WASM reference. */
export interface OptimizerWasm {
  readonly LosTerrain?: typeof LosTerrain;
  compute_los(values: Float64Array, ...args: [...LOSGridArgs, ...LOSRadarArgs, number]): unknown;
}

export interface OptimizerTerrain {
  values: Float64Array;
  grid: LOSGridArgs;
  targets?: Uint32Array;
  objective: OptimizerObjective;
  policy: QualityPolicy;
  /** Same monotonic time scale in the coordinator and all children. */
  expiresAt: number;
}

export interface OptimizerTask {
  index: number;
  radar: LOSRadarArgs;
}

export interface OptimizerBatch {
  terrain: OptimizerTerrain;
  tasks: OptimizerTask[];
}

export type OptimizerReply = { index: number; score: CoverageScore } | { error: "deadline" | "failed" };

export function isLosDeadlineError(error: unknown): boolean {
  return error instanceof RangeError && (error as { code?: unknown }).code === "LOS_DEADLINE_EXCEEDED";
}

export class OptimizerTimeout extends Error {}

export function optimizerNow(): number {
  return performance.timeOrigin + performance.now();
}

/**
 * All radars use the same increasing list of AOI indices. Their bitsets and RMS arrays
 * therefore use dense AOI order; geometry and all intermediate occluders stay on the DEM.
 */
export function createOptimizerScorer(wasm: OptimizerWasm, input: OptimizerTerrain) {
  const { values, grid, targets, objective, policy, expiresAt } = input;
  const cells = grid[0] * grid[1];
  const aoi = targets ? { mask: new Uint8Array(targets.length).fill(1) } : undefined;
  const handle = wasm.LosTerrain ? new wasm.LosTerrain(values, ...grid) : undefined;

  function score(radar: LOSRadarArgs, calibration = false): CoverageScore {
    const now = optimizerNow();
    if (now >= expiresAt) throw new OptimizerTimeout();
    const end = Math.min(expiresAt, now + MAX_LOS_DEADLINE_MS);
    const deadline = Math.ceil(end - now);
    // Calibrate against a full LOS: the final checks in the viewer cover the entire DEM.
    const compact = targets && !calibration && handle;
    const out: LOSGeometryBuffers = compact
      ? handle.compute_plan_targets(...radar, targets, end, deadline)
      : handle ? handle.compute_plan_partition(...radar, 0, 1, end, deadline)
        : wasm.compute_los(values, ...grid, ...radar, deadline) as LOSGeometryBuffers;
    const expected = compact ? targets.length : cells;
    if (!(out.cell_states instanceof Uint8Array) || out.cell_states.length !== expected ||
        !(out.quality instanceof Float32Array) || out.quality.length !== expected ||
        !(out.projection instanceof Float32Array) || out.projection.length !== expected) {
      throw new RangeError("Invalid coarse LOS buffers");
    }
    if (targets && !compact) {
      out.cell_states = Uint8Array.from(targets, (idx) => out.cell_states[idx]!);
      out.quality = Float32Array.from(targets, (idx) => out.quality[idx]!);
      out.projection = Float32Array.from(targets, (idx) => out.projection[idx]!);
    }
    return scoreLosOutput({
      cell_states: out.cell_states, flat_quality_grid: out.quality, flat_projection_grid: out.projection,
    }, objective, policy, aoi);
  }

  return { score, aoi, dispose: () => handle?.free() };
}
