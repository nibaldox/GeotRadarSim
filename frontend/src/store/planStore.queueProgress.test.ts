/**
 * R4 y R5 · el `total` de la evaluación del plan: en una corrida de un período cuenta EQUIPOS y no cambia cuando se
 * suman o se quitan períodos de la cola; solo en una corrida de varios (`several`) cuenta períodos. Cierra la brecha
 * B-1 (la guarda de `joinLiveRun`) y fija la de `removePeriod`. Las pruebas usan terrenos planos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePlanStore } from "./planStore";
import type { PlanEvaluationState } from "./planStore";
import { useAnalysisStore } from "./analysisStore";
import { useQualityPolicyStore } from "./qualityPolicyStore";
import { useTerrainStore } from "./terrainStore";
import { evaluatePlanPeriod } from "../services/planEvaluation";
import { setLOSPerformanceMode } from "../services/losPerformance";
import { createPlanPeriodTerrain, planEvaluationKey } from "../utils/planCalc";
import type { PlanWorkerRequest } from "../workers/planWorker";
import type { Plan, PlanPeriodId, PlanPeriodTerrain, PlanPlacement, PlanRadar } from "../types/plan";

const store = () => usePlanStore.getState();
const IDLE: PlanEvaluationState = { status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null };
const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };

/** Worker manual: el test decide cuándo llega el progreso y cuándo termina cada corrida. */
class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  requests: PlanWorkerRequest[] = [];
  terminated = false;
  constructor() {
    FakeWorker.instances.push(this);
  }
  postMessage(request: PlanWorkerRequest): void {
    this.requests.push(request);
  }
  terminate(): void {
    this.terminated = true;
  }
  send(message: unknown): void {
    this.onmessage?.({ data: message } as MessageEvent);
  }
  finish(request = this.requests[this.requests.length - 1]!): void {
    const n = request.rows * request.cols;
    for (const job of request.jobs) {
      this.send({
        type: "los", runId: request.runId, radarId: job.radarId, cell_states: new Uint8Array(n).fill(5),
        quality: new Float32Array(n).fill(0.8), projection: new Float32Array(n).fill(0.8),
        visible_count: n, shadow_count: 0, unknown_ray_count: 0,
      });
    }
    this.send({ type: "done", runId: request.runId });
  }
  /** Progreso por equipo, como el Worker real: solo al terminar cada equipo. */
  progress(done: number, total: number): void {
    this.send({ type: "progress", runId: this.requests[this.requests.length - 1]!.runId, done, total });
  }
}

function terrainFor(id: PlanPeriodId, epoch: number, rows: number, cols: number, z: number): PlanPeriodTerrain {
  const grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => z));
  const ref = {
    format: "SAMPLE" as const, sampleAsset: "base" as const, fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: 10, rows, cols,
    bounds: { min_x: 0, min_y: 0, max_x: (cols - 1) * 10, max_y: (rows - 1) * 10, min_z: z, max_z: z },
    gridSha256: id === "P1" ? "b".repeat(64) : "c".repeat(64),
  };
  return createPlanPeriodTerrain(grid, ref, { terrain_id: `plan-test-${id}`, epoch });
}
const RADAR_PARAMS: PlanRadar["params"] = {
  modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES, scan: null,
  effective: {
    min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60, h_beam_width_deg: 150,
    scan_pattern: "RAR", azimuth_range_deg: [-75, 75],
  },
};
const installed = (x: number, y: number, period: PlanPeriodId): PlanPlacement => ({
  kind: "installed", x, y, heightAboveGroundM: 2, installGroundZ: 100, installedInPeriodId: period, azCenterDeg: null,
  source: "manual",
});

