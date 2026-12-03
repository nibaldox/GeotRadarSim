import { useTerrainStore } from "../store/terrainStore";
import { describe, it, expect } from "vitest";
import { generateCSVBlob, ScanExportContextError } from "./exportEngine";
import { captureScanExport, cloneAnalysisSnapshot } from "./exportActions";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";
import type { ScanTimeExport } from "../utils/scanTime";

const snapshot: AnalysisSnapshot = { terrainKey: { terrain_id: "t", epoch: 1 }, analysisId: "a", sourceAnalysisIds: ["a"], generation: 1, radars: [{ radarId: "r", radarModelId: "m", position: { x: 0, y: 0, z: 1 }, overrides: { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null }, scan: { timeMin: 4, overridden: false, factorySweepDeg: 360 } }] };
const result = { grid_rows: 1, grid_cols: 1, resolution: 1, cell_states: new Uint8Array([0]), coverage_pct: null, completeness_pct: 100, visible_area_m2: 0, shadow_zones: [] } as unknown as LOSResponse;
const scan: ScanTimeExport = { generation: 1, sourceAnalysisIds: ["a"], summary: { status: "ok", networkSeconds: 60, slowestIndex: 0, scope: "visible", radars: [{ status: "ok", timeMin: 4, factorySweepDeg: 360, arcDeg: 90, wallSeconds: 60 }] } };
describe("CSV de escaneo", () => {
  it("incluye filas solo cuando se entrega contexto", async () => {
    const csv = await (generateCSVBlob as (...args: any[]) => Blob)(snapshot, result, undefined, scan).text();
    expect(csv).toContain("# Radar Tiempo de escaneo min,4");
    expect(csv).toContain("# Radar Escaneo de la pared s,60.0");
    expect(csv).toContain("# Escaneo de la pared alcance,todo lo visible");
    expect(await generateCSVBlob(snapshot, result).text()).not.toContain("# Radar Tiempo de escaneo min");
  });
  it("redondea minutos a dos decimales sin alterar el valor congelado", async () => {
    const value = 0.1 + 0.2;
    const context = { ...scan, summary: { ...scan.summary, radars: [{ ...scan.summary.radars[0]!, timeMin: value }] } };
    const csv = await generateCSVBlob(snapshot, result, undefined, context).text();
    expect(csv).toContain("# Radar Tiempo de escaneo min,0.3\n");
    expect(context.summary.radars[0]!.timeMin).toBe(value);
  });
  it("el respaldo no atribuye origen cuando el tiempo es sin datos", async () => {
    const context = captureScanExport(snapshot, result)!;
    expect(context.summary.radars[0]!.timeMin).toBeNull();
    const csv = await generateCSVBlob(snapshot, result, undefined, context).text();
    expect(csv).toContain("# Radar Tiempo de escaneo origen,Sin datos");
  });
  it("preserva dos decimales del arco y omite la red para un radar", async () => {
    const csv = await generateCSVBlob(snapshot, result, undefined, scan).text();
    expect(csv).toContain("# Radar Arco de la pared grados,90.00");
    expect(csv).not.toContain("# Escaneo de la red s,");
  });
  it("expresa la ausencia de celdas visibles por radar y red", async () => {
    const two = { ...snapshot, sourceAnalysisIds: ["a", "b"], radars: [snapshot.radars[0]!, snapshot.radars[0]!] };
    const missing = { status: "no-visible" as const, timeMin: 4, factorySweepDeg: 360, arcDeg: null, wallSeconds: null };
    const context: ScanTimeExport = { ...scan, sourceAnalysisIds: ["a", "b"], summary: { ...scan.summary, status: "no-visible", networkSeconds: null, radars: [missing, missing] } };
    const csv = await generateCSVBlob(two, result, undefined, context).text();
    expect(csv).toContain("# Radar 1 Arco de la pared grados,Sin celdas visibles");
    expect(csv).toContain("# Radar 2 Escaneo de la pared s,Sin celdas visibles");
    expect(csv).toContain("# Escaneo de la red s,Sin celdas visibles");
  });
  it("rechaza generación, ids, orden y cantidad distintos", () => {
    const two = { ...snapshot, sourceAnalysisIds: ["a", "b"], radars: [snapshot.radars[0]!, snapshot.radars[0]!] };
    const context = { ...scan, sourceAnalysisIds: ["a", "b"], summary: { ...scan.summary, radars: [scan.summary.radars[0]!, scan.summary.radars[0]!] } };
    for (const bad of [{ ...context, generation: 2 }, { ...context, sourceAnalysisIds: ["a", "x"] }, { ...context, sourceAnalysisIds: ["b", "a"] }, { ...context, sourceAnalysisIds: ["a"] }, { ...context, summary: { ...context.summary, radars: [context.summary.radars[0]!] } }]) {
      expect(() => generateCSVBlob(two, result, undefined, bad)).toThrow(ScanExportContextError);
    }
  });
  it("serializa ajuste, área, red y valores no finitos sin NaN", async () => {
    const radar = { ...snapshot.radars[0]!, scan: { timeMin: 5, overridden: true, factorySweepDeg: 150 } };
    const two = { ...snapshot, sourceAnalysisIds: ["a", "b"], radars: [snapshot.radars[0]!, radar] };
    const bad = { ...scan.summary.radars[0]!, timeMin: Infinity, factorySweepDeg: NaN, arcDeg: NaN, wallSeconds: Infinity };
    const context: ScanTimeExport = { ...scan, sourceAnalysisIds: ["a", "b"], summary: { ...scan.summary, scope: "aoi", networkSeconds: Infinity, radars: [scan.summary.radars[0]!, bad] } };
    const csv = await generateCSVBlob(two, result, undefined, context).text();
    for (const row of ["# Radar 1 Tiempo de escaneo origen,perfil", "# Radar 2 Tiempo de escaneo origen,Sin datos", "# Radar 2 Tiempo de escaneo min,Sin datos", "# Radar 2 Barrido de fábrica grados,Sin datos", "# Radar 2 Arco de la pared grados,Sin datos", "# Radar 2 Escaneo de la pared s,Sin datos", "# Escaneo de la pared alcance,área a monitorear", "# Escaneo de la red s,Sin datos"]) expect(csv).toContain(row);
    expect(csv).not.toMatch(/NaN|Infinity/);
    expect(csv.indexOf("# Escaneo de la red s")).toBeLessThan(csv.indexOf("row,col,"));
  });
  it("omite el contexto y las filas para un snapshot legado", async () => {
    const legacy = { ...snapshot, radars: [{ ...snapshot.radars[0]!, scan: undefined }] };
    const captured = captureScanExport(legacy, result);
    expect(captured).toBeUndefined();
    const csv = await generateCSVBlob(legacy, result, undefined, captured).text();
    expect(csv).not.toContain("Tiempo de escaneo");
    expect(csv).not.toContain("Escaneo de la pared");
  });
  it("retiene filas sin datos para un radar legado en un snapshot mixto", async () => {
    const mixed = { ...snapshot, sourceAnalysisIds: ["a", "b"], radars: [snapshot.radars[0]!, { ...snapshot.radars[0]!, scan: undefined }] };
    const captured = captureScanExport(mixed, result);
    expect(captured).toBeDefined();
    const csv = await generateCSVBlob(mixed, result, undefined, captured).text();
    expect(csv).toContain("# Radar 2 Tiempo de escaneo origen,Sin datos");
    expect(csv).toContain("# Radar 2 Escaneo de la pared s,Sin datos");
  });
  it("mantiene contexto unavailable para scan con terreno vencido", async () => {
    useTerrainStore.setState({ terrainKey: { terrain_id: "t", epoch: 2 }, grid: [[0]], metadata: { terrain_id: "t", bounds: { min_x: 0, min_y: 0, min_z: 0, max_x: 0, max_y: 0, max_z: 0 }, resolution: 1, grid_rows: 1, grid_cols: 1 } } as never);
    const captured = captureScanExport(snapshot, result);
    expect(captured?.summary.status).toBe("unavailable");
    const csv = await generateCSVBlob(snapshot, result, undefined, captured).text();
    expect(csv).toContain("# Radar Escaneo de la pared s,Sin datos");
  });
  it("copia scan y no lanza si el terreno no se resuelve", () => {
    const clone = cloneAnalysisSnapshot(snapshot);
    expect(clone.radars[0]!.scan).toEqual(snapshot.radars[0]!.scan);
    expect(clone.radars[0]!.scan).not.toBe(snapshot.radars[0]!.scan);
    expect(captureScanExport(snapshot, result)?.summary.status).toBe("unavailable");
  });
});
