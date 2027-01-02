/**
 * F6 (D23): al terminar la carga del «Plan de ejemplo», si el historial de análisis está vacío en ese momento, el
 * visor muestra «Actual» (`viewPeriod("P1")`) y después se evalúa P1. Si hay historial, el visor conserva su estado.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canViewPeriodWithoutConfirm, planEvaluationKey, planViewedPeriod, usePlanStore } from "./planStore";
import { useAnalysisStore } from "./analysisStore";
import type { HistoryEntry } from "./analysisStore";
import { useQualityPolicyStore } from "./qualityPolicyStore";
import { useTerrainStore } from "./terrainStore";
import { runPlanWorkerJob } from "../workers/planWorker";
import type { PlanWorkerRequest } from "../workers/planWorker";
import { LOS_PERFORMANCE_STORAGE_KEY, setLOSPerformanceMode } from "../services/losPerformance";

// Gancho que corre justo antes de cargar cada terreno de muestra: sirve para sembrar el historial o cancelar el plan
// «durante la carga». Los assets, el WASM y el Worker (en el mismo hilo) son los reales.
const hooks = vi.hoisted(() => ({ onSample: null as null | ((asset: string) => void | Promise<void>) }));
vi.mock("../services/planTerrains", async (importOriginal) => {
  const original = await importOriginal<typeof import("../services/planTerrains")>();
  return {
    ...original,
    loadPlanSampleTerrain: async (...args: Parameters<typeof original.loadPlanSampleTerrain>) => {
      await hooks.onSample?.(args[0]);
      return original.loadPlanSampleTerrain(...args);
    },
  };
});

const store = () => usePlanStore.getState();
const ENTRY = (): HistoryEntry => ({ selected: false } as HistoryEntry);

async function readSample(name: string): Promise<Uint8Array> {
  const fsName = "node:fs";
  const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string): Uint8Array };
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  return new Uint8Array(fs.readFileSync(`${cwd}/public/samples/${name}`));
}

class FakeWorker {
  static instances: FakeWorker[] = [];
  requests: Array<Pick<PlanWorkerRequest, "performanceMode" | "periodId">> = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  constructor() { FakeWorker.instances.push(this); }
  postMessage(request: PlanWorkerRequest): void {
    this.requests.push({ performanceMode: request.performanceMode, periodId: request.periodId });
    void runPlanWorkerJob(request, (message) => {
      if (!this.terminated) this.onmessage?.({ data: message } as MessageEvent);
    });
  }
  terminate(): void { this.terminated = true; }
}

type Activate = ReturnType<typeof useTerrainStore.getState>["activatePlanPeriodTerrain"];
const restores: (() => void)[] = [];

/**
 * Envuelve `activatePlanPeriodTerrain` para contar llamadas, intervenir en ellas o sustituir su resultado. Se instala
 * con `setState` (zustand copia el estado en cada cambio, así que un `spyOn` sobre el objeto se perdería).
 */
function spyActivate(around?: (call: () => ReturnType<Activate>, n: number) => ReturnType<Activate>) {
  const original = useTerrainStore.getState().activatePlanPeriodTerrain;
  let calls = 0;
  const wrapper: Activate = (...args) => {
    const n = ++calls;
    const call = () => original(...args);
    return around ? around(call, n) : call();
  };
  useTerrainStore.setState({ activatePlanPeriodTerrain: wrapper });
  restores.push(() => useTerrainStore.setState({ activatePlanPeriodTerrain: original }));
  return { calls: () => calls };
}

