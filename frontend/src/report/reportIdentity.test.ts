import { afterEach, describe, expect, it } from "vitest";
import { mergeResults, useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry, DeployedRadar } from "../store/analysisStore";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";
import { LOSCellState } from "../types/api";
import { reportFixture3 } from "./fixtures";
import { buildReportModel, reportStateSignature } from "./reportModel";
import type { ReportInputs } from "./reportModel";
import { ReportError } from "./types";

const fixture = reportFixture3();
const key = { terrain_id: "identity", epoch: 1 };
const override = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
function setup(): ReportInputs {
  const { rows, cols, resolution, bounds, elevations } = fixture.terrain;
  const entries: HistoryEntry[] = [3, 1].map((number, i) => {
    const r = fixture.radars[i]!;
    const result: LOSResponse = { shadow_grid: Array.from({ length: rows }, () => Array(cols).fill(false)), cell_states: r.cellStates.slice(), grid_rows: rows, grid_cols: cols, resolution, coverage_polygon: [], coverage_pct: 50, completeness_pct: 100, visible_area_m2: [...r.cellStates].filter(v => v === LOSCellState.VISIBLE).length * resolution ** 2, shadow_zones: [], flat_quality_grid: r.qualityValues!.slice(), quality_model: "geometric-v2" };
    const radar = { radarId: `r${number}`, radarModelId: "model", position: { ...r.position }, overrides: override, identity: { number, color: number === 3 ? "#44ff88" : "#ff4444" } };
    const snapshot: AnalysisSnapshot = { terrainKey: key, analysisId: `a${number}`, sourceAnalysisIds: [`a${number}`], generation: 1, radars: [radar] };
    return { position: radar.position, coveragePct: 50, timestamp: "12:00", result, radarId: radar.radarId, selected: true, terrain_id: key.terrain_id, terrain_epoch: key.epoch, snapshot };
  });
  const snapshot: AnalysisSnapshot = { terrainKey: key, analysisId: null, sourceAnalysisIds: ["a3", "a1"], generation: 1, radars: entries.map(e => ({ ...e.snapshot!.radars[0]!, identity: { ...e.snapshot!.radars[0]!.identity! } })) };
  return { snapshot, result: mergeResults(entries.map(e => e.result)), source: { kind: "history", entries }, terrainKey: key, metadata: { terrain_id: key.terrain_id, grid_rows: rows, grid_cols: cols, resolution, bounds }, grid: Array.from({ length: rows }, (_, row) => Array.from(elevations.slice(row * cols, (row + 1) * cols))), policy: { mediumMin: 0.3, highMin: 0.7 }, metric: "INCIDENCE", catalog: [], aoi: null };
}
const history = (inputs: ReportInputs) => inputs.source.kind === "history" ? inputs.source.entries : [];

describe("identidad del informe", () => {
  afterEach(() => useAnalysisStore.getState().clearHistory());
  it("respeta orden, etiquetas y colores y compara copias por valor", () => {
    const model = buildReportModel(setup());
    expect(model.radars.map(r => r.label)).toEqual(["Radar 3", "Radar 1"]);
    expect(model.radars.map(r => r.color)).toEqual(["#44ff88", "#ff4444"]);
  });
  it("identifica el resultado faltante por su etiqueta", () => {
    const inputs = setup();
    expect(() => buildReportModel({ ...inputs, source: { kind: "history", entries: [history(inputs)[0]!] } })).toThrow(/Falta el resultado individual del Radar 1/);
  });
  it.each([{ number: 2, color: "#ff4444" }, { number: 1, color: "#44aaff" }])("rechaza identidad diferente por valor: %o", identity => {
    const inputs = setup(), entries = history(inputs), entry = entries[1]!;
    const altered = { ...entry, snapshot: { ...entry.snapshot!, radars: [{ ...entry.snapshot!.radars[0]!, identity }] } };
    try { buildReportModel({ ...inputs, source: { kind: "history", entries: [entries[0]!, altered] } }); throw new Error("esperaba rechazo"); }
    catch (e) { expect(e).toBeInstanceOf(ReportError); expect((e as ReportError).code).toBe("MISMATCHED_RADAR_RESULT"); expect((e as Error).message).toContain("Radar 1"); }
  });
  it("conserva nombre posicional y color desplegado en la red", () => {
    const inputs = setup();
    const deployed: DeployedRadar[] = inputs.snapshot.radars.map((r, i) => ({ id: r.radarId, modelId: r.radarModelId, position: r.position, color: i ? "#123456" : "#654321", result: history(inputs)[i]!.result }));
    const snapshot = { ...inputs.snapshot, radars: inputs.snapshot.radars.map(({ identity: _identity, ...r }) => r) };
    const model = buildReportModel({ ...inputs, snapshot, source: { kind: "multi", deployed } });
    expect(model.radars.map(r => r.label)).toEqual(["Radar 1", "Radar 2"]);
    expect(model.radars.map(r => r.color)).toEqual(["#654321", "#123456"]);
  });
  it("incluye número del historial en la firma", () => {
    const inputs = setup(), entries = history(inputs), first = entries[0]!;
    useAnalysisStore.setState({ history: [...entries] });
    const before = reportStateSignature();
    useAnalysisStore.setState({ history: [{ ...first, snapshot: { ...first.snapshot!, radars: [{ ...first.snapshot!.radars[0]!, identity: { number: 7, color: "#44ff88" } }] } }, entries[1]!] });
    expect(reportStateSignature()).not.toBe(before);
  });
  it("la firma no lanza con una entrada cuyo snapshot no trae radares", () => {
    useAnalysisStore.setState({ history: [{ selected: true, snapshot: { analysisId: "x", sourceAnalysisIds: ["x"] } } as never] });
    expect(() => reportStateSignature()).not.toThrow();
    expect(JSON.parse(reportStateSignature()).history[0].identity).toBeNull();
  });
});
