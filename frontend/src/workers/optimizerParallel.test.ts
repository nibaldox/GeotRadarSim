// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { optimizeCoarse } from "../utils/optimizer/optimize";
import { sampleTerrainAtCoordinates } from "../utils/terrainSample";
import { DEFAULT_QUALITY_POLICY } from "../utils/qualityMetrics";
import { flattenGridForWasm, loadRadarWasm } from "../wasm/loader";
import { optimizerWorkerCount } from "./optimizerParallel";
import { createOptimizerScorer, type OptimizerBatch, type OptimizerReply } from "./optimizerScoring";
import {
  radarWithAzimuthCenter, runOptimizerJobParallel, wasmLos, type OptimizerJobProgress, type OptimizerJobRequest,
  type OptimizerRadar,
} from "./optimizerWorker";

const { createWorker, revoke } = vi.hoisted(() => ({ createWorker: vi.fn(), revoke: vi.fn() }));
vi.mock("../services/moduleWorker", () => ({ createModuleWorker: createWorker, revokeModuleWorkerBootstrap: revoke }));

let wasm: Awaited<ReturnType<typeof loadRadarWasm>>;
const radar: OptimizerRadar = {
  min_range_m: 0, max_range_m: 500, elevation_min_deg: -90, elevation_max_deg: 90,
  h_beam_width_deg: 360, scan_pattern: "SAR360", azimuth_range_deg: null,
};
function request(overrides: Partial<OptimizerJobRequest> = {}): OptimizerJobRequest {
  const rows = 71;
  const cols = 79;
  const values = Float64Array.from({ length: rows * cols }, (_, index) => {
    const x = index % cols;
    const y = Math.floor(index / cols);
    if (y === 31 && x >= 28 && x <= 33) return NaN;
    return x === 46 ? 8 : 0.003 * ((x - 39) ** 2 + (y - 31) ** 2);
  });
  const excludedNodes = Uint8Array.from(values, (_, index) => Number(index % cols < 11));
  return {
    values, rows, cols, min_x: 0, min_y: 0, resolution: 1, radar, azimuthWidthDeg: 360,
    fixed: [{ position: { x: 39, y: 3, z: 4 }, radar: { ...radar, max_range_m: 32 } }],
    k: 3, objective: "VISIBLE_AREA", policy: DEFAULT_QUALITY_POLICY, candidateSet: "regular_grid",
    minSeparationM: 6, heightAboveGroundM: 2, timeBudgetS: 600, performanceMode: "max", excludedNodes,
    ...overrides,
  };
}

const aoi = {
  polygon: { vertices: [{ x: 20, y: 12 }, { x: 61, y: 12 }, { x: 61, y: 57 }, { x: 20, y: 57 }] },
  profile: { rangeMinM: 0, rangeMaxM: 500, azimuthWidthDeg: 75 },
};

type Failure = "startup" | "post" | "incomplete" | "deadline" | "silent";
class Child {
  onmessage: ((event: { data: OptimizerReply }) => void) | null = null;
  onmessageerror = null;
  onerror = null;
  terminate = vi.fn();
  batch!: OptimizerBatch;
  constructor(readonly failure?: Failure) {}

  postMessage(message: OptimizerBatch, transfer: ArrayBuffer[]) {
    if (this.failure === "post") throw new Error("Could not transfer DEM");
    this.batch = structuredClone(message, { transfer });
    expect(message.terrain.values.byteLength).toBe(0);
    if (this.failure === "silent") return;
    queueMicrotask(() => {
      if (!this.onmessage) return;
      if (this.failure === "deadline") return this.onmessage({ data: { error: "deadline" } });
      const scorer = createOptimizerScorer(wasm, this.batch.terrain);
      try {
        for (const [i, { radar, index }] of this.batch.tasks.entries()) {
          if (!this.onmessage) break;
          const score = scorer.score(radar);
          if (this.failure === "incomplete" && i === 1) {
            this.onmessage({ data: { index, score: { ...score, visible: new Uint32Array() } } });
            break;
          }
          this.onmessage({ data: { index, score } });
        }
      } finally {
        scorer.dispose();
      }
    });
  }
}

const children: Child[] = [];
function configure(failure?: Failure) {
  createWorker.mockImplementation(() => {
    if (failure === "startup") throw new Error("Nested workers unavailable");
    const child = new Child(failure);
    children.push(child);
    return child;
  });
}

