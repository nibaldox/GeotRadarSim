/**
 * Un clic en un período de la barra del visor cambia la barra lateral a «Plan» y después pide ver el período
 * (P1, DESIGN §4).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PlanPeriodBar } from "./PlanPeriodBar";
import { usePlanStore } from "../store/planStore";
import { useAnalysisStore } from "../store/analysisStore";
import { useSidebarTabStore } from "../store/sidebarTabStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import type { Plan, PlanPeriodId, PlanPeriodTerrain } from "../types/plan";

function tiny(id: PlanPeriodId, epoch: number): PlanPeriodTerrain {
  const grid = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => 100));
  const bounds = { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: 100, max_z: 100 };
  const gridSha256 = id === "P1" ? "b".repeat(64) : "c".repeat(64);
  const source = { format: "SAMPLE" as const, sampleAsset: "base" as const, fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: 10, rows: 30, cols: 30, bounds, gridSha256 };
  return createPlanPeriodTerrain(grid, source, { terrain_id: `plan-test-${id}`, epoch });
}

/** Plan de dos períodos con terreno en ambos. */
function seed(): void {
  const ids: PlanPeriodId[] = ["P1", "P2"];
  const terrains = new Map(ids.map((id, i) => [id, tiny(id, i + 1)] as const));
  const names = ["Actual", "+6 meses"];
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2, radars: [], nextRadarNumber: 1, nextPeriodNumber: 3,
    periods: ids.map((id, i) => ({ id, name: names[i]!, date: null, terrainRef: terrains.get(id)!.ref, areas: [],
      placements: [] })),
  };
  usePlanStore.setState({ plan, terrains, results: new Map(), selectedPeriodId: "P1", viewed: null, pendingTerrains: [],
    error: null, notice: null });
}

const originalViewPeriod = usePlanStore.getState().viewPeriod;

beforeEach(() => {
  usePlanStore.getState().clearPlan();
  useAnalysisStore.setState({ history: [] });
  useSidebarTabStore.setState({ tab: "analisis" });
  localStorage.clear();
  seed();
});

afterEach(() => {
  cleanup();
  usePlanStore.setState({ viewPeriod: originalViewPeriod });
  usePlanStore.getState().clearPlan();
  useSidebarTabStore.setState({ tab: "analisis" });
  localStorage.clear();
});

describe("PlanPeriodBar: salto a la pestaña «Plan»", () => {
  it("el clic en un período activa «Plan» y se pide ver ese período", async () => {
    render(<PlanPeriodBar />);
    expect(useSidebarTabStore.getState().tab).toBe("analisis");
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    expect(useSidebarTabStore.getState().tab).toBe("plan");
    expect(localStorage.getItem("geotradar-sidebar-tab")).toBe("plan");
    await waitFor(() => expect(usePlanStore.getState().viewed?.periodId).toBe("P2"));
  });

  it("la pestaña cambia antes de pedir ver el período", async () => {
    const order: string[] = [];
    usePlanStore.setState({
      viewPeriod: async (id: PlanPeriodId) => {
        order.push(`ver ${id} con pestaña ${useSidebarTabStore.getState().tab}`);
      },
    });
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    await waitFor(() => expect(order).toEqual(["ver P2 con pestaña plan"]));
  });

  it("con historial pide confirmar y ya muestra «Plan» sin ver el período todavía", () => {
    useAnalysisStore.setState({ history: [{ selected: false } as never] });
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    expect(useSidebarTabStore.getState().tab).toBe("plan");
    expect(screen.getByText(/borra el historial/u)).toBeInTheDocument();
    expect(usePlanStore.getState().viewed).toBeNull();
  });

  it("pulsar el período que ya se ve también muestra «Plan»", async () => {
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "Actual" }));
    await waitFor(() => expect(usePlanStore.getState().viewed?.periodId).toBe("P1"));
    useSidebarTabStore.setState({ tab: "analisis" });
    fireEvent.click(screen.getByRole("button", { name: "Actual" }));
    expect(useSidebarTabStore.getState().tab).toBe("plan");
  });

  it("el foco queda en el botón pulsado", () => {
    render(<PlanPeriodBar />);
    const button = screen.getByRole("button", { name: "+6 meses" });
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(button);
  });

  it("un período sin terreno (botón deshabilitado) no cambia de pestaña", () => {
    usePlanStore.setState({ terrains: new Map([["P1", tiny("P1", 1)]]) });
    render(<PlanPeriodBar />);
    const disabled = screen.getByRole("button", { name: "+6 meses" });
    expect(disabled).toBeDisabled();
    fireEvent.click(disabled);
    expect(useSidebarTabStore.getState().tab).toBe("analisis");
  });
});
