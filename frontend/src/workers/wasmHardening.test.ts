import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ loader: vi.fn(), budget: 5 }));
vi.mock("../wasm/loader", async (original) => ({
  ...(await original<typeof import("../wasm/loader")>()), loadRadarWasm: mocks.loader,
}));
vi.mock("../utils/terrainLimits", async (original) => ({
  ...(await original<typeof import("../utils/terrainLimits")>()),
  get WASM_SENSITIVITY_MASK_BUDGET_BYTES() { return mocks.budget; },
}));

type Handler = (event: MessageEvent) => void | Promise<void>;
async function handlerOf(path: "./losWorker" | "./vectorWorker"): Promise<Handler> {
  vi.resetModules();
  const scope = { onmessage: null as Handler | null, postMessage: () => {} };
  vi.stubGlobal("self", scope);
  await import(path);
  return scope.onmessage!;
}
async function run(handler: Handler, data: unknown) {
  const messages: Record<string, unknown>[] = [];
  vi.stubGlobal("self", { postMessage: (message: Record<string, unknown>) => messages.push(message) });
  await handler({ data } as MessageEvent);
  expect(messages).toHaveLength(1);
  return messages[0]!;
}
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); mocks.budget = 5; });

const terrainKey = { terrain_id: "terrain", epoch: 1 };
const sensitivity = { type: "SENSITIVITY", terrainKey, grid: [[0, 1, 2], [1, 2, 3]], grid_rows: 2, grid_cols: 3,
  resolution: 1, bounds: { min_x: 0, min_y: 0, max_x: 2, max_y: 1 }, observations: [{ analysisId: "a",
    snapshot: { terrainKey, analysisId: "a", sourceAnalysisIds: ["a"], generation: 1,
      radars: [{ radarId: "r", radarModelId: "m", position: { x: 0, y: 0, z: 10 } }] },
    grid_rows: 2, grid_cols: 3, resolution: 1, cell_states: new Uint8Array(6).fill(5) }] };
const los = { grid: sensitivity.grid, bounds: sensitivity.bounds, resolution: 1, radar_position: [0, 0, 10],
  radar_config: { min_range_m: 0, max_range_m: 100, elevation_min_deg: -90, elevation_max_deg: 90, scan_pattern: "SAR360" } };