beforeAll(async () => { wasm = await loadRadarWasm(); });
beforeEach(() => {
  vi.stubGlobal("navigator", { hardwareConcurrency: 16, deviceMemory: 8 });
  vi.stubGlobal("Worker", class {});
  configure();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  children.length = 0;
});

const now = () => 0;
function reference(input: OptimizerJobRequest) {
  // Full DEM and original AOI mask, without compact scoring or worker scheduling.
  const grid = Array.from({ length: input.rows }, (_, r) =>
    Array.from(input.values.subarray(r * input.cols, (r + 1) * input.cols)));
  return optimizeCoarse({
    ...input,
    source: { grid, bounds: input, resolution: input.resolution },
    fixed: input.fixed.map((entry) => entry.position),
    sampleCoarseSurface: (coarse, x, y) => sampleTerrainAtCoordinates(coarse.grid, coarse.bounds, coarse.resolution, x, y),
    los: ({ grid: coarse, subject, position, azimuthCenterDeg }) => {
      const effective = subject.kind === "fixed" ? input.fixed[subject.index]!.radar
        : azimuthCenterDeg === undefined ? input.radar : radarWithAzimuthCenter(input.radar, azimuthCenterDeg, input.azimuthWidthDeg);
      return wasmLos(wasm, flattenGridForWasm(coarse.grid), {
        ...coarse.bounds, rows: coarse.grid.length, cols: coarse.grid[0]!.length, resolution: coarse.resolution,
      }, position, effective, 120_000);
    },
  });
}
function runWithOneSecondCalibration(input: OptimizerJobRequest) {
  let time = 0;
  class TimedTerrain extends wasm.LosTerrain {
    override compute_plan_partition(...args: Parameters<InstanceType<typeof wasm.LosTerrain>["compute_plan_partition"]>) {
      time = 1000;
      return super.compute_plan_partition(...args);
    }
  }
  return runOptimizerJobParallel(input, {
    wasm: { ...wasm, LosTerrain: TimedTerrain }, now: () => time,
  });
}

function expectReleased() {
  expect(revoke).toHaveBeenCalledTimes(children.length);
  for (const child of children) {
    expect(child.terminate).toHaveBeenCalledTimes(1);
    expect(child.onmessage).toBeNull();
    expect(child.onerror).toBeNull();
    expect(child.onmessageerror).toBeNull();
  }
}