/** Plan con `periods` períodos con terreno y `radars` equipos instalados en todos. */
function seed(periods: number, radars: number, large = false): void {
  const radarList: PlanRadar[] = Array.from({ length: radars }, (_, i): PlanRadar => ({
    id: `R${i + 1}` as PlanRadar["id"], number: i + 1, color: `#ff44${i}${i}`, params: RADAR_PARAMS,
  }));
  const ids = Array.from({ length: periods }, (_, i) => `P${i + 1}` as PlanPeriodId);
  const terrains = new Map(ids.map((id, i) => [
    id, large ? terrainFor(id, i + 1, 240, 400, 100 + i) : terrainFor(id, i + 1, 30, 30, 100),
  ] as const));
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2, radars: radarList, nextRadarNumber: radars + 1, nextPeriodNumber: periods + 1,
    periods: ids.map((id, i) => ({
      id, name: `Período ${i + 1}`, date: null, terrainRef: terrains.get(id)!.ref, areas: [],
      placements: radarList.map((radar, k) => ({
        radarId: radar.id,
        placement: large ? installed(2000 + 30 * k, 1200, id) : installed(k === 0 ? 150 : 120, 150 + k * 30, id),
      })),
    })),
  };
  usePlanStore.setState({
    plan, terrains, results: new Map(), selectedPeriodId: "P1", viewed: null, evaluation: IDLE, terrainLoading: null,
    pendingTerrains: [], error: null, notice: null,
  });
}

async function workerAt(n: number): Promise<FakeWorker> {
  await vi.waitFor(() => expect(FakeWorker.instances.length).toBeGreaterThan(n), { timeout: 3000 });
  return FakeWorker.instances[n]!;
}
const keysOf = (): string[] => [...store().results.keys()].sort();
async function waitIdle(): Promise<void> {
  await vi.waitFor(() => expect(store().evaluation.status).toBe("idle"), { timeout: 5000 });
}

