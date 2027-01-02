import { afterEach, describe, expect, it, vi } from "vitest";
import { gridSha256, loadPlanSampleTerrain, nextPlanInstance } from "./planTerrains";
import { sha256Hex } from "./sampleTerrain";
import { runPlanWorkerJob } from "../workers/planWorker";
import { loadRadarWasm } from "../wasm/loader";
import { RetainedPlanLos, cancelPlanEvaluation, evaluatePlanPeriod, retainedPlanLos } from "./planEvaluation";
import type { PlanEvaluationInput } from "./planEvaluation";
import { createPlanPeriodTerrain, planEvaluationKey, planNetworkLos, planPeriodResult } from "../utils/planCalc";
import { LOSCellState, type LOSResponse } from "../types/api";
import type { Plan, PlanPeriod, PlanPeriodTerrain, PlanRadar, PlanRadarId } from "../types/plan";
import type { PlanWorkerMessage, PlanWorkerRequest } from "../workers/planWorker";

const POLICY = { mediumMin: 0.4, highMin: 0.7 };
const PARAMS: PlanRadar["params"] = {
  modelId: "sintetico", modelName: "Sintético", scan: null,
  overrides: { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null },
  effective: {
    min_range_m: 0, max_range_m: 100, elevation_min_deg: -90, elevation_max_deg: 90,
    h_beam_width_deg: 150, scan_pattern: "RAR", azimuth_range_deg: [-75, 75],
  },
};

function fixture(teams: readonly PlanRadarId[] = ["R1"]): { plan: Plan; terrain: PlanPeriodTerrain } {
  const terrain = createPlanPeriodTerrain(Array.from({ length: 3 }, () => [10, 10, 10]), {
    format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: 1, rows: 3, cols: 3, bounds: { min_x: 0, min_y: 0, max_x: 2, max_y: 2, min_z: 10, max_z: 10 },
    gridSha256: "b".repeat(64),
  }, { terrain_id: "plan-cache-P1", epoch: 1 });
  const plan: Plan = {
    name: "Plan", minedThresholdM: 2, nextRadarNumber: teams.length + 1, nextPeriodNumber: 2,
    radars: teams.map((id, i) => ({ id, number: i + 1, color: "#ff4444", params: PARAMS })),
    periods: [{
      id: "P1", name: "Actual", date: null, terrainRef: terrain.ref, areas: [],
      placements: teams.map((radarId, i) => ({
        radarId,
        placement: {
          kind: "installed", x: i, y: 0, installGroundZ: i === 0 ? 10 : 9,
          heightAboveGroundM: 2, installedInPeriodId: "P1", azCenterDeg: null, source: "manual",
        },
      })),
    }],
  };
  return { plan, terrain };
}

class ManualWorker {
  request!: PlanWorkerRequest;
  onmessage: ((event: MessageEvent<PlanWorkerMessage>) => void) | null = null;
  terminate = vi.fn();
  postMessage(request: PlanWorkerRequest): void { this.request = request; }
  send(message: PlanWorkerMessage): void {
    this.onmessage!({ data: message } as MessageEvent<PlanWorkerMessage>);
  }
  sendLos(radarId: PlanRadarId): void {
    const { runId, rows, cols, jobs } = this.request;
    const job = jobs.find((entry) => entry.radarId === radarId)!;
    const size = rows * cols;
    const quality = new Float32Array(size).fill(0.1);
    const projection = new Float32Array(size).fill(0.1);
    // El LOS simulado cambia con la posición, el alcance o el sector de R1.
    if (radarId === "R2") {
      quality[2] = 0.8;
    } else if (job.x === 0 && job.radar.max_range_m === 100 && job.radar.azimuth_range_deg?.[0] === -75) {
      quality.set([0.8, 0.5]);
    } else {
      quality.fill(0.8, 6);
    }
    projection.set([0.1, 0.1, 0.1, 0.7, 0.6]);
    this.send({ type: "los", runId, radarId, cell_states: new Uint8Array(size).fill(LOSCellState.VISIBLE),
      quality, projection, visible_count: size, shadow_count: 0, unknown_ray_count: 0 });
  }
  finish(): void {
    const { runId, jobs } = this.request;
    jobs.forEach(({ radarId }, index) => {
      this.sendLos(radarId);
      this.send({ type: "progress", runId, done: index + 1, total: jobs.length });
    });
    this.send({ type: "done", runId });
  }
}