describe("coarse candidate workers", () => {
  it("budgets the coordinator, hardware, useful work and memory in every mode", () => {
    const terrain = { rows: 200, cols: 200, resolution: 1 };
    expect(optimizerWorkerCount(terrain, 160, 500, 360, "max")).toBe(12);
    expect(optimizerWorkerCount(terrain, 160, 500, 360, "auto")).toBe(8);
    expect(optimizerWorkerCount(terrain, 160, 500, 360, "eco")).toBe(2);
    expect(optimizerWorkerCount(terrain, 160, 3, 360, "max")).toBe(1);
    expect(optimizerWorkerCount({ ...terrain, targets: 10 }, 160, 500, 360, "max")).toBe(1);
    expect(optimizerWorkerCount(terrain, 0, 500, 360, "max")).toBe(1);
    vi.stubGlobal("navigator", { hardwareConcurrency: 32, deviceMemory: 2 });
    expect(optimizerWorkerCount(terrain, 160, 500, 360, "max")).toBe(1);
  });

  it.each(["VISIBLE_AREA", "USEFUL_INCIDENCE", "USEFUL_PROJECTION"] as const)(
    "preserves all scores, masks, orientation, fixed order and greedy ties with compact AOI (%s)", async (objective) => {
      const input = request({ objective, aoi, azimuthWidthDeg: 75 });
      const progress: OptimizerJobProgress[] = [];
      const out = await runOptimizerJobParallel(input, { wasm, now, onProgress: (p) => progress.push(p) });
      expect(out.coarse).toEqual(reference(input));
      expect(children.length).toBeGreaterThan(0);
      expect(out.timing.workers).toBe(children.length + 1);
      const count = out.coarse!.aoi!.coarseCellCount;
      expect(count).toBe(42 * 46 - 6);
      for (const { batch } of children) {
        expect(batch.terrain.targets?.length).toBe(count);
        expect(batch.terrain.values).toEqual(input.values);
        expect(batch.tasks.length).toBeGreaterThan(1);
        expect(batch.terrain.expiresAt).toBe(children[0]!.batch.terrain.expiresAt);
      }
      const total = input.fixed.length + out.coarse!.candidates.length;
      expect(progress.slice(1).map((p) => p.done)).toEqual(Array.from({ length: total }, (_, i) => i + 1));
      expect(progress[progress.length - 1]).toMatchObject({ total, bestValue: Math.max(...out.coarse!.candidateValues) });
      expectReleased();
    },
  );

  it("assigns one resident DEM per worker and resolves exact ties by the original index", async () => {
    const input = request({ fixed: [] });
    input.values.fill(0);
    const out = await runOptimizerJobParallel(input, { wasm, now });
    expect(out.timing.workers).toBe(12);
    expect(out.coarse).toEqual(reference(input));
    expect(out.coarse!.greedy!.selected[0]).toBe(0);
    expect(children).toHaveLength(11);
    expectReleased();
  });

  it.each(["startup", "post", "incomplete"] as const)("retries only unfinished tasks on %s failure", async (failure) => {
    configure(failure);
    const input = request({ performanceMode: "eco" });
    const progress: OptimizerJobProgress[] = [];
    const out = await runOptimizerJobParallel(input, { wasm, now, onProgress: (p) => progress.push(p) });
    expect(out.coarse).toEqual(reference(input));
    expect(createWorker).toHaveBeenCalledTimes(1);
    expect(out.timing.workers).toBe(failure === "incomplete" ? 2 : 1);
    expect(progress.length).toBe(out.coarse!.candidates.length + input.fixed.length + 1);
    expectReleased();
  });

  it.each(["deadline", "silent"] as const)("publishes no partial result for a %s worker", async (failure) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    configure(failure);
    const pending = runOptimizerJobParallel(request({ timeBudgetS: 5, performanceMode: "eco" }), { wasm, now });
    await vi.advanceTimersByTimeAsync(5_001);
    expect(await pending).toMatchObject({ status: "BUDGET_EXCEEDED", coarse: null });
    expect(children).toHaveLength(1);
    expectReleased();
  });

  it("recomputes worker capacity as coarsening shrinks both grid dimensions and ray lengths", async () => {
    const input = request({
      rows: 200, cols: 200, values: new Float64Array(40_000), excludedNodes: undefined,
      fixed: [], k: 4, minSeparationM: 20, performanceMode: "max", timeBudgetS: 5.2,
    });
    // 1 s spent + 4 s for verification. At f=2 only two workers fit, so two
    // coarse waves require 0.25 s. At f=3 four serial LOS fit in the remaining 0.2 s.
    const out = await runWithOneSecondCalibration(input);
    expect(out.reduced.coarse_factor).toEqual({ from: 1, to: 3 });
    expect(out.timing.workers).toBe(1);
    const n = out.coarse!.candidates.length;
    expect(out.timing.estimated_s).toBeCloseTo(1 + n + n / 27, 10);
    expect(createWorker).not.toHaveBeenCalled();
  });

  it("uses the new AOI identity after budget-driven grid reduction", async () => {
    const input = request({
      rows: 200, cols: 200, values: new Float64Array(40_000), excludedNodes: undefined,
      k: 4, fixed: Array.from({ length: 6 }, (_, i) => ({ position: { x: 10 + i, y: 10, z: 2 }, radar })),
      minSeparationM: 20, performanceMode: "eco", timeBudgetS: 6,
      aoi: {
        polygon: { vertices: [{ x: 12, y: 12 }, { x: 187, y: 12 }, { x: 187, y: 187 }, { x: 12, y: 187 }] },
        profile: { ...aoi.profile, azimuthWidthDeg: 360 },
      },
    });
    const out = await runWithOneSecondCalibration(input);
    expect(out.reduced.coarse_factor).toEqual({ from: 1, to: 2 });
    expect(out.coarse!.aoi!.coarseCellCount).toBe(88 * 88);
    expect(out.timing.workers).toBe(2);
    expect(children).toHaveLength(1);
    expect(children[0]!.batch.terrain.values.length).toBe(10_000);
    expectReleased();
  });

  it("does not launch helpers for a single candidate or no eligible position", async () => {
    const input = request({ fixed: [], k: 1, minSeparationM: 500 });
    const one = await runOptimizerJobParallel(input, { wasm, now });
    expect(one.coarse?.candidates).toHaveLength(1);
    input.excludedNodes!.fill(1);
    const empty = await runOptimizerJobParallel(input, { wasm, now });
    expect(empty.status).toBe("NO_CANDIDATES");
    expect(createWorker).not.toHaveBeenCalled();
  });
});
