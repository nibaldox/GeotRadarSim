import { describe, it, expect } from "vitest";
import { reportFixture2, reportFixture3 } from "./fixtures";
import { generateManagementReportPdf } from "./reportPdf";
import { buildReportModel } from "./reportModel";
import type { ReportInputs } from "./reportModel";
import { mergeResults } from "../store/analysisStore";
import { radarScanTime, scanGridFromMetadata, formatRadarScan, formatScanDuration } from "../utils/scanTime";
import { aoiMaskForGrid } from "../utils/aoi";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";

function inputs(count: number): ReportInputs {
  const f = reportFixture3(), t = f.terrain;
  const key = { terrain_id: t.terrainId, epoch: t.epoch };
  const overrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
  const radars = f.radars.slice(0, count).map(r => ({ radarId: r.radarId, radarModelId: r.modelId, position: r.position, overrides, scan: { timeMin: 4, overridden: false, factorySweepDeg: 360 } }));
  const results: LOSResponse[] = f.radars.slice(0, count).map(r => ({ cell_states: r.cellStates, grid_rows: t.rows, grid_cols: t.cols, resolution: t.resolution, shadow_grid: [], coverage_polygon: [], coverage_pct: r.metrics.visiblePct, completeness_pct: 100, visible_area_m2: r.metrics.visibleAreaM2, shadow_zones: [], flat_quality_grid: r.qualityValues!, quality_model: "geometric-v2" } as unknown as LOSResponse));
  const snapshot: AnalysisSnapshot = { terrainKey: key, analysisId: count === 1 ? "a0" : null, sourceAnalysisIds: radars.map((_, i) => `a${i}`), generation: 1, radars };
  const deployed = radars.map((r, i) => ({ id: r.radarId, modelId: r.radarModelId, position: r.position, color: f.radars[i]!.color, result: results[i]! }));
  return { snapshot, result: count === 1 ? results[0]! : mergeResults(results), source: { kind: "multi", deployed }, terrainKey: key, metadata: { terrain_id: t.terrainId, grid_rows: t.rows, grid_cols: t.cols, resolution: t.resolution, bounds: t.bounds }, grid: Array.from({ length: t.rows }, (_, row) => Array.from(t.elevations.slice(row * t.cols, (row + 1) * t.cols))), policy: f.policy, metric: f.metric, catalog: [], aoi: null };
}

