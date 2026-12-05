import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PlanPeriodBar } from "./PlanPeriodBar";
import { usePlanStore } from "../store/planStore";
import { useAnalysisStore } from "../store/analysisStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import type { Plan, PlanPeriodId } from "../types/plan";

afterEach(() => { cleanup(); usePlanStore.getState().clearPlan(); });

it("devuelve el foco a Ver cuando se reemplaza la confirmación", () => {
  const ids: PlanPeriodId[] = ["P1", "P2", "P3"];
  const terrains = new Map(ids.map((id, i) => [id, createPlanPeriodTerrain([[100, 100], [100, 100]], {
    format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: 10, rows: 2, cols: 2,
    bounds: { min_x: 0, min_y: 0, max_x: 10, max_y: 10, min_z: 100, max_z: 100 },
    gridSha256: "b".repeat(64),
  }, { terrain_id: `t-${id}`, epoch: i + 1 })]));
  const plan: Plan = {
    name: "Sintético", minedThresholdM: 2, radars: [], nextRadarNumber: 1, nextPeriodNumber: 4,
    periods: ids.map((id, i) => ({
      id, name: ["Actual", "+6 meses", "+18 meses"][i]!, date: null,
      terrainRef: terrains.get(id)!.ref, areas: [], placements: [],
    })),
  };
  usePlanStore.setState({ plan, terrains, viewed: null });
  useAnalysisStore.setState({ history: [{ selected: false } as never] });
  render(<PlanPeriodBar />);
  fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
  expect(screen.getByRole("button", { name: "Ver" })).toHaveFocus();
  screen.getByRole("button", { name: "+18 meses" }).focus();
  fireEvent.click(screen.getByRole("button", { name: "+18 meses" }));
  expect(screen.getByRole("button", { name: "Ver" })).toHaveFocus();
});
