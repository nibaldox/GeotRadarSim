/**
 * Paquete V · carreras de «Analizar en el visor» (DESIGN §14.9 V1–V6, V8, V9). Temporizadores falsos para el sondeo de 1 s
 * del store; cada prueba parte de un historial vacío (`resetStores`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async (importOriginal) => {
  const original = await importOriginal<typeof import("./api")>();
  return { ...original, runLOSAnalysis: vi.fn(), getLOSJob: vi.fn(), cancelLOSAnalysis: vi.fn(), releaseLOSJob: vi.fn() };
});

import * as api from "./api";
import { resolveRadar } from "./api";
import { retainedPlanLos } from "./planEvaluation";
import { analyzeViewedPeriod, planViewerPreflight, planViewerRelations, usePlanViewerRun } from "./planViewerAnalysis";
import { acquirePlacementRunLock, effectiveRadar, isSuggestionRunning, placementRunOwner } from "../placement/suggestPositions";
import { useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry } from "../store/analysisStore";
import { usePlanStore } from "../store/planStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import { LOSCellState } from "../types/api";
import type { JobResponse, LOSRequest, LOSResponse } from "../types/api";
import type { Plan, PlanPeriodTerrain, PlanPlacement, PlanRadar } from "../types/plan";
import { createPlanPeriodTerrain, planGroundZ } from "../utils/planCalc";
import { losResponseFromWasm } from "../utils/planLos";
import type { PlanWasmLos } from "../utils/planLos";

// ---- Terreno y LOS falsos (deterministas, por posición) ----
const N = 30;
const RES = 10;
const BOUNDS = { min_x: 1000, min_y: 2000, max_x: 1290, max_y: 2290, min_z: 95, max_z: 110 };
const KEY = { terrain_id: "viewer-activo", epoch: 5 };
const GRID: number[][] = Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, c) =>
  (r >= N - 2 && c >= N - 2 ? Number.NaN : 100 + 4 * Math.sin(r / 3) * Math.cos(c / 4))));

type FakeRadar = { min_range_m: number; max_range_m: number; scan_pattern: "RAR" | "SAR360"; azimuth_range_deg: readonly [number, number] | null };
function fakeOut(x: number, y: number, z: number, radar: FakeRadar): PlanWasmLos {
  const size = N * N;
  const cell_states = new Uint8Array(size);
  const quality = new Float32Array(size).fill(-1);
  const projection = new Float32Array(size).fill(Number.NaN);
  let visible = 0;
  let shadow = 0;
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const i = r * N + c;
      if (!Number.isFinite(GRID[r]![c]!)) { cell_states[i] = LOSCellState.NODATA; continue; }
      const dx = BOUNDS.min_x + c * RES - x;
      const dy = BOUNDS.min_y + r * RES - y;
      const d = Math.hypot(dx, dy);
      if (d < radar.min_range_m || d > radar.max_range_m) { cell_states[i] = LOSCellState.OUT_OF_RANGE; continue; }
      if (radar.scan_pattern !== "SAR360" && radar.azimuth_range_deg) {
        const bearing = (Math.atan2(dx, dy) * 180) / Math.PI;
        const [lo, hi] = radar.azimuth_range_deg;
        if (lo <= hi ? bearing < lo || bearing > hi : bearing < lo && bearing > hi) { cell_states[i] = LOSCellState.OUTSIDE_FOV; continue; }
      }
      if ((r * 7 + c * 3 + Math.round(x + y + z)) % 5 === 0) { cell_states[i] = LOSCellState.SHADOW; shadow++; continue; }
      cell_states[i] = LOSCellState.VISIBLE;
      visible++;
      quality[i] = Math.fround(((r * 13 + c * 7 + Math.round(x)) % 97) / 100);
      projection[i] = Math.fround(((r * 5 + c * 11 + Math.round(y)) % 89) / 100);
    }
  }
  return { cell_states, quality, projection, visible_count: visible, shadow_count: shadow, unknown_ray_count: 0 };
}
/** El radar efectivo que arma `services/api.ts` para una petición LOS (perfil + overrides). */
function radarOfRequest(req: LOSRequest): FakeRadar {
  const profile = resolveRadar(req.radar_model_id)!;
  return effectiveRadar(profile, {
    rangeMin: req.range_min_m ?? null, rangeMax: req.range_max_m ?? null, elMin: req.el_min_deg ?? null, elMax: req.el_max_deg ?? null,
    azCenter: req.az_center_deg ?? null, azWidth: req.az_width_deg ?? null,
  });
}
const responseOf = (out: PlanWasmLos): LOSResponse => losResponseFromWasm(out, N, N, RES);

