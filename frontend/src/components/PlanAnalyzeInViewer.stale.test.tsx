/**
 * F3 · A-01 (ARBITRAJE-R-CV-A): la confirmación de «Analizar en el visor» no se usa vencida.
 * Al pulsar «Analizar» se compara el preflight nuevo con el que se mostró (equipos que corren, equipos omitidos con su
 * estado, descarte y «ya mostrado»). Si difiere no corre nada y se vuelve a pintar la confirmación con los datos nuevos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../services/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../services/api")>();
  return { ...original, runLOSAnalysis: vi.fn(), getLOSJob: vi.fn(), cancelLOSAnalysis: vi.fn(), releaseLOSJob: vi.fn() };
});

import * as api from "../services/api";
import { resolveRadar } from "../services/api";
import { retainedPlanLos } from "../services/planEvaluation";
import { analyzeViewedPeriod, usePlanViewerRun } from "../services/planViewerAnalysis";
import { effectiveRadar } from "../placement/suggestPositions";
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
import { freezeRadarScan } from "../utils/scanTime";
import { losResponseFromWasm } from "../utils/planLos";
import type { PlanWasmLos } from "../utils/planLos";
import { PlanAnalyzeInViewer } from "./PlanAnalyzeInViewer";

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

/** Avanza los temporizadores falsos (sondeo de 1 s del store) dentro de `act`. */
async function tick(ms = 1100): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
async function settleAll(): Promise<void> {
  for (let i = 0; i < 40 && usePlanViewerRun.getState().running; i++) await tick(1000);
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

const analysis = () => useAnalysisStore.getState();
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const startButton = () => button("Analizar en el visor") as HTMLButtonElement;
function mount(periodId: "P1" | "P2" = "P1") {
  return render(<PlanAnalyzeInViewer periodId={periodId} />);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetStores();
  installApi();
});
afterEach(() => {
  cleanup();
  resetStores();
  vi.useRealTimers();
});

const STALE = "El historial o el plan cambiaron; revisa lo que se hará y confirma de nuevo.";
const group = (): HTMLElement => screen.getByRole("group", { name: "Confirmar análisis del período" });
const noGroup = (): boolean => screen.queryByRole("group", { name: "Confirmar análisis del período" }) === null;
/** Pulsa «Analizar» de la confirmación y deja terminar lo que arranque. */
async function confirm(): Promise<void> {
  fireEvent.click(button("Analizar"));
  await tick(10);
  await settleAll();
}
const historyIds = (): string[] => analysis().history.map((e) => e.snapshot?.analysisId ?? "");

/** Un análisis normal (sección Radar) con LOS simulado, mientras la confirmación sigue abierta. */
async function normalAnalysis(): Promise<void> {
  act(() => { analysis().selectRadar("ibis-arcsar360"); analysis().setRadarPosition({ x: 1100, y: 2100, z: 105 }); });
  let pending: Promise<unknown>;
  act(() => { pending = analysis().runAnalysisAndWait(KEY.terrain_id); });
  await tick(1100);
  await pending!;
}

describe("A-01 · la confirmación vencida", () => {
  it("control: si nada cambió entre abrir y confirmar, corre a la primera y no pinta la línea nueva", async () => {
    seed();
    mount(); fireEvent.click(startButton());
    expect(group().textContent).toContain("Se calcularán 3 equipos");
    await confirm();
    expect(requests).toHaveLength(3);
    expect(analysis().history).toHaveLength(3);
    expect(noGroup()).toBe(true);
    expect(document.body.textContent).not.toContain(STALE);
  });

  it("otro análisis llena el historial con la confirmación abierta: no corre, no se pierde ninguna entrada y se muestra el descarte nuevo", async () => {
    seed();
    useAnalysisStore.setState({ history: Array.from({ length: 7 }, (_, i) => userEntry(i + 1)) });
    mount(); fireEvent.click(startButton());
    expect(group().textContent).not.toMatch(/descart/u);
    await normalAnalysis();
    const before = historyIds();
    expect(before).toHaveLength(8);
    expect(requests).toHaveLength(1);
    await confirm();
    expect(requests).toHaveLength(1);
    expect(historyIds()).toEqual(before);
    expect(historyIds()).toContain("user-7");
    expect(group().textContent).toContain("Se descartará 1 análisis antiguo del historial.");
    expect(group().textContent).toContain("Se calcularán 3 equipos");
    const line = screen.getByText(STALE);
    expect(line.closest(".field-row")).not.toBeNull();
    expect(usePlanViewerRun.getState().running).toBe(false);
  });

  it("una segunda confirmación sí corre, y la línea nueva se retira", async () => {
    seed();
    useAnalysisStore.setState({ history: Array.from({ length: 7 }, (_, i) => userEntry(i + 1)) });
    mount(); fireEvent.click(startButton());
    await normalAnalysis();
    await confirm();
    expect(requests).toHaveLength(1);
    await confirm();
    expect(requests).toHaveLength(4);
    expect(analysis().history).toHaveLength(10);
    expect(historyIds()).not.toContain("user-7");
    expect(noGroup()).toBe(true);
    expect(document.body.textContent).not.toContain(STALE);
  });

  it("un equipo deja de ser operativo con la confirmación abierta: no corre y la lista omitida muestra su estado", async () => {
    seed();
    mount(); fireEvent.click(startButton());
    expect(group().textContent).toContain("Se calcularán 3 equipos");
    const plan = usePlanStore.getState().plan!;
    const period = plan.periods[0]!;
    const placements = period.placements.map((p, i) => (i === 2 ? { ...p, placement: { kind: "not_installed" as const } } : p));
    usePlanStore.setState({ plan: { ...plan, periods: [{ ...period, placements }] } });
    await confirm();
    expect(requests).toHaveLength(0);
    expect(analysis().history).toHaveLength(0);
    expect(group().textContent).toContain("Se calcularán 2 equipos");
    expect(group().textContent).toContain("Equipo 3: Sin instalar");
    expect(screen.getByText(STALE)).toBeTruthy();
  });

  it("los equipos pasan a «ya mostrado» con la confirmación abierta: no corre y la confirmación lo dice", async () => {
    seed();
    mount(); fireEvent.click(startButton());
    let other: Promise<unknown>;
    act(() => { other = analyzeViewedPeriod({ signal: new AbortController().signal }); });
    await tick(1000); await settleAll(); await other!;
    const before = historyIds();
    expect(before).toHaveLength(3);
    expect(requests).toHaveLength(3);
    await confirm();
    expect(requests).toHaveLength(3);
    expect(historyIds()).toEqual(before);
    expect(group().textContent).toContain("ya están en el historial");
    expect(screen.getByText(STALE)).toBeTruthy();
  });

  it("el preflight nuevo falla (hay un LOS en curso): se muestra su error, no corre y la confirmación se cierra", async () => {
    seed();
    mount(); fireEvent.click(startButton());
    act(() => { useAnalysisStore.setState({ loading: true }); });
    await confirm();
    expect(requests).toHaveLength(0);
    expect(noGroup()).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe("Espera a que termine el cálculo en curso.");
  });
});
