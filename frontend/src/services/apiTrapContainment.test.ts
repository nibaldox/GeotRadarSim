import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "./api";
import { COMPUTE_ENGINE_STORAGE_KEY } from "./computeEngine";
import { clearLocalTerrainCache, getLocalTerrain, saveLocalTerrain } from "./localDataStore";
import { setLOSPerformanceMode } from "./losPerformance";
import { LOSCellState, type LOSRequest, type SensitivityMapResponse, type SensitivityObservation } from "../types/api";
import type { LOSWorkerOutput } from "../workers/losWorker";

class ControlledWorker {
  static instances: ControlledWorker[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  posted: unknown[] = [];
  postMessageError: Error | undefined;
  terminateCalls = 0;
  constructor(readonly url: URL | string) {
    ControlledWorker.instances.push(this);
  }
  postMessage(message: unknown): void {
    if (this.postMessageError) throw this.postMessageError;
    this.posted.push(message);
  }
  terminate(): void {
    this.terminateCalls++;
  }
  emitMessage(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
  emitError(message: string): void {
    this.onerror?.(new ErrorEvent("error", { message }));
  }
  replyToLOS(jobId: string, result: object): void {
    const request = (this.posted as { job_id?: string; terrain_id?: string }[])
      .find((message) => message.job_id === jobId);
    const { engine_used, error, engine_fallback } = result as Partial<LOSWorkerOutput>;
    const confirmedTerrain = engine_used === "wasm" && error === undefined &&
      engine_fallback === undefined ? request?.terrain_id : undefined;
    this.emitMessage({ terrain_id: confirmedTerrain, ...result, job_id: jobId });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  ControlledWorker.instances = [];
  vi.stubGlobal("Worker", ControlledWorker);
  localStorage.clear();
});

afterEach(() => {
  clearLocalTerrainCache();
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const TRAP_MESSAGE = "RuntimeError: unreachable";
const terrainKey = { terrain_id: "terrain-trap-containment", epoch: 3 };

function installSensitivityTerrain(): void {
  saveLocalTerrain({
    metadata: { terrain_id: terrainKey.terrain_id, bounds: { min_x: 0, min_y: 0, min_z: 0, max_x: 4, max_y: 2, max_z: 6 }, resolution: 2, grid_rows: 2, grid_cols: 3 },
    grid: [[1, 2, 3], [4, 5, 6]],
  });
}

function sensitivityObservation(): SensitivityObservation {
  return {
    analysisId: "analysis-trap",
    snapshot: {
      terrainKey,
      analysisId: "analysis-trap",
      sourceAnalysisIds: ["analysis-trap"],
      generation: 1,
      radars: [{ radarId: "radar-trap", radarModelId: "groundprobe-ssr-fx", position: { x: 1, y: 1, z: 9 },
        overrides: { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null } }],
    },
    grid_rows: 2,
    grid_cols: 3,
    resolution: 2,
    cell_states: new Uint8Array(6).fill(LOSCellState.SHADOW),
  };
}

// No VISIBLE cell, so the valid map is all no-data with zero contributors.
const sensitivitySuccess = (): SensitivityMapResponse => ({
  terrainKey,
  sourceAnalysisIds: ["analysis-trap"],
  grid_rows: 2,
  grid_cols: 3,
  resolution: 2,
  flat_sensitivity_grid: new Float32Array(6).fill(Number.NaN),
  observer_count: new Uint16Array(6),
});

type Outcome = "success" | "error message" | "error event";
const outcomes: Outcome[] = ["success", "error message", "error event"];

function finish(worker: ControlledWorker, outcome: Outcome, success: () => unknown): void {
  if (outcome === "success") worker.emitMessage(success());
  else if (outcome === "error message") worker.emitMessage({ error: TRAP_MESSAGE });
  else worker.emitError(TRAP_MESSAGE);
}

function expectContained(worker: ControlledWorker): void {
  expect(worker.terminateCalls).toBe(1);
  expect(worker.onmessage).toBeNull();
  expect(worker.onerror).toBeNull();
  expect(worker.onmessageerror).toBeNull();
}

function losRequest(): LOSRequest {
  installSensitivityTerrain();
  return {
    terrain_id: terrainKey.terrain_id,
    radar_position: { x: 10, y: 10, z: 5 },
    radar_model_id: "groundprobe-ssr-fx",
  };
}

function wasmResult(quality: number, visibleCell = 0) {
  const flat_quality_grid = new Float32Array(6).fill(-1);
  flat_quality_grid[visibleCell] = quality;
  const cell_states = new Uint8Array(6).fill(LOSCellState.SHADOW);
  cell_states[visibleCell] = LOSCellState.VISIBLE;
  return {
    coverage_pct: 100 / 6,
    completeness_pct: 100,
    visible_area_m2: 4,
    coverage_polygon: [],
    shadow_zones: [],
    grid_rows: 2,
    grid_cols: 3,
    resolution: 2,
    flat_quality_grid,
    cell_states,
    engine_used: "wasm",
  } as const;
}

async function completeInitialLOS(request: LOSRequest): Promise<ControlledWorker> {
  const job = await api.runLOSAnalysis(request);
  const worker = ControlledWorker.instances[0]!;
  worker.replyToLOS(job.job_id, wasmResult(0.25));
  expect(await api.getLOSJob(job.job_id)).toMatchObject({ status: "COMPLETED" });
  expect(worker.terminateCalls).toBe(0);
  api.releaseLOSJob(job.job_id);
  return worker;
}

describe("WASM LOS Worker reuse", () => {
  it("reserves the threads for a caller's multi-radar batch", async () => {
    const job = await api.runLOSAnalysis(losRequest(), { parallel: false });
    expect(ControlledWorker.instances[0]!.posted[0]).not.toHaveProperty("allow_parallel");
    api.cancelLOSAnalysis(job.job_id);
  });

  it.each([false, true])("runs successive requests on one Worker (explicit WASM: %s)", async (explicit) => {
    if (explicit) localStorage.setItem(COMPUTE_ENGINE_STORAGE_KEY, "wasm");
    const request = losRequest();
    const first = await api.runLOSAnalysis(request);
    const worker = ControlledWorker.instances[0]!;
    const firstReply = wasmResult(0.25);
    const firstMessage = worker.onmessage!;
    const firstError = worker.onerror!;
    worker.replyToLOS(first.job_id, firstReply);
    const idleError = worker.onerror!;

    const second = await api.runLOSAnalysis({
      ...request,
      radar_position: { x: 13, y: 2, z: 17 },
      range_max_m: 300,
    });
    expect(second.job_id).not.toBe(first.job_id);
    expect(ControlledWorker.instances).toHaveLength(1);
    expect(worker.posted).toHaveLength(2);
    const [postedFirst, postedSecond] = worker.posted;
    const terrain = getLocalTerrain(request.terrain_id)!;
    expect(postedFirst).toMatchObject({
      job_id: first.job_id, terrain_id: request.terrain_id, engine: "wasm", engine_explicit: explicit,
      grid: terrain.grid, bounds: terrain.metadata.bounds, resolution: terrain.metadata.resolution,
      radar_position: [10, 10, 5],
    });
    expect(postedSecond).toEqual({
      job_id: second.job_id, terrain_id: request.terrain_id, engine: "wasm", engine_explicit: explicit,
      allow_parallel: true,
      performance_mode: "auto",
      radar_position: [13, 2, 17], radar_config: expect.objectContaining({ max_range_m: 300 }),
    });

    firstMessage(new MessageEvent("message", { data: { ...firstReply, job_id: first.job_id } }));
    firstError(new ErrorEvent("error", { message: "stale error" }));
    idleError(new ErrorEvent("error", { message: "stale idle error" }));
    worker.replyToLOS(first.job_id, { error: "late reply from the first job" });
    worker.emitMessage(firstReply);
    worker.emitMessage({ ...firstReply, terrain_id: request.terrain_id });
    expect(await api.getLOSJob(second.job_id)).toMatchObject({ status: "PENDING" });
    expect(worker.terminateCalls).toBe(0);
    const secondReply = wasmResult(0.75, 4);
    worker.replyToLOS(second.job_id, secondReply);

    const firstResult = (await api.getLOSJob(first.job_id)).result;
    expect(firstResult).toEqual({
      ...firstReply,
      quality_grid: [[0.25, 0, 0], [0, 0, 0]],
      shadow_grid: [[false, true, true], [true, true, true]],
    });
    expect(await api.getLOSJob(second.job_id)).toMatchObject({
      status: "COMPLETED",
      result: {
        ...secondReply,
        quality_grid: [[0, 0, 0], [0, 0.75, 0]],
        shadow_grid: [[true, true, true], [true, false, true]],
      },
    });
    api.releaseLOSJob(first.job_id);
    api.releaseLOSJob(second.job_id);
  });

  it("applies performance mode changes to the next job on the resident coordinator", async () => {
    const request = losRequest();
    const first = await api.runLOSAnalysis(request);
    const worker = ControlledWorker.instances[0]!;
    setLOSPerformanceMode("eco");
    expect(worker.posted[0]).toMatchObject({ performance_mode: "auto", allow_parallel: true });
    worker.replyToLOS(first.job_id, { ...wasmResult(0.25), worker_count: 4 });
    expect(await api.getLOSJob(first.job_id)).toMatchObject({ status: "COMPLETED", result: { worker_count: 4 } });
    api.releaseLOSJob(first.job_id);

    const next = await api.runLOSAnalysis(request);
    expect(ControlledWorker.instances).toHaveLength(1);
    expect(worker.posted[1]).toMatchObject({ performance_mode: "eco", allow_parallel: true, job_id: next.job_id });
    expect(worker.posted[1]).not.toHaveProperty("grid");
    api.cancelLOSAnalysis(next.job_id);
  });

  it("keeps overlapping LOS jobs independent", async () => {
    const request = losRequest();
    const first = await api.runLOSAnalysis(request);
    const second = await api.runLOSAnalysis({ ...request, radar_position: { x: 3, y: 1, z: 9 } });
    expect(ControlledWorker.instances).toHaveLength(2);
    const [firstWorker, secondWorker] = ControlledWorker.instances;
    expect(firstWorker!.posted[0]).toMatchObject({ allow_parallel: true });
    expect(secondWorker!.posted[0]).not.toHaveProperty("allow_parallel");
    expect(secondWorker!.posted[0]).toMatchObject({
      terrain_id: request.terrain_id,
      grid: getLocalTerrain(request.terrain_id)!.grid,
    });
    secondWorker!.replyToLOS(second.job_id, wasmResult(0.75, 4));
    expect(await api.getLOSJob(first.job_id)).toMatchObject({ status: "PENDING" });

    api.cancelLOSAnalysis(first.job_id);
    expectContained(firstWorker!);
    expect(secondWorker!.terminateCalls).toBe(0);
    expect(await api.getLOSJob(second.job_id)).toMatchObject({ status: "COMPLETED" });
    api.releaseLOSJob(second.job_id);
  });

  it("retains only one terrain Worker when overlapping analyses both complete", async () => {
    const request = losRequest();
    const first = await api.runLOSAnalysis(request);
    const second = await api.runLOSAnalysis(request);
    expect(ControlledWorker.instances).toHaveLength(2);
    const [firstWorker, secondWorker] = ControlledWorker.instances;
    secondWorker!.replyToLOS(second.job_id, wasmResult(0.75, 4));
    firstWorker!.replyToLOS(first.job_id, wasmResult(0.25));
    expect(await api.getLOSJob(first.job_id)).toMatchObject({ status: "COMPLETED" });
    expect(await api.getLOSJob(second.job_id)).toMatchObject({ status: "COMPLETED" });
    expectContained(firstWorker!);
    expect(secondWorker!.terminateCalls).toBe(0);

    const next = await api.runLOSAnalysis(request);
    expect(ControlledWorker.instances).toHaveLength(2);
    expect(secondWorker!.posted[1]).toMatchObject({ job_id: next.job_id, terrain_id: request.terrain_id });
    expect(secondWorker!.posted[1]).not.toHaveProperty("grid");
    api.cancelLOSAnalysis(next.job_id);
    api.releaseLOSJob(first.job_id);
    api.releaseLOSJob(second.job_id);
  });

  it("keeps the idle LOS Worker independent of sensitivity", async () => {
    const request = losRequest();
    const losWorker = await completeInitialLOS(request);
    const sensitivity = await api.runSensitivityAnalysis({ terrainKey, observations: [sensitivityObservation()] });
    expect(ControlledWorker.instances).toHaveLength(2);
    const sensitivityWorker = ControlledWorker.instances[1]!;
    sensitivityWorker.emitMessage({ error: TRAP_MESSAGE });
    expectContained(sensitivityWorker);
    expect(await api.getLOSJob(sensitivity.job_id)).toMatchObject({ status: "FAILED", error: TRAP_MESSAGE });

    const los = await api.runLOSAnalysis(request);
    expect(ControlledWorker.instances).toHaveLength(2);
    losWorker.replyToLOS(los.job_id, wasmResult(0.75, 4));
    expect(await api.getLOSJob(los.job_id)).toMatchObject({ status: "COMPLETED" });
    api.releaseLOSJob(los.job_id);
    api.releaseSensitivityJob(sensitivity.job_id);
  });

  it("expires the idle Worker after 30 seconds", async () => {
    const request = losRequest();
    const worker = await completeInitialLOS(request);
    vi.advanceTimersByTime(29_999);
    expect(worker.terminateCalls).toBe(0);
    vi.advanceTimersByTime(1);
    expectContained(worker);
    const next = await api.runLOSAnalysis(request);
    expect(ControlledWorker.instances).toHaveLength(2);
    api.cancelLOSAnalysis(next.job_id);
  });

  it("discards the idle Worker when terrain changes and posts the new grid", async () => {
    const request = losRequest();
    api.activateTerrain(request.terrain_id);
    const worker = await completeInitialLOS(request);
    const other = await api.generateSynthetic({ size_x: 12, size_y: 8, depth: 2, resolution: 2 });
    api.activateTerrain(other.terrain_id);
    expectContained(worker);
    expect(getLocalTerrain(request.terrain_id)).toBeUndefined();

    const next = await api.runLOSAnalysis({ ...request, terrain_id: other.terrain_id });
    expect(ControlledWorker.instances).toHaveLength(2);
    expect(ControlledWorker.instances[1]!.posted[0]).toMatchObject({
      terrain_id: other.terrain_id,
      grid: getLocalTerrain(other.terrain_id)!.grid,
      resolution: 2,
    });
    api.cancelLOSAnalysis(next.job_id);
  });

  it("reloads an evicted terrain ID when it is registered again with a different grid", async () => {
    const request = losRequest();
    const worker = await completeInitialLOS(request);
    const original = getLocalTerrain(request.terrain_id)!;
    const replacement = { ...original, grid: [[6, 5, 4], [3, 2, 1]] };
    api.releaseTerrain(request.terrain_id);
    saveLocalTerrain(replacement);

    const next = await api.runLOSAnalysis(request);
    expectContained(worker);
    expect(ControlledWorker.instances).toHaveLength(2);
    expect(ControlledWorker.instances[1]!.posted[0]).toMatchObject({
      terrain_id: request.terrain_id,
      grid: replacement.grid,
    });
    api.cancelLOSAnalysis(next.job_id);
  });

  it("keeps an in-flight result from an earlier terrain out of the reusable slot", async () => {
    const request = losRequest();
    api.activateTerrain(request.terrain_id);
    const first = await api.runLOSAnalysis(request);
    const worker = ControlledWorker.instances[0]!;
    const other = await api.generateSynthetic({ size_x: 12, size_y: 8, depth: 2, resolution: 2 });
    api.activateTerrain(other.terrain_id);

    worker.replyToLOS(first.job_id, wasmResult(0.25));
    expect(await api.getLOSJob(first.job_id)).toMatchObject({ status: "COMPLETED" });
    expectContained(worker);
    expect(getLocalTerrain(request.terrain_id)).toBeUndefined();
    api.releaseLOSJob(first.job_id);
  });

  it("discards the idle Worker when its provisional terrain is evicted", async () => {
    const request = losRequest();
    const worker = await completeInitialLOS(request);
    const unrelated = await api.generateSynthetic({ size_x: 12, size_y: 8, depth: 2, resolution: 2 });
    api.releaseTerrain(unrelated.terrain_id);
    expect(worker.terminateCalls).toBe(0);

    api.releaseTerrain(request.terrain_id);
    expect(getLocalTerrain(request.terrain_id)).toBeUndefined();
    expectContained(worker);
  });

  it("discards the idle WASM Worker when LOS switches to TS", async () => {
    const request = losRequest();
    const worker = await completeInitialLOS(request);
    localStorage.setItem(COMPUTE_ENGINE_STORAGE_KEY, "ts");
    const next = await api.runLOSAnalysis(request);
    expectContained(worker);
    expect(ControlledWorker.instances).toHaveLength(2);
    expect(ControlledWorker.instances[1]!.posted[0]).toMatchObject({ engine: "ts", engine_explicit: true });
    api.cancelLOSAnalysis(next.job_id);
  });
});

describe("LOS Worker containment", () => {
  it("accepts a legacy initial reply without caching its Worker", async () => {
    const request = losRequest();
    const job = await api.runLOSAnalysis(request);
    const worker = ControlledWorker.instances[0]!;
    worker.emitMessage({ ...wasmResult(0.25), job_id: job.job_id });
    expect(await api.getLOSJob(job.job_id)).toMatchObject({ status: "COMPLETED" });
    expectContained(worker);
    api.releaseLOSJob(job.job_id);
  });

  it.each([undefined, "different-terrain"])("rejects a reused reply with terrain ID %s", async (terrainId) => {
    const request = losRequest();
    const worker = await completeInitialLOS(request);
    const job = await api.runLOSAnalysis(request);
    worker.emitMessage({ ...wasmResult(0.25), job_id: job.job_id, terrain_id: terrainId });
    expect(await api.getLOSJob(job.job_id)).toMatchObject({ status: "FAILED", error: expect.stringMatching(/terreno/i) });
    expectContained(worker);
    api.releaseLOSJob(job.job_id);
  });

  it.each([
    ["error reply", TRAP_MESSAGE, (worker: ControlledWorker, id: string) => worker.replyToLOS(id, { error: TRAP_MESSAGE })],
    ["error event", TRAP_MESSAGE, (worker: ControlledWorker) => worker.emitError(TRAP_MESSAGE)],
    ["messageerror event", /no se pudo recibir el resultado/i, (worker: ControlledWorker) => worker.onmessageerror?.(new MessageEvent("messageerror"))],
    ["invalid output", /dimensiones/, (worker: ControlledWorker, id: string) => worker.replyToLOS(id, { ...wasmResult(0.25), cell_states: new Uint8Array(1) })],
    ["watchdog timeout", /125\s*segundos/i, () => vi.advanceTimersByTime(125_000)],
  ])("discards a reused Worker after %s", async (_outcome, error, fail) => {
    const request = losRequest();
    const worker = await completeInitialLOS(request);
    const second = await api.runLOSAnalysis(request);
    expect(ControlledWorker.instances).toHaveLength(1);
    const previousMessage = worker.onmessage!;
    fail(worker, second.job_id);
    expect(await api.getLOSJob(second.job_id)).toMatchObject({
      status: "FAILED",
      error: typeof error === "string" ? error : expect.stringMatching(error),
    });
    expectContained(worker);

    const next = await api.runLOSAnalysis(request);
    expect(ControlledWorker.instances).toHaveLength(2);
    previousMessage(new MessageEvent("message", { data: { ...wasmResult(0.5), job_id: second.job_id } }));
    expect(await api.getLOSJob(next.job_id)).toMatchObject({ status: "PENDING" });
    expect(await api.getLOSJob(second.job_id)).toMatchObject({ status: "FAILED" });
    expect(worker.terminateCalls).toBe(1);
    api.releaseLOSJob(second.job_id);
    api.cancelLOSAnalysis(next.job_id);
  });

  it("discards the reused Worker when postMessage throws", async () => {
    const request = losRequest();
    const worker = await completeInitialLOS(request);
    worker.postMessageError = new Error("cannot post");
    const failed = await api.runLOSAnalysis(request);
    expect(failed.status).toBe("FAILED");
    expect(await api.getLOSJob(failed.job_id)).toMatchObject({ status: "FAILED", error: "cannot post" });
    expectContained(worker);

    const next = await api.runLOSAnalysis(request);
    expect(ControlledWorker.instances).toHaveLength(2);
    api.releaseLOSJob(failed.job_id);
    api.cancelLOSAnalysis(next.job_id);
  });

  it("cancels a reused Worker once and ignores its late reply", async () => {
    const request = losRequest();
    const worker = await completeInitialLOS(request);
    const second = await api.runLOSAnalysis(request);
    const previousMessage = worker.onmessage!;
    api.cancelLOSAnalysis(second.job_id);
    api.cancelLOSAnalysis(second.job_id);
    expectContained(worker);

    const next = await api.runLOSAnalysis(request);
    expect(ControlledWorker.instances).toHaveLength(2);
    previousMessage(new MessageEvent("message", { data: { ...wasmResult(0.5), job_id: second.job_id } }));
    await expect(api.getLOSJob(second.job_id)).rejects.toThrow("No se encontró el trabajo.");
    expect(await api.getLOSJob(next.job_id)).toMatchObject({ status: "PENDING" });
    expect(worker.terminateCalls).toBe(1);
    api.cancelLOSAnalysis(next.job_id);
  });

  it.each(["implicit fallback", "explicit TS"])("uses a fresh Worker after a successful %s result", async (scenario) => {
    if (scenario === "explicit TS") localStorage.setItem(COMPUTE_ENGINE_STORAGE_KEY, "ts");
    const request = losRequest();
    const first = await api.runLOSAnalysis(request);
    const worker = ControlledWorker.instances[0]!;
    const fallback = scenario === "implicit fallback" ? { engine_fallback: "WebAssembly unavailable" } : {};
    worker.replyToLOS(first.job_id, { ...wasmResult(0.25), engine_used: "ts", ...fallback });
    expect(await api.getLOSJob(first.job_id)).toMatchObject({ status: "COMPLETED", result: { engine_used: "ts", ...fallback } });
    expectContained(worker);

    const next = await api.runLOSAnalysis(request);
    expect(ControlledWorker.instances).toHaveLength(2);
    expect(ControlledWorker.instances[1]!.posted[0]).toHaveProperty("grid");
    api.releaseLOSJob(first.job_id);
    api.cancelLOSAnalysis(next.job_id);
  });
});

describe("sensitivity Worker containment", () => {
  for (const outcome of outcomes) {
    it(`terminates the sensitivity Worker after ${outcome} and starts the next job on a new Worker`, async () => {
      installSensitivityTerrain();
      const request = { terrainKey, observations: [sensitivityObservation()] };
      const first = await api.runSensitivityAnalysis(request);
      const firstWorker = ControlledWorker.instances[0]!;
      expect(firstWorker.terminateCalls).toBe(0);

      finish(firstWorker, outcome, sensitivitySuccess);

      const status = await api.getLOSJob(first.job_id);
      expect(status.status).toBe(outcome === "success" ? "COMPLETED" : "FAILED");
      if (outcome !== "success") expect(status.error).toBe(TRAP_MESSAGE);
      expectContained(firstWorker);
      expect(firstWorker.posted).toHaveLength(1);

      const second = await api.runSensitivityAnalysis(request);
      expect(ControlledWorker.instances).toHaveLength(2);
      const secondWorker = ControlledWorker.instances[1]!;
      expect(secondWorker).not.toBe(firstWorker);
      finish(secondWorker, "success", sensitivitySuccess);
      expect((await api.getLOSJob(second.job_id)).status).toBe("COMPLETED");
      expectContained(secondWorker);
      expect(firstWorker.terminateCalls).toBe(1);

      api.releaseSensitivityJob(first.job_id);
      api.releaseSensitivityJob(second.job_id);
    });
  }

  it("terminates the sensitivity Worker when its output fails main-thread validation", async () => {
    installSensitivityTerrain();
    const job = await api.runSensitivityAnalysis({ terrainKey, observations: [sensitivityObservation()] });
    const worker = ControlledWorker.instances[0]!;
    worker.emitMessage({ ...sensitivitySuccess(), observer_count: new Uint16Array(6).fill(1) });
    expect((await api.getLOSJob(job.job_id)).status).toBe("FAILED");
    expectContained(worker);
    api.releaseSensitivityJob(job.job_id);
  });
});
