/**
 * F2 (ARBITRAJE-R-A2-L2-CVB, «F2»): tests nuevos de «Analizar en el visor».
 * - B-04: la precondición 5 de §14.2 también compara el tiempo de escaneo congelado del equipo con el del perfil vivo.
 * - B-01/B-02: el aviso `failed` solo agrega texto del store si está en la lista cerrada `PLAN_VIEWER_PASSTHROUGH`.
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
import { PLAN_VIEWER_PASSTHROUGH, analyzeViewedPeriod, planViewerPreflight, usePlanViewerRun } from "./planViewerAnalysis";
import { effectiveRadar, placementRunOwner } from "../placement/suggestPositions";
import { useAnalysisStore } from "../store/analysisStore";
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
import { freezeRadarScan } from "../utils/scanTime";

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
function radarOfRequest(req: LOSRequest): FakeRadar {
  const profile = resolveRadar(req.radar_model_id)!;
  return effectiveRadar(profile, {
    rangeMin: req.range_min_m ?? null, rangeMax: req.range_max_m ?? null, elMin: req.el_min_deg ?? null, elMax: req.el_max_deg ?? null,
    azCenter: req.az_center_deg ?? null, azWidth: req.az_width_deg ?? null,
  });
}
const responseOf = (out: PlanWasmLos): LOSResponse => losResponseFromWasm(out, N, N, RES);

const jobs = new Map<string, LOSRequest>();
const requests: LOSRequest[] = [];
let nextJob = 0;
/** El error que el servidor/backend del trabajo LOS devuelve para el primer equipo. */
let jobError: string | null = null;
function installApi(): void {
  jobs.clear();
  requests.length = 0;
  nextJob = 0;
  jobError = null;
  vi.mocked(api.runLOSAnalysis).mockImplementation(async (req: LOSRequest) => {
    const job_id = `los-job-${++nextJob}`;
    jobs.set(job_id, { ...req, radar_position: { ...req.radar_position } });
    requests.push(jobs.get(job_id)!);
    return { job_id, status: "PENDING", created_at: "now" } as JobResponse;
  });
  vi.mocked(api.getLOSJob).mockImplementation((async (id: string) => {
    const req = jobs.get(id)!;
    if (jobError !== null && Number(id.split("-").pop()) === 1) {
      return { job_id: id, status: "FAILED", created_at: "now", error: jobError };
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
const run = (signal: AbortSignal = NEVER) => drive(analyzeViewedPeriod({ signal }));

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

const PROFILE_TEXT_2 = "El perfil del Equipo 2 cambió o no está instalado; reemplázalo con el radar actual.";
const CUSTOM_INPUT = { name: "Perfil propio", manufacturer: "Ejemplo", minRangeM: 20, maxRangeM: 220, elMinDeg: -40, elMaxDeg: 40,
  pattern: "RAR", apertureDeg: 120, scanTimeMin: 4 };

/** Dos equipos: el 1 con un perfil de fábrica y el 2 con un perfil propio cuyo escaneo se congela como en `planStore`. */
function seedCustom(scanOverride: number | null = null): string {
  const saved = saveCustomRadar(CUSTOM_INPUT, getBuiltinRadars());
  if (!saved.ok) throw new Error("no se pudo guardar el perfil propio");
  const modelId = saved.radar.model_id;
  const plan = seed([{ ...SPECS[0]! }, { model: modelId, at: [1200, 2150] }]);
  const second = plan.radars[1]!;
  const frozen = freezeRadarScan(resolveRadar(modelId)!, scanOverride);
  const radars = [plan.radars[0]!, { ...second, params: { ...second.params, scan: frozen } }];
  usePlanStore.setState({ plan: { ...plan, radars } });
  return modelId;
}
function alterStoredScanTime(minutes: number): void {
  const stored = JSON.parse(localStorage.getItem(CUSTOM_RADARS_STORAGE_KEY)!) as Array<Record<string, unknown>>;
  stored[0]!.scanTimeMin = minutes;
  localStorage.setItem(CUSTOM_RADARS_STORAGE_KEY, JSON.stringify(stored));
}
const customEntries = (modelId: string) =>
  analysis().history.filter((e) => e.snapshot?.radars[0]?.radarModelId === modelId);

describe("B-04 · el tiempo de escaneo del perfil vivo se compara con el congelado en el plan", () => {
  it("control: con el perfil sin alterar la precondición 5 pasa y la entrada lleva los 4 min del plan", async () => {
    const modelId = seedCustom();
    expect(planViewerPreflight().ok).toBe(true);
    const outcome = await run();
    expect(outcome.status).toBe("published");
    expect(requests).toHaveLength(2);
    expect(customEntries(modelId)[0]!.snapshot!.radars[0]!.scan!.timeMin).toBe(4);
  });

  it("perfil alterado de 4 a 55 min: error `profile`: ningún equipo corre y el historial queda intacto", async () => {
    const modelId = seedCustom();
    alterStoredScanTime(55);
    expect(resolveRadar(modelId)!.scan_time_min).toBe(55);
    const pre = planViewerPreflight();
    expect(pre).toEqual({ ok: false, code: "profile", message: PROFILE_TEXT_2 });
    const outcome = await run();
    expect(outcome.status).toBe("failed");
    expect(outcome.message).toBe(PROFILE_TEXT_2);
    expect(outcome.run).toBeNull();
    expect(requests).toHaveLength(0);
    expect(analysis().history).toHaveLength(0);
    expect(placementRunOwner()).toBeNull();
  });

  it("con el escaneo modificado en el plan (7 min) se compara el congelado, no el del perfil", async () => {
    const modelId = seedCustom(7);
    alterStoredScanTime(55);
    expect(planViewerPreflight().ok).toBe(true);
    const outcome = await run();
    expect(outcome.status).toBe("published");
    expect(customEntries(modelId)[0]!.snapshot!.radars[0]!.scan).toMatchObject({ timeMin: 7, overridden: true });
  });

  it.each([
    ["timeMin distinto", { timeMin: 5, overridden: false, factorySweepDeg: 120 }],
    ["escaneo del plan nulo con perfil vigente", null],
  ])("el escaneo del plan no coincide con el vivo (%s): error `profile`", async (_label, scan) => {
    seedCustom();
    const plan = usePlanStore.getState().plan!;
    const second = plan.radars[1]!;
    const radars = [plan.radars[0]!, { ...second, params: { ...second.params, scan } }];
    usePlanStore.setState({ plan: { ...plan, radars } });
    expect(planViewerPreflight()).toEqual({ ok: false, code: "profile", message: PROFILE_TEXT_2 });
    const outcome = await run();
    expect(outcome.status).toBe("failed");
    expect(requests).toHaveLength(0);
  });

  it("segunda vuelta: equipo con azWidth anulado y sector de fábrica del perfil alterado de 150° a 120° → `profile`", async () => {
    const saved = saveCustomRadar({ ...CUSTOM_INPUT, apertureDeg: 150 }, getBuiltinRadars());
    if (!saved.ok) throw new Error("no se pudo guardar el perfil propio");
    const modelId = saved.radar.model_id;
    const plan = seed([{ ...SPECS[0]! }, { model: modelId, at: [1200, 2150], overrides: { azWidth: 100 } }]);
    expect(plan.radars[1]!.params.scan!.factorySweepDeg).toBe(150);
    expect(planViewerPreflight().ok).toBe(true);
    const before = JSON.stringify([analysis().history, analysis().selectedRadarId, analysis().radarPosition]);
    const stored = JSON.parse(localStorage.getItem(CUSTOM_RADARS_STORAGE_KEY)!) as Array<Record<string, unknown>>;
    stored[0]!.apertureDeg = 120;
    localStorage.setItem(CUSTOM_RADARS_STORAGE_KEY, JSON.stringify(stored));
    expect(freezeRadarScan(resolveRadar(modelId)!, null)!.factorySweepDeg).toBe(120);
    expect(planViewerPreflight()).toEqual({ ok: false, code: "profile", message: PROFILE_TEXT_2 });
    const outcome = await run();
    expect(outcome.status).toBe("failed");
    expect(outcome.message).toBe(PROFILE_TEXT_2);
    expect(requests).toHaveLength(0);
    expect(JSON.stringify([analysis().history, analysis().selectedRadarId, analysis().radarPosition])).toBe(before);
  });

  it("segunda vuelta: `factorySweepDeg` del plan distinto del vivo con el resto igual → `profile`", async () => {
    seedCustom();
    const plan = usePlanStore.getState().plan!;
    const second = plan.radars[1]!;
    const scan = { ...second.params.scan!, factorySweepDeg: 90 };
    const radars = [plan.radars[0]!, { ...second, params: { ...second.params, scan } }];
    usePlanStore.setState({ plan: { ...plan, radars } });
    expect(planViewerPreflight()).toEqual({ ok: false, code: "profile", message: PROFILE_TEXT_2 });
    const outcome = await run();
    expect(outcome.status).toBe("failed");
    expect(requests).toHaveLength(0);
    expect(analysis().history).toHaveLength(0);
  });

  it("un tiempo modificado fuera de rango en el plan (vivo nulo, plan no nulo) también es `profile`", () => {
    seedCustom();
    const plan = usePlanStore.getState().plan!;
    const second = plan.radars[1]!;
    const scan = { timeMin: 99, overridden: true, factorySweepDeg: 120 };
    const radars = [plan.radars[0]!, { ...second, params: { ...second.params, scan } }];
    usePlanStore.setState({ plan: { ...plan, radars } });
    expect(planViewerPreflight()).toMatchObject({ ok: false, code: "profile" });
  });
});

const WATCHDOG = "El análisis LOS superó el tiempo máximo de 125 segundos y fue cancelado. " +
  "Aumente el tamaño de celda (m), reduzca el área o disminuya el alcance del radar e intente nuevamente.";
const DEADLINE = "El cálculo de visibilidad LOS excedió el tiempo máximo de ejecución (120 segundos). " +
  "Reduzca el área del terreno, aumente la resolución o disminuya el alcance del radar y vuelva a intentarlo.";
const BACKEND_NAMES = [
  ["nombre de archivo sin extensión", "No se pudo leer rajo sintetico norte"],
  ["id de trabajo sin prefijo", "El trabajo 8842-abc no existe."],
  ["terreno con comillas (api.ts:418)", "No se encontró el terreno 'dtm-pit-norte-2026' en este equipo."],
  ["terreno sin prefijo", "No se encontró el terreno 'norte-2026' en este equipo."],
  ["prefijo dtm- y extensión", "No se pudo leer dtm-pit-norte.stl"],
  ["id los-job-", "El trabajo los-job-8842 no existe."],
  ["ruta absoluta", "No se encontró /home/xodla/terreno.dxf"],
  ["texto permitido con un id pegado", "Error desconocido. terrain_id=abc"],
  ["texto permitido con espacios al final", "Error desconocido. "],
  ["presupuesto de tiempo con un prefijo", `rajo-norte: ${WATCHDOG}`],
  ["presupuesto de tiempo con un sufijo", `${WATCHDOG} (trabajo 8842-abc)`],
  ["plazo del motor LOS con un prefijo", `rajo-norte: ${DEADLINE}`],
  ["plazo del motor LOS con un sufijo", `${DEADLINE} (rajo-norte)`],
  ["plazo del motor LOS con un número que no son segundos", DEADLINE.replace("120", "12345678")],
  ["error de worker con el mensaje del navegador", "Error del proceso de cálculo: Uncaught Error en rajo-sintetico.js"],
] as const;

describe("B-01/B-02 · el aviso `failed` solo agrega texto del store si está en la lista cerrada", () => {
  it.each(BACKEND_NAMES)("sin sufijo: %s", async (_label, storeError) => {
    seed();
    jobError = storeError;
    const outcome = await run();
    expect(outcome.status).toBe("failed");
    expect(outcome.message).toBe("El análisis del Equipo 3 falló.");
    expect(analysis().error).toBe(storeError);
  });

  it.each([
    "Elige un modelo de radar y ubícalo antes de calcular.",
    "La posición y los ajustes del radar deben ser números finitos.",
    "Error al consultar el estado del trabajo.",
    "Error desconocido.",
    "No hay terreno cargado.",
    "No se encontró el modelo de radar.",
    "No se encontró el trabajo.",
    "Las dimensiones de la malla del terreno no coinciden con los metadatos.",
    "Los límites de rango LOS deben ser finitos, no negativos y estar en orden.",
    "Los límites de elevación LOS deben ser finitos, estar entre -90 y 90, y estar en orden.",
    "El centro del azimut debe ser un número finito.",
    "La apertura del azimut debe ser un número finito mayor que 0.",
    WATCHDOG,
    DEADLINE,
    DEADLINE.replace("120", "90"),
    "El motor WebAssembly se quedó sin memoria o falló internamente. Vuelva a intentarlo con un terreno más pequeño.",
  ])("con sufijo: %s", async (storeError) => {
    seed();
    jobError = storeError;
    const outcome = await run();
    expect(outcome.status).toBe("failed");
    expect(outcome.message).toBe(`El análisis del Equipo 3 falló. ${storeError}`);
  });

  it("la lista cerrada no contiene identificadores, nombres ni rutas (higiene de PlanningPanel.test.tsx)", () => {
    const hygiene =
      /terrain_id|\bR\d+\b|\bP\d+\b|sample-pit|plan-|\.(stl|dxf)\b|rajo-sintetico|\bdtm-|los-job|import-|[/\\]/iu;
    for (const item of PLAN_VIEWER_PASSTHROUGH) {
      if (typeof item === "string") expect(item).not.toMatch(hygiene);
      else expect(item.source.split("\\").join("")).not.toMatch(hygiene);
    }
  });
});
