/// <reference lib="webworker" />

import { LOSCellState } from "../types/api";
import type { LOSResponse, RadarConfig } from "../types/api";
import { resolveWorkerComputeEngine, type ComputeEngine } from "../services/computeEngine";
import { flattenGridForWasm, loadRadarWasm } from "../wasm/loader";
import { terrainGradientAt } from "../utils/sensitivity";
import { validateTerrainGridDimensions, validateTerrainResolution, validateTerrainTotalArea } from "../utils/terrainLimits";
import { LOS_RUNTIME_CHECK_INTERVAL, traceTerrainRay, type LOSRuntimeDeadline } from "../utils/terrainRay";
export { sampleTerrainAtCoordinates } from "../utils/terrainSample";

export interface LOSWorkerInput {
  grid: number[][]; // rows x cols
  bounds: {
    min_x: number;
    min_y: number;
    max_x: number;
    max_y: number;
  };
  resolution: number;
  radar_position: [number, number, number];
  radar_config: RadarConfig;
  /** Compute engine; missing means "ts". Any other value is rejected. */
  engine?: ComputeEngine;
  engine_explicit?: boolean;
}

export interface LOSWorkerOutput extends LOSResponse {
  error?: string;
}

function postLOSResult(result: LOSWorkerOutput): void {
  // Same Transferables for both engines, so an A/B measures only the engine.
  self.postMessage(result, [result.flat_quality_grid!.buffer, result.flat_projection_grid!.buffer]);
}

function postLOSError(err: unknown, engine?: ComputeEngine): void {
  const message = err instanceof Error ? err.message : String(err);
  self.postMessage(engine === undefined ? { error: message } : { error: message, engine_used: engine });
}

/**
 * The "ts" engine posts synchronously, exactly as before. The "wasm" engine returns the
 * promise of its asynchronous run (WASM initialisation is asynchronous), which resolves once
 * the result or the error has been posted.
 */
self.onmessage = (e: MessageEvent<LOSWorkerInput>): void | Promise<void> => {
  let engine: ComputeEngine;
  try {
    engine = resolveWorkerComputeEngine((e.data as { engine?: unknown } | null | undefined)?.engine, "LOS");
  } catch (err) {
    postLOSError(err);
    return;
  }
  if (engine === "wasm") {
    // Like the "ts" try/catch, a failure while posting the result is also reported as an error.
    return computeLOSWithWasm(e.data).then(postLOSResult).catch((err: unknown) => {
      if (!(err instanceof WasmInitError) || e.data.engine_explicit === true) return postLOSError(err, "wasm");
      if (!warnedWasmFallback) { warnedWasmFallback = true; console.warn(err.message); }
      try { postLOSResult({ ...computeLOS(e.data), engine_fallback: err.message }); }
      catch (fallbackError) { postLOSError(fallbackError, "ts"); }
    });
  }
  try {
    postLOSResult(computeLOS(e.data));
  } catch (err) {
    postLOSError(err, "ts");
  }
};

// LOS is intentionally bounded before result buffers are allocated: no axis may exceed 16,384
// nodes and the output may contain at most 1,000,000 cells. This also rejects pathological
// skinny grids even when their total cell count alone would fit the memory cap.
//
// Traversal cost is not pre-estimated: an interval estimate only saw the grid geometry and
// rejected cheap filtered scenes it could not inspect. Instead every compute runs under a
// monotonic runtime deadline, checked periodically inside the real triangle traversal and the
// outer target/zone loops, so any input is bounded in wall-clock time.
export const LOS_RUNTIME_DEADLINE_MS = 120_000;

function createLOSRuntimeDeadline(): LOSRuntimeDeadline {
  const startedAt = performance.now();
  return {
    check: (): void => {
      if (performance.now() - startedAt > LOS_RUNTIME_DEADLINE_MS) {
        throw new RangeError(
          `El cálculo de visibilidad LOS excedió el tiempo máximo de ejecución ` +
            `(${Math.round(LOS_RUNTIME_DEADLINE_MS / 1000)} segundos). ` +
            "Reduzca el área del terreno, aumente la resolución o disminuya el alcance del radar " +
            "y vuelva a intentarlo.",
        );
      }
    },
  };
}

