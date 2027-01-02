import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PlanExportError, preparePlanReport } from "../report/planReportAction";
import { preparePlanCsv } from "../services/planCsvAction";
import {
  EXAMPLE_POSITIONS, planEvaluationKey, planPeriodStatuses, planPeriodUnion, planPeriodViews, planRadarProfileNotice,
  planViewedPeriod, usePlanStore,
} from "./planStore";
import { createPlanPeriodTerrain, planEvaluationKey as pureKey, planPeriodResult, planRadarStatus, unusableFromPeriodId }
  from "../utils/planCalc";
import * as api from "../services/api";
import { normalizeAzimuthRange, resolveRadar } from "../services/api";
import type { Plan, PlanPeriodId, PlanPeriodTerrain, PlanPlacement, PlanRadar } from "../types/plan";
import type { LOSResponse, RadarConfig } from "../types/api";
import { parsePlanDocument, serializePlanDocument } from "../services/planDocument";
import { loadPlanSampleTerrain } from "../services/planTerrains";
import { sampleQuinquenniumDates } from "../services/sampleTerrain";
import { runPlanWorkerJob } from "../workers/planWorker";
import type { PlanWorkerRequest } from "../workers/planWorker";
import { loadRadarWasm } from "../wasm/loader";
import { DEFAULT_QUALITY_POLICY } from "../utils/qualityMetrics";
import { planAreaCache } from "../utils/planAreaCache";
import { useAnalysisStore } from "./analysisStore";
import type { HistoryEntry } from "./analysisStore";
import { useAoiStore } from "./aoiStore";
import { useQualityPolicyStore } from "./qualityPolicyStore";
import { useTerrainStore } from "./terrainStore";
import type { LOSWorkerInput, LOSWorkerOutput } from "../workers/losWorker";

// Los archivos STL/DXF no se pueden importar en jsdom: la prueba de §6.4 sustituye solo esa función.
const fileLoader = vi.hoisted(() => ({ impl: null as null | ((...args: unknown[]) => Promise<unknown>) }));
vi.mock("../services/planTerrains", async (importOriginal) => {
  const original = await importOriginal<typeof import("../services/planTerrains")>();
  return { ...original, loadPlanFileTerrain: (...args: Parameters<typeof original.loadPlanFileTerrain>) =>
    fileLoader.impl ? fileLoader.impl(...args) as ReturnType<typeof original.loadPlanFileTerrain>
      : original.loadPlanFileTerrain(...args) };
});

const store = () => usePlanStore.getState();
const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };

async function readSample(name: string): Promise<Uint8Array> {
  const fsName = "node:fs";
  const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string): Uint8Array };
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  return new Uint8Array(fs.readFileSync(`${cwd}/public/samples/${name}`));
}
function stubSampleFetch(): void {
  vi.stubGlobal("fetch", async (url: string) => {
    const bytes = await readSample(url.split("/").pop()!);
    return { ok: true, json: async () => JSON.parse(new TextDecoder().decode(bytes)), arrayBuffer: async () => bytes.buffer };
  });
}

/** Worker simulado: modo automático (WASM real en el mismo hilo) o manual (el test entrega los mensajes). */
class FakeWorker {
  static instances: FakeWorker[] = [];
  static auto = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  requests: PlanWorkerRequest[] = [];
  terminated = false;
  constructor() { FakeWorker.instances.push(this); }
  postMessage(request: PlanWorkerRequest): void {
    this.requests.push(request);
    if (FakeWorker.auto) void runPlanWorkerJob(request, (message) => { if (!this.terminated) this.onmessage?.({ data: message } as MessageEvent); });
  }
  terminate(): void { this.terminated = true; }
  send(message: unknown): void { this.onmessage?.({ data: message } as MessageEvent); }
  /** Entrega un LOS vacío por trabajo y cierra la corrida, como el Worker real. */
  finish(runId = this.requests[0]!.runId): void {
    const request = this.requests[0]!;
    const n = request.rows * request.cols;
    for (const job of request.jobs) {
      this.send({ type: "los", runId, radarId: job.radarId, cell_states: new Uint8Array(n).fill(5),
        quality: new Float32Array(n).fill(0.8), projection: new Float32Array(n).fill(0.8),
        visible_count: n, shadow_count: 0, unknown_ray_count: 0 });
    }
    this.send({ type: "done", runId });
  }
}
function installFakeWorker(auto: boolean): void {
  FakeWorker.instances = [];
  FakeWorker.auto = auto;
  vi.stubGlobal("Worker", FakeWorker);
  URL.createObjectURL = () => "blob:plan-test";
  URL.revokeObjectURL = () => undefined;
}

// ---- Planes sintéticos pequeños para las carreras ----
function tiny(id: PlanPeriodId, epoch: number, z = 100): PlanPeriodTerrain {
  const grid = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => z));
  return createPlanPeriodTerrain(grid, { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: 10, rows: 30, cols: 30, bounds: { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: z, max_z: z },
    gridSha256: id === "P1" ? "b".repeat(64) : "c".repeat(64) }, { terrain_id: `plan-test-${id}`, epoch });
}
/** Lanza una evaluación con el Worker manual y la completa. */
async function evaluateNow(id: PlanPeriodId): Promise<void> {
  const pending = usePlanStore.getState().evaluatePeriod(id);
  FakeWorker.instances[FakeWorker.instances.length - 1]!.finish();
  await pending;
}
const RADAR_PARAMS: PlanRadar["params"] = { modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX",
  overrides: OVERRIDES, scan: null, effective: { min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60,
    elevation_max_deg: 60, h_beam_width_deg: 150, scan_pattern: "RAR", azimuth_range_deg: [-75, 75] } };
const installed = (x: number, y: number, period: PlanPeriodId, source: "manual" | "copied" = "manual", z = 102): PlanPlacement =>
  ({ kind: "installed", x, y, heightAboveGroundM: 2, installGroundZ: z - 2, installedInPeriodId: period, azCenterDeg: null, source });

function seed(periods = 2, placements?: PlanPlacement[]): void {
  const radar: PlanRadar = { id: "R1", number: 1, color: "#ff4444", params: RADAR_PARAMS };
  const ids = Array.from({ length: periods }, (_, i) => `P${i + 1}` as PlanPeriodId);
  const terrains = new Map(ids.map((id, i) => [id, tiny(id, i + 1)] as const));
  const plan: Plan = { name: "Semilla", minedThresholdM: 2, radars: [radar], nextRadarNumber: 2, nextPeriodNumber: periods + 1,
    periods: ids.map((id, i) => ({ id, name: `Período ${i + 1}`, date: null, terrainRef: terrains.get(id)!.ref, areas: [],
      placements: [{ radarId: "R1" as const, placement: placements?.[i] ?? installed(150, 150, "P1", i ? "copied" : "manual") }] })) };
  usePlanStore.setState({ plan, terrains, results: new Map(), selectedPeriodId: "P1", viewed: null,
    evaluation: { status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null },
    terrainLoading: null, pendingTerrains: [], error: null, notice: null });
}

