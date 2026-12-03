import { beforeEach, expect, it, vi } from "vitest";
import * as scanTime from "../utils/scanTime";
vi.mock("../utils/scanTime", async (importOriginal) => {
  const original = await importOriginal<typeof import("../utils/scanTime")>();
  return { ...original, summarizeScanTimes: vi.fn(original.summarizeScanTimes) };
});
import { act, render, screen, within } from "@testing-library/react";
import { KpiBar } from "./KpiBar";
import { QualityDashboard } from "./QualityDashboard";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useAoiStore } from "../store/aoiStore";
import { resetGlobalQualityCacheForTests } from "../hooks/useGlobalQuality";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";

const key = { terrain_id: "t", epoch: 1 };
const result = { grid_rows: 2, grid_cols: 2, resolution: 1, quality_model: "geometric-v2", coverage_pct: 75, completeness_pct: 100, cell_states: Uint8Array.from([5, 5, 4, 5]), flat_quality_grid: Float32Array.from([.8, .4, 0, .1]), flat_projection_grid: Float32Array.from([.8, .8, 0, .8]) } as LOSResponse;
const radar = (id: string, time: number): AnalysisSnapshot["radars"][number] => ({ radarId: id, radarModelId: id, position: { x: .1, y: .5, z: 1 }, overrides: {} as AnalysisSnapshot["radars"][number]["overrides"], scan: { timeMin: time, overridden: false, factorySweepDeg: 360 } });
const snapshot = (radars: AnalysisSnapshot["radars"]): AnalysisSnapshot => ({ terrainKey: key, analysisId: null, sourceAnalysisIds: radars.map(r => r.radarId), generation: 1, radars });
function setup(radars = [radar("r1", 4)]) {
  const bounds = { min_x: 0, min_y: 0, min_z: 0, max_x: 1, max_y: 1, max_z: 0 };
  useTerrainStore.setState({ terrainKey: key, grid: [[0,0],[0,0]], metadata: { terrain_id: "t", bounds, resolution: 1, grid_rows: 2, grid_cols: 2 }, loading: false });
  const entries = radars.map((r, i) => ({ position: r.position, coveragePct: 75, timestamp: String(i), radarId: r.radarId, selected: true, result, snapshot: snapshot([r]) }));
  useAnalysisStore.setState({ terrainKey: key, activeSnapshot: snapshot(radars), losResult: result, unifiedLos: null, history: entries, deployedRadars: [], loading: false, multiLoading: false, terrainTransitioning: false });
}
const barValue = () => document.querySelector('[data-kpi="scan"] .kpi-bar-value')?.textContent;
const dashboard = () => within(screen.getByRole("region", { name: "Resumen global de calidad" }));
beforeEach(() => { resetGlobalQualityCacheForTests(); useAoiStore.getState().clear(); });

it("muestra una cifra compartida y el alcance de todo lo visible", () => {
  setup(); render(<><KpiBar /><QualityDashboard /></>);
  expect(document.querySelector('[data-kpi="scan"]')).toHaveAccessibleName("Escaneo de la pared");
  expect(document.querySelector('[data-kpi="scan"] .kpi-bar-label')).toHaveTextContent(/^Escaneo$/);
  expect(barValue()).toBeTruthy();
  expect(dashboard().getByText("Escaneo de la pared:").parentElement).toHaveTextContent(barValue()!);
  expect(dashboard().getByText("Arco de todo lo visible")).toBeInTheDocument();
  expect(dashboard().queryByText("Por radar:")).not.toBeInTheDocument();
});
it("usa el radar más lento al seleccionar dos entradas del historial", () => {
  setup([radar("r1", 2), radar("r2", 4)]); render(<><KpiBar /><QualityDashboard /></>);
  expect(dashboard().getByText("Escaneo de la pared:").parentElement).toHaveTextContent(barValue()!);
  expect(dashboard().getByText("Por radar:")).toBeInTheDocument();
  expect(document.querySelector('.results-scan-radars')).toHaveAttribute('title', expect.stringMatching(/^Radar 1: .* · Radar 2: /));
  expect(document.querySelector('.results-scan-radars [aria-label^="Radar 1:"]')).toBeInTheDocument();
  expect(dashboard().getByText(/2 radares en paralelo: cuenta el más lento/)).toBeInTheDocument();
  expect(dashboard().getByText("Escaneo de la pared:").parentElement).toHaveAttribute("title", expect.stringMatching(/^Radar 2: arco de /));
  const dots = document.querySelectorAll<HTMLElement>('.results-scan-dot');
  expect(dots[0]!.style.backgroundColor).not.toBe(dots[1]!.style.backgroundColor);
  const vals = document.querySelectorAll('[title^="Radar "]');
  expect(Array.from(vals).some(el => el.getAttribute("title")?.includes(`Radar 2: ${barValue()}`))).toBe(true);
});
it("indica área y omite cifras guardadas o vencidas", () => {
  setup(); const a = useAoiStore.getState(); a.startDrawing(); a.addVertex({x:0,y:0}); a.addVertex({x:1,y:0}); a.addVertex({x:1,y:1}); a.addVertex({x:0,y:1}); a.closePolygon();
  render(<><KpiBar /><QualityDashboard /></>);
  expect(dashboard().getByText("Arco de lo visible dentro del área a monitorear")).toBeInTheDocument();
  act(() => useAnalysisStore.setState({ terrainTransitioning: true })); expect(barValue()).toBeUndefined();
  expect(dashboard().queryByText("Escaneo de la pared:")).not.toBeInTheDocument();
  act(() => useAnalysisStore.setState({ terrainTransitioning: false, activeSnapshot: { ...snapshot([radar("r1", 4)]), terrainKey: { ...key, epoch: 2 } } })); expect(barValue()).toBeUndefined();
  expect(dashboard().queryByText("Escaneo de la pared:")).not.toBeInTheDocument();
  act(() => useAnalysisStore.setState({ activeSnapshot: null })); expect(barValue()).toBeUndefined();
  act(() => useAnalysisStore.setState({ losResult: null })); expect(barValue()).toBeUndefined();
});
it("libera la caché al reiniciarla y al perder la selección", () => {
  setup();
  const view = render(<KpiBar />);
  const spy = vi.mocked(scanTime.summarizeScanTimes);
  spy.mockClear();
  resetGlobalQualityCacheForTests();
  view.rerender(<KpiBar />);
  expect(spy).toHaveBeenCalledTimes(1);
  spy.mockClear();
  const saved = useAnalysisStore.getState().activeSnapshot;
  act(() => useAnalysisStore.setState({ activeSnapshot: null }));
  act(() => useAnalysisStore.setState({ activeSnapshot: saved }));
  expect(spy).toHaveBeenCalledTimes(1);
});

it("presenta Sin datos para un snapshot legado", () => {
  const r = radar("r1", 4); delete (r as {scan?: unknown}).scan; setup([r]);
  render(<><KpiBar /><QualityDashboard /></>); expect(barValue()).toBe("Sin datos");
  expect(dashboard().getByText("Escaneo de la pared:").parentElement).toHaveTextContent("Sin datos");
});
