/**
 * M2 · el foco del teclado vuelve al confirmar en las confirmaciones en línea del plan que hoy lo dejan en `<body>`:
 * «Descartar huella», «Analizar» y «Abrir» (abrir un plan con otro abierto). Complementa a `PlanConfirm.f4.test.tsx`,
 * que ya cubre abrir y cancelar. Solo datos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../services/planViewerAnalysis", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/planViewerAnalysis")>();
  return { ...actual, analyzeViewedPeriod: vi.fn() };
});

import { PlanningPanel } from "./PlanningPanel";
import { PlanAnalyzeInViewer } from "./PlanAnalyzeInViewer";
import { serializePlanDocument } from "../services/planDocument";
import { analyzeViewedPeriod, usePlanViewerRun } from "../services/planViewerAnalysis";
import type { PlanViewerOutcome } from "../services/planViewerAnalysis";
import { resolveRadar } from "../services/api";
import { effectiveRadar } from "../placement/suggestPositions";
import { retainedPlanLos } from "../services/planEvaluation";
import { useAnalysisStore } from "../store/analysisStore";
import { usePlanStore } from "../store/planStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import { createPlanPeriodTerrain, planGroundZ } from "../utils/planCalc";
import type { Plan, PlanPeriodId, PlanPeriodTerrain, PlanRadar } from "../types/plan";

const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const PARAMS: PlanRadar["params"] = {
  modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES, scan: null,
  effective: {
    min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60, h_beam_width_deg: 150,
    scan_pattern: "RAR", azimuth_range_deg: [-75, 75],
  },
};
const IDLE = { status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null } as const;
const section = (): HTMLElement => document.querySelector('[data-section="planning"]') as HTMLElement;
const panel = () => within(section());
const active = (): Element | null => document.activeElement;
const button = (name: string): HTMLElement => screen.getByRole("button", { name });
const planHead = (): Element | null => section().querySelector(".plan-head");
const periodRow = (name: string): HTMLElement => panel().getByRole("button", { name: new RegExp(`^${name}`, "u") });

function tiny(id: PlanPeriodId, epoch: number): PlanPeriodTerrain {
  const grid = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => 100));
  return createPlanPeriodTerrain(grid, {
    format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8, resolution: 10, rows: 30, cols: 30,
    bounds: { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: 100, max_z: 100 }, gridSha256: "b".repeat(64),
  }, { terrain_id: `plan-test-${id}`, epoch });
}
/** «Período 1» espera su terreno guardado (pendiente); «Período 2» tiene terreno. */
function seedPending(): void {
  const second = tiny("P2", 2);
  const ref = { ...second.ref, sampleAsset: "t1" as const, fileSha256: "0".repeat(64) };
  const radar: PlanRadar = { id: "R1", number: 1, color: "#ff4444", params: PARAMS };
  const none = { radarId: "R1" as const, placement: { kind: "not_installed" as const } };
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2, radars: [radar], nextRadarNumber: 2, nextPeriodNumber: 3,
    periods: [
      { id: "P1", name: "Período 1", date: null, terrainRef: ref, areas: [], placements: [none] },
      { id: "P2", name: "Período 2", date: null, terrainRef: second.ref, areas: [], placements: [none] },
    ],
  };
  usePlanStore.setState({
    plan, terrains: new Map([["P2" as PlanPeriodId, second]]), results: new Map(), selectedPeriodId: "P2", viewed: null,
    pendingTerrains: ["P1"], error: null, notice: null, terrainLoading: null, evaluation: IDLE,
  });
}
function renderPanel() {
  const view = render(<PlanningPanel />);
  section().querySelectorAll<HTMLButtonElement>(".cs-section-toggle").forEach((toggle) => {
    if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
  });
  return view;
}

