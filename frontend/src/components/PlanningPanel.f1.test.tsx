/**
 * F1 (ARBITRAJE-R-A2-L2-CVB): «Usar otro terreno» y su confirmación (L2-01), contexto seguro (L2-05) y aviso cerrable
 * (L2-06) en `PlanningPanel`. Archivo nuevo: ningún test anterior cambia.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { PlanningPanel } from "./PlanningPanel";
import { usePlanStore } from "../store/planStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import type { Plan, PlanPeriodId, PlanPeriodTerrain, PlanRadar } from "../types/plan";

const store = () => usePlanStore.getState();
const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const PARAMS: PlanRadar["params"] = {
  modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES, scan: null,
  effective: {
    min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60, h_beam_width_deg: 150,
    scan_pattern: "RAR", azimuth_range_deg: [-75, 75],
  },
};
const SECURE_TEXT = "El plan necesita un contexto seguro (https o localhost) para verificar los terrenos.";
const SAMPLE_CONFIRM =
  "Se descartará la huella guardada de «Período 1» y se cargará el terreno de ejemplo de esta versión; las cifras se recalcularán.";
const FILE_CONFIRM =
  "Se descartará la huella guardada de «Período 1»; las cifras se calcularán con el terreno que cargues.";
const SAVE_TEXT = "Guardar el plan necesita un contexto seguro (https o localhost).";
const NOTICE = "El terreno se reconstruyó distinto que al guardar; las cifras se recalculan.";
const IDLE = { status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null } as const;

const section = (): HTMLElement => document.querySelector('[data-section="planning"]') as HTMLElement;
const panel = () => within(section());
function renderPanel() {
  const view = render(<PlanningPanel />);
  section().querySelectorAll<HTMLButtonElement>(".cs-section-toggle").forEach((toggle) => {
    if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
  });
  return view;
}
function tiny(id: PlanPeriodId, epoch: number): PlanPeriodTerrain {
  const grid = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => 100));
  return createPlanPeriodTerrain(grid, {
    format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8, resolution: 10, rows: 30, cols: 30,
    bounds: { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: 100, max_z: 100 }, gridSha256: "b".repeat(64),
  }, { terrain_id: `plan-test-${id}`, epoch });
}
/** «Período 1» espera su terreno guardado (pendiente); «Período 2» tiene terreno. */
function seedPending(notice: string | null = null, format: "SAMPLE" | "STL" = "SAMPLE"): void {
  const second = tiny("P2", 2);
  const ref = format === "SAMPLE"
    ? { ...second.ref, sampleAsset: "t1" as const, fileSha256: "0".repeat(64) }
    : { ...second.ref, format, sampleAsset: null, fileSha256: "0".repeat(64) };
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
    pendingTerrains: ["P1"], error: null, notice, terrainLoading: null, evaluation: IDLE,
  });
}
const item = (name: string): HTMLElement =>
  panel().getByRole("button", { name: new RegExp(`^${name}`, "u") }).closest(".plan-item") as HTMLElement;

const realDiscard = usePlanStore.getState().discardPendingTerrain;
beforeEach(() => {
  localStorage.clear();
  usePlanStore.getState().clearPlan();
  usePlanStore.setState({ discardPendingTerrain: realDiscard, selectPeriod: async (id) => { usePlanStore.setState({ selectedPeriodId: id, error: null }); } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  usePlanStore.getState().clearPlan();
});

describe("F1 L2-01: «Usar otro terreno» en el período pendiente", () => {
  it("solo el período que espera su terreno trae el botón, sin abrir su detalle", () => {
    seedPending();
    renderPanel();
    expect(within(item("Período 1")).getByRole("button", { name: "Usar otro terreno" })).toBeInTheDocument();
    expect(within(item("Período 2")).queryByRole("button", { name: "Usar otro terreno" })).toBeNull();
    expect(panel().getAllByRole("button", { name: "Usar otro terreno" })).toHaveLength(1);
  });

  it("al pulsarlo pide confirmación en línea; «Cancelar» no cambia nada", () => {
    seedPending(null, "STL");
    const confirmSpy = vi.spyOn(window, "confirm");
    const discard = vi.fn();
    usePlanStore.setState({ discardPendingTerrain: discard });
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "Usar otro terreno" }));
    const group = panel().getByRole("group", { name: "Confirmar descarte de la huella" });
    expect(group).toHaveTextContent(FILE_CONFIRM);
    expect(within(group).getByRole("button", { name: "Descartar huella" })).toBeInTheDocument();
    fireEvent.click(within(group).getByRole("button", { name: "Cancelar" }));
    expect(panel().queryByRole("group", { name: "Confirmar descarte de la huella" })).toBeNull();
    expect(discard).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(store().pendingTerrains).toEqual(["P1"]);
  });

  it("«Descartar huella» deja el período STL como «Sin terreno», sin el botón ni el error", () => {
    seedPending(null, "STL");
    usePlanStore.setState({ error: "El terreno de ejemplo guardado para «Período 1» no coincide con el de esta versión; usa «Usar otro terreno»." });
    renderPanel();
    expect(panel().getByRole("alert")).toHaveTextContent("usa «Usar otro terreno»");
    expect(item("Período 1")).toHaveTextContent("Falta el terreno: elegir archivo");
    fireEvent.click(panel().getByRole("button", { name: "Usar otro terreno" }));
    fireEvent.click(panel().getByRole("button", { name: "Descartar huella" }));
    expect(store().pendingTerrains).toEqual([]);
    expect(store().plan!.periods[0]!.terrainRef).toBeNull();
    expect(panel().queryByRole("button", { name: "Usar otro terreno" })).toBeNull();
    expect(panel().queryByRole("group", { name: "Confirmar descarte de la huella" })).toBeNull();
    expect(panel().queryByRole("alert")).toBeNull();
    expect(item("Período 1")).toHaveTextContent("Sin terreno");
    expect(item("Período 1")).not.toHaveTextContent("Falta el terreno");
  });

  it("un período de ejemplo (SAMPLE) muestra su propio texto y «Descartar huella» recarga el ejemplo", () => {
    seedPending();
    const discard = vi.fn(async () => undefined);
    usePlanStore.setState({ discardPendingTerrain: discard });
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "Usar otro terreno" }));
    const group = panel().getByRole("group", { name: "Confirmar descarte de la huella" });
    expect(group).toHaveTextContent(SAMPLE_CONFIRM);
    expect(group).not.toHaveTextContent("con el terreno que cargues");
    fireEvent.click(within(group).getByRole("button", { name: "Descartar huella" }));
    expect(discard).toHaveBeenCalledExactlyOnceWith("P1");
    expect(panel().queryByRole("group", { name: "Confirmar descarte de la huella" })).toBeNull();
  });

  it("el texto de SAMPLE aparece solo en los períodos SAMPLE", () => {
    seedPending(null, "STL");
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "Usar otro terreno" }));
    expect(section().textContent).not.toContain("terreno de ejemplo de esta versión");
    expect(section().textContent).toContain(FILE_CONFIRM);
  });

  it("la fila y la confirmación no muestran identificadores", () => {
    seedPending();
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "Usar otro terreno" }));
    expect(section().textContent).not.toMatch(/terrain_id|\bP\d+\b|sample-pit|plan-\d|rajo-sintetico|\bdtm-|import-/iu);
  });
});