// ---- API falsa del análisis normal ----
const jobs = new Map<string, LOSRequest>();
const requests: LOSRequest[] = [];
let nextJob = 0;
const behavior = { hang: false, failAt: null as number | null, at: new Map<number, () => void>() };
function installApi(): void {
  jobs.clear();
  requests.length = 0;
  nextJob = 0;
  Object.assign(behavior, { hang: false, failAt: null });
  behavior.at.clear();
  vi.mocked(api.runLOSAnalysis).mockImplementation(async (req: LOSRequest) => {
    const job_id = `los-job-${++nextJob}`;
    jobs.set(job_id, { ...req, radar_position: { ...req.radar_position } });
    requests.push(jobs.get(job_id)!);
    return { job_id, status: "PENDING", created_at: "now" } as JobResponse;
  });
  vi.mocked(api.getLOSJob).mockImplementation((async (id: string) => {
    const req = jobs.get(id)!;
    const hook = behavior.at.get(Number(id.split("-").pop()));
    if (hook) { behavior.at.delete(Number(id.split("-").pop())); hook(); }
    if (behavior.hang) return { job_id: id, status: "PENDING", created_at: "now" };
    if (behavior.failAt !== null && Number(id.split("-").pop()) === behavior.failAt) {
      return { job_id: id, status: "FAILED", created_at: "now", error: "falló el LOS" };
    }
    const { x, y, z } = req.radar_position;
    return { job_id: id, status: "COMPLETED", created_at: "now", result: responseOf(fakeOut(x, y, z, radarOfRequest(req))) };
  }) as unknown as typeof api.getLOSJob);
}

async function drive<T>(promise: Promise<T>, maxMs = 120_000): Promise<T> {
  let settled = false;
  const tracked = promise.finally(() => { settled = true; });
  for (let t = 0; t < maxMs && !settled; t += 250) await vi.advanceTimersByTimeAsync(250);
  return tracked;
}

