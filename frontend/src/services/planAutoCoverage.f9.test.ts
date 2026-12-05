import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePlanStore } from "../store/planStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import * as viewer from "./planViewerAnalysis";
import { cancelPlanAutoCoverage, showViewedPeriodCoverage, usePlanAutoCoverage } from "./planAutoCoverage";
import type { Plan } from "../types/plan";

vi.mock("./planViewerAnalysis", async (original) => {
  const actual = await original<typeof import("./planViewerAnalysis")>();
  return { ...actual, planViewerPreflight: vi.fn(), analyzeViewedPeriod: vi.fn() };
});

beforeEach(() => {
  cancelPlanAutoCoverage();
  vi.mocked(viewer.planViewerPreflight).mockReturnValue({ ok: true, plan: {} as viewer.PlanViewerPreflight });
});
afterEach(() => { cancelPlanAutoCoverage(); vi.resetAllMocks(); });

it("una excepción no envenena la siguiente vista y se muestra un error seguro", async () => {
  const terrain = createPlanPeriodTerrain([[100, 100], [100, 100]], {
    format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: 10, rows: 2, cols: 2,
    bounds: { min_x: 0, min_y: 0, max_x: 10, max_y: 10, min_z: 100, max_z: 100 },
    gridSha256: "b".repeat(64),
  }, { terrain_id: "t-P1", epoch: 1 });
  const plan: Plan = {
    name: "Sintético", minedThresholdM: 2, radars: [], nextRadarNumber: 1, nextPeriodNumber: 2,
    periods: [{ id: "P1", name: "Actual", date: null, terrainRef: terrain.ref, areas: [], placements: [] }],
  };
  usePlanStore.setState({ plan, terrains: new Map([["P1" as const, terrain]]), viewed: null, error: null });
  await usePlanStore.getState().viewPeriod("P1");
  vi.mocked(viewer.analyzeViewedPeriod)
    .mockRejectedValueOnce(new Error("/ruta/privada"))
    .mockResolvedValue({ status: "published", message: null, run: null, leftInHistory: [] });
  await expect(showViewedPeriodCoverage("P1", cancelPlanAutoCoverage(), plan)).resolves.toBeUndefined();
  expect(usePlanAutoCoverage.getState().error).toBeTruthy();
  expect(usePlanAutoCoverage.getState().error).not.toContain("/ruta/privada");
  await showViewedPeriodCoverage("P1", cancelPlanAutoCoverage(), plan);
  expect(viewer.analyzeViewedPeriod).toHaveBeenCalledTimes(2);
});
