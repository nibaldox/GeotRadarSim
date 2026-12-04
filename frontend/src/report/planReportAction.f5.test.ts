/**
 * F5 · M5 de la lente 2: `preparePlanReport` limpia y recorta el título que recibe en `opts.title` (hoy nadie lo pasa, pero
 * la API lo acepta). Store real, Worker simulado con el WASM real sobre terrenos pequeños, datos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preparePlanReport } from "./planReportAction";
import type { PlanReportModel } from "./planReport";
import type {
  Plan, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanPlacement, PlanRadar, PlanRadarId,
} from "../types/plan";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import { usePlanStore } from "../store/planStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { retainedPlanLos } from "../services/planEvaluation";
import { runPlanWorkerJob } from "../workers/planWorker";
import type { PlanWorkerRequest } from "../workers/planWorker";

const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const PARAMS: PlanRadar["params"] = { modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES,
  scan: null, effective: { min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60,
    h_beam_width_deg: 150, scan_pattern: "RAR", azimuth_range_deg: [-75, 75] } };
const ROWS = 30, COLS = 40, RES = 10;
const PLAN_NAME = "Plan sintético";

/** El PDF no es lo que se prueba aquí: se captura el modelo que recibe y se devuelve un Blob mínimo. */
const pdf = vi.hoisted(() => ({ models: [] as unknown[] }));
vi.mock("./planPdf", () => ({
  generatePlanReportPdf: (model: unknown) => { pdf.models.push(model); return new Blob(["%PDF-sintético"], { type: "application/pdf" }); },
}));

function terrain(id: PlanPeriodId, epoch: number): PlanPeriodTerrain {
  const grid = Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => 100));
  return createPlanPeriodTerrain(grid, { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: RES, rows: ROWS, cols: COLS, bounds: { min_x: 0, min_y: 0, max_x: (COLS - 1) * RES, max_y: (ROWS - 1) * RES,
      min_z: 90, max_z: 110 }, gridSha256: `${id.length}`.repeat(64).slice(0, 64) }, { terrain_id: `plan-test-${id}`, epoch });
}
const at = (x: number, y: number, period: PlanPeriodId, source: "manual" | "copied"): PlanPlacement =>
  ({ kind: "installed", x, y, heightAboveGroundM: 2, installGroundZ: 100, installedInPeriodId: period, azCenterDeg: null, source });

class FakeWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  postMessage(request: PlanWorkerRequest): void {
    void runPlanWorkerJob(request, (message) => { if (!this.terminated) this.onmessage?.({ data: message } as MessageEvent); });
  }
  terminate(): void { this.terminated = true; }
}

/** Dos períodos y un equipo, sembrados en el store sin resultados. */
function seedStore(): void {
  const ids = ["P1", "P2"] as const;
  const terrains = new Map<PlanPeriodId, PlanPeriodTerrain>(ids.map((id, i) => [id, terrain(id, i + 1)] as const));
  const radar: PlanRadar = { id: "R1" as PlanRadarId, number: 1, color: "#ff4444", params: PARAMS };
  const plan: Plan = { name: PLAN_NAME, minedThresholdM: 2, radars: [radar], nextPeriodNumber: 3, nextRadarNumber: 2,
    periods: ids.map((id, i) => ({ id, name: ["Actual", "+6 meses"][i]!, date: null, terrainRef: terrains.get(id)!.ref, areas: [],
      placements: [{ radarId: radar.id, placement: at(150, 150, "P1", i === 0 ? "manual" : "copied") }] })) };
  usePlanStore.getState().clearPlan();
  usePlanStore.setState({ plan, terrains, results: new Map<PlanPeriodId, PlanPeriodResult>(), selectedPeriodId: "P1", viewed: null,
    evaluation: { status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null }, terrainLoading: null,
    pendingTerrains: [], error: null, notice: null });
}
const lastModel = (): PlanReportModel => pdf.models[pdf.models.length - 1] as PlanReportModel;
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/u;

describe("F5 · M5: el título que recibe preparePlanReport", () => {
  beforeEach(() => {
    pdf.models.length = 0;
    vi.stubGlobal("Worker", FakeWorker);
    useQualityPolicyStore.getState().resetPolicy();
    retainedPlanLos.clear();
    seedStore();
  });
  afterEach(() => { vi.unstubAllGlobals(); usePlanStore.getState().clearPlan(); useQualityPolicyStore.getState().resetPolicy(); });

  it("un título de 220 caracteres con controles llega con 60 como máximo y sin controles", async () => {
    const title = `\u0007\u0000${"ABCDEFGHIJ\n".repeat(20)}`;
    expect(title.length).toBeGreaterThan(200);
    await preparePlanReport({ title });
    expect(pdf.models).toHaveLength(1);
    const sent = lastModel().title;
    expect(sent.length).toBeLessThanOrEqual(60);
    expect(sent).not.toMatch(CONTROLS);
    // Cada racha de controles pasa a un espacio, se quitan los extremos y se corta en 60.
    expect(sent).toBe(`${"ABCDEFGHIJ ".repeat(5)}ABCDE`);
  }, 60_000);
  it("un título de exactamente 60 caracteres, o más corto, pasa intacto (salvo los espacios de los extremos)", async () => {
    await preparePlanReport({ title: "  Plan para la reunión  " });
    expect(lastModel().title).toBe("Plan para la reunión");
    const sixty = "T".repeat(60);
    await preparePlanReport({ title: sixty });
    expect(lastModel().title).toBe(sixty);
  }, 60_000);
  it("un título hecho solo de controles y espacios vuelve al nombre del plan", async () => {
    await preparePlanReport({ title: "\u0001\u0002 \u009f\n" });
    expect(lastModel().title).toBe(PLAN_NAME);
  }, 60_000);
});
