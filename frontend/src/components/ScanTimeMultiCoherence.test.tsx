import { beforeEach, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { KpiBar } from "./KpiBar";
import { QualityDashboard } from "./QualityDashboard";
import { AnalysisHistory } from "./AnalysisHistory";
import { useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useAoiStore } from "../store/aoiStore";
import { resetGlobalQualityCacheForTests } from "../hooks/useGlobalQuality";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";
const N = 21;
const key = { terrain_id: "t", epoch: 1 };
const overrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };

function losFor(visible: (r: number, c: number) => boolean): LOSResponse {
  const cell_states = new Uint8Array(N * N), q = new Float32Array(N * N), p = new Float32Array(N * N);
  let vis = 0;
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const i = r * N + c; const v = visible(r, c);
    cell_states[i] = v ? 5 : 4; q[i] = v ? 0.8 : NaN; p[i] = v ? 0.8 : NaN; if (v) vis++;
  }
  return { grid_rows: N, grid_cols: N, resolution: 1, quality_model: "geometric-v2", coverage_pct: 100 * vis / (N * N),
    completeness_pct: 100, visible_area_m2: vis, shadow_zones: [], shadow_grid: [], coverage_polygon: [],
    cell_states, flat_quality_grid: q, flat_projection_grid: p } as unknown as LOSResponse;
}

function entry(id: string, model: string, x: number, y: number, scan: AnalysisSnapshot["radars"][number]["scan"], result: LOSResponse, selected: boolean): HistoryEntry {
  const position = { x, y, z: 5 };
  const snapshot: AnalysisSnapshot = { terrainKey: key, analysisId: id, sourceAnalysisIds: [id], generation: 1,
    radars: [{ radarId: model, radarModelId: model, position, overrides, ...(scan ? { scan } : {}) }] };
  return { position, coveragePct: result.coverage_pct, timestamp: id, result, radarId: model, selected,
    terrain_id: key.terrain_id, terrain_epoch: key.epoch, snapshot };
}

function setupTerrain() {
  const bounds = { min_x: 0, min_y: 0, min_z: 0, max_x: N - 1, max_y: N - 1, max_z: 0 };
  const grid = Array.from({ length: N }, () => Array.from({ length: N }, () => 0));
  useTerrainStore.setState({ terrainKey: key, grid, metadata: { terrain_id: "t", bounds, resolution: 1, grid_rows: N, grid_cols: N } as never, loading: false });
}
function drawEastArea() {
  const a = useAoiStore.getState(); a.startDrawing();
  for (const v of [{ x: 12, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 12, y: 20 }]) a.addVertex(v);
  a.closePolygon();
  expect(useAoiStore.getState().polygon).not.toBeNull();
}
beforeEach(() => { resetGlobalQualityCacheForTests(); useAoiStore.getState().clear(); localStorage.clear(); });
it("cada detalle coincide con su radar en Resultados dentro del área", () => {
  setupTerrain();
  const a = entry("a1", "groundprobe-ssr-fx", 10, 10, { timeMin: 4, overridden: false, factorySweepDeg: 150 }, losFor(() => true), false);
  const b = entry("a2", "groundprobe-ssr-fx", 16, 12, { timeMin: 2, overridden: true, factorySweepDeg: 150 }, losFor(r => r <= 3), false);
  useAnalysisStore.setState({ terrainKey: key, activeSnapshot: null, losResult: null, unifiedLos: null, history: [a,b], deployedRadars: [], loading: false, multiLoading: false, terrainTransitioning: false });
  drawEastArea();
  expect(useAnalysisStore.getState().setHistorySelection(["a1", "a2"])).toBe(true);
  render(<><KpiBar /><QualityDashboard /><AnalysisHistory /></>);
  fireEvent.click(screen.getByRole("button", {name:/R 1/}));
  fireEvent.click(screen.getByRole("button", {name:/R 2/}));
  const histories = Array.from(document.querySelectorAll(".history-scan")).map(el => el.textContent!.replace("Escaneo de la pared: ", ""));
  const spans = Array.from(document.querySelectorAll(".results-scan-radars > span")).map(el => el.textContent!.replace(/^ · /, ""));
  expect(new Set(histories).size).toBe(2);
  expect(histories).toEqual(spans);
});
