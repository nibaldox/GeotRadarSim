/**
 * R1 · el PDF técnico escribe todo texto variable en WinAnsi (la tipografía estándar de jsPDF): un nombre de perfil con
 * CJK, emoji, «≥» o «→», o un «Generado» con U+202F, no deja bytes sin glifo. R2 · la resolución sale una sola vez.
 * Solo datos sintéticos.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { generatePDFBlob } from "./exportEngine";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";

const NONE = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const NAME = "Radar 测试 📡 ≥ → pared";
const TERRAIN_ID = "sample-pit-2-import-0";

const snapshot = (): AnalysisSnapshot => ({
  terrainKey: { terrain_id: TERRAIN_ID, epoch: 1 }, analysisId: "los-job-1", sourceAnalysisIds: ["los-job-1"],
  generation: 1,
  radars: [{ radarId: "radar-interno-1", radarModelId: "custom-radar-abc123", position: { x: 1, y: 2, z: 3 },
    overrides: NONE }],
});
const result = (resolution = 2): LOSResponse => ({
  shadow_grid: [[false, false, false], [true, false, false]], cell_states: new Uint8Array([5, 5, 5, 4, 0, 1]),
  grid_rows: 2, grid_cols: 3, resolution, coverage_polygon: [], coverage_pct: 80, completeness_pct: 82.5,
  visible_area_m2: 12, shadow_zones: [{ zone_id: 1, cell_count: 1 }], quality_grid: [[0, 0.5, 0], [0, 0, 0]],
  flat_quality_grid: new Float32Array([0, 0.5, NaN, -1, -1, -1]),
  flat_projection_grid: new Float32Array([NaN, 0.8, 0.25, NaN, NaN, NaN]), quality_model: "geometric-v2",
});

/** Operandos crudos (bytes como Latin-1, con escapes resueltos) de cada operador de texto `(...) Tj`. */
async function textOperands(blob: Blob): Promise<string[]> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  const found: string[] = [];
  const pattern = /\(((?:\\.|[^\\()])*)\) Tj/gs;
  for (let match = pattern.exec(raw); match; match = pattern.exec(raw)) {
    const fromOctal = (_all: string, octal: string): string => String.fromCharCode(parseInt(octal, 8));
    const octals = match[1]!.replace(/\\([0-7]{1,3})/g, fromOctal);
    found.push(octals.replace(/\\(.)/gs, "$1"));
  }
  return found;
}
// Bytes sin glifo en WinAnsi: controles, DEL y los cinco huecos de CP1252.
const outsideWinAnsi = (text: string): boolean => /[\x00-\x1f\x7f\x81\x8d\x8f\x90\x9d]/.test(text);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("R1 · PDF técnico en WinAnsi", () => {
  it("un nombre de perfil con CJK, emoji, «≥» y «→» no deja operadores fuera de WinAnsi", async () => {
    const operands = await textOperands(generatePDFBlob(snapshot(), result(), undefined, [NAME]));
    expect(operands.length).toBeGreaterThan(10);
    expect(operands.filter(outsideWinAnsi)).toEqual([]);
    expect(operands).toContain("Radar \xB7 Modelo: Radar ?? ? >= -> pared");
  });

  it("el control con un nombre ASCII queda intacto", async () => {
    const operands = await textOperands(generatePDFBlob(snapshot(), result(), undefined, ["Perfil A"]));
    expect(operands.filter(outsideWinAnsi)).toEqual([]);
    expect(operands).toContain("Radar \xB7 Modelo: Perfil A");
  });

  it("el nombre se pasa a WinAnsi antes de recortarlo: un emoji no se parte por la mitad", async () => {
    const operands = await textOperands(generatePDFBlob(snapshot(), result(), undefined, ["📡".repeat(40)]));
    expect(operands.filter(outsideWinAnsi)).toEqual([]);
    expect(operands).toContain(`Radar \xB7 Modelo: ${"?".repeat(40)}`);
  });

  it("«Generado» con U+202F (hora local de algunas regiones) sale con un espacio normal", async () => {
    vi.spyOn(Date.prototype, "toLocaleString").mockReturnValue("10/12/2026, 6:08:05\u202Fp.\u00A0m.");
    const operands = await textOperands(generatePDFBlob(snapshot(), result(), undefined, ["Perfil A"]));
    expect(operands.filter(outsideWinAnsi)).toEqual([]);
    expect(operands).toContain("Generado: 10/12/2026, 6:08:05 p.\xA0m.");
  });

  it("el modelo de calidad de un resultado sin contexto también pasa por WinAnsi", async () => {
    const losResult = { ...result(), quality_model: "modelo ≥ 测试" } as unknown as LOSResponse;
    const operands = await textOperands(generatePDFBlob(snapshot(), losResult, undefined, ["Perfil A"]));
    expect(operands.filter(outsideWinAnsi)).toEqual([]);
    expect(operands).toContain("Modelo de calidad: modelo >= ??");
  });
});

describe("R2 · la resolución sale una sola vez", () => {
  it("la línea del terreno trae solo la malla; la fila «Resolución» no cambia", async () => {
    const operands = await textOperands(generatePDFBlob(snapshot(), result(2.25), undefined, ["Perfil A"]));
    expect(operands).toContain("Terreno: malla 3 \xD7 2 celdas");
    expect(operands.filter((text) => /^Terreno: malla/.test(text))).toHaveLength(1);
    expect(operands).toContain("2.25 m");
    expect(operands.some((text) => /2,3 m/.test(text))).toBe(false);
  });

  it("con resolución no finita no aparece «celdas de Sin datos m»", async () => {
    const operands = await textOperands(generatePDFBlob(snapshot(), result(NaN), undefined, ["Perfil A"]));
    expect(operands).toContain("Terreno: malla 3 \xD7 2 celdas");
    expect(operands.some((text) => /celdas de/.test(text))).toBe(false);
    expect(operands.some((text) => /Sin datos m/.test(text))).toBe(false);
  });
});
