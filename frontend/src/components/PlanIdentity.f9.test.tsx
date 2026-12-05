import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PlanPeriodBar } from "./PlanPeriodBar";
import { usePlanStore } from "../store/planStore";
import { useAnalysisStore } from "../store/analysisStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import { cancelPlanAutoCoverage, showViewedPeriodCoverage } from "../services/planAutoCoverage";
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



async function prepare() {
  const profile = (await import("../services/api")).resolveRadar("groundprobe-ssr-fx")!;
  const { effectiveRadar } = await import("../placement/suggestPositions");
  const { freezeRadarScan } = await import("../utils/scanTime");
  const overrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
  const params = { modelId: profile.model_id, modelName: profile.display_name, overrides,
    effective: effectiveRadar(profile, overrides), scan: freezeRadarScan(profile, null) };
  const radars = [1, 2].map((number) => ({ id: `R${number}` as `R${number}`, number, color: "#fff", params }));
  const place = (x: number) => ({ kind: "installed" as const, x, y: 5, installGroundZ: 100,
    heightAboveGroundM: 2, installedInPeriodId: "P1" as const, azCenterDeg: null, source: "manual" as const });
  const old = usePlanStore.getState().plan!;
  const plan = { ...old, radars, periods: [
    { ...old.periods[0]!, placements: radars.map((r, i) => ({ radarId: r.id, placement: place(3 + i) })) },
    { ...old.periods[1]!, placements: radars.map((r, i) => ({ radarId: r.id, placement: place(7 + i) })) },
  ] };
  usePlanStore.setState({ plan });
  const entry = (x: number) => {
    const position = { x, y: 5, z: 102 };
    return { position, snapshot: { analysisId: `analisis-${x}`, radars: [{ radarModelId: profile.model_id,
      overrides, position, scan: params.scan }] } } as never;
  };
  await usePlanStore.getState().viewPeriod("P1");
  return { entry };
}

it("a mitad, una entrada de dos equipos deja cambiar sin confirmación y aborta", async () => {
  const { entry } = await prepare();
  let signal: AbortSignal | undefined;
  vi.mocked(viewer.analyzeViewedPeriod).mockImplementationOnce(({ signal: s }) => {
    signal = s;
    viewer.usePlanViewerRun.setState({ run: null, running: true, total: 2, done: 1 });
    return new Promise((resolve) => s.addEventListener("abort", () => {
      viewer.usePlanViewerRun.setState({ running: false });
      resolve({ status: "cancelled", message: null, run: null, leftInHistory: [] });
    }));
  });
  const token = cancelPlanAutoCoverage();
  void showViewedPeriodCoverage("P1", token, usePlanStore.getState().plan);
  await waitFor(() => expect(signal).toBeDefined());
  useAnalysisStore.setState({ history: [entry(3)] });
  render(<PlanPeriodBar />);
  fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
  expect(screen.queryByRole("group", { name: "Confirmar cambio de terreno" })).toBeNull();
  await waitFor(() => expect(signal?.aborted).toBe(true));
  await waitFor(() => expect(usePlanStore.getState().viewed?.periodId).toBe("P2"));
});

it.each([true, false])("entrada de usuario exige confirmación con corrida activa=%s", async (running) => {
  const { entry } = await prepare();
  viewer.usePlanViewerRun.setState({ run: null, running });
  useAnalysisStore.setState({ history: [entry(3), entry(1)] });
  render(<PlanPeriodBar />);
  fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
  expect(screen.getByRole("group", { name: "Confirmar cambio de terreno" })).toBeInTheDocument();
});

it("una entrada de equipo de otro período exige confirmación", async () => {
  const { entry } = await prepare();
  viewer.usePlanViewerRun.setState({ run: { periodId: "P1", entries: [
    { radarId: "R1", analysisId: "analisis-7" },
  ] } as never });
  useAnalysisStore.setState({ history: [entry(7)] });
  render(<PlanPeriodBar />);
  fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
  expect(screen.getByRole("group", { name: "Confirmar cambio de terreno" })).toBeInTheDocument();
});
