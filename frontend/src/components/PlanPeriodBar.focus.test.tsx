/**
 * FIX-REVIEW C2 y C6 · foco y Escape en las confirmaciones de «Ver período» (gráfico del plan y barra del visor).
 * C2: al confirmar, el foco vuelve al botón que abrió la confirmación (cuando `busy` termina) o a `.plan-head`.
 * C6: Escape no se intercepta si la confirmación no se ve, y un período borrado cierra su confirmación.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PlanCoverageChart } from "./PlanCoverageChart";
import { PlanPeriodBar } from "./PlanPeriodBar";
import { usePlanStore } from "../store/planStore";
import { useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry } from "../store/analysisStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import * as viewer from "../services/planViewerAnalysis";
import type { Plan, PlanPeriodId, PlanPeriodTerrain } from "../types/plan";

vi.mock("../services/planViewerAnalysis", async (original) => {
  const actual = await original<typeof import("../services/planViewerAnalysis")>();
  return { ...actual, planViewerPreflight: vi.fn(), analyzeViewedPeriod: vi.fn() };
});

const CONFIRM = { name: "Confirmar cambio de terreno" };
const realViewPeriod = usePlanStore.getState().viewPeriod;

function tiny(id: PlanPeriodId, epoch: number): PlanPeriodTerrain {
  const grid = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => 100));
  return createPlanPeriodTerrain(grid, { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64),
    fileBytes: 8, resolution: 10, rows: 30, cols: 30,
    bounds: { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: 100, max_z: 100 },
    gridSha256: `${id}`.padEnd(64, "c") }, { terrain_id: `focus-test-${id}`, epoch });
}

/** Tres períodos con terreno y un historial ajeno al plan: ver otro período pide confirmación. */
function seed(): Plan {
  const ids: PlanPeriodId[] = ["P1", "P2", "P3"];
  const names = ["Actual", "+6 meses", "Año 2"];
  const terrains = new Map(ids.map((id, i) => [id, tiny(id, i + 1)] as const));
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2, radars: [], nextRadarNumber: 1, nextPeriodNumber: 4,
    periods: ids.map((id, i) => ({ id, name: names[i]!, date: null, terrainRef: terrains.get(id)!.ref, areas: [],
      placements: [] })),
  };
  usePlanStore.setState({ plan, terrains, results: new Map(), selectedPeriodId: "P1", viewed: null,
    pendingTerrains: [], error: null, notice: null });
  useAnalysisStore.setState({ history: [{ selected: false } as HistoryEntry] });
  return plan;
}

const chartButton = (): HTMLElement => screen.getByRole("button", { name: /^Ver «\+6 meses»/u });
const barButton = (): HTMLElement => screen.getByRole("button", { name: "+6 meses" });
const planHead = (): HTMLElement => document.querySelector(".plan-head") as HTMLElement;
const confirmGroup = () => screen.queryByRole("group", CONFIRM);

/** El encabezado del plan, al que vuelve el foco si el botón de origen ya no sirve. */
function Head() {
  return <section data-section="planning"><div className="plan-head" tabIndex={-1} /></section>;
}

/** El gráfico como lo monta el panel: con el plan vigente del store. */
function Live() {
  const plan = usePlanStore((s) => s.plan);
  return plan ? <PlanCoverageChart plan={plan} /> : null;
}

beforeEach(() => {
  localStorage.clear();
  viewer.usePlanViewerRun.setState({ run: null, running: false, done: 0, total: 0, currentNumber: null });
  usePlanStore.getState().clearPlan();
  vi.mocked(viewer.planViewerPreflight).mockReturnValue({ ok: true, plan: {} as viewer.PlanViewerPreflight });
  vi.mocked(viewer.analyzeViewedPeriod).mockResolvedValue({
    status: "published", message: null, run: null, leftInHistory: [],
  });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  usePlanStore.setState({ viewPeriod: realViewPeriod });
  usePlanStore.getState().clearPlan();
  useAnalysisStore.setState({ history: [] });
});