interface ValidatedLOSInput {
  grid: number[][];
  bounds: LOSWorkerInput["bounds"];
  resolution: number;
  rx: number;
  ry: number;
  rz: number;
  radar_config: RadarConfig;
  rows: number;
  cols: number;
  cellCount: number;
  cellArea: number;
  minRange: number;
  maxRange: number;
  minElevation: number;
  maxElevation: number;
}

/** Every guard of computeLOS, in its original order; shared by both engines. */
function validateLOSInput(input: LOSWorkerInput): ValidatedLOSInput {
  const { grid, bounds, resolution, radar_position: [rx, ry, rz], radar_config } = input;
  if (!Array.isArray(grid) || grid.length === 0 || !Array.isArray(grid[0]) || grid[0].length === 0) {
    throw new Error("LOS grid must be non-empty and rectangular");
  }
  const rows = grid.length;
  const cols = grid[0].length;
  const cellCount = validateTerrainGridDimensions(rows, cols, "LOS");
  if (grid.some((row) => !Array.isArray(row) || row.length !== cols)) {
    throw new Error("LOS grid must be rectangular");
  }
  const cellArea = validateTerrainResolution(resolution, "LOS");
  validateTerrainTotalArea(cellArea, cellCount, "LOS");
  if (![bounds.min_x, bounds.min_y, rx, ry, rz].every(Number.isFinite)) {
    throw new RangeError("LOS bounds and radar position must be finite");
  }

  const minRange = radar_config.min_range_m ?? 0;
  const maxRange = radar_config.max_range_m;
  if (!Number.isFinite(minRange) || !Number.isFinite(maxRange) || minRange < 0 || minRange > maxRange) {
    throw new RangeError("LOS range limits must be finite, non-negative, and ordered");
  }
  const minElevation = radar_config.elevation_min_deg;
  const maxElevation = radar_config.elevation_max_deg;
  if (!Number.isFinite(minElevation) || !Number.isFinite(maxElevation) ||
      minElevation < -90 || maxElevation > 90 || minElevation > maxElevation) {
    throw new RangeError("LOS elevation limits must be finite, within [-90, 90], and ordered");
  }
  return {
    grid, bounds, resolution, rx, ry, rz, radar_config, rows, cols, cellCount, cellArea,
    minRange, maxRange, minElevation, maxElevation,
  };
}

/** Coverage and completeness percentages from the candidate counts (shared by both engines). */
function coveragePercentages(
  visibleCount: number,
  shadowCount: number,
  unknownRayCount: number,
): { coverage_pct: number | null; completeness_pct: number | null } {
  const candidateCount = visibleCount + shadowCount + unknownRayCount;
  const coverage_pct = candidateCount > 0 ? Number(((visibleCount / candidateCount) * 100).toFixed(2)) : null;
  const completeness_pct = candidateCount > 0
    ? Number((((visibleCount + shadowCount) / candidateCount) * 100).toFixed(2))
    : null;
  return { coverage_pct, completeness_pct };
}