describe("R4 y R5 · `total` de la evaluación con la cola", () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    vi.stubGlobal("Worker", FakeWorker);
    URL.createObjectURL = () => "blob:plan-fix";
    URL.revokeObjectURL = () => undefined;
    localStorage.clear();
    store().clearPlan();
    useQualityPolicyStore.getState().resetPolicy();
    useAnalysisStore.setState({ history: [], radarPosition: null });
    useTerrainStore.setState({ terrainKey: null });
  });
  afterEach(() => {
    store().clearPlan();
    vi.unstubAllGlobals();
    useTerrainStore.setState({ terrainKey: null });
  });

  it("R5 · sumar períodos a una corrida de un período no cambia el total de equipos", async () => {
    seed(3, 2);
    const run = store().evaluatePeriod("P1");
    const first = await workerAt(0);
    first.progress(1, 2);
    expect(store().evaluation).toMatchObject({ periodId: "P1", done: 1, total: 2 });
    await store().viewPeriod("P2");
    await store().viewPeriod("P3");
    // Sin la guarda `several` el total pasaría a 4 (2 equipos + 2 períodos sumados).
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P1", done: 1, total: 2 });
    first.finish();
    (await workerAt(1)).finish();
    (await workerAt(2)).finish();
    await run;
    await waitIdle();
    expect(keysOf()).toEqual(["P1", "P2", "P3"]);
  });

  it("R4 · borrar un período encolado de una corrida de un período no descuenta equipos", async () => {
    seed(3, 2);
    const run = store().evaluatePeriod("P1");
    const first = await workerAt(0);
    first.progress(1, 2);
    await store().viewPeriod("P2");
    expect(FakeWorker.instances).toHaveLength(1);
    store().removePeriod("P2");
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P1", done: 1, total: 2 });
    first.finish();
    await run;
    await waitIdle();
    expect(keysOf()).toEqual(["P1"]);
    expect(store().error).toBeNull();
  });

  it("R4 · en una corrida de varios períodos, borrar un período encolado sí descuenta uno", async () => {
    seed(3, 1);
    const all = store().evaluateAll();
    const first = await workerAt(0);
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P1", done: 0, total: 3 });
    store().removePeriod("P3");
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P1", done: 0, total: 2 });
    first.finish();
    (await workerAt(1)).finish();
    await all;
    await waitIdle();
    expect(keysOf()).toEqual(["P1", "P2"]);
  });

  it.each([
    ["evaluatePeriod", "max"], ["selectPeriod", "eco"], ["viewPeriod", "auto"],
  ] as const)("%s usa el modo %s y cierra el coordinador al terminar el período", async (action, mode) => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 24, deviceMemory: 8 });
    setLOSPerformanceMode(mode);
    seed(1, 2, true);

    const pending = store()[action]("P1");
    const coordinator = await workerAt(0);
    expect(coordinator.requests[0]).toMatchObject({ periodId: "P1", performanceMode: mode });
    coordinator.progress(1, 2);
    expect(store().evaluation).toMatchObject({ periodId: "P1", done: 1, total: 2 });
    coordinator.finish();
    await pending;
    await waitIdle();
    expect(coordinator.terminated).toBe(true);
    expect(keysOf()).toEqual(["P1"]);

    useQualityPolicyStore.getState().setPolicy({ mediumMin: 0.5, highMin: 0.8 });
    await store().evaluatePeriod("P1");
    expect(FakeWorker.instances).toHaveLength(1);
    expect(keysOf()).toEqual(["P1"]);
  });

  it("una evaluación directa como la de los mapas del PDF usa el modo guardado y cierra su coordinador", async () => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 24, deviceMemory: 8 });
    setLOSPerformanceMode("eco");
    seed(1, 1, true);
    const { plan, terrains } = store();
    const terrain = terrains.get("P1")!;
    const { mediumMin, highMin } = useQualityPolicyStore.getState().policy;
    const policy = { mediumMin, highMin };
    const pending = evaluatePlanPeriod({
      plan: plan!, periodId: "P1", terrain, policy, metric: "INCIDENCE",
      currentKey: () => planEvaluationKey(plan!, "P1", terrain, policy, "INCIDENCE"),
    });
    const worker = await workerAt(0);
    expect(worker.requests[0]).toMatchObject({ periodId: "P1", performanceMode: "eco" });
    worker.finish();
    expect((await pending)?.result.operationalCount).toBe(1);
    expect(worker.terminated).toBe(true);
  });

  it("usa la preferencia de rendimiento y cambia de DEM en el mismo coordinador durante Calcular todos", async () => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 24, deviceMemory: 8 });
    setLOSPerformanceMode("max");
    seed(2, 2, true);
    const pending = store().evaluateAll();
    const coordinator = await workerAt(0);
    const first = coordinator.requests[0]!;
    expect(first).toMatchObject({ periodId: "P1", performanceMode: "max" });
    expect(first.values[0]).toBe(100);
    coordinator.progress(1, 2);
    expect(store().evaluation).toMatchObject({ periodId: "P1", done: 0, total: 2 });
    coordinator.finish(first);

    await vi.waitFor(() => expect(coordinator.requests).toHaveLength(2));
    const second = coordinator.requests[1]!;
    expect(second).toMatchObject({ periodId: "P2", performanceMode: "max" });
    expect(second.runId).not.toBe(first.runId);
    expect(second.values[0]).toBe(101);
    expect(store().evaluation).toMatchObject({ periodId: "P2", done: 1, total: 2 });
    expect(keysOf()).toEqual(["P1"]);

    coordinator.finish(first);
    expect(keysOf()).toEqual(["P1"]);
    store().cancelEvaluation();
    await pending;
    expect(coordinator.terminated).toBe(true);
    coordinator.finish(second);
    expect(keysOf()).toEqual(["P1"]);
    expect(store().evaluation).toEqual(IDLE);

    const retry = store().evaluateAll();
    const restarted = await workerAt(1);
    expect(restarted.requests.map(({ periodId }) => periodId)).toEqual(["P2"]);
    restarted.finish();
    await retry;
    expect(keysOf()).toEqual(["P1", "P2"]);
    expect(FakeWorker.instances).toHaveLength(2);
    expect(restarted.terminated).toBe(true);
    setLOSPerformanceMode("eco");
    await store().evaluateAll();
    expect(FakeWorker.instances).toHaveLength(2);
  });

  it("cancela el coordinador entre períodos, antes de poder iniciar otra corrida", async () => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 24, deviceMemory: 8 });
    setLOSPerformanceMode("max");
    seed(2, 2, true);
    const first = store().evaluatePeriod("P1");
    const coordinator = await workerAt(0);
    expect(coordinator.requests[0]?.performanceMode).toBe("max");
    coordinator.finish();
    // El Worker ya envió «done». Solo el store puede cerrar el coordinador de la cola en este punto.
    store().cancelEvaluation();
    expect(coordinator.terminated).toBe(true);
    const second = store().selectPeriod("P2");
    const replacement = await workerAt(1);
    replacement.finish();
    await Promise.all([first, second]);
    expect(keysOf()).toEqual(["P2"]);
    expect(replacement.terminated).toBe(true);
  });
});
