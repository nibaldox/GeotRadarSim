import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAnalysisStore } from "./analysisStore";
import { getLOSJob, runLOSAnalysis } from "../services/api";
import type { LOSResponse } from "../types/api";

vi.mock("../services/api", () => ({ selectLOSBatchConcurrency: (requests: unknown[]) => requests.length, runLOSAnalysis: vi.fn(), getLOSJob: vi.fn(), listRadars: vi.fn(), releaseLOSJob: vi.fn(), cancelLOSAnalysis: vi.fn() }));

const result: LOSResponse = { shadow_grid: [[false]], cell_states: new Uint8Array([5]), grid_rows: 1, grid_cols: 1, resolution: 1, coverage_polygon: [], coverage_pct: 100, completeness_pct: 100, visible_area_m2: 1, shadow_zones: [] };
const colors = ["#ff4444", "#44aaff", "#44ff88", "#ffaa00", "#cc44ff", "#ff88cc", "#00ffcc", "#ffff44", "#008877", "#777700"];
let id: number;
const identities = () => useAnalysisStore.getState().history.map(e => e.snapshot?.radars[0]?.identity);
async function publish(terrain = "A") {
  const run = useAnalysisStore.getState().runAnalysis(terrain);
  await run;
  await vi.runAllTimersAsync();
}
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); id = 0;
  useAnalysisStore.setState({ history: [], terrainKey: null, terrainTransitioning: false, selectedRadarId: "radar", radarPosition: { x: 1, y: 1, z: 1 }, deployedRadars: [], radars: [], rangeMinOverride: null, rangeMaxOverride: null, elMinOverride: null, elMaxOverride: null, azCenterOverride: null, azWidthOverride: null, scanTimeOverride: null });
  vi.mocked(runLOSAnalysis).mockImplementation(async () => ({ job_id: `job-${++id}`, status: "PENDING" }));
  vi.mocked(getLOSJob).mockImplementation(async job_id => ({ job_id, status: "COMPLETED", created_at: "now", result }));
});
afterEach(() => vi.useRealTimers());

describe("identidad del historial", () => {
  it("asigna 1, 2 y 3; conserva las anteriores al agregar y quitar la del medio", async () => {
    await publish(); await publish(); await publish();
    expect(identities()).toEqual([2, 1, 0].map(i => ({ number: i + 1, color: colors[i] })));
    const before = identities(); await publish();
    expect(identities().slice(1)).toEqual(before);
    useAnalysisStore.getState().toggleHistoryEntrySelection(2);
    expect(identities().slice(1)).toEqual(before);
    useAnalysisStore.getState().removeHistoryEntry(2);
    await publish();
    expect(identities()[0]).toEqual({ number: 5, color: colors[1] });
    expect(identities().slice(1)).toEqual([ { number: 4, color: colors[3] }, { number: 3, color: colors[2] }, { number: 1, color: colors[0] } ]);
  });
  it("no reutiliza el número de la entrada más nueva eliminada", async () => {
    await publish(); await publish(); useAnalysisStore.getState().removeHistoryEntry(0); await publish();
    expect(identities()[0]?.number).toBe(3);
  });
  it("once publicaciones conservan diez colores y reutilizan el expulsado", async () => {
    for (let i = 0; i < 11; i++) await publish();
    expect(identities()).toHaveLength(10);
    expect(new Set(identities().map(x => x?.color)).size).toBe(10);
    expect(identities()[0]).toEqual({ number: 11, color: colors[0] });
  });
  it("reinicia al vaciar el historial y al cambiar de terreno", async () => {
    await publish(); await publish(); useAnalysisStore.getState().clearHistory(); await publish();
    expect(identities()[0]?.number).toBe(1);
    await publish();
    expect(identities().map(x => x?.number)).toEqual([2, 1]);
    useAnalysisStore.getState().beginTerrainTransition();
    useAnalysisStore.getState().activateTerrain({ terrain_id: "B", epoch: 2 });
    useAnalysisStore.getState().setRadarPosition({ x: 2, y: 2, z: 2 }); await publish("B");
    expect(identities()[0]?.number).toBe(1);
  });
  it("descarta entradas de otro terreno antes de asignar", async () => {
    await publish();
    useAnalysisStore.setState({ history: useAnalysisStore.getState().history.map(e => ({ ...e, terrain_id: "other" })) });
    await publish(); expect(identities()).toEqual([{ number: 1, color: colors[0] }]);
  });
  it("una publicación invalidada durante el sondeo no consume número", async () => {
    await publish();
    let resolve!: (value: Awaited<ReturnType<typeof getLOSJob>>) => void;
    vi.mocked(getLOSJob).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    await useAnalysisStore.getState().runAnalysis("A");
    await vi.advanceTimersByTimeAsync(1000);
    useAnalysisStore.getState().setRadarPosition({ x: 2, y: 2, z: 2 });
    resolve({ job_id: "job-2", status: "COMPLETED", created_at: "now", result });
    await Promise.resolve(); await publish();
    expect(identities().map(x => x?.number)).toEqual([2, 1]);
  });
  it("el guard interno descarta una invalidación posterior al chequeo externo sin consumir número", async () => {
    await publish();
    let fired = false;
    vi.mocked(getLOSJob).mockImplementationOnce(async job_id => {
      const response = { job_id, status: "COMPLETED", created_at: "now" };
      Object.defineProperty(response, "result", { get() {
        if (!fired) { fired = true; useAnalysisStore.getState().setRadarPosition({ x: 2, y: 2, z: 2 }); }
        return result;
      } });
      return response as Awaited<ReturnType<typeof getLOSJob>>;
    });
    await publish();
    expect(fired).toBe(true);
    expect(identities().map(x => x?.number)).toEqual([1]);
    await publish();
    expect(identities().map(x => x?.number)).toEqual([2, 1]);
  });
  it("no consume número si construir la entrada falla", async () => {
    await publish();
    const hostile = { ...result };
    Object.defineProperty(hostile, "coverage_pct", { get() { throw new Error("resultado hostil"); } });
    vi.mocked(getLOSJob).mockImplementationOnce(async job_id => ({ job_id, status: "COMPLETED", created_at: "now", result: hostile }));
    await publish();
    expect(useAnalysisStore.getState()).toMatchObject({ loading: false, error: "resultado hostil" });
    expect(identities().map(x => x?.number)).toEqual([1]);
    await publish();
    expect(identities().map(x => x?.number)).toEqual([2, 1]);
  });
  it("congela identidades y las preserva en la unión en orden del historial", async () => {
    await publish(); await publish(); await publish();
    const history = useAnalysisStore.getState().history;
    const ids = [history[0]!.snapshot!.analysisId!, history[2]!.snapshot!.analysisId!];
    expect(useAnalysisStore.getState().setHistorySelection(ids)).toBe(true);
    const radars = useAnalysisStore.getState().activeSnapshot!.radars;
    expect(radars.map(r => r.identity)).toEqual([identities()[0], identities()[2]]);
    expect(radars.map(r => Object.isFrozen(r.identity))).toEqual([true, true]);
    expect(history.every(e => Object.isFrozen(e.snapshot!.radars[0]!.identity))).toBe(true);
  });
  it("la red desplegada conserva snapshots sin identidad", async () => {
    useAnalysisStore.getState().deployCurrentRadar();
    const run = useAnalysisStore.getState().runMultiAnalysis("A");
    await vi.runAllTimersAsync(); await run;
    expect(useAnalysisStore.getState().activeSnapshot?.radars).toHaveLength(1);
    expect(useAnalysisStore.getState().activeSnapshot!.radars[0]).not.toHaveProperty("identity");
  });
});
