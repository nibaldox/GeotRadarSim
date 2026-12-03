import { beforeEach, expect, it } from "vitest";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useAoiStore } from "../store/aoiStore";
import { createReportModelFromStores } from "../report/reportModel";
import { prepareExport } from "./exportActions";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";

const N = 21, key = { terrain_id: "t", epoch: 1 };
const overrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
function losFor(visible: (r: number, c: number) => boolean): LOSResponse {
  const cell_states = new Uint8Array(N * N), q = new Float32Array(N * N), p = new Float32Array(N * N);
  let vis = 0;
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const i = r * N + c, v = visible(r, c);
    cell_states[i] = v ? 5 : 4; q[i] = v ? .8 : NaN; p[i] = v ? .8 : NaN; if (v) vis++;
  }
  return { grid_rows: N, grid_cols: N, resolution: 1, quality_model: "geometric-v2", coverage_pct: 100 * vis / (N * N), completeness_pct: 100, visible_area_m2: vis, shadow_zones: [], shadow_grid: [], coverage_polygon: [], cell_states, flat_quality_grid: q, flat_projection_grid: p } as unknown as LOSResponse;
}
function entry(id: string, x: number, y: number, minutes: number, result: LOSResponse) {
  const position = { x, y, z: 5 }, model = "groundprobe-ssr-fx";
  const snapshot: AnalysisSnapshot = { terrainKey: key, analysisId: id, sourceAnalysisIds: [id], generation: 1, radars: [{ radarId: model, radarModelId: model, position, overrides, scan: { timeMin: minutes, overridden: minutes !== 4, factorySweepDeg: 150 } }] };
  return { position, coveragePct: result.coverage_pct!, timestamp: id, result, radarId: model, selected: false, terrain_id: key.terrain_id, terrain_epoch: key.epoch, snapshot };
}
beforeEach(() => { useAoiStore.getState().clear(); localStorage.clear(); });
it("prepareExport recorre el CSV real con dos LOS diferentes y área discriminante", async () => {
  const bounds = { min_x: 0, min_y: 0, min_z: 0, max_x: N - 1, max_y: N - 1, max_z: 0 };
  useTerrainStore.setState({ terrainKey: key, grid: Array.from({ length: N }, () => new Array(N).fill(0)), metadata: { terrain_id: "t", bounds, resolution: 1, grid_rows: N, grid_cols: N } as never, loading: false });
  const a = entry("a1", 10, 10, 4, losFor(() => true)), b = entry("a2", 16, 12, 2, losFor(r => r <= 3));
  useAnalysisStore.setState({ terrainKey: key, activeSnapshot: null, losResult: null, unifiedLos: null, history: [a, b], deployedRadars: [], loading: false, multiLoading: false, terrainTransitioning: false });
  const area = useAoiStore.getState(); area.startDrawing();
  for (const v of [{ x: 12, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 12, y: 20 }]) area.addVertex(v);
  area.closePolygon();
  expect(useAnalysisStore.getState().setHistorySelection(["a1", "a2"])).toBe(true);
  const model = createReportModelFromStores(), text = await (await prepareExport("csv")).blob.text();
  expect(model.scan.scope).toBe("aoi");
  expect(model.radars[0]!.scan.arcDeg!).toBeLessThan(180);
  expect(model.radars[0]!.scan.wallSeconds).not.toBe(model.radars[1]!.scan.wallSeconds);
  for (const [i, radar] of model.radars.entries()) {
    expect(text).toContain(`# Radar ${i + 1} Arco de la pared grados,${radar.scan.arcDeg!.toFixed(2)}`);
    expect(text).toContain(`# Radar ${i + 1} Escaneo de la pared s,${radar.scan.wallSeconds!.toFixed(1)}`);
  }
  expect(text).toContain("# Radar 1 Tiempo de escaneo origen,perfil");
  expect(text).toContain("# Radar 2 Tiempo de escaneo origen,ajustado");
  expect(text).toContain("# Escaneo de la pared alcance,área a monitorear");
  expect(text).toContain(`# Escaneo de la red s,${model.scan.networkSeconds!.toFixed(1)}`);
});
