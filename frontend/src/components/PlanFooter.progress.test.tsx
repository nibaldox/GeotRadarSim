/**
 * R3 · el pie del plan nombra lo que calcula: con un lote de «Calcular todos», «Calculando período i de n…»; fuera de
 * un lote (un período visto o calculado a mano, con cola), «Calculando la cifra de «{período}»…», que cambia al pasar
 * de un período al siguiente. Solo datos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { PlanningPanel } from "./PlanningPanel";
import { usePlanStore } from "../store/planStore";
import type { PlanEvaluationState, PlanState } from "../store/planStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import type { Plan, PlanPeriodId, PlanPeriodTerrain, PlanPlacement, PlanRadar } from "../types/plan";

const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const PARAMS: PlanRadar["params"] = {
  modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES, scan: null,
  effective: { min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60,
    h_beam_width_deg: 150, scan_pattern: "RAR", azimuth_range_deg: [-75, 75] },
};
const IDLE: PlanEvaluationState = { status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null };
const running = (periodId: string | null, done: number, total: number): PlanEvaluationState =>
  ({ status: "running", runId: "r", done, total, periodId: periodId as PlanPeriodId | null, message: null });

const section = (): HTMLElement => document.querySelector('[data-section="planning"]') as HTMLElement;
const panel = () => within(section());
const footText = (): string => document.querySelector(".plan-progress-text")?.textContent ?? "(sin pie)";
const footTitle = (): string | null => document.querySelector(".plan-progress-text")?.getAttribute("title") ?? null;

function tiny(id: PlanPeriodId, epoch: number): PlanPeriodTerrain {
  const grid = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => 100));
  const ref = {
    format: "SAMPLE" as const, sampleAsset: "base" as const, fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: 10, rows: 30, cols: 30, bounds: { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: 100, max_z: 100 },
    gridSha256: id === "P1" ? "b".repeat(64) : "c".repeat(64),
  };
  return createPlanPeriodTerrain(grid, ref, { terrain_id: `plan-test-${id}`, epoch });
}
const installed = (period: PlanPeriodId): PlanPlacement => ({
  kind: "installed", x: 150, y: 150, heightAboveGroundM: 2, installGroundZ: 100, installedInPeriodId: period,
  azCenterDeg: null, source: "manual",
});

/** Plan de tres períodos con terreno: «Período 1», «Período 2» y «Período 3». */
function seed(): void {
  const ids = ["P1", "P2", "P3"] as PlanPeriodId[];
  const terrains = new Map(ids.map((id, i) => [id, tiny(id, i + 1)] as const));
  const radar: PlanRadar = { id: "R1" as PlanRadar["id"], number: 1, color: "#ff4400", params: PARAMS };
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2, radars: [radar], nextRadarNumber: 2, nextPeriodNumber: 4,
    periods: ids.map((id, i) => ({
      id, name: `Período ${i + 1}`, date: null, terrainRef: terrains.get(id)!.ref, areas: [],
      placements: [{ radarId: radar.id, placement: installed(id) }],
    })),
  };
  usePlanStore.setState({ plan, terrains, results: new Map(), selectedPeriodId: "P1", viewed: null, pendingTerrains: [],
    error: null, notice: null, terrainLoading: null, evaluation: IDLE });
}
function renderPanel(): void {
  render(<PlanningPanel />);
  section().querySelectorAll<HTMLButtonElement>(".cs-section-toggle").forEach((toggle) => {
    if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
  });
}
const setEvaluation = (evaluation: PlanEvaluationState): void => {
  act(() => usePlanStore.setState({ evaluation }));
};

const original: Partial<PlanState> = {};
beforeEach(() => {
  localStorage.clear();
  usePlanStore.getState().clearPlan();
  Object.assign(original, { evaluateAll: usePlanStore.getState().evaluateAll });
  usePlanStore.setState({ evaluateAll: vi.fn(async () => undefined) });
});
afterEach(() => {
  cleanup();
  usePlanStore.setState(original);
  usePlanStore.getState().clearPlan();
});

