/**
 * Paquete V · «Analizar en el visor» (DESIGN §14.1–§14.4, §14.7). Precondiciones, secuencia exacta de llamadas al store
 * (con espías propios), orden descendente, selección final, «ya mostrado» y la coincidencia de cifras con el canal del plan
 * con un LOS falso determinista en ambos lados (por posición).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async (importOriginal) => {
  const original = await importOriginal<typeof import("./api")>();
  return { ...original, runLOSAnalysis: vi.fn(), getLOSJob: vi.fn(), cancelLOSAnalysis: vi.fn(), releaseLOSJob: vi.fn() };
});

import * as api from "./api";
import { getBuiltinRadars, resolveRadar } from "./api";
import { CUSTOM_RADARS_STORAGE_KEY, saveCustomRadar } from "./customRadars";
import { evaluatePlanPeriod, retainedPlanLos } from "./planEvaluation";
import { analyzeViewedPeriod, planViewerPreflight, planViewerRelations, usePlanViewerRun } from "./planViewerAnalysis";
import { acquirePlacementRunLock, effectiveRadar, isSuggestionRunning } from "../placement/suggestPositions";
import { useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry } from "../store/analysisStore";
import { usePlanStore } from "../store/planStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import { LOSCellState } from "../types/api";
import type { JobResponse, LOSRequest, LOSResponse } from "../types/api";
import type { Plan, PlanPeriodTerrain, PlanPlacement, PlanRadar } from "../types/plan";
import { mergeResults } from "../utils/losMerge";
import { createPlanPeriodTerrain, planEvaluationKey, planGroundZ } from "../utils/planCalc";
import { losResponseFromWasm } from "../utils/planLos";
import type { PlanWasmLos } from "../utils/planLos";
import { computeQualitySummary } from "../utils/qualityMetrics";
import type { PlanWorkerRequest } from "../workers/planWorker";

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
const behavior = { hang: false, failAt: null as number | null, onFirstPoll: null as (() => void) | null };
function installApi(): void {
  jobs.clear();
  requests.length = 0;
  nextJob = 0;
  Object.assign(behavior, { hang: false, failAt: null, onFirstPoll: null });
  vi.mocked(api.runLOSAnalysis).mockImplementation(async (req: LOSRequest) => {
    const job_id = `los-job-${++nextJob}`;
    jobs.set(job_id, { ...req, radar_position: { ...req.radar_position } });
    requests.push(jobs.get(job_id)!);
    return { job_id, status: "PENDING", created_at: "now" } as JobResponse;
  });
  vi.mocked(api.getLOSJob).mockImplementation((async (id: string) => {
    const req = jobs.get(id)!;
    const hook = behavior.onFirstPoll;
    if (hook) { behavior.onFirstPoll = null; hook(); }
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
const sameBytes = (a: ArrayBufferView | null | undefined, b: ArrayBufferView | null | undefined): boolean => {
  if (!a || !b || a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  return x.every((value, i) => value === y[i]);
};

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

describe("§14.2 · precondiciones (todas antes del primer cambio)", () => {
  it("1: sin plan, sin período visto o con la clave del visor distinta → «Primero ve este período en el visor.»", () => {
    const VIEW = "Primero ve este período en el visor.";
    expect(planViewerPreflight()).toMatchObject({ ok: false, message: VIEW });
    seed();
    expect(planViewerPreflight().ok).toBe(true);
    usePlanStore.setState({ viewed: null });
    expect(planViewerPreflight()).toMatchObject({ ok: false, message: VIEW });
    seed();
    useTerrainStore.setState({ terrainKey: { ...KEY, epoch: 6 } });
    expect(planViewerPreflight()).toMatchObject({ ok: false, message: VIEW });
    seed();
    analysis().activateTerrain({ ...KEY, epoch: 7 });
    expect(planViewerPreflight()).toMatchObject({ ok: false, message: VIEW });
    seed();
    useTerrainStore.setState({ loading: true });
    expect(planViewerPreflight()).toMatchObject({ ok: false, message: VIEW });
    seed();
    analysis().beginTerrainTransition();
    expect(planViewerPreflight()).toMatchObject({ ok: false, message: VIEW });
  });

  it("1: una vista de una revisión vieja del terreno del período no cuenta (`planViewedPeriod`)", () => {
    seed();
    usePlanStore.setState({ viewed: { periodId: "P1", terrainKey: { ...KEY }, revision: 99 } });
    expect(planViewerPreflight()).toMatchObject({ ok: false, message: "Primero ve este período en el visor." });
  });

  it("2: sin equipos operativos → mensaje y nada cambia; los no operativos se listan como omitidos con su estado", () => {
    seed([{ ...SPECS[0]!, dz: 5 }, { ...SPECS[1]! }]);
    const mixed = planViewerPreflight();
    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;
    expect(mixed.plan.teams.map((t) => t.number)).toEqual([2]);
    expect(mixed.plan.skipped).toEqual([expect.objectContaining({ number: 1, text: "Minada: reubicar" })]);
    seed([{ ...SPECS[0]!, dz: 5 }]);
    const before = JSON.stringify([analysis().history, analysis().selectedRadarId, analysis().radarPosition]);
    expect(planViewerPreflight()).toMatchObject({ ok: false, message: "No hay equipos operativos en este período." });
    expect(JSON.stringify([analysis().history, analysis().selectedRadarId, analysis().radarPosition])).toBe(before);
  });

  it("3: un LOS en vuelo (loading o multiLoading) → «Espera a que termine el cálculo en curso.»", () => {
    seed();
    useAnalysisStore.setState({ loading: true });
    expect(planViewerPreflight()).toMatchObject({ ok: false, message: "Espera a que termine el cálculo en curso." });
    useAnalysisStore.setState({ loading: false, multiLoading: true });
    expect(planViewerPreflight()).toMatchObject({ ok: false, message: "Espera a que termine el cálculo en curso." });
  });

  it("4: candado tomado → el mensaje depende de quién lo tiene, y analyzeViewedPeriod responde busy sin tocar nada", async () => {
    seed();
    const release = acquirePlacementRunLock("suggestion")!;
    expect(planViewerPreflight()).toMatchObject({ ok: false, message: "Ya hay una sugerencia de ubicación en curso." });
    const outcome = await run();
    expect(outcome).toMatchObject({ status: "busy", message: "Ya hay una sugerencia de ubicación en curso.", run: null });
    expect(requests).toHaveLength(0);
    release();
    const other = acquirePlacementRunLock("plan-viewer")!;
    expect(planViewerPreflight()).toMatchObject({ ok: false, message: "Ya hay un análisis del plan en curso." });
    other();
    expect(planViewerPreflight().ok).toBe(true);
  });

  it("5/V7: un perfil personalizado alterado en localStorage después de agregar el equipo → falla toda la corrida", async () => {
    const saved = saveCustomRadar({ name: "Perfil propio", manufacturer: "Ejemplo", minRangeM: 20, maxRangeM: 220, elMinDeg: -40, elMaxDeg: 40,
      pattern: "RAR", apertureDeg: 120, scanTimeMin: 4 }, getBuiltinRadars());
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    seed([{ ...SPECS[0]! }, { model: saved.radar.model_id, at: [1200, 2150] }]);
    expect(planViewerPreflight().ok).toBe(true);
    const stored = JSON.parse(localStorage.getItem(CUSTOM_RADARS_STORAGE_KEY)!) as Array<Record<string, unknown>>;
    stored[0]!.maxRangeM = 900;
    localStorage.setItem(CUSTOM_RADARS_STORAGE_KEY, JSON.stringify(stored));
    expect(resolveRadar(saved.radar.model_id)!.max_range_m).toBe(900);
    const before = JSON.stringify([analysis().history, analysis().selectedRadarId, analysis().radarPosition]);
    const message = "El perfil del Equipo 2 cambió o no está instalado; reemplázalo con el radar actual.";
    expect(planViewerPreflight()).toMatchObject({ ok: false, message });
    const outcome = await run();
    expect(outcome).toMatchObject({ status: "failed", message, run: null, leftInHistory: [] });
    expect(requests).toHaveLength(0); // ni el Equipo 1, que sí coincidía, se corre
    expect(JSON.stringify([analysis().history, analysis().selectedRadarId, analysis().radarPosition])).toBe(before);
    // perfil que ya no existe
    localStorage.removeItem(CUSTOM_RADARS_STORAGE_KEY);
    expect(planViewerPreflight()).toMatchObject({ ok: false, message });
  });

  it("5: el centro de azimut de la colocación se usa en la comparación del radar efectivo", () => {
    seed();
    const pre = planViewerPreflight();
    expect(pre.ok).toBe(true);
    if (!pre.ok) return;
    const third = pre.plan.teams.find((t) => t.number === 3)!;
    expect(third.overrides).toEqual({ ...NO_OVERRIDES, rangeMax: 260, azCenter: 30 });
  });

  it("6: descartados = max(0, entradas del terreno activo + nuevos − 10)", () => {
    seed();
    const pre0 = planViewerPreflight();
    expect(pre0.ok && pre0.plan.discard).toBe(0);
    useAnalysisStore.setState({ history: Array.from({ length: 8 }, (_, i) => userEntry(i + 1)) });
    const pre = planViewerPreflight();
    expect(pre.ok && pre.plan.discard).toBe(1);
    useAnalysisStore.setState({ history: Array.from({ length: 10 }, (_, i) => userEntry(i + 1)) });
    const full = planViewerPreflight();
    expect(full.ok && full.plan.discard).toBe(3);
  });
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

describe("§14.3 · secuencia por equipo, orden descendente y selección final", () => {
  it("llama al store en el orden exacto, de Equipo 3 a Equipo 1, y selecciona al final (published)", async () => {
    seed();
    const log = spyOnAnalysis();
    const outcome = await run();
    expect(outcome.status).toBe("published");
    const t = (n: number) => {
      const spec = SPECS[n - 1]!;
      const p = planGroundZ(terrain, spec.at[0], spec.at[1]);
      const z = (p.kind === "ok" ? p.z : 0) + 2;
      return [
        `selectRadar:${JSON.stringify([spec.model])}`,
        `setOverrides:${JSON.stringify([{ ...NO_OVERRIDES, ...spec.overrides, azCenter: spec.azCenterDeg ?? null }])}`,
        `setScanTimeOverride:${JSON.stringify([spec.scan ?? null])}`,
        `setRadarPosition:${JSON.stringify([{ x: spec.at[0], y: spec.at[1], z }])}`,
        `runAnalysisAndWait:"${KEY.terrain_id}"`,
      ];
    };
    const ids = outcome.run!.entries.map((e) => e.analysisId);
    expect(log).toEqual([...t(3), ...t(2), ...t(1), expect.stringMatching(/^setHistorySelection:/)]);
    // el último llamado selecciona exactamente las entradas de la corrida, en el orden del historial
    const selection = JSON.parse(log[log.length - 1]!.slice("setHistorySelection:".length))[0] as string[];
    expect([...selection].sort()).toEqual([...ids].sort());
    expect(selection).toEqual(analysis().history.map((e) => e.snapshot!.analysisId!).filter((id) => ids.includes(id)));
    expect(requests.map((r) => r.radar_position.x)).toEqual([1150, 1200, 1100]);
  });

  it("deja las entradas Equipo 1, Equipo 2, Equipo 3 de arriba hacia abajo, todas seleccionadas, con la unión activa", async () => {
    seed();
    const outcome = await run();
    expect(outcome).toMatchObject({ status: "published", leftInHistory: [{ radarId: "R3" }, { radarId: "R2" }, { radarId: "R1" }] });
    expect(outcome.run).toMatchObject({ periodId: "P1", terrainKey: KEY, complete: true });
    expect(outcome.run!.entries.map((e) => e.radarId)).toEqual(["R1", "R2", "R3"]); // número ascendente
    const history = analysis().history;
    expect(history).toHaveLength(3);
    expect(history.every((e) => e.selected)).toBe(true);
    // el historial asigna «R n» al publicar: el Equipo 3 (el primero que corre) recibe R 1
    expect(history.map((e) => e.snapshot!.radars[0]!.identity!.number)).toEqual([3, 2, 1]);
    // posiciones: la de arriba es el Equipo 1
    expect(history.map((e) => e.position.x)).toEqual([1100, 1200, 1150]);
    const snapshot = analysis().activeSnapshot!;
    expect([...snapshot.sourceAnalysisIds].sort()).toEqual(outcome.run!.entries.map((e) => e.analysisId).sort());
    expect(analysis().losResult).not.toBeNull();
    expect(usePlanViewerRun.getState()).toMatchObject({ running: false, run: outcome.run });
    // la sección Radar queda con el Equipo 1 (sin restaurar)
    expect(analysis().selectedRadarId).toBe("groundprobe-ssr-fx");
    expect(analysis().rangeMaxOverride).toBe(190);
    expect(analysis().radarPosition).toMatchObject({ x: 1100, y: 2100 });
    expect(isSuggestionRunning()).toBe(false);
  });

  it("la relación «Equipo n» ↔ «R n» sale de la identidad del historial, sin tocarla (§14.6)", async () => {
    seed();
    const outcome = await run();
    expect(outcome.status).toBe("published");
    // Equipo k recibe el menor «R n»: el Equipo 3 corre primero
    expect(planViewerRelations()).toEqual([
      { radarId: "R1", number: 3, shown: true }, { radarId: "R2", number: 2, shown: true }, { radarId: "R3", number: 1, shown: true },
    ]);
    // «R n» = lo que asignó el historial: con un historial previo de un análisis, los números siguen a los del historial
    resetStores();
    seed();
    useAnalysisStore.setState({ history: [userEntry(1)] });
    const second = await run();
    expect(second.status).toBe("published");
    // (el contador de «R n» del store sigue creciendo entre pruebas: se comprueba lo relativo, no el valor)
    const [r1, r2, r3] = planViewerRelations().map((r) => r.number);
    expect(r3).toBeGreaterThan(1);
    expect([r2! - r3!, r1! - r2!]).toEqual([1, 1]);
    expect(analysis().history.map((e) => e.snapshot!.radars[0]!.identity!.number)).toEqual([r1, r2, r3, 1]);
    // una corrida incompleta no muestra relación; tampoco cuando cambia el plan
    usePlanStore.getState().setMinedThreshold(3);
    expect(planViewerRelations()).toEqual([]);
  });

  it("onProgress informa los equipos completados y el total", async () => {
    seed();
    const calls: Array<[number, number]> = [];
    await run(NEVER, (done, total) => calls.push([done, total]));
    expect(calls[0]).toEqual([0, 3]);
    expect(calls[calls.length - 1]).toEqual([3, 3]);
    expect(calls.map((c) => c[0])).toEqual([...calls.map((c) => c[0])].sort());
  });

  it("dos equipos con el mismo perfil y la misma posición son dos corridas y dos entradas propias", async () => {
    seed([{ model: "ibis-arcsar360", at: [1200, 2150] }, { model: "ibis-arcsar360", at: [1200, 2150] }]);
    const outcome = await run();
    expect(outcome.status).toBe("published");
    expect(requests).toHaveLength(2);
    expect(new Set(outcome.run!.entries.map((e) => e.analysisId)).size).toBe(2);
    expect(analysis().history).toHaveLength(2);
  });

  it("omite los equipos no operativos y corre solo los demás", async () => {
    seed([{ ...SPECS[0]!, dz: 5 }, { ...SPECS[1]! }, { ...SPECS[2]! }]);
    const outcome = await run();
    expect(outcome.status).toBe("published");
    expect(outcome.run!.entries.map((e) => e.radarId)).toEqual(["R2", "R3"]);
    expect(requests).toHaveLength(2);
  });

  it("el candado está tomado durante la corrida y se suelta al terminar", async () => {
    seed();
    let during: boolean | null = null;
    behavior.onFirstPoll = () => { during = isSuggestionRunning(); };
    await run();
    expect(during).toBe(true);
    expect(isSuggestionRunning()).toBe(false);
  });
});

describe("§14.2.8 · «ya mostrado»", () => {
  it("con todas las entradas ya en el historial, en orden ascendente, no corre nada: solo selecciona", async () => {
    seed();
    const first = await run();
    expect(first.status).toBe("published");
    const total = requests.length;
    useAnalysisStore.getState().toggleHistoryEntrySelection(0); // el usuario deselecciona una
    expect(analysis().history.filter((e) => e.selected)).toHaveLength(2);
    const pre = planViewerPreflight();
    expect(pre.ok && pre.plan.alreadyShown).toBe(true);
    const log = spyOnAnalysis();
    const again = await run();
    expect(again).toMatchObject({ status: "already_shown", message: "Ya está en el visor." });
    expect(requests).toHaveLength(total);
    expect(log.some((l) => l.startsWith("runAnalysisAndWait") || l.startsWith("selectRadar"))).toBe(false);
    expect(analysis().history.every((e) => e.selected)).toBe(true);
    expect(again.run).toMatchObject({ complete: true });
    expect(again.run!.entries.map((e) => e.analysisId)).toEqual(first.run!.entries.map((e) => e.analysisId));
  });

  it("si falta una entrada (la borró el usuario) se corren todos los equipos de nuevo", async () => {
    seed();
    await run();
    useAnalysisStore.getState().removeHistoryEntry(1);
    const pre = planViewerPreflight();
    expect(pre.ok && pre.plan.alreadyShown).toBe(false);
    const before = requests.length;
    const again = await run();
    expect(again.status).toBe("published");
    expect(requests.length - before).toBe(3);
  });

  it("si las entradas están en otro orden, o con otra configuración, no cuenta como mostrado", async () => {
    seed();
    await run();
    const reversed = [...analysis().history].reverse();
    useAnalysisStore.setState({ history: reversed });
    const pre = planViewerPreflight();
    expect(pre.ok && pre.plan.alreadyShown).toBe(false);
    useAnalysisStore.setState({ history: [...reversed].reverse() });
    expect(planViewerPreflight()).toMatchObject({ ok: true, plan: { alreadyShown: true } });
    const moved = analysis().history.map((e, i) => (i === 0 ? { ...e, position: { ...e.position, x: e.position.x + 1 }, snapshot: { ...e.snapshot!,
      radars: [{ ...e.snapshot!.radars[0]!, position: { ...e.snapshot!.radars[0]!.position, x: e.position.x + 1 } }] } } : e));
    useAnalysisStore.setState({ history: moved });
    expect(planViewerPreflight()).toMatchObject({ ok: true, plan: { alreadyShown: false } });
  });
});

// ---- §14.7: coincidencia de cifras con el canal del plan (tolerancia cero) ----
function planChannelWorker(): Worker {
  const worker = {
    onmessage: null as ((event: MessageEvent) => void) | null, onerror: null, terminate: () => undefined,
    postMessage(request: PlanWorkerRequest) {
      queueMicrotask(() => {
        for (const job of request.jobs) {
          worker.onmessage!({ data: { type: "los", runId: request.runId, radarId: job.radarId, ...fakeOut(job.x, job.y, job.z, job.radar) } } as MessageEvent);
        }
        worker.onmessage!({ data: { type: "done", runId: request.runId } } as MessageEvent);
      });
    },
  };
  return worker as unknown as Worker;
}

describe.each([["INCIDENCE", "QUALITY"], ["PROJECTION", "SENSITIVITY"]] as const)("§14.7 · canal del plan vs Resultados (métrica %s)", (metric, mode) => {
  it("por equipo y en la unión, las cifras y los buffers coinciden byte a byte / con Object.is", async () => {
    const plan = seed();
    useVectorStore.setState({ visualizationMode: mode });
    const policy = useQualityPolicyStore.getState().policy;
    const channel = await evaluatePlanPeriod({ plan, periodId: "P1", terrain, policy, metric,
      currentKey: () => planEvaluationKey(plan, "P1", terrain, policy, metric), workerFactory: planChannelWorker });
    expect(channel).not.toBeNull();
    const outcome = await run();
    expect(outcome.status).toBe("published");
    const history = analysis().history;
    const tKey = useTerrainStore.getState().terrainKey!;
    const resolution = useTerrainStore.getState().metadata!.resolution;
    const summaryOf = (los: LOSResponse, snapshot: HistoryEntry["snapshot"] | null) =>
      computeQualitySummary({ metric, policy, losResult: los, terrainGrid: useTerrainStore.getState().grid!, terrainResolution: resolution, terrainKey: tKey, snapshot: snapshot ?? undefined });
    for (const entry of outcome.run!.entries) {
      const mine = history.find((h) => h.snapshot!.analysisId === entry.analysisId)!;
      const theirs = channel!.los.get(entry.radarId)!;
      expect(sameBytes(mine.result.cell_states, theirs.cell_states)).toBe(true);
      expect(sameBytes(mine.result.flat_quality_grid, theirs.flat_quality_grid)).toBe(true);
      expect(sameBytes(mine.result.flat_projection_grid, theirs.flat_projection_grid)).toBe(true);
      const figures = channel!.result.radars.find((r) => r.radarId === entry.radarId)!.coverage!;
      const summary = summaryOf(mine.result, mine.snapshot)!;
      expect(Object.is(figures.visiblePct, mine.result.coverage_pct)).toBe(true);
      expect(Object.is(figures.usefulPct, summary.usefulCoveragePct)).toBe(true);
      expect(Object.is(figures.usefulAreaM2, summary.usefulAreaM2)).toBe(true);
    }
    // unión: el historial (Resultados) contra la unión del canal (orden ascendente por número de equipo)
    const union = channel!.result.union!;
    const merged = analysis().losResult!;
    const expectedUnion = mergeResults([...plan.radars].sort((a, b) => a.number - b.number).map((r) => channel!.los.get(r.id)!));
    expect(sameBytes(merged.cell_states, expectedUnion.cell_states)).toBe(true);
    expect(sameBytes(merged.flat_quality_grid, expectedUnion.flat_quality_grid)).toBe(true);
    expect(sameBytes(merged.flat_projection_grid, expectedUnion.flat_projection_grid)).toBe(true);
    const unionSummary = summaryOf(merged, analysis().activeSnapshot)!;
    expect(Object.is(union.visiblePct, merged.coverage_pct)).toBe(true);
    expect(Object.is(union.usefulPct, unionSummary.usefulCoveragePct)).toBe(true);
    expect(Object.is(union.usefulAreaM2, unionSummary.usefulAreaM2)).toBe(true);
  });
});
