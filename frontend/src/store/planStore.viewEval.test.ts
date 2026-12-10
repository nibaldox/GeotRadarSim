/**
 * M1: ver un período sin cifra vigente calcula su cifra con la misma evaluación que «Calcular» (`evaluate` con modo
 * `auto`), y el canal con cola deja que las corridas de fondo se sumen a la corrida viva en vez de cancelarla. Archivo
 * nuevo: ningún test anterior cambia. Semillas y mocks tomados de `planStore.test.ts` y `planStore.f6.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planEvaluationKey, usePlanStore } from "./planStore";
import type { PlanEvaluationState } from "./planStore";
import { useAnalysisStore } from "./analysisStore";
import { useQualityPolicyStore } from "./qualityPolicyStore";
import { useTerrainStore } from "./terrainStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import { runPlanWorkerJob } from "../workers/planWorker";
import type { PlanWorkerRequest } from "../workers/planWorker";
import type { Plan, PlanCoverage, PlanPeriodId, PlanPeriodTerrain, PlanPlacement, PlanRadar } from "../types/plan";

// Cuenta las llamadas al motor del plan, por período, sin cambiar su comportamiento.
const motor = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("../services/planEvaluation", async (importOriginal) => {
  const original = await importOriginal<typeof import("../services/planEvaluation")>();
  return {
    ...original,
    evaluatePlanPeriod: (...args: Parameters<typeof original.evaluatePlanPeriod>) => {
      motor.calls.push(args[0].periodId);
      return original.evaluatePlanPeriod(...args);
    },
  };
});

const store = () => usePlanStore.getState();
const IDLE: PlanEvaluationState = { status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null };
const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };

/** Worker simulado: modo automático (WASM real en el mismo hilo) o manual (el test entrega los mensajes). */
class FakeWorker {
  static instances: FakeWorker[] = [];
  static auto = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  requests: PlanWorkerRequest[] = [];
  terminated = false;
  constructor() {
    FakeWorker.instances.push(this);
  }
  postMessage(request: PlanWorkerRequest): void {
    this.requests.push(request);
    if (!FakeWorker.auto) return;
    void runPlanWorkerJob(request, (message) => {
      if (!this.terminated) this.onmessage?.({ data: message } as MessageEvent);
    });
  }
  terminate(): void {
    this.terminated = true;
  }
  send(message: unknown): void {
    this.onmessage?.({ data: message } as MessageEvent);
  }
  /** Entrega un LOS por trabajo y cierra la corrida, como el Worker real. */
  finish(): void {
    const request = this.requests[0]!;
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
}

function installFakeWorker(auto: boolean): void {
  FakeWorker.instances = [];
  FakeWorker.auto = auto;
  vi.stubGlobal("Worker", FakeWorker);
  URL.createObjectURL = () => "blob:plan-view-eval";
  URL.revokeObjectURL = () => undefined;
}

// ---- Semillas: plan pequeño con terrenos sintéticos planos ----
function tiny(id: PlanPeriodId, epoch: number, z = 100): PlanPeriodTerrain {
  const grid = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => z));
  const ref = {
    format: "SAMPLE" as const, sampleAsset: "base" as const, fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: 10, rows: 30, cols: 30, bounds: { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: z, max_z: z },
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
type Source = "manual" | "copied";
const installed = (x: number, y: number, period: PlanPeriodId, source: Source = "manual"): PlanPlacement => ({
  kind: "installed", x, y, heightAboveGroundM: 2, installGroundZ: 100, installedInPeriodId: period, azCenterDeg: null,
  source,
});

function seed(periods = 2): void {
  const radar: PlanRadar = { id: "R1", number: 1, color: "#ff4444", params: RADAR_PARAMS };
  const ids = Array.from({ length: periods }, (_, i) => `P${i + 1}` as PlanPeriodId);
  const terrains = new Map(ids.map((id, i) => [id, tiny(id, i + 1)] as const));
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2, radars: [radar], nextRadarNumber: 2, nextPeriodNumber: periods + 1,
    periods: ids.map((id, i) => ({
      id, name: `Período ${i + 1}`, date: null, terrainRef: terrains.get(id)!.ref, areas: [],
      placements: [{ radarId: "R1" as const, placement: installed(150, 150, "P1", i ? "copied" : "manual") }],
    })),
  };
  usePlanStore.setState({
    plan, terrains, results: new Map(), selectedPeriodId: "P1", viewed: null, evaluation: IDLE, terrainLoading: null,
    pendingTerrains: [], error: null, notice: null,
  });
}

