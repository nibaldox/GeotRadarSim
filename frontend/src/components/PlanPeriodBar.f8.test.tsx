import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PlanPeriodBar } from "./PlanPeriodBar";
import { PlanAnalyzeInViewer } from "./PlanAnalyzeInViewer";
import { PlanningPanel } from "./PlanningPanel";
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

describe("cobertura automática al ver un período", () => {
  it("rechaza p2 sin confirmación ni interrumpir una cobertura activa", async () => {
    const { serializePlanDocument } = await import("../services/planDocument");
    const doc = JSON.parse(serializePlanDocument(usePlanStore.getState().plan!, "2026-12-04T10:00:00"));
    doc.plan.periods[0].terrain.sampleAsset = "p2";
    let signal: AbortSignal | undefined;
    let finish!: () => void;
    vi.mocked(viewer.analyzeViewedPeriod).mockImplementationOnce((options) => {
      signal = options.signal;
      return new Promise((resolve) => { finish = () => resolve({ status: "published", message: null, run: null, leftInHistory: [] }); });
    });
    render(<><PlanPeriodBar /><PlanningPanel /></>);
    fireEvent.click(screen.getByRole("button", { name: /Planificación/u }));
    fireEvent.click(screen.getByRole("button", { name: "Actual" }));
    await waitFor(() => expect(signal).toBeDefined());
    const input = document.querySelector<HTMLInputElement>('input[type="file"][accept*="json"]')!;
    await act(async () => { fireEvent.change(input, { target: { files: [new File([JSON.stringify(doc)], "old.json", { type: "application/json" })] } }); });
    expect(await screen.findByRole("alert")).toHaveTextContent("terrenos del ejemplo anterior");
    expect(screen.queryByRole("group", { name: "Confirmar apertura del plan" })).toBeNull();
    expect(signal!.aborted).toBe(false);
    await act(async () => finish());
    expect(signal!.aborted).toBe(false);
  });
  it.each(["visto", "confirmación cancelada"])("no aborta por una petición %s", async (caso) => {
    let signal: AbortSignal | undefined;
    vi.mocked(viewer.analyzeViewedPeriod).mockImplementationOnce((options) => {
      signal = options.signal;
      return new Promise((resolve) => options.signal.addEventListener("abort", () => resolve({
        status: "cancelled", message: null, run: null, leftInHistory: [],
      })));
    });
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "Actual" }));
    await waitFor(() => expect(signal).toBeDefined());
    if (caso === "confirmación cancelada") {
      useAnalysisStore.setState({ history: [{ snapshot: { analysisId: "usuario" } } as never] });
      fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
      fireEvent.click(
        screen.getByRole("group", { name: "Confirmar cambio de terreno" }).querySelectorAll("button")[1]!,
      );
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Actual" }));
    }
    expect(signal?.aborted).toBe(false);
    act(() => { cancelPlanAutoCoverage(); });
  });

  it("limita el progreso al total", async () => {
    vi.mocked(viewer.analyzeViewedPeriod).mockImplementationOnce((options) => {
      viewer.usePlanViewerRun.setState({ running: true, done: 2, total: 2, currentNumber: 2 });
      return new Promise((resolve) => options.signal.addEventListener("abort", () => resolve({
        status: "cancelled", message: null, run: null, leftInHistory: [],
      })));
    });
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "Actual" }));
    expect(await screen.findByText(/Equipo 2 \(2 de 2\)/u)).toBeInTheDocument();
  });

  it.each(["P1", "P2"])("una entrada sin identidad de equipo exige confirmación, con corrida %s", async (runPeriod) => {
    await usePlanStore.getState().viewPeriod("P1");
    viewer.usePlanViewerRun.setState({ run: {
      periodId: runPeriod, entries: [{ radarId: "R1", analysisId: "plan" }],
    } as never });
    useAnalysisStore.setState({ history: [{ snapshot: { analysisId: "plan" } }] as never });
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    expect(screen.getByRole("group", { name: "Confirmar cambio de terreno" })).toBeInTheDocument();
    expect(viewer.analyzeViewedPeriod).not.toHaveBeenCalled();
  });
  it("no analiza si cambió el período visto antes de la guarda", async () => {
    await usePlanStore.getState().viewPeriod("P2");
    const token = cancelPlanAutoCoverage();
    await showViewedPeriodCoverage("P1", token, usePlanStore.getState().plan);
    expect(viewer.analyzeViewedPeriod).not.toHaveBeenCalled();
  });

  it("no analiza una petición sustituida aunque coincida el período", async () => {
    await usePlanStore.getState().viewPeriod("P1");
    const token = cancelPlanAutoCoverage();
    cancelPlanAutoCoverage();
    await showViewedPeriodCoverage("P1", token, usePlanStore.getState().plan);
    expect(viewer.analyzeViewedPeriod).not.toHaveBeenCalled();
  });
  it("con historial, cancelar no analiza y confirmar sí", async () => {
    useAnalysisStore.setState({ history: [{ selected: false } as never] });
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(viewer.analyzeViewedPeriod).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    await waitFor(() => expect(viewer.analyzeViewedPeriod).toHaveBeenCalledTimes(1));
  });

  it("inicia el análisis una vez tras activar el terreno", async () => {
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    await waitFor(() => expect(usePlanStore.getState().viewed?.periodId).toBe("P2"));
    await waitFor(() => expect(viewer.analyzeViewedPeriod).toHaveBeenCalledTimes(1));
  });

  it("cancela la corrida anterior y no muestra su mensaje al cambiar de período", async () => {
    const errors: string[] = [];
    const unsubscribe = usePlanAutoCoverage.subscribe((state) => {
      if (state.error) errors.push(state.error);
    });
    let firstSignal: AbortSignal | undefined;
    vi.mocked(viewer.analyzeViewedPeriod).mockImplementationOnce(({ signal }) => {
      firstSignal = signal;
      return new Promise((resolve) => signal.addEventListener("abort", () => resolve({
        status: "cancelled", message: "cancelado", run: null, leftInHistory: [],
      })));
    });
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    await waitFor(() => expect(firstSignal).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Actual" }));
    await waitFor(() => expect(firstSignal?.aborted).toBe(true));
    await waitFor(() => expect(viewer.analyzeViewedPeriod).toHaveBeenCalledTimes(2));
    unsubscribe();
    expect(errors).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("el Cancelar del detalle aborta la corrida automática", async () => {
    let signal: AbortSignal | undefined;
    vi.mocked(viewer.analyzeViewedPeriod).mockImplementationOnce((options) => {
      signal = options.signal;
      viewer.usePlanViewerRun.setState({ running: true, done: 0, total: 1, currentNumber: 1 });
      return new Promise((resolve) => options.signal.addEventListener("abort", () => {
        viewer.usePlanViewerRun.setState({ running: false });
        resolve({ status: "cancelled", message: "cancelado", run: null, leftInHistory: [] });
      }));
    });
    render(<><PlanPeriodBar /><PlanAnalyzeInViewer periodId="P2" /></>);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    await waitFor(() => expect(signal).toBeDefined());
    const detail = screen.getByText(/Analizando Equipo/u).closest("div")!;
    fireEvent.click(detail.querySelector("button")!);
    await waitFor(() => expect(signal?.aborted).toBe(true));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("el plan de ejemplo visto inicia la cobertura", async () => {
    usePlanStore.getState().clearPlan();
    const original = usePlanStore.getState().loadExamplePlan;
    usePlanStore.setState({ loadExamplePlan: async () => {
      seed();
      await usePlanStore.getState().viewPeriod("P1");
    } });
    render(<PlanningPanel />);
    fireEvent.click(screen.getByRole("button", { name: /Planificación/u }));
    fireEvent.click(screen.getByRole("button", { name: "Plan de ejemplo" }));
    await waitFor(() => expect(viewer.analyzeViewedPeriod).toHaveBeenCalledTimes(1));
    usePlanStore.setState({ loadExamplePlan: original });
  });

  it("el ejemplo con historial y sin vista no lanza cobertura", async () => {
    usePlanStore.getState().clearPlan();
    const history = [{ snapshot: { analysisId: "usuario" } }] as never[];
    useAnalysisStore.setState({ history });
    const original = usePlanStore.getState().loadExamplePlan;
    usePlanStore.setState({ loadExamplePlan: async () => { seed(); } });
    render(<PlanningPanel />);
    fireEvent.click(screen.getByRole("button", { name: /Planificación/u }));
    fireEvent.click(screen.getByRole("button", { name: "Plan de ejemplo" }));
    await waitFor(() => expect(usePlanStore.getState().plan).not.toBeNull());
    await act(async () => { await Promise.resolve(); });
    expect(viewer.analyzeViewedPeriod).not.toHaveBeenCalled();
    expect(useAnalysisStore.getState().history).toEqual(history);
    usePlanStore.setState({ loadExamplePlan: original });
  });

  it("al terminar la automática la barra no atribuye una corrida manual al período", async () => {
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    await waitFor(() => expect(viewer.analyzeViewedPeriod).toHaveBeenCalledTimes(1));
    act(() => viewer.usePlanViewerRun.setState({ running: true, done: 0, total: 1, currentNumber: 1 }));
    expect(screen.queryByText(/Calculando la cobertura/u)).toBeNull();
    act(() => viewer.usePlanViewerRun.setState({ running: false }));
  });

  it("muestra el error de una corrida fallida", async () => {
    vi.mocked(viewer.analyzeViewedPeriod).mockResolvedValue({
      status: "failed", message: "Falló el cálculo", run: null, leftInHistory: [],
    });
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Falló el cálculo");
  });

  it("muestra progreso y permite cancelar desde la barra", async () => {
    let signal: AbortSignal | undefined;
    vi.mocked(viewer.analyzeViewedPeriod).mockImplementationOnce((options) => {
      signal = options.signal;
      viewer.usePlanViewerRun.setState({ running: true, done: 0, total: 2, currentNumber: 2 });
      return new Promise((resolve) => signal!.addEventListener("abort", () => {
        viewer.usePlanViewerRun.setState({ running: false });
        resolve({ status: "cancelled", message: "cancelado", run: null, leftInHistory: [] });
      }));
    });
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    expect(await screen.findByText("Calculando la cobertura de «+6 meses»: Equipo 2 (1 de 2)…"))
      .toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("muestra el aviso de ocupado sin reintentos", async () => {
    vi.mocked(viewer.planViewerPreflight).mockReturnValue({ ok: false, code: "los", message: "Ocupado" });
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Ocupado");
    expect(viewer.analyzeViewedPeriod).not.toHaveBeenCalled();
  });

  it("no muestra error si no hay equipos", async () => {
    vi.mocked(viewer.planViewerPreflight).mockReturnValue({ ok: false, code: "none", message: "Sin equipos" });
    render(<PlanPeriodBar />);
    fireEvent.click(screen.getByRole("button", { name: "+6 meses" }));
    await waitFor(() => expect(usePlanStore.getState().viewed?.periodId).toBe("P2"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(viewer.analyzeViewedPeriod).not.toHaveBeenCalled();
  });
});
