// Pruebas candidatas (lente vigencia): pasan en 2e2ca27 y matan mutaciones sobrevivientes del arnés.
// No reproducen defectos; documentan lo que la suite de B no protege (V01/V10/V11/V13/V19/V20/V23/V36-V38/V45).
import { beforeEach, expect, it } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { KpiBar } from "./KpiBar";
import { QualityDashboard } from "./QualityDashboard";
import { AnalysisHistory } from "./AnalysisHistory";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useAoiStore } from "../store/aoiStore";
import { useVectorStore } from "../store/vectorStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { resetGlobalQualityCacheForTests } from "../hooks/useGlobalQuality";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";

const key = { terrain_id: "t", epoch: 1 };
const overrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const N = 5; // malla 5 × 5 a 1 m, radar en el nodo (0, 2) (borde oeste, fila central)
const allVisible = () => ({ grid_rows: N, grid_cols: N, resolution: 1, quality_model: "geometric-v2", coverage_pct: 100, completeness_pct: 100,
  cell_states: new Uint8Array(N * N).fill(5), flat_quality_grid: new Float32Array(N * N).fill(0.8), flat_projection_grid: new Float32Array(N * N).fill(0.8),
  shadow_grid: [], coverage_polygon: [], visible_area_m2: 25, shadow_zones: [] }) as unknown as LOSResponse;
const northOnly = () => { const r = allVisible(); for (let i = 0; i < N * N; i++) if (Math.floor(i / N) < 3) r.cell_states[i] = 4; return r; };
const entry = (id: string, result: LOSResponse, selected: boolean) => {
  const position = { x: 0, y: 2, z: 1 };
  const snapshot: AnalysisSnapshot = { terrainKey: key, analysisId: id, sourceAnalysisIds: [id], generation: 1,
    radars: [{ radarId: id, radarModelId: "m", position, overrides, scan: { timeMin: 4, overridden: false, factorySweepDeg: 360 } }] };
  return { radarId: id, position, coveragePct: 100, timestamp: id, selected, result, terrain_id: "t", terrain_epoch: 1, snapshot };
};
function seed(entries: ReturnType<typeof entry>[]) {
  useTerrainStore.setState({ terrainKey: key, grid: Array.from({ length: N }, () => new Array(N).fill(0)), loading: false,
    metadata: { terrain_id: "t", bounds: { min_x: 0, min_y: 0, min_z: 0, max_x: N - 1, max_y: N - 1, max_z: 0 }, resolution: 1, grid_rows: N, grid_cols: N } } as never);
  const sel = entries.find((e) => e.selected)!;
  useAnalysisStore.setState({ terrainKey: key, activeSnapshot: sel.snapshot, losResult: sel.result, unifiedLos: null, history: entries,
    deployedRadars: [], loading: false, multiLoading: false, terrainTransitioning: false } as never);
}
const drawEast = () => { const a = useAoiStore.getState(); a.startDrawing(); a.addVertex({ x: 2.5, y: -0.5 }); a.addVertex({ x: 4.5, y: -0.5 }); a.addVertex({ x: 4.5, y: 4.5 }); a.addVertex({ x: 2.5, y: 4.5 }); a.closePolygon(); };
const bar = () => document.querySelector('[data-kpi="scan"] .kpi-bar-value')?.textContent;

beforeEach(() => { resetGlobalQualityCacheForTests(); useAoiStore.getState().clear(); useVectorStore.setState({ visualizationMode: "QUALITY" }); useQualityPolicyStore.getState().resetPolicy(); });

it("G2: dibujar el área después de montar actualiza barra, Resultados e historial", () => {
  seed([entry("a", allVisible(), true)]);
  render(<><KpiBar /><QualityDashboard /><AnalysisHistory /></>);
  fireEvent.click(screen.getByRole("button", { name: /R 1/ }));
  const before = bar();
  act(drawEast);
  const after = bar();
  expect(after).not.toBe(before);
  expect(within(screen.getByRole("region", { name: "Resumen global de calidad" })).getByText("Arco de lo visible dentro del área a monitorear")).toBeInTheDocument();
  expect(document.querySelector(".history-scan")?.textContent).toBe(`Escaneo de la pared: ${after}`);
  // Editar el área (misma clave): barra e historial siguen iguales entre sí y cambian.
  act(() => { useAoiStore.getState().moveVertex(0, { x: 3.5, y: 1.5 }); useAoiStore.getState().moveVertex(3, { x: 3.5, y: 4.5 }); });
  const edited = bar();
  expect(edited).not.toBe(after);
  expect(document.querySelector(".history-scan")?.textContent).toBe(`Escaneo de la pared: ${edited}`);
});

it("G3: una entrada NO seleccionada muestra su propia cifra, no la del análisis activo", () => {
  seed([entry("a", allVisible(), true), entry("b", northOnly(), false)]);
  render(<><KpiBar /><AnalysisHistory /></>);
  fireEvent.click(screen.getByRole("button", { name: /R 1/ }));
  fireEvent.click(screen.getByRole("button", { name: /R 2/ }));
  const lines = [...document.querySelectorAll(".history-scan")].map((n) => n.textContent);
  expect(lines[0]).toBe(`Escaneo de la pared: ${bar()}`);
  expect(lines[1]).not.toBe(lines[0]);
});
