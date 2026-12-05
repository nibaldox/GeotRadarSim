/**
 * F7 (ARBITRAJE-CIERRE-L2, CL-03, store): sin `crypto.subtle`, descartar la huella de un terreno de ejemplo no puede
 * perder el dato. La recarga de la muestra exige el SHA-256, así que la guarda va antes de tocar el plan. Los STL/DXF
 * no recargan nada y no cambian. Archivo nuevo: ningún test anterior cambia. Solo datos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePlanStore } from "./planStore";
import { useAnalysisStore } from "./analysisStore";
import type { Plan, PlanPeriodId, PlanRadar, PlanTerrainRef } from "../types/plan";

const store = () => usePlanStore.getState();
const NEEDS_SECURE = "El plan necesita un contexto seguro (https o localhost) para verificar los terrenos.";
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
const BOUNDS = { min_x: 0, min_y: 0, max_x: 1, max_y: 1, min_z: 0, max_z: 1 };
const SAMPLE_REF: PlanTerrainRef = {
  format: "SAMPLE", sampleAsset: "t1", fileSha256: "0".repeat(64), fileBytes: 8, resolution: 2, rows: 536, cols: 680,
  bounds: BOUNDS, gridSha256: "1".repeat(64),
};
const STL_REF: PlanTerrainRef = { ...SAMPLE_REF, format: "STL", sampleAsset: null, fileSha256: "e".repeat(64) };

/** «Período 1» espera su terreno guardado (pendiente); «Período 2» no tiene terreno. */
function seedPending(ref: PlanTerrainRef): void {
  const placements = [{ radarId: "R1" as const, placement: { kind: "not_installed" as const } }];
  const plan: Plan = {
    name: "Plan de prueba", minedThresholdM: 2, radars: [RADAR], nextRadarNumber: 2, nextPeriodNumber: 3,
    periods: [
      { id: "P1" as PlanPeriodId, name: "Período 1", date: null, terrainRef: ref, areas: [], placements },
      { id: "P2" as PlanPeriodId, name: "Período 2", date: null, terrainRef: null, areas: [], placements },
    ],
  };
  usePlanStore.setState({
    plan, pendingTerrains: ["P1" as PlanPeriodId], terrains: new Map(), selectedPeriodId: "P2" as PlanPeriodId,
    viewed: null, error: null, notice: null, terrainLoading: null,
  });
}

beforeEach(() => {
  store().clearPlan();
  useAnalysisStore.setState({ history: [], radarPosition: null });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  store().clearPlan();
});

describe("F7 CL-03 · discardPendingTerrain sin contexto seguro", () => {
  it("SAMPLE sin crypto.subtle: publica el texto del contexto seguro y deja plan y pendientes idénticos", async () => {
    seedPending(SAMPLE_REF);
    const planBefore = store().plan;
    const pendingBefore = store().pendingTerrains;
    const termsBefore = store().terrains;
    vi.stubGlobal("crypto", {});
    await store().discardPendingTerrain("P1" as PlanPeriodId);
    expect(store().error).toBe(NEEDS_SECURE);
    expect(store().plan).toBe(planBefore);
    expect(store().pendingTerrains).toBe(pendingBefore);
    expect(store().pendingTerrains).toEqual(["P1"]);
    expect(store().plan!.periods[0]!.terrainRef).toEqual(SAMPLE_REF);
    expect(store().terrains).toBe(termsBefore);
    expect(store().terrainLoading).toBeNull();
  });

  it("SAMPLE con crypto anulado por completo (undefined): mismo resultado", async () => {
    seedPending(SAMPLE_REF);
    const planBefore = store().plan;
    vi.stubGlobal("crypto", undefined);
    await store().discardPendingTerrain("P1" as PlanPeriodId);
    expect(store().error).toBe(NEEDS_SECURE);
    expect(store().plan).toBe(planBefore);
    expect(store().pendingTerrains).toEqual(["P1"]);
  });

  it("STL sin crypto.subtle no cambia: descarta la huella, no carga nada y no hay error", async () => {
    seedPending(STL_REF);
    vi.stubGlobal("crypto", {});
    await store().discardPendingTerrain("P1" as PlanPeriodId);
    expect(store().error).toBeNull();
    expect(store().pendingTerrains).toEqual([]);
    expect(store().plan!.periods[0]!.terrainRef).toBeNull();
    expect(store().terrains.size).toBe(0);
  });

  it("control: con crypto.subtle, el SAMPLE se descarta y se recarga como en F1", async () => {
    seedPending(SAMPLE_REF);
    const load = vi.fn(async () => undefined);
    usePlanStore.setState({ loadPeriodSample: load });
    await store().discardPendingTerrain("P1" as PlanPeriodId);
    expect(store().error).toBeNull();
    expect(store().pendingTerrains).toEqual([]);
    expect(store().plan!.periods[0]!.terrainRef).toBeNull();
    expect(load).toHaveBeenCalledWith("P1", "t1");
  });
});
