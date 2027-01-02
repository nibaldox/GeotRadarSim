import { afterEach, describe, expect, it, vi } from "vitest";
import { loadRadarWasm } from "../wasm/loader";
import type { LosTerrain } from "../wasm/pkg/radar_wasm";
import {
  computeLOSPartitions, discardLOSPartitionWorkers, LOSPartitionUnavailableError, losTimeNow, selectLOSPartitionCount,
  type LOSGridArgs, type LOSPartitionRequest, type LOSRadarArgs,
} from "./losParallel";

const { createWorker, revokeBootstrap } = vi.hoisted(() => ({ createWorker: vi.fn(), revokeBootstrap: vi.fn() }));
vi.mock("../services/moduleWorker", () => ({
  createModuleWorker: createWorker,
  revokeModuleWorkerBootstrap: revokeBootstrap,
}));

const grid: LOSGridArgs = [4, 5, 0, 0, 1];
const radar: LOSRadarArgs = [0.5, 0.5, 2, 0, 10, -90, 90, false, NaN, NaN];
const deadline = 120_000;
const timeoutError = () => new Error("Shared deadline elapsed");

async function fixture(mode?: "error" | "silent") {
  const wasm = await loadRadarWasm();
  const values = Float64Array.from([
    0, 0, 3, 0, 0,
    0, 0, 3, 0, 0,
    0, 0, 3, NaN, 0,
    0, 0, 3, 0, 0,
  ]);
  const terrain = new wasm.LosTerrain(values, ...grid);
  const children: PartitionWorker[] = [];

  class PartitionWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror = null;
    onmessageerror = null;
    readonly requests: LOSPartitionRequest[] = [];
    terminate = vi.fn(() => this.terrain?.free());
    private terrain?: LosTerrain;

    postMessage(request: LOSPartitionRequest, transfer: ArrayBuffer[]) {
      const data = structuredClone(request, { transfer });
      this.requests.push(data);
      queueMicrotask(() => {
        if (mode === "silent") return;
        if (mode === "error") {
          this.onmessage?.({ data: { error: "Child WASM unavailable" } });
          return;
        }
        if (data.values) this.terrain = new wasm.LosTerrain(data.values, ...data.grid);
        this.onmessage?.({
          data: this.terrain!.compute_partition(...data.radar, data.index, data.count, data.expiresAt, data.deadline),
        });
      });
    }
  }

  createWorker.mockImplementation(() => {
    const child = new PartitionWorker();
    children.push(child);
    return child;
  });
  return { children, terrain, values, wasm };
}