describe("regresión de la clave", () => {
  it("la clave distingue la apertura usada con centro de colocación", () => {
    const terrain = createPlanPeriodTerrain([[10, 10], [10, 10]], {
      format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
      resolution: 1, rows: 2, cols: 2, bounds: { min_x: 0, min_y: 0, max_x: 1, max_y: 1, min_z: 10, max_z: 10 },
      gridSha256: "b".repeat(64),
    }, { terrain_id: "plan-test-P1", epoch: 1 });
    const overrides = { ...OVERRIDES, azWidth: 30 };
    const radar = { id: "R1" as const, number: 1, color: "#ff4444", params: { ...RADAR_PARAMS, overrides } };
    const plan: Plan = { name: "p", minedThresholdM: 2, radars: [radar], nextRadarNumber: 2, nextPeriodNumber: 2,
      periods: [{ id: "P1", name: "Actual", date: null, terrainRef: terrain.ref, areas: [], placements: [{ radarId: "R1",
        placement: { kind: "installed", x: 0, y: 0, heightAboveGroundM: 2, installGroundZ: 10,
          installedInPeriodId: "P1", azCenterDeg: 10, source: "manual" } }] }] };
    const changed: Plan = { ...plan, radars: [{ ...radar, params: { ...radar.params, overrides: { ...overrides, azWidth: 60 } } }] };
    expect(normalizeAzimuthRange(10, 30)).not.toEqual(normalizeAzimuthRange(10, 60));
    const a = parsePlanDocument(serializePlanDocument(plan, "2026-12-04T10:00:00"));
    const b = parsePlanDocument(serializePlanDocument(changed, "2026-12-04T10:00:00"));
    expect(pureKey(a, "P1", terrain, DEFAULT_QUALITY_POLICY, "INCIDENCE"))
      .not.toBe(pureKey(b, "P1", terrain, DEFAULT_QUALITY_POLICY, "INCIDENCE"));
  });
});

describe("estado del plan", () => {
  it("libera las máscaras de área al cerrar el plan", () => {
    store().newPlan();
    const terrain = tiny("P1", 1);
    planAreaCache.footprint(terrain, { vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }] });
    expect(planAreaCache.retainedBytes).toBe(900);
    store().clearPlan();
    expect(planAreaCache.retainedBytes).toBe(0);
  });
  it("crea un plan sin tocar el terreno ni el historial y agrega un período", () => {
    store().newPlan();
    expect(store().plan?.periods.map((p) => p.name)).toEqual(["Actual"]);
    store().addPeriod();
    expect(store().plan?.periods.map((p) => p.name)).toEqual(["Actual", "Período 2"]);
  });
});

describe("exportación del plan pendiente", () => {
  it("ambas acciones rechazan con NOT_READY", async () => {
    for (const action of [preparePlanReport, preparePlanCsv]) {
      const error = await action().catch((value: unknown) => value);
      expect(error).toBeInstanceOf(PlanExportError);
      expect((error as PlanExportError).code).toBe("NOT_READY");
    }
  });
});

