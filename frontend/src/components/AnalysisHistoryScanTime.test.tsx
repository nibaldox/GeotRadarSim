import { expect, it, vi } from "vitest";
import * as scanTime from "../utils/scanTime";

vi.mock("../utils/scanTime", async (importOriginal) => {
  const original = await importOriginal<typeof import("../utils/scanTime")>();
  return { ...original, radarScanTime: vi.fn(original.radarScanTime) };
});
import { fireEvent, render, screen, within } from "@testing-library/react";
import { AnalysisHistory } from "./AnalysisHistory";
import { QualityDashboard } from "./QualityDashboard";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useAoiStore } from "../store/aoiStore";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";

it("iguala el escaneo del historial seleccionado al de Resultados", () => {
  useAoiStore.getState().clear();
  const key = { terrain_id: "t", epoch: 1 };
  const result = { grid_rows: 2, grid_cols: 2, resolution: 1, quality_model: "geometric-v2", coverage_pct: 75, completeness_pct: 100, cell_states: Uint8Array.from([5,5,4,5]), flat_quality_grid: Float32Array.from([.8,.4,0,.1]), flat_projection_grid: Float32Array.from([.8,.8,0,.8]) } as LOSResponse;
  const position = { x: .1, y: .5, z: 1 };
  const snapshot: AnalysisSnapshot = { terrainKey: key, analysisId: "r1", sourceAnalysisIds: ["r1"], generation: 1, radars: [{ radarId: "r1", radarModelId: "r1", position, overrides: {} as AnalysisSnapshot["radars"][number]["overrides"], scan: { timeMin: 4, overridden: false, factorySweepDeg: 360 } }] };
  useTerrainStore.setState({ terrainKey: key, grid: [[0,0],[0,0]], metadata: { terrain_id: "t", bounds: { min_x:0,min_y:0,min_z:0,max_x:1,max_y:1,max_z:0 }, resolution: 1, grid_rows: 2, grid_cols: 2 }, loading: false });
  useAnalysisStore.setState({ terrainKey: key, activeSnapshot: snapshot, losResult: result, history: [{ radarId:"r1", position, coveragePct:75, timestamp:"now", selected:true, result, snapshot }], loading:false, multiLoading:false, terrainTransitioning:false });
  vi.mocked(scanTime.radarScanTime).mockClear();
  render(<><QualityDashboard /><AnalysisHistory /></>);
  expect(scanTime.radarScanTime).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /R 1/ }));
  expect(scanTime.radarScanTime).toHaveBeenCalledTimes(1);
  const detail = document.querySelector(".history-scan");
  const region = within(screen.getByRole("region", { name: "Resumen global de calidad" }));
  expect(detail?.textContent).toBe(region.getByText("Escaneo de la pared:").parentElement?.textContent);
});
