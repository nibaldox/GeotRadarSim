import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PlanPeriodBar } from "./PlanPeriodBar";
import { usePlanStore } from "../store/planStore";
import { useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import type { Plan, PlanPeriodId, PlanPeriodTerrain, PlanRadar } from "../types/plan";

const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const RADAR: PlanRadar = {
  id: "R1", number: 1, color: "#ff4444",
  params: { modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES, scan: null,
    effective: { min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60,
      h_beam_width_deg: 150, scan_pattern: "RAR", azimuth_range_deg: [-75, 75] } },
};

function tiny(id: PlanPeriodId, epoch: number): PlanPeriodTerrain {
  const grid = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => 100));
  return createPlanPeriodTerrain(grid, { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: 10, rows: 30, cols: 30, bounds: { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: 100, max_z: 100 },
    gridSha256: id === "P1" ? "b".repeat(64) : "c".repeat(64) }, { terrain_id: `plan-test-${id}`, epoch });
}

/** Plan con tantos períodos como nombres; solo los ids de `withTerrain` traen terreno. */
function seed(names: string[], withTerrain: PlanPeriodId[]): void {
  const ids = names.map((_, i) => `P${i + 1}` as PlanPeriodId);
  const terrains = new Map(withTerrain.map((id, i) => [id, tiny(id, i + 1)] as const));
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2, radars: [RADAR], nextRadarNumber: 2, nextPeriodNumber: names.length + 1,
    periods: ids.map((id, i) => ({ id, name: names[i]!, date: null, terrainRef: terrains.get(id)?.ref ?? null, areas: [],
      placements: [{ radarId: "R1" as const, placement: { kind: "installed" as const, x: 150, y: 150, heightAboveGroundM: 2,
        installGroundZ: 100, installedInPeriodId: "P1" as const, azCenterDeg: null, source: "manual" as const } }] })),
  };
  usePlanStore.setState({ plan, terrains, results: new Map(), selectedPeriodId: "P1", viewed: null, pendingTerrains: [],
    error: null, notice: null });
}

beforeEach(() => {
  usePlanStore.getState().clearPlan();
  useAnalysisStore.setState({ history: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  usePlanStore.getState().clearPlan();
});

describe("PlanPeriodBar: cuándo se monta", () => {
  it("no se monta sin plan", () => {
    const { container } = render(<PlanPeriodBar />);
    expect(container).toBeEmptyDOMElement();
  });

  it("no se monta con un plan sin ningún terreno cargado", () => {
    usePlanStore.getState().newPlan();
    const { container } = render(<PlanPeriodBar />);
    expect(container).toBeEmptyDOMElement();
  });

  it("se monta con al menos un terreno y aparece al cargarse el primero", () => {
    seed(["Actual", "+6 meses"], ["P1"]);
    render(<PlanPeriodBar />);
    expect(screen.getByRole("group", { name: "Períodos del plan" })).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });
});

describe("PlanPeriodBar: botones segmentados", () => {
  it("el período visto lleva aria-pressed=true y los demás false", async () => {
    seed(["Actual", "+6 meses", "+12 meses"], ["P1", "P2", "P3"]);
    render(<PlanPeriodBar />);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "false"]);
    await act(async () => { await usePlanStore.getState().viewPeriod("P2"); });
    expect(screen.getByRole("button", { name: "+6 meses" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Actual" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "+12 meses" })).toHaveAttribute("aria-pressed", "false");
  });

  it("el nombre se recorta con elipsis y el nombre completo va en title", () => {
    const long = "Período de la ampliación sur del rajo, etapa final";
    seed(["Actual", long], ["P1", "P2"]);
    render(<PlanPeriodBar />);
    const button = screen.getByRole("button", { name: long });
    expect(button).toHaveAttribute("title", long);
    expect(button.querySelector(".plan-period-btn-name")).toHaveTextContent(long);
  });

  it("un período sin terreno aparece deshabilitado y dice «Sin terreno» en su title", () => {
    seed(["Actual", "+6 meses"], ["P1"]);
    render(<PlanPeriodBar />);
    const pending = screen.getByRole("button", { name: "+6 meses" });
    expect(pending).toBeDisabled();
    expect(pending.getAttribute("title")).toContain("Sin terreno");
    expect(screen.getByRole("button", { name: "Actual" })).toBeEnabled();
  });
});

describe("PlanPeriodBar: «Ver período» y la confirmación en línea (D16)", () => {
  it("sin historial, el clic ve el período de inmediato", async () => {
    seed(["Actual", "+6 meses"], ["P1", "P2"]);
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    await waitFor(() => expect(usePlanStore.getState().viewed?.periodId).toBe("P2"));
    expect(screen.queryByText(/borra el historial/u)).toBeNull();
  });

  it("con historial pide confirmación en línea, sin confirm() nativo, y no cambia nada hasta confirmar", async () => {
    const nativeConfirm = vi.fn(() => true);
    vi.stubGlobal("confirm", nativeConfirm);
    seed(["Actual", "+6 meses"], ["P1", "P2"]);
    const history = [{ selected: false } as HistoryEntry];
    useAnalysisStore.setState({ history });
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    expect(screen.getByText("Ver «+6 meses» borra el historial del terreno actual y calcula su cobertura.")).toBeInTheDocument();
    expect(usePlanStore.getState().viewed).toBeNull();
    expect(useAnalysisStore.getState().history).toBe(history);
    expect(nativeConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByText(/borra el historial/u)).toBeNull();
    expect(useAnalysisStore.getState().history).toBe(history);
    expect(usePlanStore.getState().viewed).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    await waitFor(() => expect(usePlanStore.getState().viewed?.periodId).toBe("P2"));
    expect(useAnalysisStore.getState().history).toEqual([]);
    expect(screen.queryByText(/borra el historial/u)).toBeNull();
    expect(nativeConfirm).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("pulsar el período que ya se ve no pide confirmación ni vuelve a activar el terreno", async () => {
    seed(["Actual", "+6 meses"], ["P1", "P2"]);
    render(<PlanPeriodBar />);
    await act(async () => { await usePlanStore.getState().viewPeriod("P1"); });
    const key = useTerrainStore.getState().terrainKey;
    useAnalysisStore.setState({ history: [{ selected: false } as HistoryEntry] });
    fireEvent.click(screen.getByRole("button", { name: "Actual" }));
    expect(screen.queryByText(/borra el historial/u)).toBeNull();
    expect(useTerrainStore.getState().terrainKey).toBe(key);
  });
});
