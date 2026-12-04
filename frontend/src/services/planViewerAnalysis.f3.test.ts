/**
 * F3 · A-02 y A-05 (ARBITRAJE-R-CV-A).
 * - A-02: «ya mostrado» (§14.2.8) compara el escaneo de la entrada con `sameScan`, incluido `factorySweepDeg`.
 * - A-05: las guardas de política y de época de la firma de vigencia (§14.4) son redundantes con `planEvaluationKey` y con
 *   la anulación de `viewed`: se prueba el resultado público de cambiarlas durante un `await` y la equivalencia.
 * - A-01: la comparación pura que usa el componente para saber si la confirmación venció.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async (importOriginal) => {
  const original = await importOriginal<typeof import("./api")>();
  return { ...original, runLOSAnalysis: vi.fn(), getLOSJob: vi.fn(), cancelLOSAnalysis: vi.fn(), releaseLOSJob: vi.fn() };
});

import * as api from "./api";
import { getBuiltinRadars, resolveRadar } from "./api";
import { CUSTOM_RADARS_STORAGE_KEY, saveCustomRadar } from "./customRadars";
import { retainedPlanLos } from "./planEvaluation";
import { analyzeViewedPeriod, planViewerConfirmationChanged, planViewerPreflight, usePlanViewerRun } from "./planViewerAnalysis";
import { effectiveRadar } from "../placement/suggestPositions";
import { useAnalysisStore } from "../store/analysisStore";
import { planEvaluationKey, planViewedPeriod, usePlanStore } from "../store/planStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import { LOSCellState } from "../types/api";
import type { JobResponse, LOSRequest, LOSResponse } from "../types/api";
import type { Plan, PlanPeriodTerrain, PlanPlacement, PlanRadar } from "../types/plan";
import { createPlanPeriodTerrain, planGroundZ } from "../utils/planCalc";
import { losResponseFromWasm } from "../utils/planLos";
import type { PlanWasmLos } from "../utils/planLos";
import { freezeRadarScan } from "../utils/scanTime";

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
    scan: freezeRadarScan(profile, spec.scan ?? null),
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

const customInput = (apertureDeg: number) => ({ name: "Perfil", manufacturer: "Ejemplo", minRangeM: 20, maxRangeM: 220, elMinDeg: -40,
  elMaxDeg: 40, pattern: "RAR" as const, apertureDeg, scanTimeMin: 4 });
function seedCustom(): string {
  const saved = saveCustomRadar(customInput(120), getBuiltinRadars());
  if (!saved.ok) throw new Error("perfil");
  seed([{ model: saved.radar.model_id, at: [1100, 2100], overrides: { azCenter: 10, azWidth: 60 } }]);
  return saved.radar.model_id;
}
function alterAperture(deg: number): void {
  const stored = JSON.parse(localStorage.getItem(CUSTOM_RADARS_STORAGE_KEY)!) as Array<Record<string, unknown>>;
  stored[0]!.apertureDeg = deg;
  localStorage.setItem(CUSTOM_RADARS_STORAGE_KEY, JSON.stringify(stored));
}

describe("A-02 · «ya mostrado» compara el barrido de fábrica de la entrada", () => {
  it("una entrada con barrido de 120° y el equipo ya en 180° (replaceRadarParams): published y una solicitud nueva", async () => {
    seedCustom();
    expect((await run()).status).toBe("published");
    expect(analysis().history[0]!.snapshot!.radars[0]!.scan!.factorySweepDeg).toBe(120);
    alterAperture(180);
    usePlanStore.getState().replaceRadarParams("R1");
    expect(usePlanStore.getState().plan!.radars[0]!.params.scan!.factorySweepDeg).toBe(180);
    const pre = planViewerPreflight();
    expect(pre.ok).toBe(true);
    if (pre.ok) expect(pre.plan.alreadyShown).toBe(false);
    const second = await run();
    expect(second.status).toBe("published");
    expect(requests).toHaveLength(2);
    expect(analysis().history).toHaveLength(2);
    expect(analysis().history[0]!.snapshot!.radars[0]!.scan!.factorySweepDeg).toBe(180);
  });

  it("control: con el mismo barrido sigue dando already_shown y no hace una solicitud nueva", async () => {
    seedCustom();
    expect((await run()).status).toBe("published");
    const pre = planViewerPreflight();
    expect(pre.ok && pre.plan.alreadyShown).toBe(true);
    const second = await run();
    expect(second.status).toBe("already_shown");
    expect(requests).toHaveLength(1);
  });
});

describe("A-05 · las guardas de política y de época son redundantes con las que quedan", () => {
  it("la política de calidad cambia durante el await: superseded, y planEvaluationKey ya cambia por sí sola", async () => {
    seed();
    const periodId = usePlanStore.getState().viewed!.periodId;
    const keyBefore = planEvaluationKey(periodId);
    let keyDuring: string | null = null;
    behavior.onFirstPoll = () => {
      useQualityPolicyStore.setState({ policy: { ...useQualityPolicyStore.getState().policy, mediumMin: 0.35, highMin: 0.8 } });
      keyDuring = planEvaluationKey(periodId);
    };
    const outcome = await run();
    expect(outcome.status).toBe("superseded");
    expect(keyDuring).not.toBeNull();
    expect(keyDuring).not.toBe(keyBefore);
    expect(outcome.run === null || outcome.run.complete === false).toBe(true);
    expect(usePlanViewerRun.getState().running).toBe(false);
  });

  it("recargar el terreno visto con otra época durante el await: superseded, y la vista queda anulada (la guarda de época es redundante)", async () => {
    seed();
    let during: { viewed: unknown } | null = null;
    behavior.onFirstPoll = () => {
      useTerrainStore.setState({ terrainKey: { ...KEY, epoch: 9 } });
      during = { viewed: planViewedPeriod() };
    };
    const outcome = await run();
    expect(outcome.status).toBe("superseded");
    // Sin vista, la firma pierde de golpe la clave del plan, el período y las dos claves del terreno visto.
    expect(during).toEqual({ viewed: null });
    expect(usePlanStore.getState().viewed).toBeNull();
    expect(usePlanViewerRun.getState().running).toBe(false);
  });
});

describe("A-01 · planViewerConfirmationChanged (lo que compara el componente al confirmar)", () => {
  const shown = () => {
    seed();
    const pre = planViewerPreflight();
    if (!pre.ok) throw new Error("preflight");
    return pre.plan;
  };
  it("el mismo preflight, o uno recalculado sin cambios, no vence la confirmación", () => {
    const first = shown();
    const again = planViewerPreflight();
    expect(again.ok && planViewerConfirmationChanged(first, again.plan)).toBe(false);
    expect(planViewerConfirmationChanged(first, { ...first })).toBe(false);
  });
  it("cambia la lista ordenada de equipos que se corren (un equipo menos, o el mismo orden alterado)", () => {
    const first = shown();
    expect(planViewerConfirmationChanged(first, { ...first, teams: first.teams.slice(1) })).toBe(true);
    expect(planViewerConfirmationChanged(first, { ...first, teams: [...first.teams].reverse() })).toBe(true);
  });
  it("cambia la lista de equipos omitidos o el estado de uno", () => {
    const first = shown();
    const one = { radarId: first.teams[0]!.radarId, number: first.teams[0]!.number, status: "MINED" as const, text: "Minada: reubicar" };
    expect(planViewerConfirmationChanged(first, { ...first, skipped: [one] })).toBe(true);
    const withOne = { ...first, skipped: [one] };
    expect(planViewerConfirmationChanged(withOne, { ...withOne, skipped: [{ ...one, status: "NO_DATA" as const }] })).toBe(true);
    expect(planViewerConfirmationChanged(withOne, { ...withOne, skipped: [{ ...one }] })).toBe(false);
  });
  it("cambia el descarte", () => {
    const first = shown();
    expect(planViewerConfirmationChanged(first, { ...first, discard: first.discard + 1 })).toBe(true);
  });
  it("cambia «ya mostrado» o su conjunto de entradas", () => {
    const first = shown();
    expect(planViewerConfirmationChanged(first, { ...first, alreadyShown: true, shownIds: ["a"] })).toBe(true);
    const shownA = { ...first, alreadyShown: true, shownIds: ["a", "b"] };
    expect(planViewerConfirmationChanged(shownA, { ...shownA, shownIds: ["a", "c"] })).toBe(true);
    expect(planViewerConfirmationChanged(shownA, { ...shownA, shownIds: ["a", "b"] })).toBe(false);
  });
});