// ---- Plan de prueba ----
type Overrides = { rangeMin: number | null; rangeMax: number | null; elMin: number | null; elMax: number | null; azCenter: number | null; azWidth: number | null };
const NO_OVERRIDES: Overrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
interface TeamSpec { model: string; overrides?: Partial<Overrides>; at: readonly [number, number]; azCenterDeg?: number | null; scan?: number | null; dz?: number }
const SPECS: readonly TeamSpec[] = [
  { model: "groundprobe-ssr-fx", overrides: { rangeMax: 190 }, at: [1100, 2100] },
  { model: "ibis-arcsar360", at: [1200, 2150], scan: 7 },
  { model: "groundprobe-ssr-fx", at: [1150, 2200], azCenterDeg: 30, overrides: { rangeMax: 260 } },
];
let terrain: PlanPeriodTerrain;
function params(spec: TeamSpec): PlanRadar["params"] {
  const profile = resolveRadar(spec.model)!;
  const overrides = { ...NO_OVERRIDES, ...spec.overrides };
  return {
    modelId: profile.model_id, modelName: profile.display_name, overrides,
    scan: spec.scan == null ? { timeMin: 4, overridden: false, factorySweepDeg: 150 } : { timeMin: spec.scan, overridden: true, factorySweepDeg: 360 },
    effective: effectiveRadar(profile, overrides),
  };
}
function seed(specs: readonly TeamSpec[] = SPECS): Plan {
  terrain = createPlanPeriodTerrain(GRID, { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8, resolution: RES,
    rows: N, cols: N, bounds: BOUNDS, gridSha256: "b".repeat(64) }, { terrain_id: "plan-test-P1", epoch: 1 });
  const radars: PlanRadar[] = specs.map((spec, i) => ({ id: `R${i + 1}` as PlanRadar["id"], number: i + 1,
    color: ["#ff4444", "#44aaff", "#44ff88", "#ffaa00"][i]!, params: params(spec) }));
  const placementOf = (spec: TeamSpec): PlanPlacement => {
    const ground = planGroundZ(terrain, spec.at[0], spec.at[1]);
    if (ground.kind !== "ok") throw new Error("posición sin datos");
    return { kind: "installed", x: spec.at[0], y: spec.at[1], heightAboveGroundM: 2, installGroundZ: ground.z + (spec.dz ?? 0),
      installedInPeriodId: "P1", azCenterDeg: spec.azCenterDeg ?? null, source: "manual" };
  };
  const plan: Plan = { name: "Plan de prueba", minedThresholdM: 2, radars, nextRadarNumber: specs.length + 1, nextPeriodNumber: 2,
    periods: [{ id: "P1", name: "Actual", date: null, terrainRef: terrain.ref, areas: [],
      placements: radars.map((radar, i) => ({ radarId: radar.id, placement: placementOf(specs[i]!) })) }] };
  useTerrainStore.setState({ metadata: { terrain_id: KEY.terrain_id, bounds: BOUNDS, resolution: RES, grid_rows: N, grid_cols: N },
    grid: terrain.grid as number[][], terrainKey: { ...KEY }, terrainEpoch: KEY.epoch, loading: false });
  useAnalysisStore.getState().activateTerrain({ ...KEY });
  usePlanStore.setState({ plan, terrains: new Map([["P1" as const, terrain]]), results: new Map(), selectedPeriodId: "P1",
    viewed: { periodId: "P1", terrainKey: { ...KEY }, revision: 1 }, pendingTerrains: [], error: null, notice: null });
  return plan;
}

const initialTerrain = useTerrainStore.getState();
const initialAnalysis = useAnalysisStore.getState();
const initialPolicy = useQualityPolicyStore.getState();
function resetStores(): void {
  useAnalysisStore.getState().cancelAnalysis();
  usePlanStore.getState().clearPlan();
  useVectorStore.getState().reset();
  useTerrainStore.setState(initialTerrain, true);
  useAnalysisStore.setState(initialAnalysis, true);
  useQualityPolicyStore.setState(initialPolicy, true);
  usePlanViewerRun.setState({ run: null, running: false, done: 0, total: 0 });
  retainedPlanLos.clear();
  localStorage.clear();
}
const NEVER = new AbortController().signal;
const analysis = () => useAnalysisStore.getState();
const run = (signal: AbortSignal = NEVER, onProgress?: (done: number, total: number) => void) =>
  drive(analyzeViewedPeriod({ signal, onProgress }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetStores();
  installApi();
});
afterEach(() => {
  resetStores();
  vi.useRealTimers();
});

function userEntry(n: number): HistoryEntry {
  const position = { x: 1050 + n, y: 2050, z: 101 };
  const result = responseOf(fakeOut(position.x, position.y, position.z, { min_range_m: 0, max_range_m: 500, scan_pattern: "SAR360", azimuth_range_deg: null }));
  return {
    origin: "user", position, coveragePct: result.coverage_pct, timestamp: "00:00", result, radarId: "ibis-arcsar360", selected: false,
    terrain_id: KEY.terrain_id, terrain_epoch: KEY.epoch,
    snapshot: { terrainKey: { ...KEY }, analysisId: `user-${n}`, sourceAnalysisIds: [`user-${n}`], generation: 0,
      radars: [{ radarId: "ibis-arcsar360", radarModelId: "ibis-arcsar360", position, overrides: { ...NO_OVERRIDES },
        identity: { number: n, color: ["#ff4444", "#44aaff", "#44ff88", "#ffaa00", "#cc44ff", "#ff88cc", "#00ffcc", "#ffff44", "#008877", "#777700"][n - 1]! } }] },
  };
}

