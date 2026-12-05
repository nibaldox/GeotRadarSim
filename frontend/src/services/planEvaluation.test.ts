import { describe, expect, it, vi } from "vitest";
import { gridSha256, loadPlanSampleTerrain, nextPlanInstance } from "./planTerrains";
import { sha256Hex } from "./sampleTerrain";
import { runPlanWorkerJob } from "../workers/planWorker";
import { loadRadarWasm } from "../wasm/loader";
import { RetainedPlanLos, cancelPlanEvaluation, evaluatePlanPeriod } from "./planEvaluation";
import { createPlanPeriodTerrain, planEvaluationKey } from "../utils/planCalc";
import type { Plan } from "../types/plan";

describe("assets reales del plan", () => {
  it("verifica y carga los nueve assets, con identidad y revisión independientes", async () => {
    const fsName = "node:fs";
    const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string): Uint8Array };
    const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
    vi.stubGlobal("fetch", async (url: string) => {
      const name = url.split("/").pop()!;
      const bytes = new Uint8Array(fs.readFileSync(`${cwd}/public/samples/${name}`));
      return { ok: true, json: async () => JSON.parse(new TextDecoder().decode(bytes)),
        arrayBuffer: async () => bytes.buffer };
    });
    try {
      const instance = nextPlanInstance();
      const terrains = await Promise.all((["base", "t1", "t2", "t3", "a1", "a2", "a3", "a4", "a5"] as const).map((asset, index) =>
        loadPlanSampleTerrain(asset as Parameters<typeof loadPlanSampleTerrain>[0], 2, instance, `P${index + 1}`)));
      await expect(loadPlanSampleTerrain("desconocido" as Parameters<typeof loadPlanSampleTerrain>[0], 2, instance, "P1")).rejects.toThrow("Terreno de ejemplo desconocido.");
      expect(new Set(terrains.map((terrain) => terrain.key.terrain_id)).size).toBe(9);
      expect(new Set(terrains.map((terrain) => terrain.key.epoch)).size).toBe(9);
      expect(terrains.map((terrain) => [terrain.ref.rows, terrain.ref.cols])).toEqual(Array(9).fill([536, 680]));
      const reloaded = await loadPlanSampleTerrain("base", 2, instance, "P1");
      expect(reloaded.key.epoch).toBeGreaterThan(terrains[0]!.key.epoch);
      expect(reloaded.ref.gridSha256).toBe(terrains[0]!.ref.gridSha256);
    } finally { vi.unstubAllGlobals(); }
  }, 30000);
});