describe("R3 · pie del plan con la cola", () => {
  it("fuera de un lote nombra el período en curso y cambia al pasar al siguiente de la cola", () => {
    seed();
    renderPanel();
    setEvaluation(running("P2", 0, 0));
    expect(footText()).toBe("Calculando la cifra de «Período 2»…");
    setEvaluation(running("P2", 1, 2));
    expect(footText()).toBe("Calculando la cifra de «Período 2»…");
    setEvaluation(running("P3", 0, 2));
    expect(footText()).toBe("Calculando la cifra de «Período 3»…");
    expect(footText()).not.toMatch(/\d de \d/);
  });

  it("se distingue del aviso del visor y trae «Cancelar»", () => {
    seed();
    renderPanel();
    setEvaluation(running("P1", 0, 0));
    expect(footText()).not.toMatch(/cobertura/);
    expect(panel().getByRole("button", { name: "Cancelar" })).toBeInTheDocument();
  });

  it("sin período (o con uno que ya no está en el plan) dice «Calculando la cifra…»", () => {
    seed();
    renderPanel();
    setEvaluation(running(null, 0, 0));
    expect(footText()).toBe("Calculando la cifra…");
    setEvaluation(running("P9", 0, 0));
    expect(footText()).toBe("Calculando la cifra…");
  });

  it("con un lote de «Calcular todos» sigue «Calculando período i de n…» y crece con la cola", () => {
    seed();
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "Calcular todos" }));
    setEvaluation(running("P1", 0, 3));
    expect(footText()).toBe("Calculando período 1 de 3…");
    setEvaluation(running("P2", 1, 4));
    expect(footText()).toBe("Calculando período 2 de 4…");
    setEvaluation(running("P3", 2, 4));
    expect(footText()).toBe("Calculando período 3 de 4…");
  });

  it("al terminar el lote, la corrida siguiente vuelve a nombrar el período", () => {
    seed();
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "Calcular todos" }));
    setEvaluation(running("P1", 0, 3));
    expect(footText()).toBe("Calculando período 1 de 3…");
    setEvaluation(IDLE);
    expect(footText()).toBe("(sin pie)");
    setEvaluation(running("P2", 0, 0));
    expect(footText()).toBe("Calculando la cifra de «Período 2»…");
  });
});

describe("Q4 · el texto completo del pie va en el title", () => {
  const LONG_NAME = "Pared norte fase 2: banco 3140 con rampa y botadero oriente!";

  it("el nombre del período, recortado con «…» por el CSS, se lee completo en el title", () => {
    seed();
    usePlanStore.getState().renamePeriod("P2", LONG_NAME);
    renderPanel();
    setEvaluation(running("P2", 0, 0));
    expect(footText()).toBe(`Calculando la cifra de «${LONG_NAME}»…`);
    expect(footTitle()).toBe(footText());
  });

  it("el title sigue al texto al pasar de un período al siguiente de la cola", () => {
    seed();
    renderPanel();
    setEvaluation(running("P2", 0, 0));
    expect(footTitle()).toBe("Calculando la cifra de «Período 2»…");
    setEvaluation(running("P3", 0, 2));
    expect(footTitle()).toBe("Calculando la cifra de «Período 3»…");
  });

  it("con un lote de «Calcular todos», el title lleva «Calculando período i de n…»", () => {
    seed();
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "Calcular todos" }));
    setEvaluation(running("P1", 0, 3));
    expect(footTitle()).toBe("Calculando período 1 de 3…");
    setEvaluation(running("P2", 1, 3));
    expect(footTitle()).toBe("Calculando período 2 de 3…");
  });

  it("sin período, el title es «Calculando la cifra…» y desaparece con el pie", () => {
    seed();
    renderPanel();
    setEvaluation(running(null, 0, 0));
    expect(footTitle()).toBe("Calculando la cifra…");
    setEvaluation(IDLE);
    expect(footTitle()).toBeNull();
  });
});