/** Registra cada llamada de V al store del análisis (con sus argumentos) sin cambiar el comportamiento. */
function spyOnAnalysis(): string[] {
  const log: string[] = [];
  const names = ["selectRadar", "setOverrides", "setScanTimeOverride", "setRadarPosition", "runAnalysisAndWait", "setHistorySelection"] as const;
  const patch: Record<string, unknown> = {};
  for (const name of names) {
    const original = analysis()[name] as (...args: unknown[]) => unknown;
    patch[name] = (...args: unknown[]) => {
      log.push(`${name}:${JSON.stringify(name === "runAnalysisAndWait" ? args[0] : args)}`);
      return original(...args);
    };
  }
  useAnalysisStore.setState(patch);
  return log;
}


const SUPERSEDED = "El plan, el período o el radar cambiaron durante el análisis; no se mostró la unión.";
const selected = () => analysis().history.filter((e) => e.selected);
/** V8: ninguna salida que no sea `published` deja una unión parcial seleccionada ni llama a `setHistorySelection`. */
function expectNoPartialUnion(log: readonly string[]): void {
  expect(log.some((l) => l.startsWith("setHistorySelection"))).toBe(false);
  expect(selected().length).toBeLessThanOrEqual(1);
  expect(analysis().activeSnapshot?.sourceAnalysisIds.length ?? 0).toBeLessThanOrEqual(1);
  expect(isSuggestionRunning()).toBe(false);
  expect(usePlanViewerRun.getState().running).toBe(false);
  expect(planViewerRelations()).toEqual([]); // una corrida incompleta no muestra «En el visor: R n»
}
const started = (signal: AbortSignal = NEVER) => {
  const promise = analyzeViewedPeriod({ signal });
  return { promise, settle: () => drive(promise) };
};

describe("V1 · el Radar, la posición o el historial cambian durante la corrida", () => {
  const actions: Array<[string, () => void]> = [
    ["selectRadar", () => analysis().selectRadar("reutech-msr")],
    ["setRadarPosition", () => analysis().setRadarPosition({ x: 1111, y: 2111, z: 105 })],
    ["setOverrides", () => analysis().setOverrides({ rangeMax: 77 })],
    ["setRangeOverrides", () => analysis().setRangeOverrides(1, 2)],
    ["setElevationOverrides", () => analysis().setElevationOverrides(-10, 10)],
    ["setAzimuthOverrides", () => analysis().setAzimuthOverrides(10, 20)],
    ["setScanTimeOverride", () => analysis().setScanTimeOverride(9)],
  ];
  it.each(actions)("%s durante el LOS del Equipo 1 → superseded, sin selección", async (_name, act) => {
    seed();
    const log = spyOnAnalysis();
    behavior.at.set(1, act);
    const outcome = await run();
    expect(outcome.status).toBe("superseded");
    expect(outcome.message).toContain(SUPERSEDED);
    expect(requests).toHaveLength(1); // no corrió ningún otro equipo
    expectNoPartialUnion(log);
  });

  it("removeHistoryEntry durante el LOS del Equipo 2 → superseded; el aviso no menciona la entrada que ya no está", async () => {
    seed();
    const log = spyOnAnalysis();
    behavior.at.set(2, () => analysis().removeHistoryEntry(0));
    const outcome = await run();
    expect(outcome.status).toBe("superseded");
    expect(outcome.leftInHistory).toEqual([]);
    expect(outcome.message).toBe(SUPERSEDED);
    expectNoPartialUnion(log);
  });

  it("un cambio sincrónico de otro suscriptor justo después de fijar la posición se detecta antes de correr (paso 5)", async () => {
    seed();
    const log = spyOnAnalysis();
    const original = analysis().setRadarPosition;
    useAnalysisStore.setState({ setRadarPosition: (position) => { original(position); analysis().setRangeOverrides(5, 6); } });
    const outcome = await run();
    expect(outcome.status).toBe("superseded");
    expect(requests).toHaveLength(0);
    expect(log.some((l) => l.startsWith("runAnalysisAndWait"))).toBe(false);
    expectNoPartialUnion(log);
  });

  it("si el usuario borra una entrada de la corrida antes de seleccionar → superseded, sin seleccionar", async () => {
    seed();
    const log = spyOnAnalysis();
    const original = analysis().runAnalysisAndWait;
    let calls = 0;
    useAnalysisStore.setState({ runAnalysisAndWait: async (id, options) => {
      const result = await original(id, options);
      if (++calls === 3) analysis().removeHistoryEntry(1);
      return result;
    } });
    const outcome = await run();
    expect(outcome.status).toBe("superseded");
    expect(requests).toHaveLength(3);
    expect(outcome.leftInHistory).toHaveLength(2); // solo las que siguen en el historial
    expectNoPartialUnion(log);
  });
});