type ViewOutcome = Awaited<ReturnType<ReturnType<typeof useTerrainStore.getState>["activatePlanPeriodTerrain"]>>;
/** Sustituye la activación del visor por promesas que el test termina en el orden que quiera. */
function stubActivations(count: number) {
  const original = useTerrainStore.getState().activatePlanPeriodTerrain;
  const finish: Array<(outcome: ViewOutcome) => void> = [];
  const stub = vi.fn();
  for (let i = 0; i < count; i++) {
    stub.mockReturnValueOnce(new Promise<ViewOutcome>((resolve) => {
      finish.push(resolve);
    }));
  }
  useTerrainStore.setState({ activatePlanPeriodTerrain: stub as unknown as typeof original });
  return { finish, restore: () => useTerrainStore.setState({ activatePlanPeriodTerrain: original }) };
}

/** Espera a que el servicio cree el Worker número `n` (la corrida avanza por microtareas). */
async function workerAt(n: number): Promise<FakeWorker> {
  await vi.waitFor(() => expect(FakeWorker.instances.length).toBeGreaterThan(n), { timeout: 3000 });
  return FakeWorker.instances[n]!;
}
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const keysOf = (): string[] => [...store().results.keys()].sort();
async function waitIdle(): Promise<void> {
  await vi.waitFor(() => expect(store().evaluation.status).toBe("idle"), { timeout: 5000 });
}
async function waitResults(ids: string[]): Promise<void> {
  await vi.waitFor(() => expect(keysOf()).toEqual(ids), { timeout: 10_000 });
}
function expectSameCoverage(a: PlanCoverage | null, b: PlanCoverage | null): void {
  expect(a).not.toBeNull();
  expect(b).not.toBeNull();
  expect(typeof a!.visiblePct).toBe("number");
  for (const field of ["visiblePct", "usefulPct", "usefulAreaM2", "areaUsefulPct"] as const) {
    expect(Object.is(a![field], b![field]), field).toBe(true);
  }
}

