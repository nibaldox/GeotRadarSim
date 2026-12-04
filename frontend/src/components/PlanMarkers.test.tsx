import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { PlanMarkers } from "./PlanMarkers";
import { radarMarkerRadii } from "./TerrainViewer";
import { usePlanStore } from "../store/planStore";
import { useTerrainStore } from "../store/terrainStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import type { Plan, PlanPeriodId, PlanPeriodTerrain, PlanPlacement, PlanRadar } from "../types/plan";

// Mismo recorte del lienzo que TerrainViewer.test: PlanMarkers solo importa de ahí `radarMarkerRadii`.
vi.mock("@react-three/fiber", () => ({ Canvas: () => null, useThree: () => ({}) }));
vi.mock("@react-three/drei", () => ({ OrbitControls: () => null, GizmoHelper: () => null, GizmoViewport: () => null }));

const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const params = (modelName: string): PlanRadar["params"] => ({
  modelId: "groundprobe-ssr-fx", modelName, overrides: OVERRIDES, scan: null,
  effective: { min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60,
    h_beam_width_deg: 150, scan_pattern: "RAR", azimuth_range_deg: [-75, 75] },
});
const RADARS: PlanRadar[] = [
  { id: "R1", number: 1, color: "#ff4444", params: params("GroundProbe SSR-FX") },
  { id: "R2", number: 2, color: "#44aaff", params: params("GroundProbe SSR-FX") },
  { id: "R3", number: 3, color: "#33cc66", params: params("GroundProbe SSR-FX") },
];
const BOUNDS = { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: 100, max_z: 100 };
const ACTIVE = { terrain_id: "viewer-activo", epoch: 5 };

const installed = (x: number, y: number, installGroundZ: number): PlanPlacement => ({
  kind: "installed", x, y, heightAboveGroundM: 2, installGroundZ, installedInPeriodId: "P1", azCenterDeg: null,
  source: "manual",
});

function terrain(id: PlanPeriodId, epoch: number): PlanPeriodTerrain {
  const grid = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => 100));
  return createPlanPeriodTerrain(grid, { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: 10, rows: 30, cols: 30, bounds: BOUNDS, gridSha256: "b".repeat(64) }, { terrain_id: `plan-test-${id}`, epoch });
}

/** R1 operativo, R2 minado (cota de instalación 110 m sobre un terreno a 100 m), R3 sin instalar. */
function seed(): void {
  const t = terrain("P1", 1);
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2, radars: RADARS, nextRadarNumber: 4, nextPeriodNumber: 2,
    periods: [{ id: "P1", name: "Actual", date: null, terrainRef: t.ref, areas: [], placements: [
      { radarId: "R1", placement: installed(150, 120, 100) },
      { radarId: "R2", placement: installed(60, 200, 110) },
      { radarId: "R3", placement: { kind: "not_installed" } },
    ] }],
  };
  usePlanStore.setState({ plan, terrains: new Map([["P1" as PlanPeriodId, t]]), results: new Map(), selectedPeriodId: "P1",
    viewed: null, pendingTerrains: [], error: null, notice: null });
}
function activateTerrain(key = ACTIVE): void {
  useTerrainStore.setState({
    metadata: { terrain_id: key.terrain_id, bounds: BOUNDS, resolution: 10, grid_rows: 30, grid_cols: 30 },
    terrainKey: key, terrainEpoch: key.epoch, loading: false,
  });
}
// `revision` = epoch del terreno del plan que `seed()` pone en P1 (`terrain("P1", 1)`).
const view = (key = ACTIVE) => usePlanStore.setState({ viewed: { periodId: "P1", terrainKey: { ...key }, revision: 1 } });

beforeEach(() => {
  usePlanStore.getState().clearPlan();
  useTerrainStore.setState({ metadata: null, terrainKey: null, grid: null, terrainEpoch: 0, loading: false });
});
afterEach(() => {
  cleanup();
  usePlanStore.getState().clearPlan();
});

