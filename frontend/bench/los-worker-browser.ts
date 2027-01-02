import { activateTerrain, getLOSJob, getTerrainGrid, loadSampleTerrain, releaseLOSJob, runLOSAnalysis } from "../src/services/api";
import type { LOSResponse } from "../src/types/api";

async function hashGrid(grid: Float32Array | undefined, cells: number): Promise<string> {
  if (!(grid instanceof Float32Array) || grid.length !== cells) throw new Error("Missing flat LOS grid");
  const hash = await crypto.subtle.digest("SHA-256", grid.slice());
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function encodeBytes(bytes: Uint8Array): string {
  const chunks = [];
  for (let index = 0; index < bytes.length; index += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(index, index + 8192)));
  }
  return btoa(chunks.join(""));
}

function losBytes(result: LOSResponse): Record<string, Uint8Array> {
  function view(array: ArrayBufferView): Uint8Array {
    return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  }
  if (!result.flat_quality_grid || !result.flat_projection_grid) throw new Error("Missing LOS indices");
  return {
    cell_states: result.cell_states,
    quality: view(result.flat_quality_grid),
    projection: view(result.flat_projection_grid),
    coverage_polygon: view(Float64Array.from(result.coverage_polygon.flat())),
    shadow_zones: view(Uint32Array.from(result.shadow_zones.flatMap(({ zone_id, cell_count }) => [zone_id, cell_count]))),
  };
}

interface BenchmarkHooks {
  beforeAnalyses?: () => Promise<void>;
  afterAnalyses?: () => Promise<void>;
  setMode?: (mode: "auto" | "eco" | "max") => void;
  getMode?: () => string;
}

const hooks: BenchmarkHooks = {};