const realActions = {
  discardPendingTerrain: usePlanStore.getState().discardPendingTerrain,
  openPlanDocument: usePlanStore.getState().openPlanDocument,
};
const initialTerrain = useTerrainStore.getState();
const initialAnalysis = useAnalysisStore.getState();
const initialPolicy = useQualityPolicyStore.getState();
beforeEach(() => {
  localStorage.clear();
  usePlanStore.getState().clearPlan();
  usePlanStore.setState(realActions);
  useAnalysisStore.setState({ history: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.mocked(analyzeViewedPeriod).mockReset();
  usePlanStore.getState().clearPlan();
  usePlanStore.setState(realActions);
  useVectorStore.getState().reset();
  useTerrainStore.setState(initialTerrain, true);
  useAnalysisStore.setState(initialAnalysis, true);
  useQualityPolicyStore.setState(initialPolicy, true);
  usePlanViewerRun.setState({ run: null, running: false, done: 0, total: 0 });
  retainedPlanLos.clear();
});

describe("M2 · «Descartar huella»: el foco vuelve al confirmar", () => {
  /** Como el store real: el período deja de esperar su terreno y el bloque «Usar otro terreno» se desmonta. */
  const discardForReal = vi.fn(async (periodId: PlanPeriodId): Promise<void> => {
    const state = usePlanStore.getState();
    const plan = state.plan!;
    const periods = plan.periods.map((p) => (p.id === periodId ? { ...p, terrainRef: null } : p));
    const pendingTerrains = state.pendingTerrains.filter((id) => id !== periodId);
    usePlanStore.setState({ plan: { ...plan, periods }, pendingTerrains });
  });

  it("Enter sobre «Descartar huella» con el detalle cerrado: el foco va a la fila del período", async () => {
    const user = userEvent.setup();
    discardForReal.mockClear();
    seedPending();
    usePlanStore.setState({ discardPendingTerrain: discardForReal });
    renderPanel();
    await user.click(panel().getByRole("button", { name: "Usar otro terreno" }));
    expect(active()).toBe(panel().getByRole("button", { name: "Descartar huella" }));
    await user.keyboard("{Enter}");
    expect(discardForReal).toHaveBeenCalledWith("P1");
    expect(panel().queryByRole("button", { name: "Usar otro terreno" })).toBeNull();
    expect(active()).not.toBe(document.body);
    expect(active()).toBe(periodRow("Período 1"));
    expect(active()).not.toBe(planHead());
    await user.tab();
    expect(active()).not.toBe(document.body);
  });

  it("con el detalle del período abierto, el foco va al primer botón habilitado de su bloque de terreno", async () => {
    const user = userEvent.setup();
    discardForReal.mockClear();
    seedPending();
    usePlanStore.setState({ discardPendingTerrain: discardForReal });
    renderPanel();
    await user.click(periodRow("Período 1"));
    await user.click(panel().getByRole("button", { name: "Usar otro terreno" }));
    expect(active()).toBe(panel().getByRole("button", { name: "Descartar huella" }));
    await user.keyboard("{Enter}");
    expect(discardForReal).toHaveBeenCalledWith("P1");
    const block = section().querySelector<HTMLElement>('[data-period-terrain="P1"]')!;
    expect(block).not.toBeNull();
    expect(active()).toBe(within(block).getByRole("button", { name: "Cargar STL / DXF" }));
    expect(active()).not.toBe(planHead());
  });

  it("sin botones habilitados en el bloque de terreno, el foco va al primer botón habilitado del detalle", async () => {
    const user = userEvent.setup();
    discardForReal.mockClear();
    seedPending();
    usePlanStore.setState({ discardPendingTerrain: discardForReal });
    renderPanel();
    await user.click(periodRow("Período 1"));
    await user.click(panel().getByRole("button", { name: "Usar otro terreno" }));
    // Con una carga en curso, «Cargar STL / DXF» y «Ver en el visor» están deshabilitados.
    act(() => usePlanStore.setState({ terrainLoading: "P2" as PlanPeriodId }));
    await user.keyboard("{Enter}");
    const block = section().querySelector<HTMLElement>('[data-period-terrain="P1"]')!;
    expect(within(block).queryAllByRole("button").every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    const detail = section().querySelector<HTMLElement>('[data-period-detail="P1"]')!;
    const target = active() as HTMLButtonElement;
    expect(detail.contains(target)).toBe(true);
    expect(block.contains(target)).toBe(false);
    expect(target.tagName).toBe("BUTTON");
    expect(target.disabled).toBe(false);
    expect(active()).not.toBe(planHead());
  });

  it("si el descarte se rechaza y el período sigue pendiente, el foco vuelve a «Usar otro terreno»", async () => {
    const user = userEvent.setup();
    seedPending();
    usePlanStore.setState({ discardPendingTerrain: vi.fn(async () => undefined) });
    renderPanel();
    await user.click(panel().getByRole("button", { name: "Usar otro terreno" }));
    await user.keyboard("{Enter}");
    expect(panel().queryByRole("group", { name: "Confirmar descarte de la huella" })).toBeNull();
    expect(active()).toBe(panel().getByRole("button", { name: "Usar otro terreno" }));
  });

  it("un clic en «Descartar huella» también devuelve el foco al botón de origen", async () => {
    const user = userEvent.setup();
    seedPending();
    usePlanStore.setState({ discardPendingTerrain: vi.fn(async () => undefined) });
    renderPanel();
    await user.click(panel().getByRole("button", { name: "Usar otro terreno" }));
    await user.click(panel().getByRole("button", { name: "Descartar huella" }));
    expect(active()).toBe(panel().getByRole("button", { name: "Usar otro terreno" }));
  });
});

describe("M2 · «Analizar»: el foco vuelve al confirmar", () => {
  const N = 30;
  const RES = 10;
  const BOUNDS = { min_x: 1000, min_y: 2000, max_x: 1290, max_y: 2290, min_z: 95, max_z: 110 };
  const KEY = { terrain_id: "viewer-activo", epoch: 5 };
  const GRID: number[][] = Array.from({ length: N }, (_, r) =>
    Array.from({ length: N }, (_, c) => 100 + 4 * Math.sin(r / 3) * Math.cos(c / 4)));
  const PUBLISHED: PlanViewerOutcome = { status: "published", message: null, run: null, leftInHistory: [] };
  let finish: () => void = () => undefined;

  function seedViewer(): void {
    const terrain = createPlanPeriodTerrain(GRID, {
      format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8, resolution: RES,
      rows: N, cols: N, bounds: BOUNDS, gridSha256: "b".repeat(64),
    }, { terrain_id: "plan-test-P1", epoch: 1 });
    const profile = resolveRadar("groundprobe-ssr-fx")!;
    const radar: PlanRadar = {
      id: "R1", number: 1, color: "#ff4444", params: {
        modelId: profile.model_id, modelName: profile.display_name, overrides: OVERRIDES,
        scan: { timeMin: 4, overridden: false, factorySweepDeg: 150 }, effective: effectiveRadar(profile, OVERRIDES),
      },
    };
    const ground = planGroundZ(terrain, 1100, 2100);
    if (ground.kind !== "ok") throw new Error("posición sin datos");
    const installed = {
      kind: "installed" as const, x: 1100, y: 2100, heightAboveGroundM: 2, installGroundZ: ground.z,
      installedInPeriodId: "P1" as const, azCenterDeg: null, source: "manual" as const,
    };
    const plan: Plan = {
      name: "Plan de prueba", minedThresholdM: 2, radars: [radar], nextRadarNumber: 2, nextPeriodNumber: 2,
      periods: [{
        id: "P1", name: "Actual", date: null, terrainRef: terrain.ref, areas: [],
        placements: [{ radarId: "R1", placement: installed }],
      }],
    };
    useTerrainStore.setState({
      metadata: { terrain_id: KEY.terrain_id, bounds: BOUNDS, resolution: RES, grid_rows: N, grid_cols: N },
      grid: terrain.grid as number[][], terrainKey: { ...KEY }, terrainEpoch: KEY.epoch, loading: false,
    });
    useAnalysisStore.getState().activateTerrain({ ...KEY });
    usePlanStore.setState({
      plan, terrains: new Map([["P1" as const, terrain]]), results: new Map(), selectedPeriodId: "P1",
      viewed: { periodId: "P1", terrainKey: { ...KEY }, revision: 1 }, pendingTerrains: [], error: null, notice: null,
    });
  }
  /** La corrida falsa marca «en curso» como la real y termina cuando el test llama a `finish`. */
  function slowRun(): void {
    vi.mocked(analyzeViewedPeriod).mockImplementation(() => {
      usePlanViewerRun.setState({ run: null, running: true, done: 0, total: 1, currentNumber: null });
      return new Promise<PlanViewerOutcome>((resolve) => {
        finish = () => {
          usePlanViewerRun.setState({ running: false });
          resolve(PUBLISHED);
        };
      });
    });
  }
  function mount() {
    return render(
      <section data-section="planning">
        <div className="plan-head" tabIndex={-1}>Plan</div>
        <button type="button">Otro control</button>
        <PlanAnalyzeInViewer periodId="P1" />
      </section>,
    );
  }

  it("Enter sobre «Analizar»: al terminar la corrida el foco vuelve a «Analizar en el visor»", async () => {
    const user = userEvent.setup();
    seedViewer();
    slowRun();
    mount();
    await user.click(button("Analizar en el visor"));
    expect(active()).toBe(button("Analizar"));
    await user.keyboard("{Enter}");
    expect(analyzeViewedPeriod).toHaveBeenCalledTimes(1);
    expect(button("Analizar en el visor")).toBeDisabled();
    await act(async () => { finish(); });
    expect(button("Analizar en el visor")).toBeEnabled();
    expect(active()).toBe(button("Analizar en el visor"));
  });

  it("si el usuario mueve el foco mientras corre, al terminar no se lo quitan", async () => {
    const user = userEvent.setup();
    seedViewer();
    slowRun();
    mount();
    await user.click(button("Analizar en el visor"));
    await user.keyboard("{Enter}");
    act(() => button("Otro control").focus());
    await act(async () => { finish(); });
    expect(active()).toBe(button("Otro control"));
  });

  it("si el preflight falla al confirmar y el botón queda deshabilitado, el foco va al encabezado", async () => {
    const user = userEvent.setup();
    seedViewer();
    mount();
    await user.click(button("Analizar en el visor"));
    expect(active()).toBe(button("Analizar"));
    // Sin equipos instalados el preflight falla y el botón de origen queda deshabilitado.
    act(() => {
      const plan = usePlanStore.getState().plan!;
      const periods = plan.periods.map((p) => ({
        ...p, placements: p.placements.map((e) => ({ ...e, placement: { kind: "not_installed" as const } })),
      }));
      usePlanStore.setState({ plan: { ...plan, periods } });
    });
    await user.keyboard("{Enter}");
    expect(analyzeViewedPeriod).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Confirmar análisis del período" })).toBeNull();
    expect(button("Analizar en el visor")).toBeDisabled();
    expect(active()).toBe(document.querySelector(".plan-head"));
  });
});

describe("M2 · «Abrir»: el foco vuelve al confirmar", () => {
  const valid = serializePlanDocument({
    name: "Otro", minedThresholdM: 2, radars: [], nextRadarNumber: 1, nextPeriodNumber: 2,
    periods: [{ id: "P1", name: "Actual", date: null, terrainRef: null, areas: [], placements: [] }],
  }, "2026-12-04T10:00:00");
  const planFile = (text: string): File => new File([text], "mi-plan.json", { type: "application/json" });
  const fileInput = (): HTMLInputElement =>
    section().querySelector('input[type="file"][accept*="json"]') as HTMLInputElement;
  const choose = async (file: File) => {
    await act(async () => { fireEvent.change(fileInput(), { target: { files: [file] } }); });
  };

  it("Enter sobre «Abrir» abre el plan y el foco vuelve a «Abrir plan»", async () => {
    const user = userEvent.setup();
    const open = vi.fn(async () => undefined);
    seedPending();
    usePlanStore.setState({ openPlanDocument: open });
    renderPanel();
    await choose(planFile(valid));
    await panel().findByRole("group", { name: "Confirmar apertura del plan" });
    expect(active()).toBe(panel().getByRole("button", { name: "Abrir" }));
    await user.keyboard("{Enter}");
    expect(open).toHaveBeenCalledWith(valid);
    expect(panel().queryByRole("group", { name: "Confirmar apertura del plan" })).toBeNull();
    expect(active()).toBe(panel().getByRole("button", { name: "Abrir plan" }));
  });

  it("un clic en «Abrir» deja el foco en «Abrir plan» y no en <body>", async () => {
    const user = userEvent.setup();
    seedPending();
    usePlanStore.setState({ openPlanDocument: vi.fn(async () => undefined) });
    renderPanel();
    await choose(planFile(valid));
    await user.click(await panel().findByRole("button", { name: "Abrir" }));
    expect(active()).toBe(panel().getByRole("button", { name: "Abrir plan" }));
  });
});
