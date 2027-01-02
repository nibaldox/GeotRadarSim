import { runOptimizerInWorker } from "../src/placement/suggestPositions";
import { setLOSPerformanceMode, type LOSPerformanceMode } from "../src/services/losPerformance";
import type { OptimizerJobRequest, OptimizerRadar } from "../src/workers/optimizerWorker";

const violations: string[] = [];
document.addEventListener("securitypolicyviolation", (event) => violations.push(event.violatedDirective));

function request(withPolygon: boolean): OptimizerJobRequest {
  const rows = 193;
  const cols = 257;
  const resolution = 2;
  // Two bowls separated by a ridge, with a data gap in the western bowl.
  const values = Float64Array.from({ length: rows * cols }, (_, i) => {
    const x = (i % cols) * resolution;
    const y = Math.floor(i / cols) * resolution;
    if (80 <= x && x <= 92 && 80 <= y && y <= 100) return NaN;
    if (252 <= x && x <= 260) return 42;
    return 0.0012 * ((x - (x < 256 ? 128 : 384)) ** 2 + 0.6 * (y - 192) ** 2);
  });
  const width = withPolygon ? 100 : 360;
  const radar: OptimizerRadar = {
    min_range_m: 1, max_range_m: 2000, elevation_min_deg: -90, elevation_max_deg: 90,
    h_beam_width_deg: width, scan_pattern: withPolygon ? "RAR" : "SAR360", azimuth_range_deg: null,
  };
  return {
    rows, cols, min_x: 0, min_y: 0, resolution, values,
    radar, azimuthWidthDeg: width, fixed: [], k: 3, candidateSet: "regular_grid",
    objective: withPolygon ? "USEFUL_PROJECTION" : "USEFUL_INCIDENCE",
    policy: { mediumMin: 0.3, highMin: 0.7 },
    minSeparationM: 50, heightAboveGroundM: 2, timeBudgetS: 600,
    ...(withPolygon && {
      aoi: {
        polygon: { vertices: [
          { x: 144, y: 120 }, { x: 368, y: 120 }, { x: 368, y: 264 }, { x: 144, y: 264 },
        ] },
        profile: { rangeMinM: 1, rangeMaxM: 2000, azimuthWidthDeg: width },
      },
    }),
  };
}

async function benchmarkOptimizer(withPolygon: boolean, mode: LOSPerformanceMode) {
  setLOSPerformanceMode(mode);
  const input = request(withPolygon);
  const start = performance.now();
  const outcome = await runOptimizerInWorker(input, { signal: new AbortController().signal });
  const elapsedMs = performance.now() - start;
  if (outcome.status !== "result") throw new Error(JSON.stringify(outcome));
  const { timing, ...figures } = outcome.result;
  return { elapsedMs, timing, figures, violations, hardwareConcurrency: navigator.hardwareConcurrency };
}

Object.assign(window, { benchmarkOptimizer });
