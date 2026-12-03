import { expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { KpiBar } from "./KpiBar";
import { QualityDashboard } from "./QualityDashboard";
import { AnalysisHistory } from "./AnalysisHistory";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useAoiStore } from "../store/aoiStore";
import { resetGlobalQualityCacheForTests } from "../hooks/useGlobalQuality";
import * as scanTime from "../utils/scanTime";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";
// Sonda de revisión (lente vigencia). Fixture sintético 680 × 536 a 2 m; no son datos reales.

export const ROWS = 536, COLS = 680, RES = 2;
export const key = { terrain_id: "pit", epoch: 1 };
export const metadata = {
  terrain_id: "pit", resolution: RES, grid_rows: ROWS, grid_cols: COLS,
  bounds: { min_x: 0, min_y: 0, min_z: 0, max_x: (COLS - 1) * RES, max_y: (ROWS - 1) * RES, max_z: 10 },
};
export function makeGrid(): number[][] {
  return Array.from({ length: ROWS }, (_, r) => Array.from({ length: COLS }, (_, c) => (r + c) * 0.01));
}
const overrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };

/** Resultado con la mitad este VISIBLE (peor caso realista de una pared), resto SHADOW. */
export function makeResult(seed: number): LOSResponse {
  const n = ROWS * COLS;
  const cell_states = new Uint8Array(n);
  const q = new Float32Array(n);
  const p = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const c = i % COLS;
    const vis = c > COLS / 2 - seed * 3;
    cell_states[i] = vis ? 5 : 4;
    q[i] = vis ? 0.8 : -1;
    p[i] = vis ? 0.8 : NaN;
  }
  return { shadow_grid: [], coverage_polygon: [], coverage_pct: 50, completeness_pct: 100, visible_area_m2: n * 2,
    shadow_zones: [], grid_rows: ROWS, grid_cols: COLS, resolution: RES, cell_states, flat_quality_grid: q,
    flat_projection_grid: p, quality_model: "geometric-v2" } as LOSResponse;
}

export function makeEntry(i: number, scan: AnalysisSnapshot["radars"][number]["scan"] = { timeMin: 4, overridden: false, factorySweepDeg: 360 }) {
  const position = { x: 10 + i * 5, y: (ROWS * RES) / 2, z: 5 };
  const snapshot: AnalysisSnapshot = {
    terrainKey: key, analysisId: `a${i}`, sourceAnalysisIds: [`a${i}`], generation: i + 1,
    radars: [{ radarId: `r${i}`, radarModelId: "groundprobe-ssr-fx", position, overrides, ...(scan ? { scan } : {}) }],
  };
  return { radarId: `r${i}`, position, coveragePct: 50, timestamp: `t${i}`, selected: false,
    result: makeResult(i), terrain_id: key.terrain_id, terrain_epoch: key.epoch, snapshot };
}

export function seedStores(entries: ReturnType<typeof makeEntry>[], grid = makeGrid()) {
  useTerrainStore.setState({ terrainKey: key, grid, metadata, loading: false } as never);
  useAnalysisStore.setState({ terrainKey: key, activeSnapshot: null, losResult: null, unifiedLos: null,
    history: entries, deployedRadars: [], loading: false, multiLoading: false, terrainTransitioning: false } as never);
}
vi.mock("../utils/scanTime", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../utils/scanTime")>();
  return { ...orig, radarScanTime: vi.fn(orig.radarScanTime) };
});

it("recalcula las 10 entradas por cada arrastre de vértice y por cada toggle", () => {
  resetGlobalQualityCacheForTests();
  useAoiStore.getState().clear();
  seedStores(Array.from({ length: 10 }, (_, i) => makeEntry(i)));
  render(<AnalysisHistory />);
  // Ningún detalle abierto, ningún análisis activo.
  expect(document.querySelectorAll(".history-detail")).toHaveLength(0);
  expect(useAnalysisStore.getState().activeSnapshot).toBeNull();
  const W = (COLS - 1) * RES, H = (ROWS - 1) * RES;
  const a = useAoiStore.getState();
  act(() => { a.startDrawing(); a.addVertex({ x: W * 0.3, y: H * 0.1 }); a.addVertex({ x: W * 0.9, y: H * 0.1 }); a.addVertex({ x: W * 0.9, y: H * 0.9 }); a.addVertex({ x: W * 0.3, y: H * 0.9 }); a.closePolygon(); });
  const spy = vi.mocked(scanTime.radarScanTime);
  spy.mockClear();
  act(() => useAoiStore.getState().moveVertex(0, { x: W * 0.31, y: H * 0.11 }));
  expect(spy).toHaveBeenCalledTimes(0);
  spy.mockClear();
  act(() => useAoiStore.getState().moveVertex(0, { x: W * 0.32, y: H * 0.12 }));
  expect(spy).toHaveBeenCalledTimes(0);
  spy.mockClear();
  act(() => useAnalysisStore.getState().toggleHistoryEntrySelection(3));
  expect(spy).toHaveBeenCalledTimes(0);
});
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

it("mide render por toggle y por arrastre", () => {
  resetGlobalQualityCacheForTests();
  useAoiStore.getState().clear();
  const entries = Array.from({ length: 10 }, (_, i) => makeEntry(i));
  seedStores(entries);
  localStorage.setItem("geotradar-collapse-history", "true");
  render(<><KpiBar /><QualityDashboard /><AnalysisHistory /></>);
  const a = useAoiStore.getState();
  const W = (COLS - 1) * RES, H = (ROWS - 1) * RES;
  act(() => { a.startDrawing(); a.addVertex({ x: W * 0.3, y: H * 0.1 }); a.addVertex({ x: W * 0.9, y: H * 0.1 }); a.addVertex({ x: W * 0.9, y: H * 0.9 }); a.addVertex({ x: W * 0.3, y: H * 0.9 }); a.closePolygon(); });
  // Sin resultado: arrastre de vértice.
  const noResult: number[] = [];
  for (let k = 0; k < 8; k++) { const t = performance.now(); act(() => useAoiStore.getState().moveVertex(0, { x: W * 0.3 + k, y: H * 0.1 + k })); noResult.push(performance.now() - t); }
  // Toggles de selección (1..4 seleccionadas).
  const toggles: number[] = [];
  for (let k = 0; k < 4; k++) { const t = performance.now(); act(() => useAnalysisStore.getState().toggleHistoryEntrySelection(k)); toggles.push(performance.now() - t); }
  // Con 4 seleccionadas: arrastre.
  const withResult: number[] = [];
  for (let k = 0; k < 8; k++) { const t = performance.now(); act(() => useAoiStore.getState().moveVertex(0, { x: W * 0.3 + k, y: H * 0.1 - k })); withResult.push(performance.now() - t); }
  // Cambio de política/métrica: no debería recalcular escaneo (no medido aquí).
  const out = { toggles, noResult, withResult, med: { toggle: median(toggles), moveNoResult: median(noResult), moveWithResult: median(withResult) } };
  console.log("PERF_JSON " + JSON.stringify(out));
});