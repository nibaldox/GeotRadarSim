import { describe, expect, it } from "vitest";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";
import type { ScanTimeExport } from "../utils/scanTime";
import { cloneAnalysisSnapshot } from "./exportActions";
import { attachRadarModelNames, generateCSVBlob, generatePDFBlob } from "./exportEngine";

const radar = { radarId: "groundprobe", radarModelId: "m", position: { x: 0, y: 0, z: 1 }, overrides: { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null }, scan: { timeMin: 4, overridden: false, factorySweepDeg: 360 } };
const snap: AnalysisSnapshot = { terrainKey: { terrain_id: "t", epoch: 1 }, analysisId: null, sourceAnalysisIds: ["a3", "a1"], generation: 1, radars: [{ ...radar, identity: { number: 3, color: "#44ff88" } }, { ...radar, identity: { number: 1, color: "#ff4444" } }] };
const result = { grid_rows: 1, grid_cols: 1, resolution: 1, cell_states: new Uint8Array([0]), coverage_pct: null, completeness_pct: 100, visible_area_m2: 0, shadow_zones: [] } as unknown as LOSResponse;
const oneScan = { status: "ok" as const, timeMin: 4, factorySweepDeg: 360, arcDeg: 90, wallSeconds: 60 };
const scan: ScanTimeExport = { generation: 1, sourceAnalysisIds: ["a3", "a1"], summary: { status: "ok", networkSeconds: 60, slowestIndex: 0, scope: "visible", radars: [oneScan, oneScan] } };
const pdfText = async (blob: Blob) => (new TextDecoder("latin1").decode(await blob.arrayBuffer()))
  .replace(/\\([0-7]{1,3})/g, (_match, octal: string) => String.fromCharCode(parseInt(octal, 8)));

describe("identidad en exportación", () => {
  it("el clon tolera un getter de identidad que lanza", () => {
    const broken = { ...radar, get identity(): never { throw new Error("getter"); } };
    expect(cloneAnalysisSnapshot({ ...snap, radars: [broken] }).radars[0]!.identity).toBeUndefined();
  });
  it.each([NaN, 3])("CSV con número inválido o repetido %s usa legado", async number => {
    const invalid = { ...snap, radars: [snap.radars[0]!, { ...snap.radars[1]!, identity: { number, color: "#ff4444" } }] };
    const csv = await generateCSVBlob(cloneAnalysisSnapshot(invalid), result).text();
    expect(csv).toContain("# Radar 1 Model,m");
    expect(csv).toContain("# Radar 2 Model,m");
    expect(csv).not.toContain("# Radar 3 Model");
  });
  it("conserva identidad en clon independiente", () => {
    const clone = cloneAnalysisSnapshot(snap);
    expect(clone.radars[0]!.identity).toEqual(snap.radars[0]!.identity);
    expect(clone.radars[0]!.identity).not.toBe(snap.radars[0]!.identity);
  });
  it("usa los números congelados en CSV y PDF técnico", async () => {
    const asymmetric = { ...snap, radars: [
      { ...snap.radars[0]!, radarModelId: "m3", position: { x: 3, y: 6, z: 9 }, scan: { ...radar.scan, timeMin: 7 } },
      { ...snap.radars[1]!, radarModelId: "m1", position: { x: 1, y: 2, z: 4 }, scan: { ...radar.scan, timeMin: 4 } },
    ] };
    const clone = cloneAnalysisSnapshot(asymmetric);
    const csv = await generateCSVBlob(clone, result, undefined, { ...scan, summary: { ...scan.summary, radars: [{ ...oneScan, timeMin: 7 }, oneScan] } }).text();
    expect(csv).toContain("# Radar 3 Model,m3");
    expect(csv).toContain("# Radar 1 Model,m1");
    expect(csv.indexOf("# Radar 3 Model,m3")).toBeLessThan(csv.indexOf("# Radar 1 Model,m1"));
    expect(csv).toContain("# Radar 3 Tiempo de escaneo min,7");
    expect(csv).toContain("# Radar 1 Tiempo de escaneo min,4");
    attachRadarModelNames(clone, ["Perfil tres", "Perfil uno"]);
    const pdf = await pdfText(generatePDFBlob(clone, result));
    expect(pdf).toContain("Radar 3 \xB7 Modelo: Perfil tres");
    expect(pdf).toContain("Radar 1 \xB7 Modelo: Perfil uno");
    expect(pdf.indexOf("Radar 3 \xB7 Modelo")).toBeLessThan(pdf.indexOf("Radar 1 \xB7 Modelo"));
  });
  it("incluye número para un solo radar", async () => {
    const single = { ...snap, sourceAnalysisIds: ["a4"], radars: [{ ...radar, identity: { number: 4, color: "#ffaa00" } }] };
    expect(await generateCSVBlob(single, result).text()).toContain("# Radar 4 Model,m");
    expect(await pdfText(generatePDFBlob(single, result))).toContain("Radar 4 \xB7 Modelo: Sin datos");
  });
  it("usa nombres legados en toda unión mixta", async () => {
    const mixed = { ...snap, radars: [snap.radars[0]!, radar] };
    const csv = await generateCSVBlob(mixed, result, undefined, scan).text();
    expect(csv).toContain("# Radar 1 Model,m");
    expect(csv).toContain("# Radar 2 Tiempo de escaneo min,4");
    expect(csv).not.toContain("# Radar 3 Model");
    const pdf = await pdfText(generatePDFBlob(mixed, result));
    expect(pdf).toContain("Radar 1 \xB7 Modelo: Sin datos");
    expect(pdf).toContain("Radar 2 \xB7 Modelo: Sin datos");
  });
});