describe("escaneo en el informe", () => {
  it.each([1, 2])("calcula con el LOS validado para %i radares", count => {
    const input = inputs(count), model = buildReportModel(input);
    if (input.source.kind !== "multi") throw new Error("source");
    model.radars.forEach((r, i) => expect(r.scan).toEqual(radarScanTime(input.snapshot.radars[i]!, input.source.kind === "multi" ? input.source.deployed[i]!.result : null, scanGridFromMetadata(input.metadata), null)));
    expect(model.scan.networkSeconds).toBe(Math.max(...model.radars.map(r => r.scan.wallSeconds!)));
  });
  it("usa para el escaneo la misma máscara del área", () => {
    const base = inputs(2), f = reportFixture3();
    const input: ReportInputs = { ...base, aoi: { polygon: { vertices: f.aoi!.vertices }, terrainKey: base.terrainKey } };
    const mask = aoiMaskForGrid({ grid: input.grid, bounds: input.metadata.bounds, resolution: input.metadata.resolution }, input.aoi!.polygon);
    const model = buildReportModel(input);
    if (input.source.kind !== "multi") throw new Error("source");
    const deployed = input.source.deployed;
    model.radars.forEach((r, i) => expect(r.scan).toEqual(radarScanTime(input.snapshot.radars[i]!, deployed[i]!.result, scanGridFromMetadata(input.metadata), mask)));
    expect(model.scan.scope).toBe("aoi");
  });
  it("rechaza un scan distinto al de la entrada histórica", () => {
    const input = inputs(1), radar = input.snapshot.radars[0]!;
    const historical = { ...input.snapshot, radars: [{ ...radar, scan: { ...radar.scan!, timeMin: 5 } }] };
    const entry = { snapshot: historical, result: input.result, terrain_id: input.terrainKey.terrain_id, terrain_epoch: input.terrainKey.epoch };
    const spoof = { ...input, source: { kind: "history", entries: [entry] } } as unknown as ReportInputs;
    expect(() => buildReportModel(spoof)).toThrowError(expect.objectContaining({ code: "MISMATCHED_RADAR_RESULT" }));
  });
  it("rechaza tiempos distintos de la red desplegada", () => {
    const input = inputs(1);
    if (input.source.kind !== "multi") throw new Error("source");
    input.source.deployed[0]!.scanTimeMin = 3;
    expect(() => buildReportModel(input)).toThrowError(expect.objectContaining({ code: "MISMATCHED_RADAR_RESULT" }));
  });
  it.each(["overridden", "factorySweepDeg", "missing"] as const)("rechaza historial con scan alterado: %s", field => {
    const input = inputs(1), radar = input.snapshot.radars[0]!;
    const changed = field === "missing" ? undefined : { ...radar.scan!, [field]: field === "overridden" ? true : 150 };
    const historical = { ...input.snapshot, radars: [{ ...radar, scan: changed }] };
    const entry = { snapshot: historical, result: input.result, terrain_id: input.terrainKey.terrain_id, terrain_epoch: input.terrainKey.epoch };
    const spoof = { ...input, source: { kind: "history", entries: [entry] } } as unknown as ReportInputs;
    expect(() => buildReportModel(spoof)).toThrowError(expect.objectContaining({ code: "MISMATCHED_RADAR_RESULT" }));
  });
  it("el PDF muestra los valores individuales, de red y las unidades correctas", async () => {
    const model = reportFixture2();
    const bytes = new Uint8Array(await generateManagementReportPdf(model).arrayBuffer());
    let text = ""; for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    const count = (s: string) => text.split(s).length - 1;
    const slow = model.scan.slowestIndex!;
    model.radars.forEach((r, i) => {
      const value = formatRadarScan(r.scan);
      expect(text).toContain(`(${value} \\(arco de`);
      expect(count(`(${value}) Tj`)).toBe(i === slow ? 2 : 1);
    });
    expect(formatScanDuration(model.scan.networkSeconds)).toBe(formatRadarScan(model.radars[slow]!.scan));
    expect(text).toContain(`${formatScanDuration(240)} por barrido de 360`);
  });
  it("representa legado sin scan como no disponible", () => {
    const input = inputs(1), radar = input.snapshot.radars[0]!;
    const legacy = { ...input, snapshot: { ...input.snapshot, radars: [{ ...radar, scan: undefined }] } };
    expect(buildReportModel(legacy).radars[0]!.scan.status).toBe("unavailable");
  });
  it("el fixture de dos radares calcula su unión con solo dos contribuyentes", () => {
    const fixture = reportFixture2();
    expect(fixture.radars).toHaveLength(2);
    fixture.union!.visibleCount.forEach((count, i) => expect(count).toBe(fixture.radars.filter(r => r.cellStates[i] === 5).length));
  });
  it.each(["aoi", "visible"] as const)("declara el alcance %s en la definición y por radar", async scope => {
    const model = reportFixture2();
    model.scan.scope = scope;
    const bytes = new Uint8Array(await generateManagementReportPdf(model).arrayBuffer());
    let text = ""; for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    const normalized = [...text.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(m => m[1]!.replace(/\\([()\\])/g, "$1")).join(" ").replace(/\s+/g, " ");
    const label = scope === "aoi" ? "dentro del área a monitorear" : "todo lo visible";
    expect(normalized.split(`Escaneo de la pared (${label})`).length - 1).toBe(2);
    expect(normalized).toContain(`arco de azimut ${scope === "aoi" ? label : "de todo lo visible"}`);
  });
  it("muestra la columna, el detalle individual y la red", async () => {
    const bytes = new Uint8Array(await generateManagementReportPdf(reportFixture3()).arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    expect(text).toContain("Escaneo de la pared");
    expect(text).toContain("Tiempo de escaneo");
    expect(text).toContain("Escaneo de la red");
  });
});