describe("F6: el plan de ejemplo muestra «Actual» si el historial está vacío", () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    vi.stubGlobal("Worker", FakeWorker);
    URL.createObjectURL = () => "blob:plan-f6";
    URL.revokeObjectURL = () => undefined;
    vi.stubGlobal("fetch", async (url: string) => {
      const bytes = await readSample(url.split("/").pop()!);
      return { ok: true, json: async () => JSON.parse(new TextDecoder().decode(bytes)), arrayBuffer: async () => bytes.buffer };
    });
    hooks.onSample = null;
    store().clearPlan();
    useQualityPolicyStore.getState().resetPolicy();
    useAnalysisStore.setState({ history: [], radarPosition: null });
  });
  afterEach(() => {
    hooks.onSample = null;
    for (const restore of restores.splice(0).reverse()) restore();
    vi.unstubAllGlobals();
    localStorage.removeItem(LOS_PERFORMANCE_STORAGE_KEY);
    store().clearPlan();
  });

  it("el predicado compartido solo mira el historial del momento", () => {
    expect(canViewPeriodWithoutConfirm()).toBe(true);
    useAnalysisStore.setState({ history: [ENTRY()] });
    expect(canViewPeriodWithoutConfirm()).toBe(false);
    useAnalysisStore.setState({ history: [] });
    expect(canViewPeriodWithoutConfirm()).toBe(true);
  });

  it("historial vacío: P1 queda visto, el terreno activo es su clave y las cifras de P1 están calculadas", async () => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 24, deviceMemory: 8 });
    setLOSPerformanceMode("max");
    const before = useTerrainStore.getState().terrainKey;
    await store().loadExamplePlan();
    expect(store().error).toBeNull();
    const viewed = planViewedPeriod(store());
    expect(store().viewed?.periodId).toBe("P1");
    expect(viewed?.periodId).toBe("P1");
    const active = useTerrainStore.getState().terrainKey;
    expect(active).not.toBe(before);
    expect(active).toEqual(store().viewed!.terrainKey);
    const key = planEvaluationKey("P1");
    expect(key).not.toBeNull();
    expect(store().results.get("P1")?.evaluationKey).toBe(key);
    expect(FakeWorker.instances.flatMap((worker) => worker.requests)).toEqual([{ periodId: "P1", performanceMode: "max" }]);
    expect(store().evaluation.status).not.toBe("running");
    expect(useAnalysisStore.getState().history).toEqual([]);
  }, 120_000);

  it("historial con una entrada: no se ve nada, el terreno activo y el historial quedan idénticos", async () => {
    const history = [ENTRY()];
    useAnalysisStore.setState({ history });
    const before = useTerrainStore.getState().terrainKey;
    const { calls } = spyActivate();
    await store().loadExamplePlan();
    expect(store().error).toBeNull();
    expect(store().viewed).toBeNull();
    expect(calls()).toBe(0);
    expect(useTerrainStore.getState().terrainKey).toBe(before);
    expect(useAnalysisStore.getState().history).toBe(history);
    expect(store().results.get("P1")).toBeDefined();
  }, 120_000);

  it("una entrada que aparece en el historial durante la carga: no se ve nada", async () => {
    const history = [ENTRY()];
    hooks.onSample = (asset) => { if (asset === "t2") useAnalysisStore.setState({ history }); };
    const before = useTerrainStore.getState().terrainKey;
    const { calls } = spyActivate();
    await store().loadExamplePlan();
    expect(store().error).toBeNull();
    expect(store().viewed).toBeNull();
    expect(calls()).toBe(0);
    expect(useTerrainStore.getState().terrainKey).toBe(before);
    expect(useAnalysisStore.getState().history).toBe(history);
  }, 120_000);

  it.each([["clearPlan"], ["newPlan"]] as const)("%s() durante la carga: no se ve nada y no hay error", async (action) => {
    hooks.onSample = (asset) => { if (asset === "t2") store()[action](); };
    const before = useTerrainStore.getState().terrainKey;
    const { calls } = spyActivate();
    await store().loadExamplePlan();
    expect(store().error).toBeNull();
    expect(store().viewed).toBeNull();
    expect(calls()).toBe(0);
    expect(useTerrainStore.getState().terrainKey).toBe(before);
    expect(store().results.size).toBe(0);
    expect(FakeWorker.instances).toHaveLength(0);
    expect(store().plan?.name ?? null).toBe(action === "newPlan" ? "Plan de monitoreo" : null);
  }, 120_000);

  it("newPlan() mientras se activa «Actual»: el plan nuevo ni se ve ni se evalúa ni recibe error", async () => {
    spyActivate(async (call, n) => {
      if (n === 1) store().newPlan();
      return call();
    });
    await store().loadExamplePlan();
    expect(store().plan?.name).toBe("Plan de monitoreo");
    expect(store().error).toBeNull();
    expect(store().viewed).toBeNull();
    expect(store().results.size).toBe(0);
    expect(store().evaluation.status).toBe("idle");
    expect(FakeWorker.instances).toHaveLength(0);
  }, 120_000);

  it("un segundo loadExamplePlan() durante el primero: solo el último ve «Actual»", async () => {
    const { calls } = spyActivate();
    const first = store().loadExamplePlan();
    const second = store().loadExamplePlan();
    await Promise.all([first, second]);
    expect(store().error).toBeNull();
    expect(calls()).toBe(1);
    expect(store().viewed?.periodId).toBe("P1");
    expect(useTerrainStore.getState().terrainKey).toEqual(store().viewed!.terrainKey);
    expect(store().results.get("P1")?.evaluationKey).toBe(planEvaluationKey("P1"));
  }, 120_000);

  it("un segundo loadExamplePlan() mientras el primero activa «Actual»: el primero no evalúa y el último gana", async () => {
    let second: Promise<void> | null = null;
    const { calls } = spyActivate(async (call, n) => {
      if (n === 1) second = store().loadExamplePlan();
      return call();
    });
    await store().loadExamplePlan();
    await second;
    expect(store().error).toBeNull();
    expect(calls()).toBe(2);
    expect(store().viewed?.periodId).toBe("P1");
    expect(store().results.get("P1")?.evaluationKey).toBe(planEvaluationKey("P1"));
  }, 120_000);

  it("si ver «Actual» falla, su error queda y la evaluación igual se hace", async () => {
    spyActivate(async () => ({ outcome: "superseded", terrainKey: null }) as Awaited<ReturnType<Activate>>);
    await store().loadExamplePlan();
    expect(store().viewed).toBeNull();
    expect(store().error).toBe("Otra carga de terreno reemplazó a la del período.");
    expect(store().results.get("P1")?.evaluationKey).toBe(planEvaluationKey("P1"));
  }, 120_000);
});
