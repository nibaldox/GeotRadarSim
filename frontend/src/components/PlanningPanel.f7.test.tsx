/**
 * F7 (ARBITRAJE-CIERRE-L2): CL-02, al cerrar el aviso con «×» el foco va al encabezado de «Planificación»; CL-03 (UI),
 * «Usar otro terreno» queda deshabilitado, con su `title`, sin contexto seguro. Archivo nuevo: ningún test anterior
 * cambia. Solo datos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PlanningPanel } from "./PlanningPanel";
import { usePlanStore } from "../store/planStore";
import type { Plan, PlanPeriodId, PlanRadar } from "../types/plan";

const NEEDS_SECURE = "El plan necesita un contexto seguro (https o localhost) para verificar los terrenos.";
const section = (): HTMLElement => document.querySelector('[data-section="planning"]') as HTMLElement;
const panel = () => within(section());
const header = (): HTMLElement => section().querySelector<HTMLElement>(".cs-section-toggle")!;
const RADAR: PlanRadar = {
  id: "R1", number: 1, color: "#ff4444",
  params: {
    modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX",
    overrides: { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null }, scan: null,
    effective: {
      min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60, h_beam_width_deg: 150,
      scan_pattern: "RAR", azimuth_range_deg: [-75, 75],
    },
  },
};
const REF = {
  format: "SAMPLE" as const, sampleAsset: "t1" as const, fileSha256: "0".repeat(64), fileBytes: 8, resolution: 2, rows: 536,
  cols: 680, bounds: { min_x: 0, min_y: 0, max_x: 1, max_y: 1, min_z: 0, max_z: 1 }, gridSha256: "1".repeat(64),
};
/** «Período 1» espera su terreno guardado (pendiente); «Período 2» no tiene terreno. */
function seedPending(notice: string | null = null): void {
  const placements = [{ radarId: "R1" as const, placement: { kind: "not_installed" as const } }];
  const plan: Plan = {
    name: "Plan de prueba", minedThresholdM: 2, radars: [RADAR], nextRadarNumber: 2, nextPeriodNumber: 3,
    periods: [
      { id: "P1" as PlanPeriodId, name: "Período 1", date: null, terrainRef: REF, areas: [], placements },
      { id: "P2" as PlanPeriodId, name: "Período 2", date: null, terrainRef: null, areas: [], placements },
    ],
  };
  usePlanStore.setState({
    plan, pendingTerrains: ["P1" as PlanPeriodId], selectedPeriodId: "P2" as PlanPeriodId, viewed: null, error: null,
    notice, terrainLoading: null,
  });
}
function renderPanel() {
  const view = render(<PlanningPanel />);
  if (header().getAttribute("aria-expanded") === "false") fireEvent.click(header());
  return view;
}

beforeEach(() => {
  localStorage.clear();
  usePlanStore.getState().clearPlan();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  usePlanStore.getState().clearPlan();
});

describe("F7 CL-02 · foco al cerrar el aviso", () => {
  it("con el foco en «×», un clic cierra el aviso y deja el foco en el encabezado de «Planificación»", async () => {
    const user = userEvent.setup();
    seedPending("Aviso de prueba sintético.");
    renderPanel();
    const close = panel().getByRole("button", { name: "Cerrar aviso" });
    close.focus();
    expect(document.activeElement).toBe(close);
    await user.click(close);
    expect(usePlanStore.getState().notice).toBeNull();
    expect(panel().queryByRole("button", { name: "Cerrar aviso" })).toBeNull();
    expect(document.activeElement).toBe(header());
    expect(document.activeElement).not.toBe(document.body);
  });

  it("con el foco en «×», Enter hace lo mismo", async () => {
    const user = userEvent.setup();
    seedPending("Aviso de prueba sintético.");
    renderPanel();
    panel().getByRole("button", { name: "Cerrar aviso" }).focus();
    await user.keyboard("{Enter}");
    expect(usePlanStore.getState().notice).toBeNull();
    expect(document.activeElement).toBe(header());
  });
});

describe("F7 CL-03 · «Usar otro terreno» sin contexto seguro", () => {
  it("sin crypto.subtle queda deshabilitado, con el title del contexto seguro", () => {
    vi.stubGlobal("crypto", {});
    seedPending();
    renderPanel();
    fireEvent.click(section().querySelectorAll<HTMLButtonElement>(".plan-period-row")[0]!);
    const other = panel().getByRole("button", { name: "Usar otro terreno" }) as HTMLButtonElement;
    expect(other.disabled).toBe(true);
    expect(other.getAttribute("title")).toBe(NEEDS_SECURE);
    fireEvent.click(other);
    expect(panel().queryByRole("group", { name: "Confirmar descarte de la huella" })).toBeNull();
  });

  it("control: con crypto.subtle está habilitado, sin title, y abre la confirmación", () => {
    seedPending();
    renderPanel();
    fireEvent.click(section().querySelectorAll<HTMLButtonElement>(".plan-period-row")[0]!);
    const other = panel().getByRole("button", { name: "Usar otro terreno" }) as HTMLButtonElement;
    expect(other.disabled).toBe(false);
    expect(other.hasAttribute("title")).toBe(false);
    fireEvent.click(other);
    expect(panel().getByRole("group", { name: "Confirmar descarte de la huella" })).toBeTruthy();
  });
});
