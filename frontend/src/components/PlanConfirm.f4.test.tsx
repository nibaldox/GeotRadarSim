/**
 * F4 B-L2-03 (ARBITRAJE-R-B): foco y Escape en las cuatro confirmaciones en línea del plan:
 * «Usar otro terreno», «Ver período» (barra y detalle), abrir un archivo con un plan abierto y «Analizar en el visor».
 * Archivo nuevo: ningún test anterior cambia. Solo datos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PlanningPanel } from "./PlanningPanel";
import { serializePlanDocument } from "../services/planDocument";
import { PlanPeriodBar } from "./PlanPeriodBar";
import { PlanAnalyzeInViewer } from "./PlanAnalyzeInViewer";
import { resolveRadar } from "../services/api";
import { effectiveRadar } from "../placement/suggestPositions";
import { usePlanViewerRun } from "../services/planViewerAnalysis";
import { retainedPlanLos } from "../services/planEvaluation";
import { useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry } from "../store/analysisStore";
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
const button = (name: string) => screen.getByRole("button", { name });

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
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2, radars: [radar], nextRadarNumber: 2, nextPeriodNumber: 3,
    periods: [
      { id: "P1", name: "Período 1", date: null, terrainRef: ref, areas: [], placements: [{ radarId: "R1", placement: { kind: "not_installed" } }] },
      { id: "P2", name: "Período 2", date: null, terrainRef: second.ref, areas: [], placements: [{ radarId: "R1", placement: { kind: "not_installed" } }] },
    ],
  };
  usePlanStore.setState({
    plan, terrains: new Map([["P2" as PlanPeriodId, second]]), results: new Map(), selectedPeriodId: "P2", viewed: null,
    pendingTerrains: ["P1"], error: null, notice: null, terrainLoading: null, evaluation: IDLE,
  });
}
/** Dos períodos con terreno; con un historial no vacío, ver otro período pide confirmación. */
function seedTwo(): void {
  const terrains = new Map<PlanPeriodId, PlanPeriodTerrain>([["P1", tiny("P1", 1)], ["P2", tiny("P2", 2)]]);
  const radar: PlanRadar = { id: "R1", number: 1, color: "#ff4444", params: PARAMS };
  const placement = { kind: "installed" as const, x: 150, y: 150, heightAboveGroundM: 2, installGroundZ: 100,
    installedInPeriodId: "P1" as const, azCenterDeg: null, source: "manual" as const };
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2, radars: [radar], nextRadarNumber: 2, nextPeriodNumber: 3,
    periods: (["P1", "P2"] as const).map((id, i) => ({ id, name: i === 0 ? "Actual" : "+6 meses", date: null,
      terrainRef: terrains.get(id)!.ref, areas: [], placements: [{ radarId: "R1" as const, placement }] })),
  };
  usePlanStore.setState({ plan, terrains, results: new Map(), selectedPeriodId: "P1", viewed: null, pendingTerrains: [],
    error: null, notice: null });
  useAnalysisStore.setState({ history: [{ selected: false } as HistoryEntry] });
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
  selectPeriod: usePlanStore.getState().selectPeriod,
};
const initialTerrain = useTerrainStore.getState();
const initialAnalysis = useAnalysisStore.getState();
const initialPolicy = useQualityPolicyStore.getState();
beforeEach(() => {
  localStorage.clear();
  usePlanStore.getState().clearPlan();
  usePlanStore.setState({
    ...realActions,
    selectPeriod: async (id) => { usePlanStore.setState({ selectedPeriodId: id, error: null }); },
  });
  useAnalysisStore.setState({ history: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  usePlanStore.getState().clearPlan();
  usePlanStore.setState(realActions);
  useVectorStore.getState().reset();
  useTerrainStore.setState(initialTerrain, true);
  useAnalysisStore.setState(initialAnalysis, true);
  useQualityPolicyStore.setState(initialPolicy, true);
  usePlanViewerRun.setState({ run: null, running: false, done: 0, total: 0 });
  retainedPlanLos.clear();
});

/** Un `keydown` en `window` que no debe verse con Escape (la confirmación lo detiene) pero sí con otras teclas. */
function watchWindowKeys(): { keys: string[]; stop: () => void } {
  const keys: string[] = [];
  const onKey = (event: KeyboardEvent): void => { keys.push(event.key); };
  window.addEventListener("keydown", onKey);
  return { keys, stop: () => window.removeEventListener("keydown", onKey) };
}

describe("F4 B-L2-03 · «Usar otro terreno»", () => {
  it("al abrir, el foco va a «Descartar huella»; Escape cierra sin efectos y devuelve el foco al botón que la abrió", async () => {
    const user = userEvent.setup();
    const discard = vi.fn(async () => undefined);
    seedPending();
    usePlanStore.setState({ discardPendingTerrain: discard });
    renderPanel();
    const watch = watchWindowKeys();
    await user.click(panel().getByRole("button", { name: "Usar otro terreno" }));
    expect(panel().getByRole("group", { name: "Confirmar descarte de la huella" })).toBeInTheDocument();
    expect(active()).toBe(panel().getByRole("button", { name: "Descartar huella" }));

    await user.keyboard("a");
    expect(watch.keys).toEqual(["a"]); // solo Escape se detiene
    await user.keyboard("{Escape}");
    watch.stop();
    expect(watch.keys).toEqual(["a"]);
    expect(panel().queryByRole("group", { name: "Confirmar descarte de la huella" })).toBeNull();
    expect(discard).not.toHaveBeenCalled();
    expect(usePlanStore.getState().pendingTerrains).toEqual(["P1"]);
    expect(active()).toBe(panel().getByRole("button", { name: "Usar otro terreno" }));
  });

  it("control: Enter sobre «Cancelar» cancela y no descarta", async () => {
    const user = userEvent.setup();
    const discard = vi.fn(async () => undefined);
    seedPending();
    usePlanStore.setState({ discardPendingTerrain: discard });
    renderPanel();
    await user.click(panel().getByRole("button", { name: "Usar otro terreno" }));
    await user.tab();
    expect(active()).toBe(panel().getByRole("button", { name: "Cancelar" }));
    await user.keyboard("{Enter}");
    expect(panel().queryByRole("group", { name: "Confirmar descarte de la huella" })).toBeNull();
    expect(discard).not.toHaveBeenCalled();
  });

  it("control: Enter sobre «Descartar huella» sí descarta", async () => {
    const user = userEvent.setup();
    const discard = vi.fn(async () => undefined);
    seedPending();
    usePlanStore.setState({ discardPendingTerrain: discard });
    renderPanel();
    await user.click(panel().getByRole("button", { name: "Usar otro terreno" }));
    await user.keyboard("{Enter}");
    expect(discard).toHaveBeenCalledWith("P1");
  });
});

describe("F4 B-L2-03 · «Ver período»", () => {
  it("en la barra: foco en «Ver»; Escape cierra sin cambiar nada y devuelve el foco al período pulsado", async () => {
    const user = userEvent.setup();
    seedTwo();
    render(<PlanPeriodBar />);
    const history = useAnalysisStore.getState().history;
    await user.click(button("+6 meses"));
    expect(screen.getByRole("group", { name: "Confirmar cambio de terreno" })).toBeInTheDocument();
    expect(active()).toBe(button("Ver"));
    const watch = watchWindowKeys();
    await user.keyboard("{Escape}");
    watch.stop();
    expect(watch.keys).toEqual([]);
    expect(screen.queryByRole("group", { name: "Confirmar cambio de terreno" })).toBeNull();
    expect(usePlanStore.getState().viewed).toBeNull();
    expect(useAnalysisStore.getState().history).toBe(history);
    expect(active()).toBe(button("+6 meses"));
  });

  it("en el detalle del período: foco en «Ver»; Escape devuelve el foco a «Ver en el visor»", async () => {
    const user = userEvent.setup();
    seedTwo();
    renderPanel();
    await user.click(panel().getByRole("button", { name: /^Actual/u }));
    await user.click(panel().getByRole("button", { name: "Ver en el visor" }));
    expect(panel().getByRole("group", { name: "Confirmar cambio de terreno" })).toBeInTheDocument();
    expect(active()).toBe(panel().getByRole("button", { name: "Ver" }));
    await user.keyboard("{Escape}");
    expect(panel().queryByRole("group", { name: "Confirmar cambio de terreno" })).toBeNull();
    expect(usePlanStore.getState().viewed).toBeNull();
    expect(active()).toBe(panel().getByRole("button", { name: "Ver en el visor" }));
  });

  it("si el botón que la abrió ya no existe, el foco va al encabezado de la sección", async () => {
    const user = userEvent.setup();
    seedTwo();
    renderPanel();
    await user.click(panel().getByRole("button", { name: /^Actual/u }));
    await user.click(panel().getByRole("button", { name: "Ver en el visor" }));
    act(() => { usePlanStore.setState({ terrains: new Map([["P2", usePlanStore.getState().terrains.get("P2")!]]) }); });
    expect(panel().getByRole("button", { name: "Ver en el visor" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(active()).toBe(section().querySelector(".plan-head"));
  });

  it("control: Enter sobre «Cancelar» cancela", async () => {
    const user = userEvent.setup();
    seedTwo();
    render(<PlanPeriodBar />);
    await user.click(button("+6 meses"));
    await user.tab();
    expect(active()).toBe(button("Cancelar"));
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("group", { name: "Confirmar cambio de terreno" })).toBeNull();
    expect(usePlanStore.getState().viewed).toBeNull();
  });
});

describe("F4 B-L2-03 · abrir un archivo con un plan abierto", () => {
  const valid = serializePlanDocument({ name: "Otro", minedThresholdM: 2, radars: [], nextRadarNumber: 1, nextPeriodNumber: 2, periods: [{ id: "P1", name: "Actual", date: null, terrainRef: null, areas: [], placements: [] }] }, "2026-12-04T10:00:00");
  const planFile = (text: string): File => new File([text], "mi-plan.json", { type: "application/json" });
  const fileInput = (): HTMLInputElement => section().querySelector('input[type="file"][accept*="json"]') as HTMLInputElement;
  const choose = async (file: File) => { await act(async () => { fireEvent.change(fileInput(), { target: { files: [file] } }); }); };

  it("foco en «Abrir»; Escape cierra sin abrir y devuelve el foco a «Abrir plan»", async () => {
    const user = userEvent.setup();
    const open = vi.fn(async () => undefined);
    seedPending();
    usePlanStore.setState({ openPlanDocument: open });
    renderPanel();
    await choose(planFile(valid));
    expect(await panel().findByRole("group", { name: "Confirmar apertura del plan" })).toBeInTheDocument();
    expect(active()).toBe(panel().getByRole("button", { name: "Abrir" }));
    const watch = watchWindowKeys();
    await user.keyboard("{Escape}");
    watch.stop();
    expect(watch.keys).toEqual([]);
    expect(panel().queryByRole("group", { name: "Confirmar apertura del plan" })).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(active()).toBe(panel().getByRole("button", { name: "Abrir plan" }));
  });

  it("control: Enter sobre «Cancelar» cancela", async () => {
    const user = userEvent.setup();
    const open = vi.fn(async () => undefined);
    seedPending();
    usePlanStore.setState({ openPlanDocument: open });
    renderPanel();
    await choose(planFile(valid));
    await panel().findByRole("group", { name: "Confirmar apertura del plan" });
    await user.tab();
    expect(active()).toBe(panel().getByRole("button", { name: "Cancelar" }));
    await user.keyboard("{Enter}");
    expect(panel().queryByRole("group", { name: "Confirmar apertura del plan" })).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });
});

describe("F4 B-L2-03 · «Analizar en el visor»", () => {
  const N = 30;
  const RES = 10;
  const BOUNDS = { min_x: 1000, min_y: 2000, max_x: 1290, max_y: 2290, min_z: 95, max_z: 110 };
  const KEY = { terrain_id: "viewer-activo", epoch: 5 };
  const GRID: number[][] = Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, c) => 100 + 4 * Math.sin(r / 3) * Math.cos(c / 4)));
  function seedViewer(): void {
    const terrain = createPlanPeriodTerrain(GRID, { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
      resolution: RES, rows: N, cols: N, bounds: BOUNDS, gridSha256: "b".repeat(64) }, { terrain_id: "plan-test-P1", epoch: 1 });
    const profile = resolveRadar("groundprobe-ssr-fx")!;
    const radar: PlanRadar = { id: "R1", number: 1, color: "#ff4444", params: {
      modelId: profile.model_id, modelName: profile.display_name, overrides: OVERRIDES,
      scan: { timeMin: 4, overridden: false, factorySweepDeg: 150 }, effective: effectiveRadar(profile, OVERRIDES) } };
    const ground = planGroundZ(terrain, 1100, 2100);
    if (ground.kind !== "ok") throw new Error("posición sin datos");
    const plan: Plan = { name: "Plan de prueba", minedThresholdM: 2, radars: [radar], nextRadarNumber: 2, nextPeriodNumber: 2,
      periods: [{ id: "P1", name: "Actual", date: null, terrainRef: terrain.ref, areas: [], placements: [{ radarId: "R1",
        placement: { kind: "installed", x: 1100, y: 2100, heightAboveGroundM: 2, installGroundZ: ground.z, installedInPeriodId: "P1",
          azCenterDeg: null, source: "manual" } }] }] };
    useTerrainStore.setState({ metadata: { terrain_id: KEY.terrain_id, bounds: BOUNDS, resolution: RES, grid_rows: N, grid_cols: N },
      grid: terrain.grid as number[][], terrainKey: { ...KEY }, terrainEpoch: KEY.epoch, loading: false });
    useAnalysisStore.getState().activateTerrain({ ...KEY });
    usePlanStore.setState({ plan, terrains: new Map([["P1" as const, terrain]]), results: new Map(), selectedPeriodId: "P1",
      viewed: { periodId: "P1", terrainKey: { ...KEY }, revision: 1 }, pendingTerrains: [], error: null, notice: null });
  }

  it("foco en «Analizar»; Escape cierra sin correr nada y devuelve el foco a «Analizar en el visor»", async () => {
    const user = userEvent.setup();
    seedViewer();
    render(<PlanAnalyzeInViewer periodId="P1" />);
    await user.click(button("Analizar en el visor"));
    expect(screen.getByRole("group", { name: "Confirmar análisis del período" })).toBeInTheDocument();
    expect(active()).toBe(button("Analizar"));
    const watch = watchWindowKeys();
    await user.keyboard("{Escape}");
    watch.stop();
    expect(watch.keys).toEqual([]);
    expect(screen.queryByRole("group", { name: "Confirmar análisis del período" })).toBeNull();
    expect(usePlanViewerRun.getState().running).toBe(false);
    expect(useAnalysisStore.getState().history).toEqual([]);
    expect(active()).toBe(button("Analizar en el visor"));
  });

  it("control: Enter sobre «Cancelar» cancela sin correr", async () => {
    const user = userEvent.setup();
    seedViewer();
    render(<PlanAnalyzeInViewer periodId="P1" />);
    await user.click(button("Analizar en el visor"));
    await user.tab();
    expect(active()).toBe(button("Cancelar"));
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("group", { name: "Confirmar análisis del período" })).toBeNull();
    expect(usePlanViewerRun.getState().running).toBe(false);
  });
});