describe("acciones y selectores sobre un plan pequeño", () => {
  beforeEach(() => {
    installFakeWorker(false);
    store().clearPlan();
    useQualityPolicyStore.getState().resetPolicy();
    useAnalysisStore.setState({ history: [], radarPosition: null });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("valida nombre, fecha y umbral, y editar descriptivos no vence las cifras", async () => {
    seed(1, [installed(150, 150, "P1")]);
    await evaluateNow("P1");
    const before = store().results.get("P1");
    expect(before).toBeDefined();
    store().renamePeriod("P1", "   ");
    expect(store().error).toBe("El nombre debe tener entre 1 y 60 caracteres.");
    store().renamePeriod("P1", "a\u202eb");
    expect(store().error).toBe("El nombre debe tener entre 1 y 60 caracteres.");
    store().renamePeriod("P1", "  Fase final  ");
    store().setPeriodDate("P1", "2026-02-30");
    expect(store().error).toBe("La fecha debe tener el formato AAAA-MM-DD.");
    store().setPeriodDate("P1", "2026-12-04");
    expect(store().plan!.periods[0]).toMatchObject({ name: "Fase final", date: "2026-12-04" });
    expect(store().results.get("P1")).toBe(before);
    for (const bad of [0.05, 51, NaN, Infinity]) {
      store().setMinedThreshold(bad);
      expect(store().error).toBe("El umbral debe estar entre 0,1 y 50 m.");
    }
    store().setMinedThreshold(3);
    expect(store().plan!.minedThresholdM).toBe(3);
    expect(store().results.has("P1")).toBe(false);
  });

  it("placeRadar copia hacia adelante solo las copias, calcula la cota y rechaza posiciones sin datos", () => {
    seed(3, [installed(150, 150, "P1"), installed(150, 150, "P1", "copied"), installed(150, 150, "P1", "copied")]);
    const at = (i: number) => store().plan!.periods[i]!.placements[0]!.placement;
    store().placeRadar("P1", "R1", { x: 500, y: 150 }, "manual");
    expect(store().error).toBe("La posición está fuera del terreno o sin datos.");
    expect(at(0)).toMatchObject({ x: 150 });
    store().placeRadar("P2", "R1", { x: 200, y: 100 }, "manual");
    expect(at(0)).toMatchObject({ x: 150, installedInPeriodId: "P1" });
    expect(at(1)).toMatchObject({ x: 200, y: 100, installGroundZ: 100, installedInPeriodId: "P2", source: "manual" });
    expect(at(2)).toMatchObject({ x: 200, y: 100, installedInPeriodId: "P2", source: "copied" });
    // Una colocación manual posterior corta la cadena: mover P1 no toca P2 (manual) ni P3 (copia de P2).
    store().placeRadar("P1", "R1", { x: 90, y: 90 }, "suggested");
    expect(at(0)).toMatchObject({ x: 90, source: "suggested" });
    expect(at(1)).toMatchObject({ x: 200 });
    expect(at(2)).toMatchObject({ x: 200 });
    store().placeRadar("P2", "R1", "not_installed", "manual");
    expect(at(1)).toEqual({ kind: "not_installed" });
    expect(at(2)).toEqual({ kind: "not_installed" });
    expect(Object.isFrozen(store().plan)).toBe(true);
  });

  it("placeRadarAtCurrentPosition lee analysisStore.radarPosition", () => {
    seed(1, [{ kind: "not_installed" }]);
    store().placeRadarAtCurrentPosition("P1", "R1");
    expect(store().error).toBe("Elige primero una posición en el visor.");
    useAnalysisStore.setState({ radarPosition: { x: 120, y: 80, z: 105 } });
    store().placeRadarAtCurrentPosition("P1", "R1", "suggested");
    expect(store().plan!.periods[0]!.placements[0]!.placement).toMatchObject({ x: 120, y: 80, source: "suggested", installGroundZ: 100 });
  });

  it("removePeriod reinstala en el siguiente con su cota, o deja sin instalar si falta terreno", () => {
    seed(3, [installed(150, 150, "P1"), installed(150, 150, "P1", "copied"), installed(150, 150, "P1", "copied")]);
    usePlanStore.setState({ terrains: new Map(store().terrains).set("P2", tiny("P2", 9, 90)) });
    usePlanStore.setState({ selectedPeriodId: "P1" });
    store().removePeriod("P1");
    expect(store().plan!.periods.map((p) => p.id)).toEqual(["P2", "P3"]);
    expect(store().plan!.periods[0]!.placements[0]!.placement).toMatchObject({ installedInPeriodId: "P2", installGroundZ: 90 });
    expect(store().plan!.periods[1]!.placements[0]!.placement).toMatchObject({ installedInPeriodId: "P2", installGroundZ: 90 });
    expect(store().selectedPeriodId).toBe("P2");
    seed(3, [installed(150, 150, "P1"), installed(150, 150, "P1", "copied"), installed(150, 150, "P1", "copied")]);
    usePlanStore.setState({ terrains: new Map([...store().terrains].filter(([id]) => id !== "P2")) });
    store().removePeriod("P1");
    expect(store().plan!.periods[0]!.placements[0]!.placement).toEqual({ kind: "not_installed" });
    expect(store().plan!.periods[1]!.placements[0]!.placement).toEqual({ kind: "not_installed" });
    seed(1);
    store().removePeriod("P1");
    expect(store().error).toBe("Un plan necesita al menos un período.");
  });

  it("agrega equipos con parámetros congelados, no reutiliza números y quita sus colocaciones", () => {
    store().newPlan();
    store().addRadarFromCurrent();
    expect(store().error).toBe("Elige un radar antes de agregarlo al plan.");
    useAnalysisStore.getState().selectRadar("groundprobe-ssr-fx");
    useAnalysisStore.getState().setOverrides({ rangeMax: 1500 });
    store().addRadarFromCurrent();
    const radar = store().plan!.radars[0]!;
    expect(radar).toMatchObject({ id: "R1", number: 1, color: "#ff4444" });
    expect(radar.params.effective.max_range_m).toBe(1500);
    expect(radar.params.overrides.rangeMax).toBe(1500);
    expect(radar.params.scan?.timeMin).toBe(4);
    useAnalysisStore.getState().setOverrides({ rangeMax: 900 });
    expect(store().plan!.radars[0]!.params.effective.max_range_m).toBe(1500);
    expect(store().plan!.periods[0]!.placements).toEqual([{ radarId: "R1", placement: { kind: "not_installed" } }]);
    store().replaceRadarParams("R1");
    expect(store().plan!.radars[0]!.params.effective.max_range_m).toBe(900);
    store().removeRadar("R1");
    expect(store().plan!.periods[0]!.placements).toEqual([]);
    for (let i = 0; i < 7; i++) store().addRadarFromCurrent();
    expect(store().plan!.radars.map((r) => r.id)).toEqual(["R2", "R3", "R4", "R5", "R6", "R7", "R8"]);
    store().addRadarFromCurrent();
    expect(store().error).toBe("Un plan admite hasta 8 equipos; los números no se reutilizan.");
  });

  it("las vistas y las uniones solo usan cifras con la clave vigente, con referencia estable", async () => {
    seed(2, [installed(150, 150, "P1"), installed(150, 150, "P1", "copied")]);
    expect(planPeriodStatuses("P1")).toEqual(["OPERATIONAL"]);
    expect(planPeriodStatuses("P99")).toEqual([]);
    expect(planEvaluationKey("P1")).toBe(pureKey(store().plan!, "P1", store().terrains.get("P1")!, DEFAULT_QUALITY_POLICY, "INCIDENCE"));
    expect(planEvaluationKey("P99")).toBeNull();
    expect(planPeriodViews("P1")[0]!.coverage).toBeNull();
    const evaluation = store().evaluatePeriod("P1");
    FakeWorker.instances[0]!.finish();
    await evaluation;
    const views = planPeriodViews("P1");
    expect(views[0]!.coverage?.visiblePct).toBe(100);
    expect(planPeriodViews("P1")).toBe(views);
    expect(planPeriodUnion("P1")?.visiblePct).toBe(100);
    useQualityPolicyStore.getState().setPolicy({ mediumMin: 0.5, highMin: 0.8 });
    expect(planPeriodViews("P1")[0]!.coverage).toBeNull();
    expect(planPeriodUnion("P1")).toBeNull();
  });

  it("setPeriodArea exige el período a la vista con su polígono", () => {
    seed(1);
    store().setPeriodArea("P1", "drawn");
    expect(store().error).toBe("Dibuja el área con este período a la vista.");
    const key = { terrain_id: "vista", epoch: 3 };
    usePlanStore.setState({ viewed: { periodId: "P1", terrainKey: key, revision: 1 } });
    useAoiStore.setState({ polygon: { vertices: [{ x: 10, y: 10 }, { x: 100, y: 10 }, { x: 10, y: 100 }] }, terrainKey: { ...key, epoch: 4 } });
    store().setPeriodArea("P1", "drawn");
    expect(store().error).toBe("Dibuja el área con este período a la vista.");
    useAoiStore.setState({ terrainKey: key });
    store().setPeriodArea("P1", "drawn");
    expect(store().plan!.periods[0]!.areas).toHaveLength(1);
    expect(store().plan!.periods[0]!.areas[0]!.name).toBe("Área a monitorear");
    store().setPeriodArea("P1", null);
    expect(store().plan!.periods[0]!.areas).toEqual([]);
    useAoiStore.getState().clear();
  });

  it("avisa por catálogo cuando el perfil falta o su sector efectivo cambió", () => {
    seed(1);
    expect(planRadarProfileNotice("R1")).toBeNull();
    const plan = store().plan!;
    const missing = { ...plan, radars: [{ ...plan.radars[0]!, params: { ...RADAR_PARAMS, modelId: "no-existe" } }] };
    expect(planRadarProfileNotice("R1", missing)).toBe("profile_missing");
    const changed = { ...plan, radars: [{ ...plan.radars[0]!, params: { ...RADAR_PARAMS,
      effective: { ...RADAR_PARAMS.effective, max_range_m: 1 } } }] };
    expect(planRadarProfileNotice("R1", changed)).toBe("profile_changed");
    expect(planRadarProfileNotice("R9", plan)).toBeNull();
  });

  it("un documento inválido no deja estado parcial y no cancela la evaluación", async () => {
    seed(1);
    const evaluation = store().evaluatePeriod("P1");
    const before = store();
    for (const text of ["{", "[]", JSON.stringify({ format: "otro", version: 1 })]) {
      await store().openPlanDocument(text);
      expect(store().error).toMatch(/plan|archivo/i);
      expect(store().plan).toBe(before.plan);
      expect(store().terrains).toBe(before.terrains);
      expect(store().results).toBe(before.results);
    }
    expect(store().evaluation.status).toBe("running");
    expect(FakeWorker.instances[0]!.terminated).toBe(false);
    store().cancelEvaluation();
    await evaluation;
  });

  it("exportar falla sin contexto seguro y nombra el archivo con la hora local", () => {
    seed(1);
    const exported = store().exportPlanDocument()!;
    expect(exported.filename).toMatch(/^plan-monitoreo-\d{4}-\d{2}-\d{2}-\d{4}\.json$/);
    expect(parsePlanDocument(exported.text).name).toBe("Semilla");
    vi.stubGlobal("crypto", {});
    expect(store().exportPlanDocument()).toBeNull();
    expect(store().error).toBe("Guardar el plan necesita un contexto seguro (https o localhost).");
  });

  it("prepareSuggestionFor deja los parámetros del equipo en el Radar sin tocar el historial", () => {
    seed(1);
    const history = [{ selected: false } as HistoryEntry];
    useAnalysisStore.setState({ history });
    expect(store().prepareSuggestionFor("R1")).toBe(false);
    expect(store().error).toBe("Pon un período a la vista antes de sugerir una ubicación.");
    useTerrainStore.setState({ terrainKey: { terrain_id: "vista", epoch: 2 } });
    usePlanStore.setState({ viewed: { periodId: "P1", terrainKey: { terrain_id: "vista", epoch: 2 }, revision: 1 } });
    expect(store().prepareSuggestionFor("R1")).toBe(true);
    expect(useAnalysisStore.getState().selectedRadarId).toBe("groundprobe-ssr-fx");
    expect(useAnalysisStore.getState().history).toEqual(history);
    useTerrainStore.setState({ terrainKey: null });
  });
});

describe("carreras de la evaluación", () => {
  beforeEach(() => {
    installFakeWorker(false);
    store().clearPlan();
    useQualityPolicyStore.getState().resetPolicy();
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("editar el plan durante una evaluación no publica cifras viejas", async () => {
    seed(1);
    const pending = store().evaluatePeriod("P1");
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P1" });
    store().placeRadar("P1", "R1", { x: 200, y: 200 }, "manual");
    FakeWorker.instances[0]!.finish();
    await pending;
    expect(store().results.size).toBe(0);
    expect(store().evaluation.status).toBe("idle");
    expect(planPeriodViews("P1")[0]!.coverage).toBeNull();
  });

  it("cambiar la política durante una evaluación no publica cifras viejas", async () => {
    seed(1);
    const pending = store().evaluatePeriod("P1");
    useQualityPolicyStore.getState().setPolicy({ mediumMin: 0.5, highMin: 0.8 });
    FakeWorker.instances[0]!.finish();
    await pending;
    expect(store().results.size).toBe(0);
  });

  it("cambiar de período durante una evaluación descarta la corrida anterior", async () => {
    seed(2);
    const first = store().evaluatePeriod("P1");
    const second = store().evaluatePeriod("P2");
    expect(FakeWorker.instances).toHaveLength(2);
    expect(FakeWorker.instances[0]!.terminated).toBe(true);
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P2" });
    FakeWorker.instances[0]!.finish();
    FakeWorker.instances[1]!.finish();
    await Promise.all([first, second]);
    expect([...store().results.keys()]).toEqual(["P2"]);
  });

  it("cancelEvaluation deja idle sin cifras parciales", async () => {
    seed(1);
    const pending = store().evaluatePeriod("P1");
    const worker = FakeWorker.instances[0]!;
    worker.send({ type: "los", runId: worker.requests[0]!.runId, radarId: "R1", cell_states: new Uint8Array(900),
      quality: new Float32Array(900), projection: new Float32Array(900), visible_count: 900, shadow_count: 0,
      unknown_ray_count: 0 });
    store().cancelEvaluation();
    expect(worker.terminated).toBe(true);
    expect(store().evaluation).toMatchObject({ status: "idle", runId: null });
    worker.send({ type: "done", runId: worker.requests[0]!.runId });
    await pending;
    expect(store().results.size).toBe(0);
    expect(store().evaluation.status).toBe("idle");
  });

  it("una corrida nueva descarta los mensajes de la anterior", async () => {
    seed(2);
    const first = store().evaluatePeriod("P1");
    const old = FakeWorker.instances[0]!;
    const oldRun = old.requests[0]!.runId;
    const second = store().evaluatePeriod("P2");
    const current = FakeWorker.instances[1]!;
    current.send({ type: "done", runId: oldRun });          // mensaje de la corrida vieja en el Worker nuevo
    expect(store().evaluation.status).toBe("running");
    old.finish(oldRun);
    current.finish();
    await Promise.all([first, second]);
    expect(store().results.has("P1")).toBe(false);
    expect(store().results.has("P2")).toBe(true);
  });

  it("abrir un JSON durante una evaluación cancela la evaluación", async () => {
    seed(1);
    const text = serializePlanDocument({ name: "Otro", minedThresholdM: 2, radars: [], nextRadarNumber: 1,
      nextPeriodNumber: 2, periods: [{ id: "P1", name: "Solo", date: null, terrainRef: null, areas: [], placements: [] }] },
      "2026-12-04T10:00:00");
    const pending = store().evaluatePeriod("P1");
    const worker = FakeWorker.instances[0]!;
    await store().openPlanDocument(text);
    expect(worker.terminated).toBe(true);
    expect(store().evaluation.status).toBe("idle");
    expect(store().plan!.name).toBe("Otro");
    expect(store().terrains.size).toBe(0);
    worker.finish();
    await pending;
    expect(store().results.size).toBe(0);
  });

  it("evaluar sin equipos operativos publica sin lanzar un Worker", async () => {
    seed(1, [{ kind: "not_installed" }]);
    await store().evaluatePeriod("P1");
    expect(FakeWorker.instances).toHaveLength(0);
    expect(store().results.get("P1")?.operationalCount).toBe(0);
  });
});

describe("ver un período y la suscripción al terreno", () => {
  beforeEach(() => {
    installFakeWorker(false);
    store().clearPlan();
    useAnalysisStore.setState({ history: [] });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("viewPeriod borra el historial como una carga normal y fija viewed; el cambio de terreno lo anula", async () => {
    seed(2);
    useAnalysisStore.setState({ history: [{ selected: false } as HistoryEntry] });
    await store().viewPeriod("P2");
    expect(useAnalysisStore.getState().history).toEqual([]);
    const key = useTerrainStore.getState().terrainKey!;
    expect(store().viewed).toEqual({ periodId: "P2", terrainKey: key, revision: store().terrains.get("P2")!.key.epoch });
    expect(useTerrainStore.getState().grid).toBe(store().terrains.get("P2")!.grid);
    // El plan, las grillas y las cifras sobreviven al cambio de terreno activo.
    const { plan, terrains } = store();
    useTerrainStore.setState({ terrainKey: { terrain_id: "otro", epoch: 99 } });
    expect(store().viewed).toBeNull();
    expect(store().plan).toBe(plan);
    expect(store().terrains).toBe(terrains);
  });

  it("viewPeriod ignora el resultado si otra carga gana", async () => {
    seed(1);
    const view = store().viewPeriod("P1");
    const other = useTerrainStore.getState().activatePlanPeriodTerrain({ grid: [[1, 1], [1, 1]],
      metadata: { resolution: 1, grid_rows: 2, grid_cols: 2, bounds: { min_x: 0, min_y: 0, max_x: 1, max_y: 1, min_z: 1, max_z: 1 } } });
    await Promise.all([view, other]);
    expect(store().viewed).toBeNull();
    expect(store().error).toBe("Otra carga de terreno reemplazó a la del período.");
  });

  it("ninguna otra acción del plan borra el historial ni cambia el terreno activo", async () => {
    seed(2);
    const history = [{ selected: false } as HistoryEntry];
    useAnalysisStore.setState({ history });
    const key = useTerrainStore.getState().terrainKey;
    const grid = useTerrainStore.getState().grid;
    store().addPeriod();
    store().renamePeriod("P1", "Uno");
    store().setPeriodDate("P1", "2026-01-01");
    store().placeRadar("P1", "R1", { x: 100, y: 100 }, "manual");
    store().setMinedThreshold(4);
    store().removePeriod("P3");
    const selecting = store().selectPeriod("P2");
    FakeWorker.instances[FakeWorker.instances.length - 1]!.finish();
    await selecting;
    store().cancelEvaluation();
    store().exportPlanDocument();
    store().removeRadar("R1");
    expect(useAnalysisStore.getState().history).toBe(history);
    expect(useTerrainStore.getState().terrainKey).toBe(key);
    expect(useTerrainStore.getState().grid).toBe(grid);
  });
});

// ---- A2-fix: la vista y la cola de evaluación frente a carreras (REVIEW-A2-L1, ARBITRAJE-R-A2-L1) ----
type ViewOutcome = Awaited<ReturnType<ReturnType<typeof useTerrainStore.getState>["activatePlanPeriodTerrain"]>>;
/** Sustituye la activación del visor por promesas que el test termina en el orden que quiera. */
function stubActivations(count: number) {
  const original = useTerrainStore.getState().activatePlanPeriodTerrain;
  const finish: Array<(outcome: ViewOutcome) => void> = [];
  const stub = vi.fn();
  for (let i = 0; i < count; i++) stub.mockReturnValueOnce(new Promise<ViewOutcome>((resolve) => { finish.push(resolve); }));
  useTerrainStore.setState({ activatePlanPeriodTerrain: stub as unknown as typeof original });
  return { finish, restore: () => useTerrainStore.setState({ activatePlanPeriodTerrain: original }) };
}
const epochOf = (id: PlanPeriodId): number => store().terrains.get(id)!.key.epoch;

describe("A2-fix: vista vencida al recargar", () => {
  beforeEach(() => {
    installFakeWorker(false);
    store().clearPlan();
    useAnalysisStore.setState({ history: [] });
    useTerrainStore.setState({ terrainKey: null });
    // El plan previsualiza la extensión antes de importar; aquí es sintética y cabe a la resolución preferida.
    vi.spyOn(api, "previewTerrainBounds").mockResolvedValue({
      source: "STL", pointCount: 3, bbox: { minX: 0, maxX: 10, minY: 0, maxY: 10, minZ: 0, maxZ: 1 }, span: { x: 10, y: 10, z: 1 },
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fileLoader.impl = null;
    vi.unstubAllGlobals();
    useAoiStore.getState().clear();
    useTerrainStore.setState({ terrainKey: null });
  });

  it("recargar un archivo del período visto pone viewed en null en el mismo set que publica la grilla nueva", async () => {
    seed(1);
    await store().viewPeriod("P1");
    expect(store().viewed).toEqual({ periodId: "P1", terrainKey: useTerrainStore.getState().terrainKey, revision: epochOf("P1") });
    const history = [{ selected: false } as HistoryEntry];
    useAnalysisStore.setState({ history });
    const oldGrid = useTerrainStore.getState().grid;
    const seen: boolean[] = [];
    const unsubscribe = usePlanStore.subscribe((state) => {
      if (state.terrains.get("P1")?.key.epoch === 99) seen.push(state.viewed === null);
    });
    fileLoader.impl = async () => tiny("P1", 99, 90);
    try { await store().loadPeriodTerrain("P1", new File(["synthetic"], "synthetic.stl")); } finally { unsubscribe(); }
    expect(store().error).toBeNull();
    expect(store().terrains.get("P1")!.key.epoch).toBe(99);
    expect(store().terrains.get("P1")!.grid[0]![0]).toBe(90);
    expect(store().viewed).toBeNull();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);            // ningún estado intermedio con la grilla nueva y la vista vieja
    // No se reactiva sola: activar un terreno borra el historial y exige la confirmación de D16.
    expect(useTerrainStore.getState().grid).toBe(oldGrid);
    expect(useAnalysisStore.getState().history).toBe(history);
  });

  it("recargar una muestra del período visto también invalida la vista", async () => {
    stubSampleFetch();
    store().newPlan();
    await store().loadPeriodSample("P1", "base");
    await store().viewPeriod("P1");
    expect(store().viewed?.periodId).toBe("P1");
    const before = epochOf("P1");
    const seen: boolean[] = [];
    const unsubscribe = usePlanStore.subscribe((state) => {
      if (state.terrains.get("P1")?.key.epoch !== before) seen.push(state.viewed === null);
    });
    try { await store().loadPeriodSample("P1", "base"); } finally { unsubscribe(); }
    expect(epochOf("P1")).toBeGreaterThan(before);
    expect(store().viewed).toBeNull();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
  }, 120_000);

  it("recargar otro período no toca la vista del período visto", async () => {
    seed(2);
    await store().viewPeriod("P1");
    const viewed = store().viewed;
    fileLoader.impl = async () => tiny("P2", 77, 95);
    await store().loadPeriodTerrain("P2", new File(["synthetic"], "synthetic.stl"));
    expect(epochOf("P2")).toBe(77);
    expect(store().viewed).toBe(viewed);
  });

  it("con una vista vencida, planViewedPeriod, prepareSuggestionFor y setPeriodArea la tratan como sin vista", () => {
    seed(1);
    const key = { terrain_id: "vista", epoch: 7 };
    useTerrainStore.setState({ terrainKey: key });
    const polygon = { vertices: [{ x: 10, y: 10 }, { x: 100, y: 10 }, { x: 10, y: 100 }] };
    useAoiStore.setState({ polygon, terrainKey: key });
    usePlanStore.setState({ viewed: { periodId: "P1", terrainKey: key, revision: epochOf("P1") + 1 } });
    expect(planViewedPeriod()).toBeNull();
    expect(store().prepareSuggestionFor("R1")).toBe(false);
    expect(store().error).toBe("Pon un período a la vista antes de sugerir una ubicación.");
    store().setPeriodArea("P1", "drawn");
    expect(store().error).toBe("Dibuja el área con este período a la vista.");
    expect(store().plan!.periods[0]!.areas).toEqual([]);
    // Control: con la revisión vigente, los tres la aceptan.
    usePlanStore.setState({ viewed: { periodId: "P1", terrainKey: key, revision: epochOf("P1") }, error: null });
    expect(planViewedPeriod()).toBe(store().viewed);
    expect(store().prepareSuggestionFor("R1")).toBe(true);
    store().setPeriodArea("P1", "drawn");
    expect(store().plan!.periods[0]!.areas).toHaveLength(1);
    expect(store().error).toBeNull();
  });
});

describe("A2-fix: finalizaciones viejas de viewPeriod", () => {
  beforeEach(() => {
    installFakeWorker(false);
    store().clearPlan();
    useAnalysisStore.setState({ history: [] });
    useTerrainStore.setState({ terrainKey: null });
  });
  afterEach(() => { vi.unstubAllGlobals(); useTerrainStore.setState({ terrainKey: null }); });

  const winnerThen = async (oldOutcome: ViewOutcome): Promise<void> => {
    seed(2);
    const views = stubActivations(2);
    try {
      const first = store().viewPeriod("P1");
      const second = store().viewPeriod("P2");
      const key = { terrain_id: "ganadora", epoch: 42 };
      useTerrainStore.setState({ terrainKey: key });
      views.finish[1]!({ outcome: "activated", terrainKey: key });
      await second;
      const winner = store().viewed;
      expect(winner).toEqual({ periodId: "P2", terrainKey: key, revision: epochOf("P2") });
      expect(store().error).toBeNull();
      views.finish[0]!(oldOutcome);
      await first;
      expect(store().viewed).toBe(winner);
      expect(store().error).toBeNull();
      expect(useTerrainStore.getState().terrainKey).toEqual(key);
    } finally { views.restore(); }
  };

  it("una finalización superseded vieja no borra la vista ganadora ni deja error", async () => {
    await winnerThen({ outcome: "superseded", terrainKey: null });
  });

  it("una finalización failed vieja tampoco", async () => {
    await winnerThen({ outcome: "failed", terrainKey: null });
  });

  it("una finalización activated vieja tampoco la reemplaza", async () => {
    await winnerThen({ outcome: "activated", terrainKey: { terrain_id: "ganadora", epoch: 42 } });
  });
});

describe("A2-fix: cola de evaluateAll, período en curso y cancelación", () => {
  beforeEach(() => {
    installFakeWorker(false);
    store().clearPlan();
    useQualityPolicyStore.getState().resetPolicy();
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("quitar un período pendiente lo saca de la cola, ajusta total y calcula el resto", async () => {
    seed(3);
    const pending = store().evaluateAll();
    const first = FakeWorker.instances[0]!;
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P1", done: 0, total: 3 });
    store().removePeriod("P2");
    expect(first.terminated).toBe(false);
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P1", done: 0, total: 2 });
    first.finish();
    await vi.waitFor(() => expect(FakeWorker.instances).toHaveLength(2));
    expect(store().evaluation).toMatchObject({ status: "running", periodId: "P3", done: 1, total: 2 });
    FakeWorker.instances[1]!.finish();
    await pending;
    expect(store().plan!.periods.map((p) => p.id)).toEqual(["P1", "P3"]);
    expect([...store().results.keys()].sort()).toEqual(["P1", "P3"]);
    expect(store().evaluation).toEqual({ status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null });
    expect(store().error).toBeNull();
    expect(FakeWorker.instances).toHaveLength(2);
  });

  it("un período sin terreno en medio de la cola se salta y la corrida termina en idle", async () => {
    seed(3);
    const pending = store().evaluateAll();
    const first = FakeWorker.instances[0]!;
    usePlanStore.setState({ terrains: new Map([...store().terrains].filter(([id]) => id !== "P2")) });
    first.finish();
    await vi.waitFor(() => expect(FakeWorker.instances).toHaveLength(2));
    FakeWorker.instances[1]!.finish();
    await pending;
    expect([...store().results.keys()].sort()).toEqual(["P1", "P3"]);
    expect(store().evaluation.status).toBe("idle");
    expect(store().error).toBeNull();
  });

  it("un período sin terreno desde el inicio no impide calcular los demás", async () => {
    seed(3);
    usePlanStore.setState({ terrains: new Map([...store().terrains].filter(([id]) => id !== "P2")) });
    const pending = store().evaluateAll();
    FakeWorker.instances[0]!.finish();
    await vi.waitFor(() => expect(FakeWorker.instances).toHaveLength(2));
    FakeWorker.instances[1]!.finish();
    await pending;
    expect([...store().results.keys()].sort()).toEqual(["P1", "P3"]);
    expect(store().evaluation.status).toBe("idle");
  });

  it("una corrida cuyo resultado ya no es vigente termina en idle y no en running", async () => {
    seed(2);
    const pending = store().evaluateAll();
    store().setMinedThreshold(3);                    // la clave cambia: el resultado de P1 ya no se publica
    FakeWorker.instances[0]!.finish();
    await pending;
    expect(store().results.size).toBe(0);
    expect(store().evaluation.status).toBe("idle");
  });

  it("quitar el período en curso termina el Worker, deja idle y no publica cifras aunque llegue done", async () => {
    seed(2);
    const pending = store().evaluatePeriod("P1");
    const worker = FakeWorker.instances[0]!;
    store().removePeriod("P1");
    expect(worker.terminated).toBe(true);
    expect(store().evaluation).toEqual({ status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null });
    expect(store().plan!.periods.map((p) => p.id)).toEqual(["P2"]);
    worker.finish();
    await pending;
    expect(store().results.size).toBe(0);
    expect(store().evaluation.status).toBe("idle");
    expect(store().error).toBeNull();
  });

  it("quitar el período en curso de evaluateAll cancela toda la corrida", async () => {
    seed(3);
    const pending = store().evaluateAll();
    const worker = FakeWorker.instances[0]!;
    store().removePeriod("P1");
    expect(worker.terminated).toBe(true);
    expect(store().evaluation.status).toBe("idle");
    worker.finish();
    await pending;
    expect(FakeWorker.instances).toHaveLength(1);
    expect(store().results.size).toBe(0);
    expect(store().evaluation.status).toBe("idle");
  });

  it("una cancelación síncrona al publicar un período no deja que la corrida lance el siguiente", async () => {
    seed(2);
    const pending = store().evaluateAll();
    const unsubscribe = usePlanStore.subscribe((state, previous) => {
      if (state.results.has("P1") && !previous.results.has("P1")) store().cancelEvaluation();
    });
    try {
      FakeWorker.instances[0]!.finish();
      await pending;
    } finally { unsubscribe(); }
    expect(FakeWorker.instances).toHaveLength(1);
    expect(store().evaluation.status).toBe("idle");
    expect([...store().results.keys()]).toEqual(["P1"]);
  });

  it("cancelEvaluation entre el done del Worker y la continuación del store no publica cifras", async () => {
    seed(1);
    const pending = store().evaluatePeriod("P1");
    const worker = FakeWorker.instances[0]!;
    worker.finish();                                  // el servicio ya resolvió; el store aún no continuó
    store().cancelEvaluation();
    await pending;
    expect(store().results.size).toBe(0);
    expect(store().evaluation).toEqual({ status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null });
  });
});

// ---- Plan de ejemplo con los assets y el WASM reales ----
describe("plan de ejemplo con assets y WASM reales", () => {
  let timings = { load: 0, evaluateAll: 0, worker: 0 };
  let activeBefore: unknown;
  let periodResults: Map<PlanPeriodId, ReturnType<typeof planPeriodResult>>;

  beforeAll(async () => {
    installFakeWorker(true);
    stubSampleFetch();
    store().clearPlan();
    useQualityPolicyStore.getState().resetPolicy();
    activeBefore = useTerrainStore.getState().terrainKey;
    const t0 = performance.now();
    await store().loadExamplePlan();
    timings.load = performance.now() - t0;
    const t1 = performance.now();
    await store().evaluateAll();
    timings.evaluateAll = performance.now() - t1;
    periodResults = new Map(store().results);
  }, 600_000);
  afterAll(() => { vi.unstubAllGlobals(); store().clearPlan(); });

  it("quinquenio: nueve períodos, posiciones, fuentes y estados", () => {
    const plan = store().plan!;
    const dates = sampleQuinquenniumDates(new Date());
    expect(plan.periods.map(p => [p.id, p.name, p.terrainRef?.sampleAsset, p.date])).toEqual(
      ["Actual", "T1", "T2", "T3", "Año 1", "Año 2", "Año 3", "Año 4", "Año 5"].map((name, i) =>
        [`P${i + 1}`, name, ["base", "t1", "t2", "t3", "a1", "a2", "a3", "a4", "a5"][i], dates[i]]));
    expect([plan.nextPeriodNumber, plan.nextRadarNumber]).toEqual([10, 3]);
    for (const [i, p] of plan.periods.entries()) {
      for (let r = 0; r < 2; r++) {
        const moved = r === 0 && i >= 4;
        const [x, y] = r === 0 ? moved ? [1591.3, 1200] : [2093.3, 1732] : [1321.3, 1250];
        const installIndex = moved ? 4 : 0;
        expect(p.placements[r]!.placement).toMatchObject({ kind: "installed", x, y, installedInPeriodId: `P${installIndex + 1}`,
          source: i === installIndex ? (r === 0 && i === 0 ? "suggested" : "manual") : "copied" });
        expect(planRadarStatus(p.placements[r]!.placement, store().terrains.get(p.id)!, plan.minedThresholdM).status).toBe("OPERATIONAL");
      }
    }
    const initial = plan.periods[0]!.placements[0]!.placement;
    for (let i = 0; i < 4; i++) expect(planRadarStatus(initial, store().terrains.get(plan.periods[i]!.id)!, plan.minedThresholdM).status).toBe("OPERATIONAL");
    expect(planRadarStatus(initial, store().terrains.get("P5")!, plan.minedThresholdM).status).toBe("MINED");
    const r2 = plan.periods[0]!.placements[1]!.placement;
    for (const p of plan.periods) expect(planRadarStatus(r2, store().terrains.get(p.id)!, plan.minedThresholdM).status).toBe("OPERATIONAL");
    const all = plan.periods.map(p => ({ id: p.id, terrain: store().terrains.get(p.id)! }));
    expect(unusableFromPeriodId(initial, all.slice(1), plan.minedThresholdM)).toEqual({ kind: "from", periodId: "P5" });
    expect(unusableFromPeriodId(r2, all, plan.minedThresholdM)).toEqual({ kind: "never" });
    expect(unusableFromPeriodId(plan.periods[4]!.placements[0]!.placement, all.slice(4), plan.minedThresholdM)).toEqual({ kind: "never" });
  });

  it("carga 9 períodos con sus assets y 2 equipos SSR-FX sin overrides y, con el historial vacío, muestra «Actual» en el visor", () => {
    expect(store().error).toBeNull();
    const plan = store().plan!;
    expect(plan.periods.map((p) => p.name)).toEqual(["Actual", "T1", "T2", "T3", "Año 1", "Año 2", "Año 3", "Año 4", "Año 5"]);
    expect(plan.periods.map((p) => p.terrainRef?.sampleAsset)).toEqual(["base", "t1", "t2", "t3", "a1", "a2", "a3", "a4", "a5"]);
    expect(plan.periods.every((p) => p.areas.length === 0)).toBe(true);
    expect(plan.radars.map((r) => [r.id, r.params.modelId, r.params.overrides])).toEqual([
      ["R1", "groundprobe-ssr-fx", OVERRIDES], ["R2", "groundprobe-ssr-fx", OVERRIDES]]);
    expect(store().selectedPeriodId).toBe("P1");
    expect(store().pendingTerrains).toEqual([]);
    expect(store().viewed?.periodId).toBe("P1");
    expect(useTerrainStore.getState().terrainKey).toEqual(store().viewed!.terrainKey); expect(useTerrainStore.getState().terrainKey).not.toBe(activeBefore);
    expect(new Set([...store().terrains.values()].map((t) => t.key.terrain_id)).size).toBe(9);
  });

  it("la posición inicial de R1 se mina al reubicarse", () => {
    const plan = store().plan!;
    for (const [r, index] of [[0, 4]] as const) {
      const initial = plan.periods[0]!.placements[r]!.placement;
      for (let i = 0; i < index; i++) expect(planRadarStatus(initial, store().terrains.get(plan.periods[i]!.id)!, plan.minedThresholdM).status).toBe("OPERATIONAL");
      for (let i = index; i < plan.periods.length; i++) expect(planRadarStatus(initial, store().terrains.get(plan.periods[i]!.id)!, plan.minedThresholdM).status, `P${i + 1}`).toBe("MINED");
    }
    for (const p of plan.periods) expect(planPeriodStatuses(p.id)).toEqual(["OPERATIONAL", "OPERATIONAL"]);
  });

  it("las posiciones son cresta o berma, estables, lejos de los pushbacks y con cobertura útil razonable", () => {
    const terrains = store().plan!.periods.map((p) => store().terrains.get(p.id)!);
    const { rows, cols, resolution: res, bounds } = terrains[0]!.ref;
    const node = (x: number, y: number): [number, number] => [Math.round((y - bounds.min_y) / res), Math.round((x - bounds.min_x) / res)];
    const changed = (r: number, c: number) => terrains.some(t => Math.abs(terrains[0]!.grid[r]![c]! - t.grid[r]![c]!) > 0.05);
    for (const [name, pos] of [["R1 reubicado", EXAMPLE_POSITIONS.r1Relocated], ["R2", EXAMPLE_POSITIONS.r2]] as const) {
      const [r, c] = node(pos[0], pos[1]);
      const z = terrains[0]!.grid[r]![c]!;
      let lo = Infinity, hi = -Infinity;
      for (let dr = -4; dr <= 4; dr++) for (let dc = -4; dc <= 4; dc++) {
        const v = terrains[0]!.grid[r + dr]![c + dc]!;
        lo = Math.min(lo, v); hi = Math.max(hi, v);
      }
      expect(hi - lo, `${name}: plataforma plana en ±8 m`).toBeLessThanOrEqual(2);
      let drop = 0, nearChange = false;
      for (let dr = -50; dr <= 50; dr++) for (let dc = -50; dc <= 50; dc++) {
        const rr = r + dr, cc = c + dc;
        if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
        const v = terrains[0]!.grid[rr]![cc]!;
        if (Number.isFinite(v)) drop = Math.max(drop, z - v);
        if (changed(rr, cc)) nearChange = true;
      }
      expect(drop, `${name}: cara de banco a ≤ 100 m`).toBeGreaterThanOrEqual(15);
      expect(nearChange, `${name}: ningún cambio de pushback a ≤ 100 m`).toBe(false);
      for (const t of terrains) expect(Math.abs(t.grid[r]![c]! - z), name).toBeLessThanOrEqual(0.05);
    }
    // Cobertura útil de las posiciones elegidas (INCIDENCE): > 10 % de las celdas candidatas en cada período.
    // La cresta sugerida de R1 en «Actual», T1, T2 y T3 viene fijada por el diseño (4,9 %) y no se mide aquí.
    for (const { id } of store().plan!.periods) {
      const views = planPeriodViews(id);
      const chosen = Number(id.slice(1)) < 5 ? [views[1]!] : views;
      for (const view of chosen) expect(view.coverage!.usefulPct!, `${view.radarId} ${id}`).toBeGreaterThan(10);
    }
  });

  it("el canal coincide con el cálculo puro de A1 sobre LOS calculados por la vía de losWorker (Object.is)", async () => {
    const plan = store().plan!;
    const wasmReady = await loadRadarWasm();
    expect(wasmReady).toBeTruthy();
    vi.resetModules();
    type Handler = (event: MessageEvent<LOSWorkerInput>) => void | Promise<void>;
    const scope: { onmessage: Handler | null; postMessage: (m: LOSWorkerOutput) => void } = { onmessage: null, postMessage: () => undefined };
    const originalSelf = globalThis.self;
    vi.stubGlobal("self", scope);
    await import("../workers/losWorker");
    const handler = scope.onmessage!;
    vi.stubGlobal("self", originalSelf);
    const profile = resolveRadar("groundprobe-ssr-fx") as RadarConfig;
    const t0 = performance.now();
    const compared: unknown[] = [];
    for (const period of plan.periods) {
      const terrain = store().terrains.get(period.id)!;
      const los = new Map<PlanRadar["id"], LOSResponse>();
      for (let i = 0; i < plan.radars.length; i++) {
        const placement = period.placements[i]!.placement;
        if (placement.kind !== "installed" || planRadarStatus(placement, terrain, plan.minedThresholdM).status !== "OPERATIONAL") continue;
        const posted: LOSWorkerOutput[] = [];
        vi.stubGlobal("self", { postMessage: (m: LOSWorkerOutput) => posted.push(m) });
        try {
          await handler({ data: { grid: terrain.grid as number[][], bounds: terrain.ref.bounds, resolution: terrain.ref.resolution,
            radar_position: [placement.x, placement.y, placement.installGroundZ + placement.heightAboveGroundM],
            radar_config: profile, engine: "wasm", engine_explicit: true } } as unknown as MessageEvent<LOSWorkerInput>);
        } finally { vi.stubGlobal("self", originalSelf); }
        expect(posted[0]!.error).toBeUndefined();
        los.set(plan.radars[i]!.id, posted[0] as unknown as LOSResponse);
      }
      const expected = planPeriodResult(plan, period.id, new Map([[period.id, terrain]]), los, new Map(),
        useQualityPolicyStore.getState().policy, "INCIDENCE");
      const actual = periodResults.get(period.id)!;
      expect(actual.evaluationKey).toBe(expected.evaluationKey);
      expect(actual.operationalCount).toBe(expected.operationalCount);
      const fields = ["visiblePct", "usefulPct", "usefulAreaM2", "areaUsefulPct"] as const;
      for (let i = 0; i < expected.radars.length; i++) {
        expect(actual.radars[i]!.status).toBe(expected.radars[i]!.status);
        expect(Object.is(actual.radars[i]!.groundZ, expected.radars[i]!.groundZ)).toBe(true);
        for (const field of fields) {
          expect(Object.is(actual.radars[i]!.coverage?.[field], expected.radars[i]!.coverage?.[field]),
            `${period.id} R${i + 1} ${field}`).toBe(true);
        }
      }
      for (const field of fields) {
        expect(Object.is(actual.union?.[field], expected.union?.[field]), `${period.id} unión ${field}`).toBe(true);
      }
      compared.push({ period: period.name, radars: actual.radars.map((r) => [r.radarId, r.status, r.coverage]), union: actual.union });
    }
    const worker = performance.now() - t0;
    timings = { ...timings, worker };
    console.info("A2-EJEMPLO tiempos (ms):", JSON.stringify({ cargaYP1: Math.round(timings.load),
      evaluateAll: Math.round(timings.evaluateAll), viaLosWorker: Math.round(timings.worker) }));
    console.info("A2-EJEMPLO cifras:", JSON.stringify(compared));
  }, 900_000);

  it("guardar y abrir: los SAMPLE se cargan solos con la misma huella y sin avisos", async () => {
    const exported = store().exportPlanDocument()!;
    expect(exported.text).not.toMatch(/terrain_id|plan-\d|"epoch"/);
    const originals = new Map([...store().terrains].map(([id, t]) => [id, t.ref.gridSha256]));
    store().newPlan();
    await store().openPlanDocument(exported.text);
    expect(store().error).toBeNull();
    expect(store().notice).toBeNull();
    expect(store().pendingTerrains).toEqual([]);
    expect(store().terrainLoading).toBeNull();
    expect(new Map([...store().terrains].map(([id, t]) => [id, t.ref.gridSha256]))).toEqual(originals);
    expect(store().results.size).toBe(0);
    expect(store().evaluation.status).toBe("idle");
  }, 120_000);

  it("§6.4: un terreno no SAMPLE queda pendiente y se acepta, avisa o rechaza según su huella", async () => {
    const base = JSON.parse(store().exportPlanDocument()!.text) as { plan: { periods: Array<{ terrain: Record<string, unknown> | null }> } };
    const p1 = base.plan.periods[1]!.terrain!;                      // asset t1: sus bytes son los del archivo «guardado»
    const open = async (patch: Record<string, unknown>) => {
      const doc = structuredClone(base);
      doc.plan.periods = doc.plan.periods.slice(0, 1).map((p) => ({ ...p, terrain: { ...p1, format: "STL", sampleAsset: null, ...patch } }));
      const plan = doc.plan as unknown as { radars: unknown[]; periods: Array<{ placements: unknown[] }> };
      plan.radars = []; plan.periods[0]!.placements = [];
      await store().openPlanDocument(JSON.stringify(doc));
    };
    // Pendiente hasta que el usuario entrega el archivo; los STL/DXF nunca se cargan solos.
    await open({});
    expect(store().error).toBeNull();
    expect(store().pendingTerrains).toEqual(["P1"]);
    expect(store().terrains.size).toBe(0);
    expect(planPeriodStatuses("P1")).toEqual([]);
    const bytes = await readSample("rajo-sintetico-t1-2m.bin");
    const deliver = (content: Uint8Array = bytes) => store().loadPeriodTerrain("P1", new File([content as BlobPart], "p1.stl"));
    fileLoader.impl = (_file, resolution, instance, id) => loadPlanSampleTerrain("t1", resolution as number, instance as number, id as PlanPeriodId);
    try {
      // SHA distinto → se rechaza antes de importar y el período sigue pendiente.
      await deliver(new Uint8Array([1, 2, 3]));
      expect(store().error).toBe("Este archivo no es el terreno guardado para «Actual».");
      expect(store().pendingTerrains).toEqual(["P1"]);
      expect(store().terrains.size).toBe(0);
      // SHA igual y huella igual → se importa sin aviso.
      await deliver();
      expect(store().error).toBeNull();
      expect(store().notice).toBeNull();
      expect(store().pendingTerrains).toEqual([]);
      expect(store().terrains.get("P1")!.ref.gridSha256).toBe(p1.gridSha256);
      // SHA igual y gridSha256 distinto → se acepta con aviso y la referencia toma la huella nueva.
      await open({ gridSha256: "d".repeat(64) });
      await deliver();
      expect(store().error).toBeNull();
      expect(store().notice).toBe("El terreno se reconstruyó distinto que al guardar; las cifras se recalculan.");
      expect(store().terrains.get("P1")!.ref.gridSha256).toBe(p1.gridSha256);
      expect(store().plan!.periods[0]!.terrainRef!.gridSha256).toBe(p1.gridSha256);
      // rows/cols/bounds distintos → se rechaza aunque el SHA coincida.
      const bounds = { ...(p1.bounds as Record<string, number>) };
      await open({ rows: 535, bounds: { ...bounds, max_y: bounds.min_y! + 534 * 2 } });
      await deliver();
      expect(store().error).toBe("El terreno no tiene las dimensiones guardadas para «Actual».");
      expect(store().pendingTerrains).toEqual(["P1"]);
      expect(store().terrains.size).toBe(0);
    } finally { fileLoader.impl = null; }
  }, 120_000);

  it("recargar un terreno sube la revisión y vence las cifras de ese período", async () => {
    store().clearPlan();
    store().newPlan();
    await store().loadPeriodSample("P1", "base");
    useAnalysisStore.getState().selectRadar("groundprobe-ssr-fx");
    store().addRadarFromCurrent();
    store().placeRadar("P1", "R1", { x: EXAMPLE_POSITIONS.r2[0], y: EXAMPLE_POSITIONS.r2[1] }, "manual");
    expect(store().error).toBeNull();
    await store().evaluatePeriod("P1");
    expect(store().results.get("P1")?.operationalCount).toBe(1);
    const epoch = store().terrains.get("P1")!.key.epoch;
    const keyBefore = planEvaluationKey("P1");
    expect(planPeriodViews("P1")[0]!.coverage).not.toBeNull();
    await store().loadPeriodSample("P1", "base");
    expect(store().terrains.get("P1")!.key.epoch).toBeGreaterThan(epoch);
    expect(planEvaluationKey("P1")).not.toBe(keyBefore);
    expect(store().results.size).toBe(0);
    expect(planPeriodViews("P1")[0]!.coverage).toBeNull();
  }, 120_000);
});