describe("WASM memory protection", () => {
  it("falls back to the exact TS result before initializing WASM when the mask budget is exceeded", async () => {
    const handler = await handlerOf("./vectorWorker");
    const expected = await run(handler, { ...sensitivity, engine: "ts" });
    const actual = await run(handler, { ...sensitivity, engine: "wasm" });
    expect(actual).toEqual({ ...expected, engine_fallback: "mask-budget" });
    expect(mocks.loader).not.toHaveBeenCalled();
  });
  it("reports size and limit for explicit WASM instead of falling back", async () => {
    const handler = await handlerOf("./vectorWorker");
    const actual = await run(handler, { ...sensitivity, engine: "wasm", engine_explicit: true });
    expect(actual.engine_used).toBe("wasm");
    expect(actual.error).toMatch(/6.*5/);
    expect(actual.engine_fallback).toBeUndefined();
    expect(mocks.loader).not.toHaveBeenCalled();
  });
  it.each([["./losWorker", los], ["./vectorWorker", sensitivity]] as const)("translates a trap in %s without TS retry", async (path, input) => {
    mocks.budget = 6;
    const trap = vi.fn(() => { throw new WebAssembly.RuntimeError("unreachable"); });
    mocks.loader.mockResolvedValue({ sensitivity: trap, compute_los_analysis: trap });
    const handler = await handlerOf(path);
    const actual = await run(handler, { ...input, engine: "wasm", engine_explicit: false });
    expect(actual.engine_used).toBe("wasm");
    expect(actual.error).toMatch(/WebAssembly.*memoria.*internamente/);
    expect(actual.engine_fallback).toBeUndefined();
    expect(trap).toHaveBeenCalledTimes(1);
  });

  it("rejects a terrain above the axis limit before initializing the resident WASM engine", async () => {
    const handler = await handlerOf("./losWorker");
    const actual = await run(handler, {
      ...los, engine: "wasm", terrain_id: "too-wide", job_id: "too-wide-job",
      grid: [new Array(16_385).fill(0)],
    });
    expect(actual).toEqual({
      job_id: "too-wide-job", engine_used: "wasm", error: expect.stringMatching(/LOS grid.*dimension/i),
    });
    expect(mocks.loader).not.toHaveBeenCalled();
  });

  it("constructs one WASM terrain for successive analyses and never calls the one-shot binding", async () => {
    const compute_analysis = vi.fn(() => ({
      cell_states: new Uint8Array(6), quality: new Float32Array(6), projection: new Float32Array(6),
      incidence: new Float64Array(6), visible_count: 0, shadow_count: 0, unknown_ray_count: 0,
      coverage_points: new Float64Array(), shadow_zone_cell_counts: new Uint32Array(),
    }));
    const LosTerrain = vi.fn(function () { return { compute_analysis }; });
    const compute_los_analysis = vi.fn();
    mocks.loader.mockResolvedValue({ LosTerrain, compute_los_analysis });
    const handler = await handlerOf("./losWorker");
    const terrain_id = "resident";
    const first = await run(handler, { ...los, engine: "wasm", terrain_id, job_id: "first" });
    const second = await run(handler, {
      engine: "wasm", terrain_id, job_id: "second", radar_position: [1, 1, 8], radar_config: los.radar_config,
    });
    expect(first).toHaveProperty("terrain_id", terrain_id);
    expect(second).toHaveProperty("terrain_id", terrain_id);
    expect(mocks.loader).toHaveBeenCalledTimes(1);
    expect(LosTerrain).toHaveBeenCalledExactlyOnceWith(new Float64Array([0, 1, 2, 1, 2, 3]), 2, 3, 0, 0, 1);
    expect(compute_analysis).toHaveBeenCalledTimes(2);
    expect(compute_analysis.mock.calls.map((args) => args.slice(0, 3))).toEqual([[0, 0, 10], [1, 1, 8]]);
    expect(compute_los_analysis).not.toHaveBeenCalled();
  });

  it("retries with serial WASM and reports one partition when parallel DEM allocation fails", async () => {
    const cells = 200 * 200;
    const compute_analysis = vi.fn(() => ({
      cell_states: new Uint8Array(cells), quality: new Float32Array(cells), projection: new Float32Array(cells),
      incidence: new Float64Array(cells), visible_count: 0, shadow_count: 0, unknown_ray_count: 0,
      coverage_points: new Float64Array(), shadow_zone_cell_counts: new Uint32Array(),
    }));
    const compute_partition = vi.fn();
    const copy = vi.fn(() => { throw new RangeError("Out of memory"); });
    const LosTerrain = vi.fn(function (values: Float64Array) {
      values.slice = copy;
      return { compute_analysis, compute_partition, free: vi.fn() };
    });
    mocks.loader.mockResolvedValue({ LosTerrain });
    vi.stubGlobal("navigator", { hardwareConcurrency: 24, deviceMemory: 8 });
    vi.stubGlobal("Worker", class {});
    const handler = await handlerOf("./losWorker");

    const result = await run(handler, {
      ...los, engine: "wasm", allow_parallel: true, performance_mode: "max",
      grid: Array.from({ length: 200 }, () => new Array(200).fill(0)),
      bounds: { min_x: 0, min_y: 0, max_x: 199, max_y: 199 },
      radar_config: { ...los.radar_config, max_range_m: 500 },
    });
    expect(result).toMatchObject({ engine_used: "wasm", worker_count: 1 });
    expect(copy).toHaveBeenCalledOnce();
    expect(compute_partition).not.toHaveBeenCalled();
    expect(compute_analysis).toHaveBeenCalledOnce();
  });

  it.each([
    [new Error("domain failure"), /domain failure/, 1],
    [new WebAssembly.RuntimeError("unreachable"), /WebAssembly.*memoria.*internamente/, 0],
  ] as const)("does not confirm a terrain when its first calculation fails (%s)", async (failure, message, freeCalls) => {
    const compute_analysis = vi.fn(() => { throw failure; });
    const free = vi.fn();
    const LosTerrain = vi.fn(function () { return { compute_analysis, free }; });
    mocks.loader.mockResolvedValue({ LosTerrain });
    const handler = await handlerOf("./losWorker");
    const terrain_id = "trap-terrain";
    const actual = await run(handler, { ...los, engine: "wasm", terrain_id, job_id: "trap-job" });
    expect(actual).toEqual({
      job_id: "trap-job", engine_used: "wasm", error: expect.stringMatching(message),
    });
    expect(LosTerrain).toHaveBeenCalledTimes(1);
    expect(compute_analysis).toHaveBeenCalledTimes(1);
    expect(free).toHaveBeenCalledTimes(freeCalls);

    const { radar_position, radar_config } = los;
    const ref = await run(handler, { engine: "wasm", terrain_id, job_id: "reference-job", radar_position, radar_config });
    expect(ref).toEqual({ job_id: "reference-job", engine_used: "wasm", error: expect.any(String) });
    expect(compute_analysis).toHaveBeenCalledTimes(1);
  });
});