async function benchmarkLOS(repetitions: number, maxRange?: number, compareAllBytes = false, mode?: "auto" | "eco" | "max") {
  if (mode !== undefined) {
    hooks.setMode?.(mode);
    if (hooks.getMode?.() !== mode) throw new Error(`Could not set LOS performance mode to ${mode}`);
  }
  const terrain = await loadSampleTerrain(2);
  activateTerrain(terrain.terrain_id);
  const { grid } = await getTerrainGrid(terrain.terrain_id);
  const col = 536;
  const row = 366;
  const ground = grid[row]?.[col];
  if (ground === undefined || !Number.isFinite(ground)) throw new Error("Missing elevation at the sample radar");
  const request = {
    terrain_id: terrain.terrain_id,
    radar_model_id: "groundprobe-ssr-fx",
    radar_position: {
      x: terrain.bounds.min_x + col * terrain.resolution,
      y: terrain.bounds.min_y + row * terrain.resolution,
      z: ground + 2,
    },
    az_center_deg: -117,
    az_width_deg: 150,
    range_max_m: maxRange,
  };
  const times: number[] = [];
  const workerCounts: number[] = [];
  let firstStates: Uint8Array | undefined;
  let firstSummary: string | undefined;
  let firstBytes: Record<string, Uint8Array> | undefined;

  const posts: Array<{ dem: boolean; ms: number }> = [];
  const postMessage = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
    const input = args[0] as { radar_position?: unknown; grid?: unknown } | null;
    if (!Array.isArray(input?.radar_position)) {
      Reflect.apply(postMessage, this, args);
      return;
    }
    const dem = Array.isArray(input.grid);
    const start = performance.now();
    Reflect.apply(postMessage, this, args);
    posts.push({ dem, ms: performance.now() - start });
  };

  try {
    await hooks.beforeAnalyses?.();
    for (let run = 0; run <= repetitions; run++) {
      const start = performance.now();
      const { job_id } = await runLOSAnalysis(request);
      let job = await getLOSJob(job_id);
      while (job.status === "PENDING") {
        await new Promise((resolve) => setTimeout(resolve, 5));
        job = await getLOSJob(job_id);
      }
      times.push(performance.now() - start);

      const result = job.result as LOSResponse | undefined;
      if (job.status !== "COMPLETED" || !result || result.engine_used !== "wasm" || result.engine_fallback) {
        throw new Error(`Unexpected LOS result at run ${run + 1}: ${job.status} ${job.error ?? result?.engine_used ?? ""}`);
      }
      if (mode !== undefined) {
        const count = (result as LOSResponse & { worker_count?: number }).worker_count;
        if (count === undefined || !Number.isInteger(count) || count < 1) throw new Error("Missing LOS worker count");
        workerCounts.push(count);
      }
      if (posts.length !== run + 1) throw new Error(`Expected one LOS worker post at run ${run + 1}`);

      const states = result.cell_states;
      if (!(states instanceof Uint8Array) || states.length !== terrain.grid_rows * terrain.grid_cols ||
          result.quality_grid?.length !== terrain.grid_rows || result.shadow_grid.length !== terrain.grid_rows) {
        throw new Error("Unexpected LOS result dimensions");
      }
      const [qualityHash, projectionHash] = await Promise.all([
        hashGrid(result.flat_quality_grid, states.length),
        hashGrid(result.flat_projection_grid, states.length),
      ]);
      const summary = JSON.stringify({
        coverage_pct: result.coverage_pct,
        completeness_pct: result.completeness_pct,
        visible_area_m2: result.visible_area_m2,
        rows: result.grid_rows,
        cols: result.grid_cols,
        resolution_m: result.resolution,
        quality_grid_sha256: qualityHash,
        projection_grid_sha256: projectionHash,
        ...(compareAllBytes && { quality_model: result.quality_model }),
        coverage_polygon: result.coverage_polygon,
        shadow_zones: result.shadow_zones,
      });
      if (firstStates && (firstSummary !== summary || firstStates.some((state, index) => state !== states[index]))) {
        throw new Error(`LOS output changed at run ${run + 1}`);
      }
      firstStates ??= states;
      firstSummary ??= summary;
      if (compareAllBytes) {
        const bytes = losBytes(result);
        if (hooks.beforeAnalyses) {
          const quality = new Float64Array(states.length);
          for (const [index, row] of result.quality_grid!.entries()) {
            if (row.length !== result.grid_cols) throw new Error("Invalid quality grid row width");
            quality.set(row, index * result.grid_cols);
          }
          bytes.quality_grid_f64 = new Uint8Array(quality.buffer);
        }
        firstBytes ??= bytes;
        for (const [name, current] of Object.entries(bytes)) {
          const first = firstBytes[name]!;
          if (current.length !== first.length || current.some((byte, index) => byte !== first[index])) {
            throw new Error(`LOS ${name} bytes changed at run ${run + 1}`);
          }
        }
      }
      releaseLOSJob(job_id);
    }
    await hooks.afterAnalyses?.();
  } finally {
    Worker.prototype.postMessage = postMessage;
  }

  // Byte encoding and cross-session comparisons run outside the timed calls.
  if (!firstStates || firstSummary === undefined) throw new Error("No LOS result");
  const binaryOutputs = firstBytes && Object.fromEntries(
    Object.entries(firstBytes).map(([name, bytes]) => [name, encodeBytes(bytes)]),
  );
  return {
    radar: {
      model: request.radar_model_id,
      position: request.radar_position,
      azimuth: [168, -42],
      range_max_m: maxRange ?? 2500,
    },
    first_ms: times[0],
    repeated_ms: times.slice(1),
    posts,
    ...(mode !== undefined && { worker_counts_by_analysis: workerCounts }),
    summary: JSON.parse(firstSummary),
    states_base64: binaryOutputs?.cell_states ?? encodeBytes(firstStates),
    ...(binaryOutputs && { binary_outputs: binaryOutputs }),
  };
}

Object.assign(window, { benchmarkLOS, benchmarkLOSHooks: hooks });