function computeLOS(input: LOSWorkerInput): LOSWorkerOutput {
  const {
    grid, bounds, resolution, rx, ry, rz, radar_config, rows, cols, cellCount, cellArea,
    minRange, maxRange, minElevation, maxElevation,
  } = validateLOSInput(input);

  // Every compute owns a fresh monotonic deadline. Start timing before allocating the
  // memory-bounded result buffers; feasibility is checked during execution, not estimated.
  const deadline = createLOSRuntimeDeadline();

  const cell_states = new Uint8Array(cellCount);
  const shadow_grid: boolean[][] = Array.from({ length: rows }, () => Array(cols).fill(false));
  const quality_grid: number[][] = Array.from({ length: rows }, () => Array(cols).fill(0));
  const flat_quality_grid = new Float32Array(rows * cols);
  flat_quality_grid.fill(-1);
  const flat_projection_grid = new Float32Array(rows * cols);
  flat_projection_grid.fill(Number.NaN);
  const coverage_polygon: Array<[number, number]> = [];

  let visibleCount = 0;
  let shadowCount = 0;
  let unknownRayCount = 0;

  const isInsideAzimuth = (dx: number, dy: number): boolean => {
    const range = radar_config.azimuth_range_deg;
    if (radar_config.scan_pattern === "SAR360" || !range) return true;
    const [start, end] = range;
    const azimuth = Math.atan2(dx, dy) * (180 / Math.PI);
    return start <= end
      ? azimuth >= start && azimuth <= end
      : azimuth >= start || azimuth <= end;
  };

  // LOS targets use the same node coordinates as terrainWorker and TerrainViewer (no half-cell offset).
  for (let r = 0; r < rows; r++) {
    deadline.check();
    const cy = bounds.min_y + r * resolution;
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const targetZ = grid[r]![c]!;
      if (!Number.isFinite(targetZ)) {
        cell_states[idx] = LOSCellState.NODATA;
        continue;
      }

      const cx = bounds.min_x + c * resolution;
      const dx = cx - rx;
      const dy = cy - ry;
      const distance = Math.hypot(dx, dy);
      if (distance < minRange || distance > maxRange || !Number.isFinite(distance)) {
        cell_states[idx] = LOSCellState.OUT_OF_RANGE;
        continue;
      }

      const elevation = Math.atan2(targetZ - rz, distance) * (180 / Math.PI);
      if (elevation < minElevation || elevation > maxElevation || !Number.isFinite(elevation)) {
        cell_states[idx] = LOSCellState.OUTSIDE_FOV;
        continue;
      }
      if (!isInsideAzimuth(dx, dy)) {
        cell_states[idx] = LOSCellState.OUTSIDE_FOV;
        continue;
      }

      const rayState = traceTerrainRay(
        grid, bounds.min_x, bounds.min_y, resolution, rx, ry, rz, r, c, targetZ, deadline,
      );
      if (rayState === LOSCellState.SHADOW) {
        cell_states[idx] = LOSCellState.SHADOW;
        shadow_grid[r]![c] = true;
        shadowCount++;
        continue;
      }
      if (rayState === LOSCellState.UNKNOWN_RAY) {
        cell_states[idx] = LOSCellState.UNKNOWN_RAY;
        unknownRayCount++;
        continue;
      }

      cell_states[idx] = LOSCellState.VISIBLE;
      visibleCount++;
      if (coverage_polygon.length < 100) coverage_polygon.push([cx, cy]);

      // Geometric quality v2: angular incidence and slope-motion projection.
      // The incidence score is clamp(dot(surface normal, terrain→radar), 0, 1);
      // distance is NOT a multiplier — maximum range only gates LOS eligibility.
      const gradient = terrainGradientAt(grid, r, c, resolution);
      if (gradient === null) {
        // Strict no-data: a missing gradient axis yields no index, never a measured zero.
        quality_grid[r]![c] = Number.NaN;
        flat_quality_grid[idx] = Number.NaN;
        continue;
      }
      const normalLength = Math.hypot(gradient.gradX, gradient.gradY, 1);
      const nx = -gradient.gradX / normalLength;
      const ny = -gradient.gradY / normalLength;
      const nz = 1 / normalLength;
      const dz = targetZ - rz;
      const distance3d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 0.1;
      const ux = dx / distance3d;
      const uy = dy / distance3d;
      const uz = dz / distance3d;
      const incidence = Math.max(0, Math.min(1, -(ux * nx + uy * ny + uz * nz)));
      quality_grid[r]![c] = incidence;
      flat_quality_grid[idx] = incidence;

      // Slope-motion projection: |dot| of the unit LOS against the normalized
      // downhill tangent, with the downward-vertical fallback on flat terrain.
      // The exact vectorWorker convention keeps merged RMS values consistent.
      let tx = -gradient.gradX;
      let ty = -gradient.gradY;
      let tz = -(gradient.gradX * gradient.gradX + gradient.gradY * gradient.gradY);
      const tangentNorm = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (tangentNorm > 1e-4) {
        tx /= tangentNorm;
        ty /= tangentNorm;
        tz /= tangentNorm;
      } else {
        tx = 0;
        ty = 0;
        tz = -1;
      }
      flat_projection_grid[idx] = Math.abs(ux * tx + uy * ty + uz * tz);
    }
  }

  const shadow_zones: Array<{ zone_id: number; cell_count: number }> = [];
  const visited = new Uint8Array(rows * cols);
  let zoneId = 0;
  for (let r = 0; r < rows; r++) {
    deadline.check();
    for (let c = 0; c < cols; c++) {
      const startIndex = r * cols + c;
      if (cell_states[startIndex] !== LOSCellState.SHADOW || visited[startIndex]) continue;
      zoneId++;
      let cellCount = 0;
      const queue: number[] = [startIndex];
      visited[startIndex] = 1;
      for (let head = 0; head < queue.length; head++) {
        if ((head & (LOS_RUNTIME_CHECK_INTERVAL - 1)) === LOS_RUNTIME_CHECK_INTERVAL - 1) {
          deadline.check();
        }
        const index = queue[head]!;
        const row = Math.floor(index / cols);
        const col = index % cols;
        cellCount++;
        const neighbors: Array<[number, number]> = [[row - 1, col], [row + 1, col], [row, col - 1], [row, col + 1]];
        for (const [nextRow, nextCol] of neighbors) {
          if (nextRow < 0 || nextRow >= rows || nextCol < 0 || nextCol >= cols) continue;
          const nextIndex = nextRow * cols + nextCol;
          if (!visited[nextIndex] && cell_states[nextIndex] === LOSCellState.SHADOW) {
            visited[nextIndex] = 1;
            queue.push(nextIndex);
          }
        }
      }
      shadow_zones.push({ zone_id: zoneId, cell_count: cellCount });
    }
  }

  const { coverage_pct, completeness_pct } = coveragePercentages(visibleCount, shadowCount, unknownRayCount);

  return {
    shadow_grid,
    cell_states,
    grid_rows: rows,
    grid_cols: cols,
    resolution,
    quality_grid,
    flat_quality_grid,
    quality_model: "geometric-v2",
    flat_projection_grid,
    coverage_pct,
    completeness_pct,
    visible_area_m2: visibleCount * cellArea,
    shadow_zones,
    coverage_polygon: coverage_polygon.slice(0, 100),
    engine_used: "ts",
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// "wasm" engine: the Rust core (rust/radar-core, binding rust/radar-wasm).
// ─────────────────────────────────────────────────────────────────────────────

/** Shape returned by `compute_los_analysis` in rust/radar-wasm/src/lib.rs. */
interface WasmLOSAnalysis {
  cell_states: Uint8Array;
  quality: Float32Array;
  projection: Float32Array;
  incidence: Float64Array;
  visible_count: number;
  shadow_count: number;
  unknown_ray_count: number;
  coverage_points: Float64Array;
  shadow_zone_cell_counts: Uint32Array;
}

/** Only loader failures are eligible for an implicit-engine fallback. */
class WasmInitError extends Error {}
let warnedWasmFallback = false;

async function loadLOSWasm(): Promise<Awaited<ReturnType<typeof loadRadarWasm>>> {
  try {
    return await loadRadarWasm();
  } catch (err) {
    throw new WasmInitError(`LOS WASM engine failed to initialize: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function isNumberOrMissing(value: unknown): value is number | undefined {
  return value === undefined || typeof value === "number";
}

/**
 * computeLOS through the Rust core. The validation is the same TS code as the "ts" engine
 * (same messages and order); Rust revalidates everything at its boundary. The single 120 s
 * deadline window lives in Rust and covers the per-cell phase and the shadow-zone BFS with the
 * same clock reads as createLOSRuntimeDeadline(). Only the O(1) percentage formatting and the
 * nested boolean[][]/number[][] views are built here, from the Rust buffers.
 */
async function computeLOSWithWasm(input: LOSWorkerInput): Promise<LOSWorkerOutput> {
  const {
    grid, bounds, resolution, rx, ry, rz, radar_config, rows, cols, cellArea,
    minRange, maxRange, minElevation, maxElevation,
  } = validateLOSInput(input);

  // azimuth_limited = scan_pattern !== "SAR360" && !!azimuth_range_deg (isInsideAzimuth).
  const range = radar_config.azimuth_range_deg;
  const azimuthLimited = radar_config.scan_pattern !== "SAR360" && !!range;
  let azimuthStart = Number.NaN;
  let azimuthEnd = Number.NaN;
  if (azimuthLimited) {
    // The TS destructures `[start, end]` and compares with JS coercion (string pairs compare
    // lexicographically); the f64 boundary cannot reproduce that, so non-numeric ranges are
    // rejected instead of silently diverging. Missing entries behave as NaN in both engines.
    if (!Array.isArray(range) || !isNumberOrMissing(range[0]) || !isNumberOrMissing(range[1])) {
      throw new RangeError("LOS azimuth range must be null or a [start, end] pair of numbers for the WASM engine");
    }
    azimuthStart = range[0] ?? Number.NaN;
    azimuthEnd = range[1] ?? Number.NaN;
  }

  const wasm = await loadLOSWasm();
  const values = flattenGridForWasm(grid);
  let out: WasmLOSAnalysis;
  try {
    out = wasm.compute_los_analysis(
      values, rows, cols, bounds.min_x, bounds.min_y, resolution, rx, ry, rz,
      minRange, maxRange, minElevation, maxElevation,
      azimuthLimited, azimuthStart, azimuthEnd, LOS_RUNTIME_DEADLINE_MS,
    ) as WasmLOSAnalysis;
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) {
      throw new Error("El motor WebAssembly se quedó sin memoria o falló internamente. Vuelva a intentarlo con un terreno más pequeño.");
    }
    throw error;
  }

  const { cell_states, incidence } = out;
  // Same construction as computeLOS: false/0 everywhere, then SHADOW and VISIBLE cells.
  const shadow_grid: boolean[][] = Array.from({ length: rows }, () => Array(cols).fill(false));
  const quality_grid: number[][] = Array.from({ length: rows }, () => Array(cols).fill(0));
  for (let r = 0; r < rows; r++) {
    const shadowRow = shadow_grid[r]!;
    const qualityRow = quality_grid[r]!;
    const rowOffset = r * cols;
    for (let c = 0; c < cols; c++) {
      const state = cell_states[rowOffset + c];
      if (state === LOSCellState.SHADOW) shadowRow[c] = true;
      else if (state === LOSCellState.VISIBLE) qualityRow[c] = incidence[rowOffset + c]!;
    }
  }

  const shadow_zones = Array.from(out.shadow_zone_cell_counts, (cell_count, index) => ({
    zone_id: index + 1,
    cell_count,
  }));
  const coverage_polygon: Array<[number, number]> = [];
  for (let i = 0; i + 1 < out.coverage_points.length; i += 2) {
    coverage_polygon.push([out.coverage_points[i]!, out.coverage_points[i + 1]!]);
  }
  const { coverage_pct, completeness_pct } = coveragePercentages(
    out.visible_count, out.shadow_count, out.unknown_ray_count,
  );

  return {
    shadow_grid,
    cell_states,
    grid_rows: rows,
    grid_cols: cols,
    resolution,
    quality_grid,
    flat_quality_grid: out.quality,
    quality_model: "geometric-v2",
    flat_projection_grid: out.projection,
    coverage_pct,
    completeness_pct,
    visible_area_m2: out.visible_count * cellArea,
    shadow_zones,
    coverage_polygon: coverage_polygon.slice(0, 100),
    engine_used: "wasm",
  };
}
