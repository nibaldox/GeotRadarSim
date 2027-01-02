import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAnalysisStore } from "./analysisStore";
import { SCAN_TIME_RANGE_ERROR } from "../utils/scanTime";
import type { LOSResponse, RadarConfig } from "../types/api";
import { deleteCustomRadar, saveCustomRadar } from "../services/customRadars";
import { runLOSAnalysis, getLOSJob } from "../services/api";

vi.mock("../services/api", () => ({ selectLOSBatchConcurrency: (requests: unknown[]) => requests.length, runLOSAnalysis: vi.fn(), getLOSJob: vi.fn(), listRadars: vi.fn(), getRadarCatalog: vi.fn(), getBuiltinRadars: vi.fn(), cancelLOSAnalysis: vi.fn(), releaseLOSJob: vi.fn() }));
const profile: RadarConfig = { model_id: "r", display_name: "r", manufacturer: "x", min_range_m: 1, max_range_m: 100, h_beam_width_deg: 150, v_beam_width_deg: 30, elevation_min_deg: -30, elevation_max_deg: 30, scan_pattern: "RAR", azimuth_range_deg: [-75, 75], scan_time_min: 4 };
const los: LOSResponse = { shadow_grid: [[false]], cell_states: new Uint8Array([5]), grid_rows: 1, grid_cols: 1, resolution: 1, coverage_polygon: [], coverage_pct: 100, completeness_pct: 100, visible_area_m2: 1, shadow_zones: [] };
let id = 0;
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); id = 0;
  useAnalysisStore.setState({ radars: [profile], selectedRadarId: "r", radarPosition: { x: 0, y: 0, z: 0 }, scanTimeOverride: null, rangeMinOverride: null, rangeMaxOverride: null, elMinOverride: null, elMaxOverride: null, azCenterOverride: null, azWidthOverride: null, terrainKey: null, terrainTransitioning: false, history: [], deployedRadars: [], activeSnapshot: null, losResult: null, unifiedLos: null, loading: false, multiLoading: false, error: null });
  vi.mocked(runLOSAnalysis).mockImplementation(async () => ({ job_id: `job-${++id}`, status: "PENDING" }));
  vi.mocked(getLOSJob).mockImplementation(async (job_id) => ({ job_id, status: "COMPLETED", created_at: "now", result: los }));
});
afterEach(() => vi.useRealTimers());
async function runSingle() { await useAnalysisStore.getState().runAnalysis("t"); await vi.runAllTimersAsync(); }

