import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { serialize } from "node:v8";
import { LOSCellState as State } from "@src/types/api";
import type { Plan, PlanArea, PlanPeriodId, PlanRadar } from "@src/types/plan";
import { createPlanPeriodTerrain, planNetworkLos, planPeriodResult } from "@src/utils/planCalc";
import { losBuffers, storeLos } from "@src/utils/planLosCache";
import { losResponseFromWasm } from "@src/utils/planLos";
import { DEFAULT_QUALITY_POLICY as policy } from "@src/utils/qualityMetrics";
import { planAreaCache } from "@plan-area-cache";

const scenario = process.argv[2];
assert(scenario && /^(control|(?:cold|warm)-(?:4|48))$/.test(scenario));
const warm = !scenario.startsWith("cold");
const vertexCount = scenario === "control" ? 0 : Number(scenario.split("-")[1]);
const [rows, cols, resolution, periodCount] = [536, 680, 2, 9];
const size = rows * cols;
const bounds = { min_x: 0, min_y: 0, min_z: 0, max_z: 1024,
  max_x: (cols - 1) * resolution, max_y: (rows - 1) * resolution };

const area: PlanArea = {
  name: "Área a monitorear",
  vertices: Array.from({ length: vertexCount }, (_, i) => {
    const angle = (i + 0.5) * Math.PI * 2 / vertexCount;
    return { x: bounds.max_x * (0.5 + 0.4 * Math.cos(angle)), y: bounds.max_y * (0.5 + 0.4 * Math.sin(angle)) };
  }),
};
const radars: PlanRadar[] = Array.from({ length: 2 }, (_, i) => ({
  id: `R${i + 1}`, number: i + 1, color: "#aa4444",
  params: { modelId: "test", modelName: "Sintético", scan: null,
    overrides: { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null },
    effective: { min_range_m: 0, max_range_m: 2000, elevation_min_deg: -90, elevation_max_deg: 90,
      h_beam_width_deg: 360, scan_pattern: "SAR360", azimuth_range_deg: null },
  },
}));

function syntheticLos(grid: readonly (readonly number[])[], period: number, radar: number) {
  const states = new Uint8Array(size);
  const quality = new Float32Array(size).fill(-1);
  const projection = new Float32Array(size).fill(NaN);
  let visible = 0;
  let shadow = 0;
  let unknown = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const idx = y * cols + x;
      if (!Number.isFinite(grid[y]![x])) { states[idx] = State.NODATA; continue; }
      const loc = (idx * 73 + radar * 41 + (period + 1) * 13) % 1021;
      const dx = x / cols - 0.5 + 0.21 * Math.cos(radar + 1);
      const dy = y / rows - 0.5 + 0.19 * Math.sin(radar + 1);
      if (dx * dx + dy * dy < 0.06 && loc > 50) {
        states[idx] = State.VISIBLE;
        quality[idx] = loc % 23 === 0 ? NaN : (loc % 101) / 100;
        projection[idx] = loc % 31 === 0 ? NaN : (loc % 97) / 96;
        visible++;
      } else if (loc < 120) {
        states[idx] = State.SHADOW;
        shadow++;
      } else if (loc < 140) {
        states[idx] = State.UNKNOWN_RAY;
        unknown++;
      } else {
        states[idx] = loc < 400 ? State.OUTSIDE_FOV : State.OUT_OF_RANGE;
      }
    }
  }
  return losResponseFromWasm({ cell_states: states, quality, projection, visible_count: visible,
    shadow_count: shadow, unknown_ray_count: unknown }, rows, cols, resolution);
}

const sources = Array.from({ length: periodCount }, (_, period) => {
  const id: PlanPeriodId = `P${period + 1}`;
  const grid = Array.from({ length: rows }, (_, y) => Array.from({ length: cols }, (_, x) =>
    (x > 1 || y > 1) && (x + 13 * y + 19 * period) % 113 === 1 ? NaN : 1000 + ((x + y + period) % 23) / 32));
  const terrain = createPlanPeriodTerrain(grid, {
    format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), gridSha256: "b".repeat(64),
    fileBytes: 1, rows, cols, resolution, bounds,
  }, { terrain_id: `synthetic-${id}`, epoch: period + 1 });
  const dense = radars.map(({ number }, i) => ({ number, result: syntheticLos(grid, period, i) }));
  const los = new Map(dense.map(({ result }, i) => [radars[i]!.id, storeLos(result)]));
  const union = storeLos(planNetworkLos(dense)!);
  assert([...los.values(), union].every((result) => "indices" in result));
  return { id, terrain, los, union };
});

const terrains = new Map(sources.map(({ id, terrain }) => [id, terrain]));
const plan: Plan = {
  name: "Sintético", minedThresholdM: 2, nextPeriodNumber: periodCount + 1, nextRadarNumber: radars.length + 1, radars,
  periods: sources.map(({ id, terrain }) => ({ id, name: id, date: null, terrainRef: terrain.ref,
    areas: vertexCount ? [area] : [],
    placements: radars.map(({ id: radarId }) => ({ radarId,
      placement: { kind: "installed", x: 0, y: 0, installGroundZ: 1000, heightAboveGroundM: 2,
        installedInPeriodId: "P1", azCenterDeg: null, source: "manual" },
    })),
  })),
};
const empty = new Map();
function evaluateBatch(index: number) {
  const metric = index % 2 === 0 ? "INCIDENCE" : "PROJECTION";
  const thresholds = index % 2 === 0 ? policy : { mediumMin: 0.45, highMin: 0.75 };
  return sources.map(({ id, los, union }) => planPeriodResult(plan, id, terrains, los, empty, thresholds, metric, union));
}

function memory() {
  const { rss, arrayBuffers } = process.memoryUsage();
  return { rss, arrayBuffers, peakRss: process.resourceUsage().maxRSS * 1024, maskBytes: planAreaCache?.retainedBytes ?? 0 };
}

for (let i = 0; i < 2; i++) evaluateBatch(i);
if (!warm) planAreaCache?.clear();
globalThis.gc?.();
const before = memory();
const samples: Array<{ wallMs: number; cpuMs: number }> = [];
const outputs = [];
for (let i = 0; i < (warm ? 4 : 1); i++) {
  const started = performance.now();
  const cpuStart = process.cpuUsage();
  outputs.push(evaluateBatch(i));
  const wallMs = performance.now() - started;
  const cpu = process.cpuUsage(cpuStart);
  samples.push({ wallMs, cpuMs: (cpu.user + cpu.system) / 1000 });
}
const after = memory();
globalThis.gc?.();
const afterGc = memory();
for (const figures of outputs) {
  assert(figures.every((result) => result.operationalCount === radars.length &&
    result.union && (result.union.areaUsefulPct !== null) === !!vertexCount));
}
const retainedLosBytes = sources.flatMap(({ los, union }) => [...los.values(), union]).reduce(
  (total, result) => total + losBuffers(result).reduce((bytes, buffer) => bytes + buffer.byteLength, 0), 0);
const digest = createHash("sha256").update(serialize(outputs)).digest("hex");
console.log(JSON.stringify({ scenario, rows, cols, resolution, periodCount, radarCount: radars.length,
  retainedLosBytes, samples, before, after, afterGc, digest }));