describe("V2 · cambia el plan, la política o la métrica durante la corrida", () => {
  const actions: Array<[string, () => void]> = [
    ["placeRadar (posición)", () => usePlanStore.getState().placeRadar("P1", "R1", { x: 1105, y: 2105 }, "manual")],
    ["setMinedThreshold", () => usePlanStore.getState().setMinedThreshold(3)],
    ["removeRadar", () => usePlanStore.getState().removeRadar("R1")],
    ["política de calidad", () => { useQualityPolicyStore.getState().setPolicy({ mediumMin: 0.3, highMin: 0.6 }); }],
    ["métrica (modo de visualización)", () => useVectorStore.getState().setVisualizationMode("SENSITIVITY")],
  ];
  it.each(actions)("%s → superseded; la entrada ya insertada se informa y no se selecciona nada", async (_name, act) => {
    seed();
    const log = spyOnAnalysis();
    behavior.at.set(1, act);
    const outcome = await run();
    expect(outcome.status).toBe("superseded");
    expect(outcome.message).toContain(SUPERSEDED);
    // el LOS del Equipo 1 terminó (el plan no lo sabe): su entrada se registra y se informa
    expect(outcome.leftInHistory).toEqual([expect.objectContaining({ radarId: "R1" })]);
    expect(outcome.message).toContain("Quedaron en el historial los análisis de Equipo 1; el análisis del período quedó incompleto.");
    expect(outcome.run).toMatchObject({ complete: false });
    expect(requests).toHaveLength(1);
    expectNoPartialUnion(log);
  });
});

describe("V3 · cambia el terreno o se ve otro período durante la corrida", () => {
  it("transición de terreno (importación del usuario) → superseded", async () => {
    seed();
    const log = spyOnAnalysis();
    behavior.at.set(1, () => analysis().beginTerrainTransition());
    const outcome = await run();
    expect(outcome.status).toBe("superseded");
    expect(requests).toHaveLength(1);
    expectNoPartialUnion(log);
  });

  it("«Ver otro período» (viewed → null) → superseded", async () => {
    seed();
    const log = spyOnAnalysis();
    behavior.at.set(1, () => usePlanStore.setState({ viewed: null }));
    const outcome = await run();
    expect(outcome.status).toBe("superseded");
    expectNoPartialUnion(log);
  });

  it("el terreno activo cambia de clave (la suscripción del plan anula la vista) → superseded", async () => {
    seed();
    const log = spyOnAnalysis();
    behavior.at.set(1, () => useTerrainStore.setState({ terrainKey: { ...KEY, epoch: 9 } }));
    const outcome = await run();
    expect(outcome.status).toBe("superseded");
    expect(usePlanStore.getState().viewed).toBeNull();
    expectNoPartialUnion(log);
  });
});

