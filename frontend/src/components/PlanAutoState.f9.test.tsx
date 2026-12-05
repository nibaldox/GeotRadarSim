import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PlanPeriodBar } from "./PlanPeriodBar";
import { PlanAnalyzeInViewer } from "./PlanAnalyzeInViewer";
import { usePlanStore } from "../store/planStore";
import { useAnalysisStore } from "../store/analysisStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import { cancelPlanAutoCoverage, showViewedPeriodCoverage, usePlanAutoCoverage } from "../services/planAutoCoverage";
import * as viewer from "../services/planViewerAnalysis";
import type { Plan, PlanPeriodId } from "../types/plan";

vi.mock("../services/planViewerAnalysis", async (original) => {
  const actual = await original<typeof import("../services/planViewerAnalysis")>();
  return { ...actual, planViewerPreflight: vi.fn(), analyzeViewedPeriod: vi.fn() };
});

function seed(): void {
  const ids: PlanPeriodId[] = ["P1", "P2"];
  const terrains = new Map(ids.map((id, i) => [id, createPlanPeriodTerrain(
    [[100, 100], [100, 100]],
    { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
      resolution: 10, rows: 2, cols: 2,
      bounds: { min_x: 0, min_y: 0, max_x: 10, max_y: 10, min_z: 100, max_z: 100 },
      gridSha256: "b".repeat(64) },
    { terrain_id: `test-${id}`, epoch: i + 1 },
  )]));
  const plan: Plan = {
    name: "Sintético", minedThresholdM: 2, radars: [], nextRadarNumber: 1, nextPeriodNumber: 3,
    periods: ids.map((id, i) => ({ id, name: i ? "+6 meses" : "Actual", date: null,
      terrainRef: terrains.get(id)!.ref, areas: [], placements: [] })),
  };
  usePlanStore.setState({ plan, terrains, viewed: null, error: null });
}

beforeEach(() => {
  localStorage.clear();
  viewer.usePlanViewerRun.setState({ run: null, running: false, done: 0, total: 0, currentNumber: null });
  usePlanStore.getState().clearPlan();
  useAnalysisStore.setState({ history: [] });
  seed();
  vi.mocked(viewer.planViewerPreflight).mockReturnValue({ ok: true, plan: {} as viewer.PlanViewerPreflight });
  vi.mocked(viewer.analyzeViewedPeriod).mockResolvedValue({
    status: "published", message: null, run: null, leftInHistory: [],
  });
});

afterEach(() => {
  cleanup();
  cancelPlanAutoCoverage();
  vi.resetAllMocks();
  usePlanStore.getState().clearPlan();
});


it("preflight ocupado no asigna período", async () => {
  await usePlanStore.getState().viewPeriod("P1");
  vi.mocked(viewer.planViewerPreflight).mockReturnValue({ ok: false, code: "los", message: "Ocupado" });
  await showViewedPeriodCoverage("P1", cancelPlanAutoCoverage(), usePlanStore.getState().plan);
  expect(usePlanAutoCoverage.getState().periodId).toBeNull();
});

it("un plan abierto reemplaza la alerta del plan anterior", async () => {
  await usePlanStore.getState().viewPeriod("P1");
  vi.mocked(viewer.analyzeViewedPeriod).mockResolvedValue({
    status: "failed", message: "Fallo anterior", run: null, leftInHistory: [],
  });
  await showViewedPeriodCoverage("P1", cancelPlanAutoCoverage(), usePlanStore.getState().plan);
  render(<PlanPeriodBar />);
  expect(screen.getByRole("alert")).toHaveTextContent("Fallo anterior");
  act(() => usePlanStore.setState({ plan: { ...usePlanStore.getState().plan!, name: "Plan B" } }));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("una corrida manual posterior a fallo automático no muestra progreso ni alerta en la barra", async () => {
  await usePlanStore.getState().viewPeriod("P1");
  // El detalle inicia una corrida manual: el preflight indica que ya está mostrada.
  const plan = usePlanStore.getState().plan!;
  const period = plan.periods[0]!;
  const terrain = usePlanStore.getState().terrains.get("P1")!;
  const profile = (await import("../services/api")).resolveRadar("groundprobe-ssr-fx")!;
  const { effectiveRadar } = await import("../placement/suggestPositions");
  const { freezeRadarScan } = await import("../utils/scanTime");
  const overrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
  const radar = { id: "R1" as const, number: 1, color: "#fff", params: {
    modelId: profile.model_id, modelName: profile.display_name, overrides,
    effective: effectiveRadar(profile, overrides), scan: freezeRadarScan(profile, null),
  } };
  const placement = { kind: "installed" as const, x: 5, y: 5, installGroundZ: 100, heightAboveGroundM: 2,
    installedInPeriodId: "P1" as const, azCenterDeg: null, source: "manual" as const };
  usePlanStore.setState({ plan: { ...plan, radars: [radar], periods: [
    { ...period, placements: [{ radarId: "R1", placement }] }, plan.periods[1]!,
  ] }, terrains: new Map(usePlanStore.getState().terrains).set("P1", terrain) });
  vi.mocked(viewer.analyzeViewedPeriod).mockResolvedValueOnce({
    status: "failed", message: "Fallo anterior", run: null, leftInHistory: [],
  });
  await showViewedPeriodCoverage("P1", cancelPlanAutoCoverage(), usePlanStore.getState().plan);
  vi.mocked(viewer.planViewerPreflight).mockReturnValue({ ok: true, plan: {
    alreadyShown: true, teams: [], skipped: [], discard: 0,
  } as unknown as viewer.PlanViewerPreflight });
  vi.mocked(viewer.analyzeViewedPeriod).mockImplementation(() => {
    viewer.usePlanViewerRun.setState({ running: true, total: 1, done: 0, currentNumber: 1 });
    return new Promise(() => {});
  });
  render(<><PlanPeriodBar /><PlanAnalyzeInViewer periodId="P1" /></>);
  expect(screen.getByRole("alert")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Analizar en el visor" }));
  expect(screen.queryByText(/Calculando la cobertura/u)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});