describe("C2 · el foco al confirmar «Ver»", () => {
  it("gráfico: tras confirmar, el foco vuelve a la barra que abrió la confirmación", async () => {
    const plan = seed();
    render(<><Head /><PlanCoverageChart plan={plan} /></>);
    const opener = chartButton();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    await waitFor(() => expect(usePlanStore.getState().viewed?.periodId).toBe("P2"));
    await waitFor(() => expect(opener).toHaveFocus());
    expect(confirmGroup()).toBeNull();
  });

  it("barra del visor: tras confirmar, el foco vuelve al botón del período", async () => {
    seed();
    render(<><Head /><PlanPeriodBar /></>);
    const opener = barButton();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    await waitFor(() => expect(usePlanStore.getState().viewed?.periodId).toBe("P2"));
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("mientras `busy` deshabilita el botón, el foco espera; vuelve cuando `busy` termina", async () => {
    const plan = seed();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    usePlanStore.setState({ viewPeriod: () => pending });
    render(<><Head /><PlanCoverageChart plan={plan} /></>);
    const opener = chartButton();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    await waitFor(() => expect(opener).toBeDisabled());
    expect(opener).not.toHaveFocus();
    expect(planHead()).not.toHaveFocus();
    await act(async () => { finish(); await pending; });
    await waitFor(() => expect(opener).toBeEnabled());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("si el botón de origen ya no existe al terminar, el foco va a `.plan-head`", async () => {
    const plan = seed();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    usePlanStore.setState({ viewPeriod: () => pending });
    render(<><Head /><Live /></>);
    fireEvent.click(chartButton());
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    act(() => {
      usePlanStore.setState({ plan: { ...plan, periods: plan.periods.filter((period) => period.id !== "P2") } });
    });
    expect(screen.queryByRole("button", { name: /^Ver «\+6 meses»/u })).toBeNull();
    await act(async () => { finish(); await pending; });
    await waitFor(() => expect(planHead()).toHaveFocus());
  });

  it("si el botón de origen sigue deshabilitado al terminar (sin terreno), el foco va a `.plan-head`", async () => {
    const plan = seed();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    usePlanStore.setState({ viewPeriod: () => pending });
    render(<><Head /><PlanCoverageChart plan={plan} /></>);
    fireEvent.click(chartButton());
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    act(() => {
      const terrains = new Map(usePlanStore.getState().terrains);
      terrains.delete("P2");
      usePlanStore.setState({ terrains });
    });
    await act(async () => { finish(); await pending; });
    await waitFor(() => expect(planHead()).toHaveFocus());
  });

  it("control: cancelar sigue devolviendo el foco al botón de origen", () => {
    const plan = seed();
    render(<PlanCoverageChart plan={plan} />);
    const opener = chartButton();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(opener).toHaveFocus();
  });
});

describe("D4 · no robar el foco al terminar `busy`", () => {
  it("si durante `busy` el usuario enfocó otro control, al terminar el foco sigue ahí", async () => {
    const plan = seed();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    usePlanStore.setState({ viewPeriod: () => pending });
    render(<><Head /><button type="button">Otro control</button><PlanCoverageChart plan={plan} /></>);
    const opener = chartButton();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    await waitFor(() => expect(opener).toBeDisabled());
    const other = screen.getByRole("button", { name: "Otro control" });
    other.focus();
    await act(async () => { finish(); await pending; });
    await waitFor(() => expect(opener).toBeEnabled());
    expect(other).toHaveFocus();
    expect(opener).not.toHaveFocus();
  });

  it("si el foco quedó perdido (en `body`), sí vuelve al botón de origen", async () => {
    const plan = seed();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    usePlanStore.setState({ viewPeriod: () => pending });
    render(<><Head /><PlanCoverageChart plan={plan} /></>);
    const opener = chartButton();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    await waitFor(() => expect(opener).toBeDisabled());
    expect(document.body).toHaveFocus();
    await act(async () => { finish(); await pending; });
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

describe("C6 · Escape y confirmaciones fuera de la vista", () => {
  it("con la confirmación en un panel oculto, Escape no la cancela y llega a `window`", () => {
    const plan = seed();
    const reached = vi.fn();
    window.addEventListener("keydown", reached);
    const { rerender } = render(<div hidden={false}><PlanCoverageChart plan={plan} /></div>);
    fireEvent.click(chartButton());
    rerender(<div hidden><PlanCoverageChart plan={plan} /></div>);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(document.querySelector(".plan-confirm")).not.toBeNull();
    expect(reached).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", reached);
  });

  it("control: con la confirmación a la vista, Escape la cancela y no llega a `window`", () => {
    const plan = seed();
    const reached = vi.fn();
    window.addEventListener("keydown", reached);
    render(<PlanCoverageChart plan={plan} />);
    fireEvent.click(chartButton());
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(confirmGroup()).toBeNull();
    expect(reached).not.toHaveBeenCalled();
    window.removeEventListener("keydown", reached);
  });

  it("al volver a verse la confirmación, Escape vuelve a cancelarla", () => {
    const plan = seed();
    const { rerender } = render(<div hidden={false}><PlanCoverageChart plan={plan} /></div>);
    fireEvent.click(chartButton());
    rerender(<div hidden><PlanCoverageChart plan={plan} /></div>);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(document.querySelector(".plan-confirm")).not.toBeNull();
    rerender(<div hidden={false}><PlanCoverageChart plan={plan} /></div>);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(confirmGroup()).toBeNull();
  });

  it("un período borrado con la confirmación abierta la cierra: sin confirmación y sin oyente", () => {
    const plan = seed();
    const reached = vi.fn();
    window.addEventListener("keydown", reached);
    render(<PlanCoverageChart plan={plan} />);
    fireEvent.click(chartButton());
    expect(confirmGroup()).not.toBeNull();
    act(() => {
      usePlanStore.setState({ plan: { ...plan, periods: plan.periods.filter((period) => period.id !== "P2") } });
    });
    expect(confirmGroup()).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(reached).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", reached);
  });

  it("lo mismo en la barra del visor (período borrado)", () => {
    const plan = seed();
    render(<PlanPeriodBar />);
    fireEvent.click(barButton());
    expect(confirmGroup()).not.toBeNull();
    act(() => {
      usePlanStore.setState({ plan: { ...plan, periods: plan.periods.filter((period) => period.id !== "P2") } });
    });
    expect(confirmGroup()).toBeNull();
  });
});

describe("D2 · confirmación dentro de la consola colapsada (`inert`)", () => {
  it("con la consola colapsada, Escape no cancela la confirmación y llega a `window`", () => {
    const plan = seed();
    const reached = vi.fn();
    window.addEventListener("keydown", reached);
    const { rerender } = render(<aside><PlanCoverageChart plan={plan} /></aside>);
    fireEvent.click(chartButton());
    rerender(<aside inert><PlanCoverageChart plan={plan} /></aside>);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(document.querySelector(".plan-confirm")).not.toBeNull();
    expect(reached).toHaveBeenCalledTimes(1);
    rerender(<aside><PlanCoverageChart plan={plan} /></aside>);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(confirmGroup()).toBeNull();
    expect(reached).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", reached);
  });
});
