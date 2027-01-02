import { afterEach, describe, expect, it, vi } from "vitest";
import type { LOSPerformanceMode } from "../services/losPerformance";
import type { PlanPeriodId } from "../types/plan";
import { loadRadarWasm } from "../wasm/loader";
import type { LosTerrain } from "../wasm/pkg/radar_wasm";
import { LOSPartitionPool, losTimeNow, type LOSPartitionRequest } from "./losParallel";
import { runPlanWorkerJob, type PlanWorkerMessage, type PlanWorkerRequest } from "./planWorker";

const { createWorker, revokeBootstrap } = vi.hoisted(() => ({ createWorker: vi.fn(), revokeBootstrap: vi.fn() }));
vi.mock("../services/moduleWorker", () => ({
  createModuleWorker: createWorker,
  revokeModuleWorkerBootstrap: revokeBootstrap,
}));

function request(periodId: PlanPeriodId, performanceMode: LOSPerformanceMode, changed = false): PlanWorkerRequest {
  const rows = changed ? 260 : 250;
  const cols = 400;
  const values = Float64Array.from({ length: rows * cols }, (_, index) => {
    const x = index % cols;
    if (x > 70 && x % 9 === 0) return NaN;
    return x === 47 ? (changed ? 40 : 10) : 0;
  });
  const radar = {
    min_range_m: 0, max_range_m: 1_200, elevation_min_deg: -90, elevation_max_deg: 90,
    h_beam_width_deg: 360, scan_pattern: "SAR360" as const, azimuth_range_deg: null,
  };
  return {
    type: "evaluate", periodId, performanceMode, runId: `run-${periodId}`, values, rows, cols,
    min_x: 0, min_y: 0, resolution: 1, jobs: [{ radarId: "R1", x: 28, y: 32, z: 6, radar }],
  };
}

async function fixture(failure?: "error" | "missing" | "silent") {
  const wasm = await loadRadarWasm();
  vi.stubGlobal("navigator", { hardwareConcurrency: 16, deviceMemory: 8 });
  vi.stubGlobal("Worker", class {});
  class PartitionWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror = null;
    onmessageerror = null;
    requests: LOSPartitionRequest[] = [];
    private terrain?: LosTerrain;
    terminate = vi.fn(() => { this.terrain?.free(); });

    postMessage(sent: LOSPartitionRequest, transfer: ArrayBuffer[]): void {
      const data = structuredClone(sent, { transfer });
      this.requests.push(data);
      queueMicrotask(() => {
        if (!this.onmessage) return;
        if (failure === "silent") return;
        if (failure === "missing" && data.index === 2) {
          this.onmessage({ data: { cell_states: new Uint8Array(1) } });
          return;
        }
        if (failure === "error") {
          this.onmessage({ data: { error: "Child WASM unavailable" } });
          return;
        }
        if (data.values) {
          this.terrain?.free();
          this.terrain = new wasm.LosTerrain(data.values, ...data.grid);
        }
        this.onmessage({ data: this.terrain!.compute_plan_partition(
          ...data.radar, data.index, data.count, data.expiresAt, data.deadline,
        ) });
      });
    }
  }
  const children: PartitionWorker[] = [];
  createWorker.mockImplementation(() => {
    const child = new PartitionWorker();
    children.push(child);
    return child;
  });
  const run = async (input: PlanWorkerRequest, pool?: LOSPartitionPool) => {
    const messages: PlanWorkerMessage[] = [];
    const partitions = pool ?? new LOSPartitionPool();
    try {
      await runPlanWorkerJob(input, (message) => messages.push(message), async () => wasm, partitions);
    } finally {
      if (!pool) partitions.dispose();
    }
    expect(messages.map(({ type }) => type)).toEqual([...input.jobs.flatMap(() => ["los", "progress"]), "done"]);
    expect(messages.filter(({ type }) => type === "progress")).toEqual(input.jobs.map((_, i) => ({
      type: "progress", runId: input.runId, done: i + 1, total: input.jobs.length,
    })));
    return messages.filter((message) => message.type === "los");
  };
  return { children, run };
}

function numericalLos(message: Extract<PlanWorkerMessage, { type: "los" }>) {
  const bytes = (values: Float32Array) => new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
  return {
    cellStates: message.cell_states,
    quality: bytes(message.quality),
    projection: bytes(message.projection),
    counts: [message.visible_count, message.shadow_count, message.unknown_ray_count],
  };
}

