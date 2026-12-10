/**
 * F-Q2 (remates del cierre R-Q): la confirmación de apertura se cierra ante un archivo inválido (N2) y una fila de
 * equipo abierta sobrevive a un archivo inválido (N3, mutación «onAdopt() antes de validar»). Solo datos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { PlanningPanel } from "./PlanningPanel";
import { serializePlanDocument } from "../services/planDocument";
import { usePlanStore } from "../store/planStore";
import type { Plan, PlanRadar } from "../types/plan";

const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const PARAMS: PlanRadar["params"] = {
  modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES, scan: null,
  effective: {
    min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60, h_beam_width_deg: 150,
    scan_pattern: "RAR", azimuth_range_deg: [-75, 75],
  },
};
const IDLE = { status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null } as const;
const ERROR = "El archivo no es un plan válido de GeotRadarSim.";
const CONFIRM = "Confirmar apertura del plan";
const REPLACE = "Abrir un plan reemplaza el plan actual.";

const section = (): HTMLElement => document.querySelector('[data-section="planning"]') as HTMLElement;
const panel = () => within(section());
const radarRow = () => panel().getByRole("button", { name: /^Equipo 1\b/u });
const fileInput = (): HTMLInputElement => section().querySelector('input[type="file"][accept*="json"]') as HTMLInputElement;
const choose = async (file: File): Promise<void> => {
  await act(async () => { fireEvent.change(fileInput(), { target: { files: [file] } }); });
};
const planFile = (text: string, name: string): File => new File([text], name, { type: "application/json" });

const validText = serializePlanDocument({
  name: "Otro", minedThresholdM: 2, radars: [], nextRadarNumber: 1, nextPeriodNumber: 2,
  periods: [{ id: "P1", name: "Actual", date: null, terrainRef: null, areas: [], placements: [] }],
}, "2026-12-04T10:00:00");

/** Un plan con «Equipo 1» y un período sin terreno: basta para que la sección muestre las filas. */
function seedPlan(): void {
  const radar: PlanRadar = { id: "R1", number: 1, color: "#ff4444", params: PARAMS };
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2, radars: [radar], nextRadarNumber: 2, nextPeriodNumber: 2,
    periods: [{ id: "P1", name: "Actual", date: null, terrainRef: null, areas: [],
      placements: [{ radarId: "R1", placement: { kind: "not_installed" } }] }],
  };
  usePlanStore.setState({
    plan, terrains: new Map(), results: new Map(), selectedPeriodId: "P1", viewed: null, pendingTerrains: [],
    error: null, notice: null, terrainLoading: null, evaluation: IDLE,
  });
}

function renderPanel(): void {
  render(<PlanningPanel />);
  section().querySelectorAll<HTMLButtonElement>(".cs-section-toggle").forEach((toggle) => {
    if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
  });
}

const realOpen = usePlanStore.getState().openPlanDocument;
beforeEach(() => {
  localStorage.clear();
  usePlanStore.getState().clearPlan();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  usePlanStore.setState({ openPlanDocument: realOpen });
  usePlanStore.getState().clearPlan();
});

describe("F-Q2 · la confirmación de apertura se cierra ante un archivo inválido", () => {
  it("válido → confirmación; inválido → error y sin confirmación; otro válido → confirmación; «Abrir» → abre y sin error", async () => {
    const open = vi.fn(async () => undefined);
    seedPlan();
    usePlanStore.setState({ openPlanDocument: open });
    renderPanel();

    await choose(planFile(validText, "uno.json"));
    expect(await panel().findByRole("group", { name: CONFIRM })).toBeInTheDocument();
    expect(panel().getByText(REPLACE)).toBeInTheDocument();

    await choose(planFile("no es un plan", "malo.json"));
    expect(await panel().findByRole("alert")).toHaveTextContent(ERROR);
    expect(panel().queryByRole("group", { name: CONFIRM })).toBeNull();
    expect(panel().queryByText(REPLACE)).toBeNull();
    expect(open).not.toHaveBeenCalled();

    await choose(planFile(validText, "dos.json"));
    expect(await panel().findByRole("group", { name: CONFIRM })).toBeInTheDocument();

    await act(async () => { fireEvent.click(panel().getByRole("button", { name: "Abrir" })); });
    expect(open).toHaveBeenCalledWith(validText);
    await waitFor(() => expect(panel().queryByRole("alert")).toBeNull());
    expect(panel().queryByRole("group", { name: CONFIRM })).toBeNull();
  });
});

describe("F-Q2 · un archivo inválido no cierra la fila de equipo abierta", () => {
  it("con «Equipo 1» abierto, abrir un archivo inválido deja la fila abierta y muestra el error", async () => {
    const open = vi.fn(async () => undefined);
    seedPlan();
    usePlanStore.setState({ openPlanDocument: open });
    renderPanel();

    fireEvent.click(radarRow());
    expect(radarRow()).toHaveAttribute("aria-expanded", "true");

    await choose(planFile("no es un plan", "malo.json"));
    expect(await panel().findByRole("alert")).toHaveTextContent(ERROR);
    expect(radarRow()).toHaveAttribute("aria-expanded", "true");
    expect(open).not.toHaveBeenCalled();
  });
});
