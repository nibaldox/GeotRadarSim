import { beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QualityDashboard } from "./QualityDashboard";
import { AnalysisHistory } from "./AnalysisHistory";
import { useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useAoiStore } from "../store/aoiStore";
import { resetGlobalQualityCacheForTests } from "../hooks/useGlobalQuality";
import { KpiBar } from "./KpiBar";
import { TerrainViewer } from "./TerrainViewer";
import { ANALYSIS_COLORS } from "../utils/analysisIdentity";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";

vi.mock("@react-three/fiber", async () => {
  const React = await import("react");
  const { PerspectiveCamera } = await import("three");
  const camera = new PerspectiveCamera();
  const invalidate = vi.fn();
  return { Canvas: ({ children }: { children: import("react").ReactNode }) => React.createElement("div", { "data-testid": "scene" }, children), useThree: () => ({ camera, invalidate }) };
});
vi.mock("@react-three/drei", () => ({ OrbitControls: () => null, GizmoHelper: () => null, GizmoViewport: () => null }));

const N = 21, key = { terrain_id: "t", epoch: 1 };
const overrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
function los(visible: (r: number, c: number) => boolean): LOSResponse {
  const cell_states = new Uint8Array(N * N), q = new Float32Array(N * N);
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) { const v = visible(r, c); cell_states[r * N + c] = v ? 5 : 4; q[r * N + c] = v ? .8 : NaN; }
  return { grid_rows: N, grid_cols: N, resolution: 1, quality_model: "geometric-v2", coverage_pct: 50, completeness_pct: 100, visible_area_m2: 1,
    shadow_zones: [], shadow_grid: [], coverage_polygon: [], cell_states, flat_quality_grid: q, flat_projection_grid: q } as unknown as LOSResponse;
}
function entry(id: string, model: string, x: number, timeMin: number, result: LOSResponse, number: number): HistoryEntry {
  const position = { x, y: 10, z: 5 };
  const snapshot: AnalysisSnapshot = { terrainKey: key, analysisId: id, sourceAnalysisIds: [id], generation: 1,
    radars: [{ radarId: model, radarModelId: model, position, overrides, identity: { number, color: ANALYSIS_COLORS[number - 1]! }, scan: { timeMin, overridden: false, factorySweepDeg: 360 } }] };
  return { position, coveragePct: 50, timestamp: id, result, radarId: model, selected: false, terrain_id: "t", terrain_epoch: 1, snapshot };
}
const rgb = (hex: string) => { const n = parseInt(hex.slice(1), 16); return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`; };
beforeEach(() => { useAnalysisStore.getState().clearHistory(); resetGlobalQualityCacheForTests(); useAoiStore.getState().clear(); localStorage.clear(); });

it("mantiene número y color en historial, Resultados, barra y visor al cambiar la selección", () => {
  const bounds = { min_x: 0, min_y: 0, min_z: 0, max_x: N - 1, max_y: N - 1, max_z: 0 };
  useTerrainStore.setState({ terrainKey: key, grid: Array.from({ length: N }, () => Array(N).fill(0)), metadata: { terrain_id: "t", bounds, resolution: 1, grid_rows: N, grid_cols: N } as never, loading: false });
  const a = entry("a1", "groundprobe-ssr-fx", 2, 4, los((_r, c) => c >= 12), 3);
  const b = entry("a2", "ibis-arcsar360", 10, 4, los(() => true), 2);
  const c = entry("a3", "groundprobe-ssr-fx", 18, 1, los((_r, c) => c <= 8), 1);
  useAnalysisStore.setState({ terrainKey: key, activeSnapshot: null, losResult: null, unifiedLos: null, history: [a, b, c], deployedRadars: [], loading: false, multiLoading: false, terrainTransitioning: false, radarPosition: null });
  expect(useAnalysisStore.getState().setHistorySelection(["a1", "a3"])).toBe(true);
  render(<><QualityDashboard /><AnalysisHistory /><KpiBar /><TerrainViewer /></>);
  const spans = Array.from(document.querySelectorAll(".results-scan-radars > span"));
  const rows = Array.from(document.querySelectorAll(".history-row-toggle"));
  const dot = (i: number) => (rows[i]!.querySelector(".history-color") as HTMLElement).style.backgroundColor;
  const resultDot = (i: number) => (spans[i]!.querySelector(".results-scan-dot") as HTMLElement).style.backgroundColor;
  expect(spans[1]!.getAttribute("title")).toMatch(/^Radar 1: /);
  expect(resultDot(1)).toBe(rgb(ANALYSIS_COLORS[0]!));
  expect(rows[2]!.textContent).toContain("R 1");
  expect(dot(2)).toBe(resultDot(1));
  expect(rows[0]!.textContent).toContain("R 3");
  expect(dot(0)).toBe(resultDot(0));
  const kpi = screen.getAllByTestId("kpi-radar-dot");
  expect(kpi[0]!.getAttribute("title")).toBe("Radar 3");
  expect(kpi[0]!.style.backgroundColor).toBe(dot(0));
  expect(dot(0)).not.toBe(dot(2));
  expect(rows.map(row => row.closest(".history-row")!.querySelector("input")!.getAttribute("aria-label"))).toEqual([
    "Seleccionar radar 3", "Seleccionar radar 2", "Seleccionar radar 1",
  ]);
  const labels = spans.map(span => span.getAttribute("aria-label")!);
  expect(labels[0]).toMatch(/^Radar 3: /);
  expect(labels[1]).toMatch(/^Radar 1: /);
  expect(document.querySelector(".results-scan-radars")!.getAttribute("title")).toBe(labels.join(" · "));
  expect(spans.map(span => span.getAttribute("title"))).toEqual([
    expect.stringMatching(/^Radar 3: .* · /), expect.stringMatching(/^Radar 1: .* · /),
  ]);
  expect(document.querySelector(".results-scan > div")!.getAttribute("title")).toMatch(/^Radar 3: /);
  fireEvent.click(rows[2]!);
  expect(document.querySelector(".history-scan")!.textContent).toBe(`Escaneo de la pared: ${spans[1]!.textContent!.replace(/^ · /, "")}`);
  const markers = screen.getByTestId("scene").querySelectorAll('group[name^="radar-snapshot-"]');
  expect(markers[1]!.querySelector("meshstandardmaterial")!.getAttribute("color")).toBe(ANALYSIS_COLORS[0]);
  act(() => { expect(useAnalysisStore.getState().setHistorySelection(["a3"])).toBe(true); });
  expect(rows[2]!.textContent).toContain("R 1");
  expect(dot(2)).toBe(rgb(ANALYSIS_COLORS[0]!));
  expect(dot(1)).toBe(rgb(ANALYSIS_COLORS[1]!));
});

it("con selección viva y sin snapshot el visor conserva el color de identidad de cada fila", () => {
  const bounds = { min_x: 0, min_y: 0, min_z: 0, max_x: N - 1, max_y: N - 1, max_z: 0 };
  useTerrainStore.setState({ terrainKey: key, grid: Array.from({ length: N }, () => Array(N).fill(0)), metadata: { terrain_id: "t", bounds, resolution: 1, grid_rows: N, grid_cols: N } as never, loading: false });
  const a = entry("a1", "groundprobe-ssr-fx", 2, 4, los(() => true), 3);
  const b = entry("a2", "ibis-arcsar360", 10, 2, los(() => true), 2);
  const c = entry("a3", "groundprobe-ssr-fx", 18, 1, los(() => true), 1);
  useAnalysisStore.setState({ terrainKey: key, activeSnapshot: null, losResult: null, unifiedLos: null, history: [a, b, c], deployedRadars: [], loading: false, multiLoading: false, terrainTransitioning: false, radarPosition: null });
  expect(useAnalysisStore.getState().setHistorySelection(["a1", "a3"])).toBe(true);
  useAnalysisStore.getState().clearResult();
  expect(useAnalysisStore.getState().activeSnapshot).toBeNull();
  expect(useAnalysisStore.getState().history.map(e => e.selected)).toEqual([true, false, true]);
  render(<><AnalysisHistory /><TerrainViewer /></>);
  const rows = Array.from(document.querySelectorAll(".history-row"));
  const rowColors = [0, 2].map(i => (rows[i]!.querySelector(".history-color") as HTMLElement).style.backgroundColor);
  const markers = Array.from(screen.getByTestId("scene").querySelectorAll('group[name^="radar-history-"]'));
  expect(markers).toHaveLength(2);
  expect(rowColors).toEqual([rgb(ANALYSIS_COLORS[2]!), rgb(ANALYSIS_COLORS[0]!)]);
  expect(markers.map(marker => rgb(marker.querySelector("meshstandardmaterial")!.getAttribute("color")!))).toEqual(rowColors);
});