describe("M1: la cifra del plan se calcula al ver un período", () => {
  beforeEach(() => {
    motor.calls = [];
    installFakeWorker(false);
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

  it("1. ver un período sin cifra publica la misma cifra que «Calcular» (Object.is)", async () => {
    installFakeWorker(true);
    seed(2);
    await store().viewPeriod("P1");
    await waitResults(["P1"]);
    await waitIdle();
    const viewed = store().results.get("P1")!;
    expect(viewed.evaluationKey).toBe(planEvaluationKey("P1"));
    usePlanStore.setState({ results: new Map() });
    await store().evaluatePeriod("P1");
    const direct = store().results.get("P1")!;
    expect(direct.evaluationKey).toBe(viewed.evaluationKey);
    expect(viewed.radars).toHaveLength(direct.radars.length);
    expectSameCoverage(viewed.union, direct.union);
    viewed.radars.forEach((radar, i) => expectSameCoverage(radar.coverage, direct.radars[i]!.coverage));
  }, 60_000);

  it("2. ver un período con cifra vigente no llama al motor y deja la evaluación en IDLE", async () => {
    installFakeWorker(true);
    seed(2);
    await store().evaluatePeriod("P1");
    const before = store().results.get("P1")!;
    motor.calls = [];
    await store().viewPeriod("P1");
    await flush();
    await flush();
    expect(store().viewed?.periodId).toBe("P1");
    expect(motor.calls).toEqual([]);
    expect(store().evaluation).toEqual(IDLE);
    expect(store().results.get("P1")).toBe(before);
  }, 60_000);

  it("3. ver un período durante «Calcular todos» no cancela el lote ni cambia el total", async () => {
    seed(3);
    const all = store().evaluateAll();
    const first = await workerAt(0);
    await store().viewPeriod("P2");
    await store().viewPeriod("P1");
    expect(first.terminated).toBe(false);
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P1", total: 3 });
    first.finish();
    (await workerAt(1)).finish();
    (await workerAt(2)).finish();
    await all;
    expect(keysOf()).toEqual(["P1", "P2", "P3"]);
    expect(motor.calls).toEqual(["P1", "P2", "P3"]);
    expect(FakeWorker.instances).toHaveLength(3);
    expect(store().evaluation).toEqual(IDLE);
    expect(store().error).toBeNull();
  });

  it("4. seleccionar un período sin cifra durante «Calcular todos» no cancela el lote", async () => {
    seed(3);
    const all = store().evaluateAll();
    const first = await workerAt(0);
    const selecting = store().selectPeriod("P3");
    expect(first.terminated).toBe(false);
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P1", total: 3 });
    first.finish();
    (await workerAt(1)).finish();
    (await workerAt(2)).finish();
    await Promise.all([all, selecting]);
    expect(keysOf()).toEqual(["P1", "P2", "P3"]);
    expect(motor.calls).toEqual(["P1", "P2", "P3"]);
    expect(store().selectedPeriodId).toBe("P3");
  });

  it("5. ver P2 y, con su cálculo en curso, ver P3: ambos con cifra, P2 no se cancela, orden P2 → P3", async () => {
    seed(3);
    await store().viewPeriod("P2");
    const first = await workerAt(0);
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P2" });
    await store().viewPeriod("P3");
    expect(first.terminated).toBe(false);
    expect(FakeWorker.instances).toHaveLength(1);
    expect(store().error).toBeNull();
    first.finish();
    (await workerAt(1)).finish();
    await waitResults(["P2", "P3"]);
    await waitIdle();
    expect(motor.calls).toEqual(["P2", "P3"]);
    expect(FakeWorker.instances).toHaveLength(2);
    expect(store().results.get("P2")!.evaluationKey).toBe(planEvaluationKey("P2"));
    expect(store().results.get("P3")!.evaluationKey).toBe(planEvaluationKey("P3"));
  });

  it("6. cambiar el umbral durante el cálculo automático no deja cifras con la clave vieja", async () => {
    seed(2);
    const oldKey = planEvaluationKey("P1");
    await store().viewPeriod("P1");
    const worker = await workerAt(0);
    store().setMinedThreshold(3);
    worker.finish();
    await waitIdle();
    await flush();
    expect(FakeWorker.instances).toHaveLength(1);
    expect(planEvaluationKey("P1")).not.toBe(oldKey);
    expect([...store().results.values()].some((result) => result.evaluationKey === oldKey)).toBe(false);
    for (const [id, result] of store().results) expect(result.evaluationKey).toBe(planEvaluationKey(id));
  });

  it("7. reemplazar el plan durante el cálculo automático no publica nada en el plan nuevo", async () => {
    seed(2);
    await store().viewPeriod("P1");
    const worker = await workerAt(0);
    store().newPlan();
    seed(2);
    worker.finish();
    await flush();
    await flush();
    expect(FakeWorker.instances).toHaveLength(1);
    expect(store().results.size).toBe(0);
    expect(store().evaluation.status).toBe("idle");
    expect(motor.calls).toEqual(["P1"]);
  });

  it("8. loadExamplePlan calcula «Actual» exactamente una vez", async () => {
    installFakeWorker(true);
    const fsName = "node:fs";
    const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string): Uint8Array };
    const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
    vi.stubGlobal("fetch", async (url: string) => {
      const bytes = new Uint8Array(fs.readFileSync(`${cwd}/public/samples/${url.split("/").pop()!}`));
      return {
        ok: true, json: async () => JSON.parse(new TextDecoder().decode(bytes)), arrayBuffer: async () => bytes.buffer,
      };
    });
    await store().loadExamplePlan();
    expect(store().error).toBeNull();
    expect(store().viewed?.periodId).toBe("P1");
    expect(store().results.get("P1")?.evaluationKey).toBe(planEvaluationKey("P1"));
    expect(motor.calls.filter((id) => id === "P1")).toHaveLength(1);
    expect(motor.calls).toEqual(["P1"]);
    expect(store().evaluation.status).toBe("idle");
  }, 120_000);

  it("9. borrar un período encolado lo salta; los demás se calculan", async () => {
    seed(3);
    const first = store().evaluatePeriod("P1");
    const worker = await workerAt(0);
    await store().viewPeriod("P2");
    await store().viewPeriod("P3");
    store().removePeriod("P2");
    expect(worker.terminated).toBe(false);
    worker.finish();
    (await workerAt(1)).finish();
    await first;
    await waitIdle();
    expect(store().plan!.periods.map((p) => p.id)).toEqual(["P1", "P3"]);
    expect(keysOf()).toEqual(["P1", "P3"]);
    expect(motor.calls).toEqual(["P1", "P3"]);
    expect(FakeWorker.instances).toHaveLength(2);
    expect(store().error).toBeNull();
  });

  describe("10. una vista que falla o queda vieja no evalúa", () => {
    it("10a. activación fallida", async () => {
      seed(1);
      const views = stubActivations(1);
      try {
        views.finish[0]!({ outcome: "failed", terrainKey: null });
        await store().viewPeriod("P1");
        await flush();
      } finally {
        views.restore();
      }
      expect(store().viewed).toBeNull();
      expect(store().error).toBe("No se pudo mostrar el período.");
      expect(motor.calls).toEqual([]);
      expect(FakeWorker.instances).toHaveLength(0);
      expect(store().evaluation).toEqual(IDLE);
    });

    it("10b. activación superseded", async () => {
      seed(1);
      const views = stubActivations(1);
      try {
        views.finish[0]!({ outcome: "superseded", terrainKey: null });
        await store().viewPeriod("P1");
        await flush();
      } finally {
        views.restore();
      }
      expect(store().viewed).toBeNull();
      expect(store().error).toBe("Otra carga de terreno reemplazó a la del período.");
      expect(motor.calls).toEqual([]);
      expect(store().evaluation).toEqual(IDLE);
    });

    it("10c. una vista vieja que termina después de la ganadora no evalúa; la ganadora sí", async () => {
      seed(2);
      const views = stubActivations(2);
      try {
        const first = store().viewPeriod("P1");
        const second = store().viewPeriod("P2");
        const key = { terrain_id: "ganadora", epoch: 42 };
        useTerrainStore.setState({ terrainKey: key });
        views.finish[1]!({ outcome: "activated", terrainKey: key });
        await second;
        views.finish[0]!({ outcome: "activated", terrainKey: key });
        await first;
        await flush();
      } finally {
        views.restore();
      }
      expect(store().viewed?.periodId).toBe("P2");
      expect(motor.calls).toEqual(["P2"]);
      expect(FakeWorker.instances).toHaveLength(1);
    });

    it("10d. el terreno del período se reemplazó durante la activación", async () => {
      seed(1);
      const views = stubActivations(1);
      try {
        const view = store().viewPeriod("P1");
        usePlanStore.setState({ terrains: new Map([["P1" as PlanPeriodId, tiny("P1", 50)]]) });
        const key = { terrain_id: "plan-test-P1", epoch: 1 };
        useTerrainStore.setState({ terrainKey: key });
        views.finish[0]!({ outcome: "activated", terrainKey: key });
        await view;
        await flush();
      } finally {
        views.restore();
      }
      expect(store().viewed).toBeNull();
      expect(motor.calls).toEqual([]);
      expect(store().evaluation).toEqual(IDLE);
    });
  });

  it("12. seleccionar otro período durante «Calcular» de uno no lo cancela", async () => {
    seed(2);
    const first = store().evaluatePeriod("P1");
    const worker = await workerAt(0);
    const second = store().selectPeriod("P2");
    expect(worker.terminated).toBe(false);
    expect(FakeWorker.instances).toHaveLength(1);
    expect(store().selectedPeriodId).toBe("P2");
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P1" });
    worker.finish();
    (await workerAt(1)).finish();
    await Promise.all([first, second]);
    expect(keysOf()).toEqual(["P1", "P2"]);
    expect(store().results.get("P1")!.evaluationKey).toBe(planEvaluationKey("P1"));
    expect(store().results.get("P2")!.evaluationKey).toBe(planEvaluationKey("P2"));
    expect(motor.calls).toEqual(["P1", "P2"]);
    expect(FakeWorker.instances).toHaveLength(2);
    expect(store().evaluation).toEqual(IDLE);
    expect(store().error).toBeNull();
  });

  it("11. ver un período fuera del lote lo suma al lote y al total", async () => {
    seed(3);
    const third = store().evaluatePeriod("P3");
    (await workerAt(0)).finish();
    await third;
    expect(keysOf()).toEqual(["P3"]);
    const all = store().evaluateAll();
    const first = await workerAt(1);
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P1", total: 2 });
    store().placeRadar("P3", "R1", { x: 200, y: 200 }, "manual");
    expect(keysOf()).toEqual([]);
    await store().viewPeriod("P3");
    expect(first.terminated).toBe(false);
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P1", total: 3 });
    first.finish();
    (await workerAt(2)).finish();
    (await workerAt(3)).finish();
    await all;
    expect(keysOf()).toEqual(["P1", "P2", "P3"]);
    expect(motor.calls).toEqual(["P3", "P1", "P2", "P3"]);
    expect(store().evaluation).toEqual(IDLE);
  });
});