describe("V4 · candado compartido entre llamadores", () => {
  it("V contra V: la segunda corrida simultánea responde busy y no toca nada; al terminar la primera, el candado queda libre", async () => {
    seed();
    behavior.hang = true;
    const first = started();
    await vi.advanceTimersByTimeAsync(10);
    expect(placementRunOwner()).toBe("plan-viewer");
    // con la primera corrida en vuelo, el LOS en curso (precondición 3) se informa antes que el candado (precondición 4)
    const second = await analyzeViewedPeriod({ signal: NEVER });
    expect(second).toMatchObject({ status: "busy", message: "Espera a que termine el cálculo en curso.", run: null, leftInHistory: [] });
    expect(requests).toHaveLength(1);
    // entre dos equipos de la primera corrida no hay LOS en vuelo: ahí lo que responde es el candado
    useAnalysisStore.setState({ loading: false });
    expect(await analyzeViewedPeriod({ signal: NEVER })).toMatchObject({ status: "busy", message: "Ya hay un análisis del plan en curso." });
    useAnalysisStore.setState({ loading: true });
    expect(placementRunOwner()).toBe("plan-viewer"); // el intento fallido no soltó el candado de la primera
    useAnalysisStore.getState().cancelAnalysis();
    expect((await first.settle()).status).toBe("cancelled");
    expect(placementRunOwner()).toBeNull();
  });

  it("V contra la sugerencia: con la sugerencia en curso, V responde busy; mientras V corre, la sugerencia no puede tomar el candado", async () => {
    seed();
    const suggestion = acquirePlacementRunLock("suggestion")!;
    expect(await analyzeViewedPeriod({ signal: NEVER })).toMatchObject({ status: "busy", message: "Ya hay una sugerencia de ubicación en curso." });
    expect(requests).toHaveLength(0);
    suggestion();
    behavior.hang = true;
    const controller = new AbortController();
    const running = started(controller.signal);
    await vi.advanceTimersByTimeAsync(10);
    expect(acquirePlacementRunLock("suggestion")).toBeNull();
    expect(isSuggestionRunning()).toBe(true); // el botón «Calcular sugerencia» del panel se deshabilita
    controller.abort();
    await running.settle();
    const free = acquirePlacementRunLock("suggestion");
    expect(free).toBeTypeOf("function");
    free!();
  });

  const exits: Array<[string, (controller: AbortController) => Promise<void> | void, string]> = [
    ["published", () => undefined, "published"],
    ["cancelled (abort)", (c) => { behavior.at.set(2, () => c.abort()); }, "cancelled"],
    ["cancelled (usuario)", () => { behavior.at.set(1, () => analysis().cancelAnalysis()); }, "cancelled"],
    ["failed (el LOS falla)", () => { behavior.failAt = 2; }, "failed"],
    ["failed (excepción del store)", () => { useAnalysisStore.setState({ selectRadar: () => { throw new Error("boom"); } }); }, "failed"],
    ["superseded", () => { behavior.at.set(1, () => analysis().setRangeOverrides(1, 2)); }, "superseded"],
  ];
  it.each(exits)("el candado se suelta en un finally en toda salida: %s", async (_name, arrange, status) => {
    seed();
    const controller = new AbortController();
    await arrange(controller);
    const outcome = await run(controller.signal);
    expect(outcome.status).toBe(status);
    expect(isSuggestionRunning()).toBe(false);
    expect(placementRunOwner()).toBeNull();
    expect(usePlanViewerRun.getState().running).toBe(false);
    const again = acquirePlacementRunLock("suggestion");
    expect(again).toBeTypeOf("function");
    again!();
  });
});

describe("V5 · corrida colgada", () => {
  it("un LOS que nunca termina se corta con la señal de aborto: cancelled, LOS cancelado, sin selección", async () => {
    seed();
    behavior.hang = true;
    const controller = new AbortController();
    const log = spyOnAnalysis();
    const running = started(controller.signal);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(usePlanViewerRun.getState().running).toBe(true);
    expect(requests).toHaveLength(1);
    controller.abort();
    const outcome = await running.settle();
    expect(outcome).toMatchObject({ status: "cancelled", message: "Análisis del período cancelado.", run: null });
    expect(api.cancelLOSAnalysis).toHaveBeenCalled();
    expectNoPartialUnion(log);
  });

  it("abortar antes de empezar no cambia nada", async () => {
    seed();
    const controller = new AbortController();
    controller.abort();
    const before = JSON.stringify([analysis().history, analysis().selectedRadarId, analysis().radarPosition]);
    const outcome = await run(controller.signal);
    expect(outcome.status).toBe("cancelled");
    expect(requests).toHaveLength(0);
    expect(JSON.stringify([analysis().history, analysis().selectedRadarId, analysis().radarPosition])).toBe(before);
    expect(isSuggestionRunning()).toBe(false);
  });
});