describe("F1 L2-05: sin contexto seguro el plan necesita crypto.subtle", () => {
  it("sin subtle: «Plan de ejemplo» y «Abrir plan» se deshabilitan con su title y el aviso sale una vez", () => {
    vi.stubGlobal("crypto", {});
    renderPanel();
    const example = panel().getByRole("button", { name: "Plan de ejemplo" });
    expect(example).toBeDisabled();
    expect(example).toHaveAttribute("title", SECURE_TEXT);
    const open = panel().getByRole("button", { name: "Abrir plan" });
    expect(open).toBeDisabled();
    expect(open).toHaveAttribute("title", SECURE_TEXT);
    const save = panel().getByRole("button", { name: SAVE_TEXT });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute("title", SAVE_TEXT);
    expect(panel().getAllByText(SECURE_TEXT)).toHaveLength(1);
    expect(panel().getByRole("button", { name: "Nuevo plan" })).toBeEnabled();
  });

  it("sin subtle y con plan: «Cargar STL / DXF» se deshabilita con su title y el aviso sale una vez", () => {
    seedPending();
    vi.stubGlobal("crypto", {});
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: /^Período 2/u }));
    const load = panel().getByRole("button", { name: "Cargar STL / DXF" });
    expect(load).toBeDisabled();
    expect(load).toHaveAttribute("title", SECURE_TEXT);
    expect(panel().getByRole("button", { name: "Abrir plan" })).toBeDisabled();
    expect(panel().getAllByText(SECURE_TEXT)).toHaveLength(1);
  });

  it("con subtle presente nada cambia: sin aviso, botones habilitados y sin title nuevo", () => {
    seedPending();
    vi.stubGlobal("crypto", { subtle: {} });
    renderPanel();
    expect(panel().queryByText(SECURE_TEXT)).toBeNull();
    expect(panel().getByRole("button", { name: "Abrir plan" })).toBeEnabled();
    expect(panel().getByRole("button", { name: "Abrir plan" })).toHaveAttribute("title", "Abrir plan");
    expect(panel().getByRole("button", { name: "Guardar plan" })).toBeEnabled();
    fireEvent.click(panel().getByRole("button", { name: /^Período 2/u }));
    expect(panel().getByRole("button", { name: "Cargar STL / DXF" })).toBeEnabled();
    expect(panel().getByRole("button", { name: "Cargar STL / DXF" })).not.toHaveAttribute("title");
  });

  it("sin plan y con subtle, «Plan de ejemplo» sigue habilitado", () => {
    vi.stubGlobal("crypto", { subtle: {} });
    renderPanel();
    expect(panel().getByRole("button", { name: "Plan de ejemplo" })).toBeEnabled();
    expect(panel().queryByText(SECURE_TEXT)).toBeNull();
  });
});

describe("F1 L2-06: el aviso se puede cerrar", () => {
  it("lleva un botón «Cerrar aviso» de icono y lo cierra; sigue visible mientras no se cierre", () => {
    seedPending(NOTICE);
    vi.stubGlobal("crypto", { subtle: {} });
    renderPanel();
    expect(panel().getByText(NOTICE)).toBeInTheDocument();
    usePlanStore.setState({ plan: { ...store().plan!, name: "Otro nombre" } });
    expect(panel().getByText(NOTICE)).toBeInTheDocument();
    const close = panel().getByRole("button", { name: "Cerrar aviso" });
    expect(close).toHaveAttribute("title", "Cerrar aviso");
    expect(close).toHaveClass("plan-icon-btn");
    expect(close.querySelector("svg")).not.toBeNull();
    fireEvent.click(close);
    expect(store().notice).toBeNull();
    expect(panel().queryByText(NOTICE)).toBeNull();
    expect(panel().queryByRole("button", { name: "Cerrar aviso" })).toBeNull();
  });

  it("sin aviso no hay botón", () => {
    seedPending();
    renderPanel();
    expect(panel().queryByRole("button", { name: "Cerrar aviso" })).toBeNull();
  });
});