function expectSameLos(
  actual: Extract<PlanWorkerMessage, { type: "los" }>, expected: Extract<PlanWorkerMessage, { type: "los" }>,
): void {
  const a = numericalLos(actual);
  const b = numericalLos(expected);
  expect(a.counts).toEqual(b.counts);
  for (const layer of ["cellStates", "quality", "projection"] as const) {
    expect(a[layer].length, layer).toBe(b[layer].length);
    expect(a[layer].every((byte, index) => byte === b[layer][index]), layer).toBe(true);
  }
}

afterEach(() => {
  createWorker.mockReset();
  revokeBootstrap.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("LOS paralelo del plan", () => {
  it.each([["eco", 2], ["auto", 8], ["max", 12]] as const)(
    "usa %s con %i particiones y conserva los LOS bit a bit",
    async (mode, count) => {
      const { children, run } = await fixture();
      vi.stubGlobal("navigator", { hardwareConcurrency: 1, deviceMemory: 8 });
      const [serial] = await run(request("P1", mode));
      expect(children).toHaveLength(0);
      vi.stubGlobal("navigator", { hardwareConcurrency: 16, deviceMemory: 8 });
      const wasm = await loadRadarWasm();
      const copy = vi.spyOn(wasm.LosTerrain.prototype, "copy_elevations");
      const input = request("P1", mode);
      const [parallel] = await run(input);
      expect(input.values.byteLength).toBe(0);
      expect(copy).not.toHaveBeenCalled();
      expect(children.every(child => child.requests[0]?.output === "plan")).toBe(true);
      expect(parallel!.partitionsUsed).toBe(count);
      expectSameLos(parallel!, serial!);
      expect(children).toHaveLength(count - 1);
      for (const child of children) expect(child.terminate).toHaveBeenCalledOnce();
      expect(revokeBootstrap).toHaveBeenCalledTimes(count - 1);
    },
  );

  it("reutiliza los hijos y les entrega el DEM nuevo al cambiar de período", async () => {
    const { children, run } = await fixture();
    const pool = new LOSPartitionPool();
    const first = request("P1", "eco");
    try {
      const [original] = await run({ ...first, jobs: [...first.jobs, { ...first.jobs[0]!, radarId: "R2", y: 35 }] }, pool);
      const [next] = await run(request("P2", "eco", true), pool);
      expect(children).toHaveLength(1);
      expect(children[0]!.requests.map(({ values }) => values?.length)).toEqual([100_000, undefined, 104_000]);
      expect(children[0]!.requests[0]!.values?.[47]).toBe(10);
      expect(children[0]!.requests[2]!.values?.[47]).toBe(40);
      expect(next!.partitionsUsed).toBe(2);
      expect(next!.cell_states.length).not.toBe(original!.cell_states.length);
      vi.stubGlobal("navigator", { hardwareConcurrency: 1, deviceMemory: 8 });
      const [serial] = await run(request("P2", "eco", true));
      expectSameLos(next!, serial!);
    } finally {
      pool.dispose();
    }
    expect(children[0]!.terminate).toHaveBeenCalledOnce();
  });

  it.each(["error", "missing"] as const)("recupera el LOS serial ante un fallo parcial (%s) y libera los hijos", async (failure) => {
    const { children, run } = await fixture(failure);
    const wasm = await loadRadarWasm();
    const compact = vi.spyOn(wasm.LosTerrain.prototype, "compute_plan_partition");
    const [recovered] = await run(request("P1", "auto"));
    const fallback = compact.mock.calls[compact.mock.calls.length - 1]!;
    expect(fallback.slice(-4)).toEqual([0, 1, children[0]!.requests[0]!.expiresAt, 120_000]);
    expect(children).toHaveLength(7);
    for (const child of children) expect(child.terminate).toHaveBeenCalledOnce();
    expect(recovered!.partitionsUsed).toBe(1);
    vi.stubGlobal("navigator", { hardwareConcurrency: 1, deviceMemory: 8 });
    const [serial] = await run(request("P1", "auto"));
    expectSameLos(recovered!, serial!);
  });

  it("no publica resultados parciales si un hijo no responde a tiempo", async () => {
    const { children } = await fixture("silent");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pool = new LOSPartitionPool();
    const messages: PlanWorkerMessage[] = [];
    const job = runPlanWorkerJob(request("P1", "eco"), (message) => messages.push(message), loadRadarWasm, pool);
    await vi.runAllTimersAsync();
    await job;
    expect(messages).toEqual([expect.objectContaining({ type: "error", code: "TIMEOUT" })]);
    expect(children[0]!.terminate).toHaveBeenCalledOnce();
  });

  it("reutiliza un solo DEM en serie, conserva las cifras del visor y libera el terreno", async () => {
    const { run } = await fixture();
    const wasm = await loadRadarWasm();
    const free = vi.spyOn(wasm.LosTerrain.prototype, "free");
    const compact = vi.spyOn(wasm.LosTerrain.prototype, "compute_plan_partition");
    vi.stubGlobal("navigator", { hardwareConcurrency: 1 });
    const input = request("P1", "auto");
    const [first] = await run({ ...input, jobs: [...input.jobs, { ...input.jobs[0]!, radarId: "R2", y: 35 }] });
    expect(compact).toHaveBeenCalledTimes(2);
    expect(compact.mock.contexts[0]).toBeInstanceOf(wasm.LosTerrain);
    expect(compact.mock.contexts[0]).toBe(compact.mock.contexts[1]);
    expect(free).toHaveBeenCalledOnce();
    for (const result of compact.mock.results) {
      expect(Object.keys(result.value).sort()).toEqual(["cell_states", "projection", "quality"]);
    }
    const full = wasm.compute_los_analysis(input.values, input.rows, input.cols, 0, 0, 1,
      28, 32, 6, 0, 1200, -90, 90, false, NaN, NaN, 120_000);
    expectSameLos(first!, full);
  });

  it("libera el DEM si falla el cálculo serial de un radar", async () => {
    const wasm = await loadRadarWasm();
    const free = vi.spyOn(wasm.LosTerrain.prototype, "free");
    const input = request("P1", "auto");
    const messages: PlanWorkerMessage[] = [];
    await runPlanWorkerJob({ ...input, jobs: [{ ...input.jobs[0]!, x: NaN }] }, message => messages.push(message));
    expect(messages).toEqual([expect.objectContaining({ type: "error", code: "FAILED" })]);
    expect(free).toHaveBeenCalledOnce();
  });

  it("el worker hijo cambia el terreno cuando recibe nuevos valores", async () => {
    const wasm = await loadRadarWasm();
    const scope = { onmessage: undefined as ((event: { data: LOSPartitionRequest }) => Promise<void>) | undefined,
      postMessage: vi.fn() };
    vi.stubGlobal("self", scope);
    await import("./losPartitionWorker");

    const base: LOSPartitionRequest = {
      output: "viewer", grid: [2, 3, 0, 0, 1], radar: [0, 0, 6, 0, 100, -90, 90, false, NaN, NaN],
      index: 1, count: 2, expiresAt: losTimeNow() + 120_000, deadline: 120_000,
    };
    await scope.onmessage!({ data: { ...base, values: new Float64Array(6) } });
    const next = { ...base, values: Float64Array.from([0, 0, 0, 0, NaN, 25]) };
    await scope.onmessage!({ data: next });
    await scope.onmessage!({ data: base });
    const terrain = new wasm.LosTerrain(next.values, ...next.grid);
    try {
      const expected = terrain.compute_partition(...next.radar, next.index, next.count, next.expiresAt, next.deadline);
      expect(scope.postMessage).toHaveBeenCalledTimes(3);
      expect(scope.postMessage.mock.calls[0]![0]).not.toEqual(expected);
      expect(scope.postMessage.mock.calls[1]![0]).toEqual(expected);
      expect(scope.postMessage.mock.calls[2]![0]).toEqual(expected);
      expect(scope.postMessage.mock.calls[2]![1]).toHaveLength(4);
      await scope.onmessage!({ data: { ...base, output: "plan" } });
      const compact = scope.postMessage.mock.calls[3]![0];
      expect(compact).toEqual({ cell_states: expected.cell_states, quality: expected.quality, projection: expected.projection });
      expect(scope.postMessage.mock.calls[3]![1]).toEqual([
        compact.cell_states.buffer, compact.quality.buffer, compact.projection.buffer,
      ]);
    } finally {
      terrain.free();
    }
  });
});