describe("V6 · cambio dentro de la publicación (R8C-2)", () => {
  it("la entrada que quedó en el historial con la respuesta superseded se encuentra por identidad y se informa", async () => {
    seed();
    const log = spyOnAnalysis();
    let injected = false;
    const unsubscribe = useAnalysisStore.subscribe((state, previous) => {
      if (!injected && state.history.length > previous.history.length) {
        injected = true;
        analysis().setRangeOverrides(1, 2); // dentro de la publicación, antes de que la corrida vea el resultado
      }
    });
    const outcome = await run();
    unsubscribe();
    expect(injected).toBe(true);
    expect(outcome.status).toBe("superseded");
    const inserted = analysis().history[0]!;
    expect(outcome.leftInHistory).toEqual([{ radarId: "R1", analysisId: inserted.snapshot!.analysisId }]);
    expect(outcome.message).toContain("Quedaron en el historial los análisis de Equipo 1");
    expectNoPartialUnion(log);
  });
});

describe("V8 · falla o corte a mitad de la corrida (§14.5)", () => {
  it("el LOS del Equipo 2 falla: aviso partial, run incompleta con la entrada del Equipo 1 y sin selección", async () => {
    seed();
    const log = spyOnAnalysis();
    behavior.failAt = 2;
    const outcome = await run();
    expect(outcome.status).toBe("failed");
    expect(outcome.message).toContain("El análisis del Equipo 2 falló.");
    expect(outcome.message).toContain("Quedaron en el historial los análisis de Equipo 1; el análisis del período quedó incompleto.");
    expect(outcome.run).toMatchObject({ complete: false, entries: [{ radarId: "R1" }] });
    expect(usePlanViewerRun.getState().run).toEqual(outcome.run);
    expect(analysis().history).toHaveLength(1);
    expect(outcome.message).not.toMatch(/dtm-|los-job-|import-|stl-|sample-pit|plan-|\.stl|\.dxf/iu);
    expectNoPartialUnion(log);
  });

  it("cancelar a mitad: deja las dos primeras en el historial, informadas en orden de corrida, sin selección", async () => {
    seed();
    const log = spyOnAnalysis();
    const controller = new AbortController();
    behavior.at.set(3, () => controller.abort());
    const outcome = await run(controller.signal);
    expect(outcome.status).toBe("cancelled");
    expect(outcome.message).toBe("Análisis del período cancelado. Quedaron en el historial los análisis de Equipo 1 y Equipo 2; el análisis del período quedó incompleto.");
    expect(outcome.leftInHistory.map((e) => e.radarId)).toEqual(["R1", "R2"]);
    expect(outcome.run).toMatchObject({ complete: false });
    expect(analysis().history).toHaveLength(2);
    expectNoPartialUnion(log);
  });
});

describe("V9 · desplazar entradas del usuario", () => {
  it("con un historial de 9, la confirmación sabe que se descartan 2 y el historial queda en 10 con las más nuevas primero", async () => {
    seed();
    useAnalysisStore.setState({ history: Array.from({ length: 9 }, (_, i) => userEntry(i + 1)) });
    const pre = planViewerPreflight();
    expect(pre.ok && pre.plan.discard).toBe(2);
    const outcome = await run();
    expect(outcome.status).toBe("published");
    const ids = analysis().history.map((e) => e.snapshot!.analysisId!);
    expect(ids).toHaveLength(10);
    expect(ids.slice(0, 3).sort()).toEqual(outcome.run!.entries.map((e) => e.analysisId).sort());
    expect(ids.slice(3)).toEqual(Array.from({ length: 7 }, (_, i) => `user-${i + 1}`));
    expect(analysis().history.slice(0, 3).every((e) => e.selected)).toBe(true);
    expect(analysis().history.slice(3).every((e) => !e.selected)).toBe(true);
  });
});