afterEach(() => {
  discardLOSPartitionWorkers();
  createWorker.mockReset();
  revokeBootstrap.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("LOS partition workers", () => {
  it("keeps child terrain resident and reproduces the serial result in row-major order", async () => {
    const { children, terrain, values, wasm } = await fixture();
    try {
      const expiresAt = losTimeNow() + deadline;
      for (const [index, rx] of [0.5, 4].entries()) {
        const currentRadar: LOSRadarArgs = [...radar];
        currentRadar[0] = rx;
        const expected = terrain.compute_analysis(...currentRadar, deadline);
        const partial = await computeLOSPartitions(
          terrain, index === 0 ? values : undefined, grid, currentRadar, 3, expiresAt, deadline, timeoutError,
        );
        const summary = wasm.summarize_los_partitions(partial.cell_states, ...grid, expiresAt, deadline);
        expect({ ...partial, ...summary }).toEqual(expected);
      }
      expect(values.byteLength).toBe(0);
      expect(children).toHaveLength(2);
      for (const child of children) {
        expect(child.requests[0]).toMatchObject({ expiresAt });
        expect(child.requests[0]?.values?.length).toBe(grid[0] * grid[1]);
        expect(child.requests[1]).toMatchObject({ values: undefined, expiresAt });
        expect(child.terminate).not.toHaveBeenCalled();
      }
    } finally {
      terrain.free();
    }
  });

  it("keeps the needed children and installs the DEM only in newly added children when resizing", async () => {
    const { children, terrain, values, wasm } = await fixture();
    try {
      const expiresAt = losTimeNow() + deadline;
      const expected = terrain.compute_analysis(...radar, deadline);
      for (const count of [4, 2, 3]) {
        const partial = await computeLOSPartitions(
          terrain, count === 4 ? values : undefined, grid, radar, count, expiresAt, deadline, timeoutError,
        );
        const summary = wasm.summarize_los_partitions(partial.cell_states, ...grid, expiresAt, deadline);
        expect({ ...partial, ...summary }).toEqual(expected);
      }
      expect(children).toHaveLength(4);
      expect(children[0]?.requests.map(({ count, values }) => [count, values?.length])).toEqual([
        [4, 20], [2, undefined], [3, undefined],
      ]);
      expect(children[0]?.terminate).not.toHaveBeenCalled();
      expect(children[1]?.terminate).toHaveBeenCalledOnce();
      expect(children[2]?.terminate).toHaveBeenCalledOnce();
      expect(children[3]?.requests[0]).toMatchObject({ index: 2, count: 3 });
      expect(Array.from(children[3]?.requests[0]?.values ?? [])).toEqual(Array.from(terrain.copy_elevations()));
    } finally {
      terrain.free();
    }
  });

  it("signals serial fallback if DEM copies cannot be allocated and discards the old children", async () => {
    const { children, terrain, values } = await fixture();
    try {
      const expiresAt = losTimeNow() + deadline;
      await computeLOSPartitions(terrain, values, grid, radar, 2, expiresAt, deadline, timeoutError);
      const nextValues = terrain.copy_elevations();
      vi.spyOn(nextValues, "slice").mockImplementation(() => { throw new RangeError("Out of memory"); });
      await expect(computeLOSPartitions(
        terrain, nextValues, grid, radar, 4, expiresAt, deadline, timeoutError,
      )).rejects.toBeInstanceOf(LOSPartitionUnavailableError);
      expect(children).toHaveLength(1);
      expect(children[0]?.requests).toHaveLength(1);
      expect(children[0]?.terminate).toHaveBeenCalledOnce();
    } finally {
      terrain.free();
    }
  });

  it.each(["error", "silent"] as const)("discards all children after a %s failure", async (mode) => {
    if (mode === "silent") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { children, terrain, values } = await fixture(mode);
    try {
      const expiresAt = losTimeNow() + 1_000;
      const result = computeLOSPartitions(terrain, values, grid, radar, 3, expiresAt, deadline, timeoutError);
      const assertion = expect(result).rejects.toThrow(mode === "error" ? "Child WASM unavailable" : "Shared deadline elapsed");
      if (mode === "silent") await vi.runAllTimersAsync();
      await assertion;
      expect(children).toHaveLength(2);
      for (const child of children) expect(child.terminate).toHaveBeenCalledOnce();
      expect(revokeBootstrap).toHaveBeenCalledTimes(2);
    } finally {
      terrain.free();
    }
  });
});

describe("LOS partition policy", () => {
  const largeGrid: LOSGridArgs = [500, 500, 0, 0, 2];
  const longRange: LOSRadarArgs = [500, 500, 4, 0, 1200, -90, 90, false, NaN, NaN];

  it.each([
    [1, 1], [2, 1], [3, 1], [4, 2], [6, 3], [8, 4], [12, 6], [16, 8], [24, 12], [48, 12],
  ])("uses %i logical threads to select %i partitions in Auto", (hardwareConcurrency, count) => {
    vi.stubGlobal("navigator", { hardwareConcurrency, deviceMemory: 8 });
    vi.stubGlobal("Worker", class {});
    expect(selectLOSPartitionCount(largeGrid, longRange)).toBe(count);
  });

  it.each([undefined, 4, 8])("adapts to performance modes with %s GiB reported", (deviceMemory) => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 16, deviceMemory });
    vi.stubGlobal("Worker", class {});
    expect(selectLOSPartitionCount(largeGrid, longRange, "eco")).toBe(2);
    expect(selectLOSPartitionCount(largeGrid, longRange, "auto")).toBe(8);
    expect(selectLOSPartitionCount(largeGrid, longRange, "max")).toBe(12);
  });

  it("reserves a logical thread on an 8-thread system even in Max", () => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 8, deviceMemory: 8 });
    vi.stubGlobal("Worker", class {});
    expect(selectLOSPartitionCount(largeGrid, longRange, "max")).toBe(7);
  });

  it("uses a smaller pool for a large DEM when memory is unavailable or low", () => {
    const largestGrid: LOSGridArgs = [1000, 1000, 0, 0, 2];
    vi.stubGlobal("Worker", class {});
    for (const [deviceMemory, count] of [[undefined, 7], [4, 7], [8, 12], [2, 1]] as const) {
      vi.stubGlobal("navigator", { hardwareConcurrency: 24, deviceMemory });
      expect(selectLOSPartitionCount(largestGrid, longRange, "max")).toBe(count);
    }
  });

  it("reduces the worker count for medium jobs and runs cheap or small jobs serially", () => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 24, deviceMemory: 8 });
    vi.stubGlobal("Worker", class {});
    expect(selectLOSPartitionCount([200, 250, 0, 0, 2], longRange, "max")).toBe(5);
    expect(selectLOSPartitionCount([100, 100, 0, 0, 2], longRange, "max")).toBe(1);
    expect(selectLOSPartitionCount(largeGrid, [500, 500, 4, 0, 50, -90, 90, false, NaN, NaN], "max")).toBe(1);
    expect(selectLOSPartitionCount(largeGrid, [500, 500, 4, 0, 1200, -90, 90, true, 178, -178], "max")).toBe(1);
  });

  it("runs serially when worker support or the available thread count is unknown", () => {
    vi.stubGlobal("navigator", { deviceMemory: 8 });
    vi.stubGlobal("Worker", class {});
    expect(selectLOSPartitionCount(largeGrid, longRange, "max")).toBe(1);
    vi.stubGlobal("navigator", { hardwareConcurrency: 24, deviceMemory: 8 });
    vi.stubGlobal("Worker", undefined);
    expect(selectLOSPartitionCount(largeGrid, longRange, "max")).toBe(1);
  });
});