describe("canal del plan", () => {
  it("cancelar termina el Worker y resuelve sin publicar", async () => {
    const terrain = createPlanPeriodTerrain([[10, 10], [10, 10]], {
      format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
      resolution: 1, rows: 2, cols: 2, bounds: { min_x: 0, min_y: 0, max_x: 1, max_y: 1, min_z: 10, max_z: 10 },
      gridSha256: "b".repeat(64),
    }, { terrain_id: "plan-1-P1", epoch: 1 });
    const plan: Plan = { name: "p", minedThresholdM: 2, radars: [], nextRadarNumber: 1, nextPeriodNumber: 2,
      periods: [{ id: "P1", name: "Actual", date: null, terrainRef: terrain.ref, areas: [], placements: [] }] };
    let terminated = false;
    const worker = { postMessage: () => undefined, terminate: () => { terminated = true; },
      onmessage: null, onerror: null } as unknown as Worker;
    const pending = evaluatePlanPeriod({ plan, periodId: "P1", terrain, policy: { mediumMin: 0.4, highMin: 0.7 },
      metric: "INCIDENCE", currentKey: () => "actual", workerFactory: () => worker });
    cancelPlanEvaluation();
    expect(terminated).toBe(true);
    expect(await pending).toBeNull();
  });
  it("descarta done si cambió la clave, aunque lleguen mensajes de otra corrida", async () => {
    const terrain = createPlanPeriodTerrain([[10, 10], [10, 10]], {
      format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
      resolution: 1, rows: 2, cols: 2, bounds: { min_x: 0, min_y: 0, max_x: 1, max_y: 1, min_z: 10, max_z: 10 },
      gridSha256: "b".repeat(64),
    }, { terrain_id: "plan-2-P1", epoch: 2 });
    const plan: Plan = { name: "p", minedThresholdM: 2, radars: [], nextRadarNumber: 1, nextPeriodNumber: 2,
      periods: [{ id: "P1", name: "Actual", date: null, terrainRef: terrain.ref, areas: [], placements: [] }] };
    const policy = { mediumMin: 0.4, highMin: 0.7 };
    let key = planEvaluationKey(plan, "P1", terrain, policy, "INCIDENCE");
    let request: { runId: string } | undefined;
    const fake = { postMessage: (value: {runId: string}) => { request = value; }, terminate: () => undefined,
      onmessage: null, onerror: null } as unknown as Worker;
    const pending = evaluatePlanPeriod({ plan, periodId: "P1", terrain, policy, metric: "INCIDENCE",
      currentKey: () => key, workerFactory: () => fake });
    fake.onmessage!({ data: { type: "done", runId: "otra" } } as MessageEvent);
    key = "cambiada";
    fake.onmessage!({ data: { type: "done", runId: request!.runId } } as MessageEvent);
    expect(await pending).toBeNull();
  });
  it("la LRU descarta el período menos reciente según bytes reales", () => {
    const cache = new RetainedPlanLos(2);
    const response = (n: number) => ({ cell_states: new Uint8Array(n) }) as import("../types/api").LOSResponse;
    cache.set("P1", "a", new Map([["R1", response(1)]]), null);
    cache.set("P2", "b", new Map([["R1", response(1)]]), null);
    expect(cache.get("P1", "a")).not.toBeNull();
    cache.set("P3", "c", new Map([["R1", response(1)]]), null);
    expect(cache.get("P2", "b")).toBeNull();
    expect(cache.get("P1", "a")).not.toBeNull();
  });
});

describe("worker del plan", () => {
  it("produce exactamente el resultado WASM y progreso solo al terminar el LOS", async () => {
    const wasm = await loadRadarWasm();
    const values = new Float64Array([10, 10, 10, 10]);
    const radar = { min_range_m: 0, max_range_m: 100, elevation_min_deg: -90, elevation_max_deg: 90,
      h_beam_width_deg: 360, scan_pattern: "SAR360" as const, azimuth_range_deg: null };
    const request = { type: "evaluate" as const, runId: "uno", values, rows: 2, cols: 2,
      min_x: 0, min_y: 0, resolution: 1, jobs: [{ radarId: "R1" as const, x: 0, y: 0, z: 12, radar }] };
    const messages: unknown[] = [];
    await runPlanWorkerJob(request, (message) => messages.push(message), async () => wasm);
    expect(messages.map((m) => (m as {type: string}).type)).toEqual(["los", "progress", "done"]);
    const expected = wasm.compute_los_analysis(values, 2, 2, 0, 0, 1, 0, 0, 12, 0, 100, -90, 90,
      false, NaN, NaN, 120000);
    const los = messages[0] as { cell_states: Uint8Array; quality: Float32Array; projection: Float32Array };
    expect(los.cell_states).toEqual(expected.cell_states);
    expect(los.quality).toEqual(expected.quality);
    expect(los.projection).toEqual(expected.projection);
  });
});

describe("huella canónica del terreno", () => {
  it("codifica encabezado, dimensiones, origen y NaN canónico en little endian", async () => {
    const prefix = new TextEncoder().encode("geotradar-plan-grid-v1\n");
    const bytes = new Uint8Array(prefix.length + 8 + 24 + 32);
    bytes.set(prefix);
    const view = new DataView(bytes.buffer);
    let at = prefix.length;
    view.setUint32(at, 2, true); at += 4;
    view.setUint32(at, 2, true); at += 4;
    for (const x of [10, -5, 2, 1, 2, 3]) { view.setFloat64(at, x, true); at += 8; }
    view.setBigUint64(at, 0x7ff8000000000000n, true);
    expect(await gridSha256([[1, 2], [3, NaN]], 10, -5, 2)).toBe(await sha256Hex(bytes));
  });
  it("rechaza una grilla irregular", async () => {
    await expect(gridSha256([[1, 2], [3]], 0, 0, 1)).rejects.toThrow();
  });
});
