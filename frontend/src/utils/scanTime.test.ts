import "./scanTimeCoverage.test";
import { describe, expect, it } from "vitest";
import { formatScanDuration, isValidScanTimeMin, wallArcDeg, freezeRadarScan, radarScanTime, summarizeScanTimes, individualResultsFor } from "./scanTime";
import { angularSpreadDeg, bearingDeg } from "./aoi/aoiAzimuth";
import type { AnalysisRadarSnapshot, AnalysisSnapshot, LOSResponse } from "../types/api";
import { LOSCellState } from "../types/api";

describe("tiempo de escaneo", () => {
  it("valida los límites del tiempo", () => {
    expect([0, 0.1, 4, 60, 61, NaN].map(isValidScanTimeMin)).toEqual([false, true, true, true, false, false]);
  });
  it("formatea duraciones y datos inválidos", () => {
    expect([null, NaN, Infinity, -1, 0, 0.1, 45, 60, 144, 240, 3600, 3661].map(formatScanDuration)).toEqual(["Sin datos", "Sin datos", "Sin datos", "Sin datos", "0 s", "menos de 1 s", "45 s", "1 min", "2 min 24 s", "4 min", "1 h", "1 h 1 min"]);
  });
  it("calcula el arco y respeta la máscara", () => {
    const grid = { rows: 2, cols: 2, resolution: 1, minX: 0, minY: 0 };
    const cells = new Uint8Array(4).fill(LOSCellState.VISIBLE);
    expect(wallArcDeg(cells, grid, 0, 0, null)).toBeCloseTo(90);
    expect(wallArcDeg(cells, grid, 0, 0, new Uint8Array([0, 1, 0, 0]))).toBe(0);
    expect(wallArcDeg(cells, grid, 0, 0, new Uint8Array(4))).toBeNull();
  });
});

const overrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const radar: AnalysisRadarSnapshot = { radarId: "r", radarModelId: "r", position: { x: 0, y: 0, z: 0 }, overrides, scan: { timeMin: 4, overridden: false, factorySweepDeg: 150 } };
const grid = { rows: 2, cols: 2, resolution: 1, minX: 0, minY: 0 };
const result: LOSResponse = { shadow_grid: [], cell_states: new Uint8Array([0, 5, 5, 0]), grid_rows: 2, grid_cols: 2, resolution: 1, coverage_polygon: [], coverage_pct: 100, completeness_pct: 100, visible_area_m2: 2, shadow_zones: [] };
const snapshot: AnalysisSnapshot = { terrainKey: { terrain_id: "t", epoch: 0 }, analysisId: null, generation: 1, sourceAnalysisIds: ["a", "b"], radars: [radar, { ...radar, radarId: "s" }] };

describe("geometría y procedencia del escaneo", () => {
  it("no lanza ante posiciones o procedencia malformadas", () => {
    expect(radarScanTime({ ...radar, position: undefined } as unknown as AnalysisRadarSnapshot, result, grid, null).status).toBe("unavailable");
    const malformed = { ...snapshot, sourceAnalysisIds: undefined } as unknown as AnalysisSnapshot;
    expect(individualResultsFor(malformed, { losResult: result, unifiedLos: null, history: [], deployedRadars: [] })).toEqual([null, null]);
    const entry = { selected: true, result, snapshot: { ...snapshot, sourceAnalysisIds: undefined } as unknown as AnalysisSnapshot };
    expect(individualResultsFor(snapshot, { losResult: result, unifiedLos: null, history: [entry, entry], deployedRadars: [] })).toEqual([null, null]);
  });
  it("ejemplos de la fórmula y red paralela", () => {
    expect(radarScanTime(radar, result, grid, null).wallSeconds).toBeCloseTo(144);
    const sar = { ...radar, scan: { timeMin: 4, overridden: false, factorySweepDeg: 360 } };
    expect(radarScanTime(sar, result, grid, null).wallSeconds).toBeCloseTo(60);
    const grid180 = { rows: 1, cols: 3, resolution: 1, minX: -1, minY: 0 };
    const r180 = { ...result, grid_rows: 1, grid_cols: 3, cell_states: new Uint8Array([5, 0, 5]) };
    expect(radarScanTime({ ...sar, scan: { ...sar.scan, timeMin: 2 } }, r180, grid180, null).wallSeconds).toBeCloseTo(60);
    expect(summarizeScanTimes(snapshot, [result, result], grid, null)).toMatchObject({ status: "ok", slowestIndex: 0, networkSeconds: 144 });
  });
  it("cruza ±180 grados, rechaza mallas incoherentes y maneja vacío", () => {
    const angle = Math.tan(Math.PI / 180);
    const g = { rows: 1, cols: 2, resolution: 2 * angle, minX: -angle, minY: -1 };
    expect(wallArcDeg(new Uint8Array([5, 5]), g, 0, 0, null)).toBeCloseTo(2);
    expect(radarScanTime(radar, result, grid, new Uint8Array(3)).status).toBe("unavailable");
    expect(radarScanTime(radar, { ...result, grid_cols: 3 }, grid, null).status).toBe("unavailable");
    expect(radarScanTime(radar, result, grid, new Uint8Array(4)).status).toBe("no-visible");
    expect(freezeRadarScan({ scan_pattern: "RAR", azimuth_range_deg: [0, 0] }, null)).toBeNull();
  });
  it("no cruza resultados si las identidades están desordenadas", () => {
    expect(individualResultsFor(snapshot, { losResult: result, unifiedLos: result, history: [], deployedRadars: [{ id: "s", result }, { id: "r", result }] })).toEqual([null, null]);
  });
  it("respalda por orden con los 3600 bins llenos", () => {
    const size = 1601, mid = 800;
    const g = { rows: size, cols: size, resolution: 1, minX: -mid, minY: -mid };
    const states = new Uint8Array(size * size), angles: number[] = [], bins = new Set<number>();
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
      if (r !== 0 && c !== 0 && r !== size - 1 && c !== size - 1) continue;
      states[r * size + c] = 5;
      const a = bearingDeg(c - mid, r - mid);
      angles.push(a); bins.add(Math.min(3599, Math.max(0, Math.floor((a + 180) * 10))));
    }
    expect(bins.size).toBe(3600);
    expect(wallArcDeg(states, g, 0, 0, null)).toBeCloseTo(angularSpreadDeg(angles), 9);
  });
  it("histograma coincide con orden para mallas aleatorias", () => {
    let seed = 12345;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    for (let n = 0; n < 30; n++) {
      const g = { rows: 19, cols: 23, resolution: 1, minX: -11, minY: -9 };
      const states = Uint8Array.from({ length: g.rows * g.cols }, () => random() < 0.5 ? 5 : 0);
      const x = random() * 8 - 4, y = random() * 8 - 4;
      const angles = Array.from(states, (s, i) => s === 5 ? bearingDeg(g.minX + i % g.cols - x, g.minY + Math.floor(i / g.cols) - y) : null).filter((v): v is number => v !== null);
      expect(wallArcDeg(states, g, x, y, null)).toBeCloseTo(angularSpreadDeg(angles), 9);
    }
  });
});