it("perfil ausente no inventa scan y restaurar perfil limpia override", async () => {
  useAnalysisStore.setState({ radars: [] }); await runSingle();
  expect(useAnalysisStore.getState().activeSnapshot!.radars[0]).not.toHaveProperty("scan");
  useAnalysisStore.setState({ radars: [profile] }); await runSingle();
  useAnalysisStore.getState().setScanTimeOverride(9);
  useAnalysisStore.getState().restoreHistoryEntry(0);
  expect(useAnalysisStore.getState().scanTimeOverride).toBeNull();
});
it("despliegue valida y conserva el override hasta la red", async () => {
  const st = () => useAnalysisStore.getState();
  st().setScanTimeOverride(0); st().deployCurrentRadar();
  expect(st().deployedRadars).toHaveLength(0); expect(st().error).toBe(SCAN_TIME_RANGE_ERROR);
  st().setScanTimeOverride(3); st().deployCurrentRadar();
  expect(st().deployedRadars[0]?.scanTimeMin).toBe(3);
  const pending = st().runMultiAnalysis("t"); await vi.runAllTimersAsync(); await pending;
  expect(st().activeSnapshot?.radars[0]?.scan).toEqual({ timeMin: 3, overridden: true, factorySweepDeg: 150 });
});
it("multi rechaza tiempo inválido y cerca cambios de desplegados en vuelo", async () => {
  const st = () => useAnalysisStore.getState();
  useAnalysisStore.setState({ deployedRadars: [{ id: "a", modelId: "r", position: { x: 1, y: 1, z: 0 }, color: "red", scanTimeMin: 0 }] });
  const invalid = st().runMultiAnalysis("t"); await Promise.resolve();
  expect(st().error).toBe(SCAN_TIME_RANGE_ERROR); expect(runLOSAnalysis).not.toHaveBeenCalled();
  await invalid;
  useAnalysisStore.setState({ deployedRadars: [{ id: "a", modelId: "r", position: { x: 1, y: 1, z: 0 }, color: "red", scanTimeMin: 3 }] });
  const pending = st().runMultiAnalysis("t"); await Promise.resolve();
  useAnalysisStore.setState({ deployedRadars: st().deployedRadars.map(r => ({...r,scanTimeMin: 5})) });
  await vi.runAllTimersAsync(); await pending; expect(st().activeSnapshot).toBeNull();
});
it("setter ignora valores no finitos e igualdad sin invalidar", async () => {
  await runSingle(); const before = useAnalysisStore.getState();
  for (const value of [NaN, Infinity, -Infinity, "4" as unknown as number, undefined as unknown as number, null]) before.setScanTimeOverride(value);
  expect(useAnalysisStore.getState()).toBe(before);
});
it("restaurar rechaza tiempo congelado inválido", async () => {
  await runSingle();
  const entry = useAnalysisStore.getState().history[0]!;
  const s = entry.snapshot!;
  useAnalysisStore.setState({ history: [{ ...entry, snapshot: { ...s, radars: [{ ...s.radars[0]!, scan: { timeMin: NaN, overridden: true, factorySweepDeg: 150 } }] } }] });
  useAnalysisStore.getState().restoreHistoryEntry(0);
  expect(useAnalysisStore.getState().scanTimeOverride).toBeNull();
});
it("rechaza tiempos fuera de rango para usuario y agente y limpia al seleccionar", async () => {
  useAnalysisStore.getState().setScanTimeOverride(0);
  const before = useAnalysisStore.getState();
  const outcome = await before.runAnalysisAndWait("t");
  expect(outcome.error).toBe("INVALID_ARGUMENT");
  expect(useAnalysisStore.getState()).toBe(before);
  await before.runAnalysis("t");
  expect(useAnalysisStore.getState().error).toBe(SCAN_TIME_RANGE_ERROR);
  useAnalysisStore.getState().selectRadar("r");
  expect(useAnalysisStore.getState().scanTimeOverride).toBeNull();
});
it("congela perfil y override, mergea historial y restaura override", async () => {
  useAnalysisStore.getState().setScanTimeOverride(7);
  await runSingle();
  const first = useAnalysisStore.getState().activeSnapshot!;
  expect(first.radars[0]?.scan).toEqual({ timeMin: 7, overridden: true, factorySweepDeg: 150 });
  expect(Object.isFrozen(first.radars[0]?.scan)).toBe(true);
  useAnalysisStore.getState().setScanTimeOverride(null);
  await runSingle();
  const second = useAnalysisStore.getState().activeSnapshot!;
  expect(second.radars[0]?.scan?.timeMin).toBe(4);
  expect(useAnalysisStore.getState().setHistorySelection([first.analysisId!, second.analysisId!])).toBe(true);
  expect(useAnalysisStore.getState().activeSnapshot?.radars.map(r => r.scan?.timeMin)).toEqual([4, 7]);
  useAnalysisStore.getState().restoreHistoryEntry(1);
  expect(useAnalysisStore.getState().scanTimeOverride).toBe(7);
  useAnalysisStore.setState({ radars: [] });
  expect(first.radars[0]?.scan?.timeMin).toBe(7);
});
it("un perfil personalizado borrado conserva su snapshot congelado", async () => {
  localStorage.clear();
  const saved = saveCustomRadar({ name: "Temporal", manufacturer: "", minRangeM: 1, maxRangeM: 100, elMinDeg: -20, elMaxDeg: 20, pattern: "RAR", apertureDeg: 100, scanTimeMin: 9 }, []);
  if (!saved.ok) throw new Error(saved.error);
  useAnalysisStore.setState({ radars: [saved.radar], selectedRadarId: saved.radar.model_id });
  await runSingle();
  const snapshot = useAnalysisStore.getState().activeSnapshot!;
  expect(deleteCustomRadar(saved.radar.model_id, []).ok).toBe(true);
  useAnalysisStore.setState({ radars: [] });
  expect(snapshot.radars[0]!.scan).toEqual({ timeMin: 9, overridden: false, factorySweepDeg: 100 });
});
it("el merge copia y congela scan aun si el llamador lo muta", async () => {
  await runSingle();
  await runSingle();
  const history = useAnalysisStore.getState().history;
  const scan = { timeMin: 8, overridden: true, factorySweepDeg: 150 };
  const source = history[0]!;
  const original = source.snapshot!;
  const mutableSnapshot = { ...original, radars: [{ ...original.radars[0]!, scan }] };
  useAnalysisStore.setState({ history: [{ ...source, snapshot: mutableSnapshot }, history[1]!] });
  expect(useAnalysisStore.getState().setHistorySelection([history[0]!.snapshot!.analysisId!, history[1]!.snapshot!.analysisId!])).toBe(true);
  const frozen = useAnalysisStore.getState().activeSnapshot!.radars[0]!.scan!;
  scan.timeMin = 12;
  expect(frozen.timeMin).toBe(8);
  expect(Object.isFrozen(frozen)).toBe(true);
});
it("cambiar el tiempo durante un LOS impide publicar", async () => {
  let complete!: (job: { job_id: string; status: "PENDING" }) => void;
  vi.mocked(runLOSAnalysis).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const pending = useAnalysisStore.getState().runAnalysis("t");
  useAnalysisStore.getState().setScanTimeOverride(6);
  complete({ job_id: "late", status: "PENDING" });
  await pending; await vi.runAllTimersAsync();
  expect(useAnalysisStore.getState().activeSnapshot).toBeNull();
  expect(useAnalysisStore.getState().history).toHaveLength(0);
});
it("congela cada radar al iniciar la red", async () => {
  useAnalysisStore.setState({ deployedRadars: [
    { id: "a", modelId: "r", position: { x: 1, y: 1, z: 0 }, color: "red", scanTimeMin: 3 },
    { id: "b", modelId: "r", position: { x: 2, y: 2, z: 0 }, color: "blue" },
  ] });
  const pending = useAnalysisStore.getState().runMultiAnalysis("t");
  await vi.runAllTimersAsync(); await pending;
  expect(useAnalysisStore.getState().activeSnapshot?.radars.map(r => r.scan)).toEqual([
    { timeMin: 3, overridden: true, factorySweepDeg: 150 }, { timeMin: 4, overridden: false, factorySweepDeg: 150 },
  ]);
});