describe("PlanMarkers: cuándo devuelve null", () => {
  it("sin plan", () => {
    activateTerrain();
    const { container } = render(<PlanMarkers />);
    expect(container).toBeEmptyDOMElement();
  });

  it("con plan pero sin período a la vista", () => {
    seed();
    activateTerrain();
    const { container } = render(<PlanMarkers />);
    expect(container).toBeEmptyDOMElement();
  });

  it("si `viewed` no coincide con la clave activa del terreno", () => {
    seed();
    activateTerrain();
    view({ terrain_id: "viewer-activo", epoch: 4 });
    const { container } = render(<PlanMarkers />);
    expect(container).toBeEmptyDOMElement();
    cleanup();
    view({ terrain_id: "otro", epoch: 5 });
    expect(render(<PlanMarkers />).container).toBeEmptyDOMElement();
  });

  it("si `revision` no coincide con el epoch del terreno del período, no pone pines aunque la clave coincida", () => {
    seed();
    activateTerrain();
    // La clave del visor coincide, pero `seed()` deja P1 con epoch 1: la vista es de una revisión vieja.
    usePlanStore.setState({ viewed: { periodId: "P1", terrainKey: { ...ACTIVE }, revision: 2 } });
    expect(render(<PlanMarkers />).container).toBeEmptyDOMElement();
  });

  it("sin terreno activo ni metadatos", () => {
    seed();
    view();
    expect(render(<PlanMarkers />).container).toBeEmptyDOMElement();
  });

  it("desaparece cuando el terreno activo cambia (la suscripción del plan anula `viewed`)", () => {
    seed();
    activateTerrain();
    view();
    const { container } = render(<PlanMarkers />);
    expect(container.querySelectorAll("group")).toHaveLength(2);
    cleanup();
    activateTerrain({ terrain_id: "viewer-activo", epoch: 6 });
    expect(usePlanStore.getState().viewed).toBeNull();
    expect(render(<PlanMarkers />).container).toBeEmptyDOMElement();
  });
});

describe("PlanMarkers: un pin por equipo instalado", () => {
  function mount(): HTMLElement {
    seed();
    activateTerrain();
    view();
    return render(<PlanMarkers />).container;
  }

  it("pone un group «plan-radar-R#» por equipo instalado y ninguno para el que no está instalado", () => {
    const container = mount();
    const names = Array.from(container.querySelectorAll("group")).map((g) => g.getAttribute("name"));
    expect(names).toEqual(["plan-radar-R1", "plan-radar-R2"]);
    expect(container.querySelector('[name^="radar-"]')).toBeNull();
  });

  it("usa el color del equipo y el tamaño radarMarkerRadii (esfera y mástil)", () => {
    const container = mount();
    const { core } = radarMarkerRadii(BOUNDS);
    const [first, second] = Array.from(container.querySelectorAll("group"));
    expect(first!.querySelector("meshstandardmaterial")).toHaveAttribute("color", "#ff4444");
    expect(second!.querySelector("meshstandardmaterial")).toHaveAttribute("color", "#44aaff");
    const sphere = first!.querySelector("spheregeometry")!.getAttribute("args")!.split(",").map(Number);
    expect(sphere[0]).toBeCloseTo(core, 10);
    const post = first!.querySelector("cylindergeometry")!.getAttribute("args")!.split(",").map(Number);
    expect(post[0]).toBeCloseTo(core / 8, 10);
    expect(post[2]).toBeCloseTo(core * 3, 10);
  });

  it("ubica el pin en el marco local del visor: x − min_x, z − min_z, min_y − y", () => {
    const container = mount();
    const [first, second] = Array.from(container.querySelectorAll("group"));
    // R1 operativo: cota del terreno del período (100) + altura de la antena (2).
    expect(first!.getAttribute("position")!.split(",").map(Number)).toEqual([150 - BOUNDS.min_x, 102 - BOUNDS.min_z, BOUNDS.min_y - 120]);
    // R2 no operativo: queda a la cota de instalación (110) + altura, a la vista de que el terreno bajó.
    expect(second!.getAttribute("position")!.split(",").map(Number)).toEqual([60 - BOUNDS.min_x, 112 - BOUNDS.min_z, BOUNDS.min_y - 200]);
  });

  it("la posición no operativa va con opacidad 0,45 y la operativa opaca", () => {
    const container = mount();
    const [operational, mined] = Array.from(container.querySelectorAll("group"));
    for (const material of Array.from(operational!.querySelectorAll("meshstandardmaterial"))) {
      expect(Number(material.getAttribute("opacity"))).toBe(1);
    }
    const materials = Array.from(mined!.querySelectorAll("meshstandardmaterial"));
    expect(materials).toHaveLength(2);
    for (const material of materials) expect(Number(material.getAttribute("opacity"))).toBe(0.45);
  });

  it("sin halos, etiquetas DOM ni primitivas extra", () => {
    const container = mount();
    expect(container.querySelector("primitive")).toBeNull();
    expect(container.querySelector("billboard")).toBeNull();
    expect(container.querySelector("ringgeometry")).toBeNull();
    expect(container.querySelector('[name*="halo"]')).toBeNull();
    expect(container.innerHTML).not.toMatch(/halo/iu);
    expect(container.querySelector("div, span, text, html")).toBeNull();
  });
});