function channel() {
  const workers: ManualWorker[] = [];
  const workerFactory = vi.fn(() => {
    const worker = new ManualWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  });
  const start = (
    { plan, terrain }: ReturnType<typeof fixture>,
    options: Partial<Pick<PlanEvaluationInput, "policy" | "metric" | "currentKey" | "onProgress">> = {},
  ) => {
    const { policy = POLICY, metric = "INCIDENCE" } = options;
    return evaluatePlanPeriod({
      plan, terrain, periodId: "P1", policy, metric, workerFactory,
      currentKey: () => planEvaluationKey(plan, "P1", terrain, policy, metric), ...options,
    });
  };
  return { start, workerFactory, workers };
}

function withPeriod(plan: Plan, patch: Partial<PlanPeriod>): Plan {
  return { ...plan, periods: [{ ...plan.periods[0]!, ...patch }] };
}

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
  afterEach(() => {
    cancelPlanEvaluation();
    retainedPlanLos.clear();
  });

  it("cancelar termina el Worker y resuelve sin publicar", async () => {
    const { start, workers } = channel();
    const pending = start(fixture());
    cancelPlanEvaluation();
    expect(workers[0]!.terminate).toHaveBeenCalledOnce();
    expect(await pending).toBeNull();
  });

  it("descarta done si cambió la clave, aunque lleguen mensajes de otra corrida", async () => {
    const { plan, terrain } = fixture();
    const { start, workers } = channel();
    let key = planEvaluationKey(plan, "P1", terrain, POLICY, "INCIDENCE");
    const pending = start({ plan, terrain }, { currentKey: () => key });
    const worker = workers[0]!;
    worker.send({ type: "done", runId: "otra" });
    key = "cambiada";
    worker.finish();
    expect(await pending).toBeNull();
  });

  it("reclasifica umbrales, métrica y área con el mismo LOS y una clave vigente", async () => {
    const { plan, terrain } = fixture();
    const { start, workers, workerFactory } = channel();
    const pending = start({ plan, terrain });
    workers[0]!.finish();
    const initial = (await pending)!;
    expect(initial.result.union?.usefulPct).toBeCloseTo(200 / 9);

    const policy = { mediumMin: 0.55, highMin: 0.85 };
    const reclassified = (await start({ plan, terrain }, { policy }))!;
    expect(reclassified.result.union?.usefulPct).toBeCloseTo(100 / 9);
    expect(reclassified.result.evaluationKey).not.toBe(initial.result.evaluationKey);

    const projected = (await start({ plan, terrain }, { policy, metric: "PROJECTION" }))!;
    expect(projected.result.union?.usefulPct).toBeCloseTo(200 / 9);
    expect(projected.result.evaluationKey).not.toBe(reclassified.result.evaluationKey);

    const areaPlan = withPeriod(plan, { areas: [{
      name: "Área a monitorear",
      vertices: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
    }] });
    const withArea = (await start({ plan: areaPlan, terrain }, { policy, metric: "PROJECTION" }))!;
    expect(withArea.result.union?.areaUsefulPct).toBe(50);
    expect(withArea.result.evaluationKey).not.toBe(projected.result.evaluationKey);
    const retained = retainedPlanLos.get("P1", withArea.result.evaluationKey);
    expect(retained?.los.get("R1")?.flat_projection_grid).toBe(initial.los.get("R1")?.flat_projection_grid);
    expect(workerFactory).toHaveBeenCalledOnce();
  });

  it.each(["versión", "huella"] as const)("recalcula el LOS si cambia la %s del terreno", async (changed) => {
    const { plan, terrain } = fixture(["R1", "R2"]);
    const { start, workers } = channel();
    const initial = start({ plan, terrain });
    workers[0]!.finish();
    await initial;

    const nextTerrain = changed === "versión"
      ? { ...terrain, key: { ...terrain.key, epoch: terrain.key.epoch + 1 } }
      : { ...terrain, ref: { ...terrain.ref, gridSha256: "c".repeat(64) } };
    const next = start({ plan: withPeriod(plan, { terrainRef: nextTerrain.ref }), terrain: nextTerrain });
    expect(workers[1]?.request.jobs.map(({ radarId }) => radarId)).toEqual(["R1", "R2"]);
    workers[1]!.finish();
    expect((await next)?.result.operationalCount).toBe(2);
  });

  it.each(["posición", "alcance", "azimut"] as const)("recalcula solo el radar cuyo %s cambia", async (changed) => {
    const { plan, terrain } = fixture(["R1", "R2"]);
    const { start, workers } = channel();
    const initial = start({ plan, terrain });
    workers[0]!.finish();
    const warm = (await initial)!;
    const [r1, r2] = plan.radars;
    const [placement, second] = plan.periods[0]!.placements;
    if (placement?.placement.kind !== "installed") throw new Error("Falta el radar instalado.");
    const nextPlan: Plan = changed === "alcance"
      ? { ...plan, radars: [{ ...r1!, params: { ...PARAMS, effective: { ...PARAMS.effective, max_range_m: 80 } } }, r2!] }
      : withPeriod(plan, { placements: [{
        ...placement, placement: changed === "posición"
          ? { ...placement.placement, x: 2 }
          : { ...placement.placement, azCenterDeg: 45 },
      }, second!] });

    const onProgress = vi.fn();
    const next = start({ plan: nextPlan, terrain }, { onProgress });
    expect(workers[1]?.request.jobs.map(({ radarId }) => radarId)).toEqual(["R1"]);
    workers[1]!.finish();
    const output = (await next)!;
    expect(output.los.get("R2")).toBe(warm.los.get("R2"));
    expect(warm.result.union?.usefulPct).toBeCloseTo(300 / 9);
    expect(output.result.union?.usefulPct).toBeCloseTo(400 / 9);
    expect(onProgress).toHaveBeenNthCalledWith(1, 1, 2);
    expect(onProgress).toHaveBeenLastCalledWith(2, 2);
  });

  it("actualiza la unión si el umbral minado saca y reincorpora un radar", async () => {
    const { plan, terrain } = fixture(["R1", "R2"]);
    const { start, workers, workerFactory } = channel();
    const initial = start({ plan, terrain });
    workers[0]!.finish();
    const both = (await initial)!;
    expect(both.result.union?.usefulPct).toBeCloseTo(300 / 9);
    const retainedBoth = retainedPlanLos.get("P1", both.result.evaluationKey)!;

    const stillBoth = (await start({ plan: { ...plan, minedThresholdM: 3 }, terrain }))!;
    expect(stillBoth.result.union).toEqual(both.result.union);
    expect(retainedPlanLos.get("P1", stillBoth.result.evaluationKey)?.union).toBe(retainedBoth.union);

    const one = (await start({ plan: { ...plan, minedThresholdM: 0.5 }, terrain }))!;
    expect(one.result.operationalCount).toBe(1);
    expect(one.result.radars[1]).toMatchObject({ status: "FILLED", coverage: null });
    expect(one.result.union?.usefulPct).toBeCloseTo(200 / 9);
    expect(one.los.has("R2")).toBe(false);
    expect(retainedPlanLos.get("P1", one.result.evaluationKey)?.los.has("R2")).toBe(false);
    expect(workerFactory).toHaveBeenCalledOnce();

    const next = start({ plan: { ...plan, minedThresholdM: 3 }, terrain });
    expect(workers[1]?.request.jobs.map(({ radarId }) => radarId)).toEqual(["R2"]);
    workers[1]!.finish();
    const restored = (await next)!;
    expect(restored.result.operationalCount).toBe(2);
    expect(restored.result.union).toEqual(both.result.union);
  });

  it("descarta un acierto completo si su clave ya no está vigente", async () => {
    const input = fixture();
    const { start, workers, workerFactory } = channel();
    const pending = start(input);
    workers[0]!.finish();
    await pending;

    const policy = { mediumMin: 0.6, highMin: 0.8 };
    const key = planEvaluationKey(input.plan, "P1", input.terrain, policy, "INCIDENCE");
    expect(await start(input, { policy, currentKey: () => null })).toBeNull();
    expect(retainedPlanLos.get("P1", key)).toBeNull();
    expect(workerFactory).toHaveBeenCalledOnce();
  });

  it("cancela un acierto completo pendiente sin publicar bajo la clave nueva", async () => {
    const input = fixture();
    const { start, workers, workerFactory } = channel();
    const initial = start(input);
    workers[0]!.finish();
    await initial;

    const policy = { mediumMin: 0.6, highMin: 0.8 };
    const key = planEvaluationKey(input.plan, "P1", input.terrain, policy, "INCIDENCE");
    const pending = start(input, { policy });
    cancelPlanEvaluation();
    expect(await pending).toBeNull();
    expect(retainedPlanLos.get("P1", key)).toBeNull();
    expect(workerFactory).toHaveBeenCalledOnce();
  });

  it("descarta un LOS nuevo recibido antes de cancelar una evaluación parcial", async () => {
    const { start, workers } = channel();
    const firstInput = fixture();
    const initial = start(firstInput);
    workers[0]!.finish();
    await initial;

    const secondInput = fixture(["R1", "R2"]);
    const cancelled = start(secondInput);
    const worker = workers[1]!;
    expect(worker.request.jobs.map(({ radarId }) => radarId)).toEqual(["R2"]);
    worker.sendLos("R2");
    cancelPlanEvaluation();
    worker.send({ type: "done", runId: worker.request.runId });
    expect(await cancelled).toBeNull();

    const retry = start(secondInput);
    expect(workers[2]?.request.jobs.map(({ radarId }) => radarId)).toEqual(["R2"]);
    workers[2]!.finish();
    expect((await retry)?.result.operationalCount).toBe(2);
  });

  it("calcula un período sin equipos operativos sin iniciar el Worker", async () => {
    const { start, workerFactory } = channel();
    const output = await start(fixture([]));
    expect(output?.result).toMatchObject({ operationalCount: 0, radars: [], union: null });
    expect(workerFactory).not.toHaveBeenCalled();
  });

  it("conserva los bits de las capas dispersas, la unión y las cifras al cambiar de métrica", async () => {
    const input = fixture(["R1", "R2"]);
    const { start, workers, workerFactory } = channel();
    const pending = start(input);
    const worker = workers[0]!;
    const { runId } = worker.request;
    for (const radarId of ["R2", "R1"] as const) {
      const cell_states = new Uint8Array([5, 1, 2, 3, 4, 5, 1, 1, 1]);
      const quality = new Float32Array(9).fill(-1);
      const projection = new Float32Array(9).fill(NaN);
      quality[0] = radarId === "R1" ? 0.4 : 0.7;
      projection[0] = radarId === "R1" ? 0.8 : -0;
      new Uint32Array(quality.buffer)[5] = 0x7fc00123; // NaN con carga útil
      worker.send({ type: "los", runId, radarId, cell_states, quality, projection,
        visible_count: 2, shadow_count: 1, unknown_ray_count: 1 });
    }
    worker.send({ type: "done", runId });
    const cold = (await pending)!;
    const union = planNetworkLos(input.plan.radars.map(({ id, number }) => ({ number, result: cold.los.get(id)! })))!;
    const retained = retainedPlanLos.get("P1", cold.result.evaluationKey)!;
    const compare = (actual: LOSResponse, original: LOSResponse) => {
      expect(actual).toEqual(original);
      expect(new Uint32Array(actual.flat_quality_grid!.buffer)).toEqual(new Uint32Array(original.flat_quality_grid!.buffer));
      expect(new Uint32Array(actual.flat_projection_grid!.buffer)).toEqual(new Uint32Array(original.flat_projection_grid!.buffer));
    };
    expect(retainedPlanLos.retainedBytes).toBe(3 * (9 + 2 * 8));
    for (const [id, los] of cold.los) compare(retained.los.get(id)!, los);
    compare(retained.union!, union);

    const hot = (await start(input, { metric: "PROJECTION" }))!;
    expect(hot.result).toEqual(planPeriodResult(input.plan, "P1", new Map([["P1", input.terrain]]),
      cold.los, new Map(), POLICY, "PROJECTION"));
    expect(workerFactory).toHaveBeenCalledOnce();
    expect(retainedPlanLos.get("P1", cold.result.evaluationKey)).toBeNull();
    expect(retainedPlanLos.retainedBytes).toBe(retained.bytes);
    compare(retainedPlanLos.get("P1", hot.result.evaluationKey)!.union!, union);

    const areaPlan = withPeriod(input.plan, { areas: [{
      name: "Área a monitorear",
      vertices: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
    }] });
    const area = (await start({ ...input, plan: areaPlan }))!;
    expect(area.result).toEqual(planPeriodResult(areaPlan, "P1", new Map([["P1", input.terrain]]),
      cold.los, new Map(), POLICY, "INCIDENCE"));
    expect(area.result.union?.areaUsefulPct).toBe(25);
    for (const [id, los] of cold.los) compare(area.los.get(id)!, los);

    const single = (await start({ ...input, plan: { ...input.plan, minedThresholdM: 0.5 } }))!;
    expect(single.result.union).toEqual(cold.result.radars[0]!.coverage);
    expect(retainedPlanLos.retainedBytes).toBe(9 + 2 * 8);
    expect(workerFactory).toHaveBeenCalledOnce();
  });

  it("no descarta centinelas inesperados y cuenta una sola vez el LOS de una red unitaria", () => {
    const los = {
      cell_states: new Uint8Array([0, 1, 2, 3, 4, 5]),
      flat_quality_grid: new Float32Array(6).fill(-1),
      flat_projection_grid: new Float32Array(6).fill(NaN),
    } as LOSResponse;
    const cache = new RetainedPlanLos();
    cache.set("P1", "sparse", new Map([["R1", los]]), los);
    expect(cache.retainedBytes).toBe(6 + 8);
    expect(cache.get("P1", "sparse")!.union).toEqual(los);
    los.flat_projection_grid![0] = 0;
    cache.set("P1", "dense", new Map([["R1", los]]), los);
    expect(cache.retainedBytes).toBe(6 * 9);
    expect(cache.get("P1", "dense")!.union).toBe(los);
    cache.clear();
    expect(cache.retainedBytes).toBe(0);
  });

  it("mantiene todos los equipos para el informe cuando no cabe la unión", () => {
    const cache = new RetainedPlanLos(6);
    const response = () => ({ cell_states: new Uint8Array(3) }) as LOSResponse;
    const los = new Map<PlanRadarId, LOSResponse>([["R1", response()], ["R2", response()]]);
    cache.set("P1", "key", los, response());
    const entry = cache.get("P1", "key")!;
    expect(entry.los).toEqual(los);
    expect(entry.union).toBeNull();
    expect(cache.retainedBytes).toBe(6);
  });

  it("evita expulsar los períodos pendientes al repetir una cola mayor que la caché", () => {
    const cache = new RetainedPlanLos(2);
    const radar = () => new Map<PlanRadarId, LOSResponse>([["R1", { cell_states: new Uint8Array(1) } as LOSResponse]]);
    cache.set("P2", "b", radar(), null);
    cache.set("P3", "c", radar(), null);
    cache.set("P1", "a", radar(), null, undefined, ["P2", "P3"]);
    expect(cache.get("P1", "a")).toBeNull();
    expect(cache.get("P2", "b")).not.toBeNull();
    expect(cache.get("P3", "c")).not.toBeNull();
    expect(cache.retainedBytes).toBe(2);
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

  it("cuenta una sola vez los buffers compartidos y omite un resultado demasiado grande", () => {
    const cache = new RetainedPlanLos(5);
    const buffer = new ArrayBuffer(5);
    const response = {
      cell_states: new Uint8Array(buffer, 4),
      flat_quality_grid: new Float32Array(buffer, 0, 1),
    } as import("../types/api").LOSResponse;
    cache.set("P1", "compartido", new Map([["R1", response]]), response);
    expect(cache.get("P1", "compartido")?.union).toBe(response);

    const large = { cell_states: new Uint8Array(6) } as import("../types/api").LOSResponse;
    cache.set("P2", "grande", new Map([["R1", large]]), null);
    expect(cache.get("P2", "grande")).toBeNull();
    expect(cache.get("P1", "compartido")).not.toBeNull();
  });

  it("conserva geometría parcial dentro del límite sin ofrecerla como resultado completo al informe", () => {
    const cache = new RetainedPlanLos(5);
    const r1 = { cell_states: new Uint8Array(3) } as import("../types/api").LOSResponse;
    const r2 = { cell_states: new Uint8Array(3) } as import("../types/api").LOSResponse;
    cache.set("P1", "resultado", new Map([["R1", r1], ["R2", r2]]), null, {
      terrainKey: "terreno", radarKeys: new Map([["R1", "radar1"], ["R2", "radar2"]]), unionKey: "red",
    });
    expect(cache.get("P1", "resultado")).toBeNull();
    expect(cache.getGeometry("P1", "terreno")?.los).toEqual(new Map([["R1", r1]]));

    cache.set("P2", "resultado", new Map([["R1", r2]]), null);
    expect(cache.getGeometry("P1", "terreno")).toBeNull();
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
