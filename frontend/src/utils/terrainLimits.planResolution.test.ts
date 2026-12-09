import { describe, expect, it } from "vitest";
import {
  MAX_TERRAIN_GRID_CELLS, MAX_TERRAIN_GRID_DIMENSION, fittingTerrainResolution, formatTerrainNumber,
  gridNodeCountForSpan, terrainGridShape,
} from "./terrainLimits";

describe("terrainGridShape", () => {
  it("devuelve nodos en X/Y y celdas con el mismo cálculo que terrainDtm", () => {
    const shape = terrainGridShape(1600, 1300, 2)!;
    expect(shape).toEqual({ cols: 801, rows: 651, cells: 801 * 651, fits: true, limit: null });
    expect(shape.cols).toBe(gridNodeCountForSpan(1600, 2));
  });
  it("marca que no cabe sobre el tope", () => {
    const shape = terrainGridShape(1600, 1300, 1)!;
    expect(shape).toEqual({ cols: 1601, rows: 1301, cells: 1601 * 1301, fits: false, limit: "cells" });
  });
  it("devuelve null cuando la malla es degenerada (tramo menor que la resolución)", () => {
    expect(terrainGridShape(0.4, 100, 1)).toBeNull();
  });
});

describe("terrainGridShape: motivo del tope", () => {
  it("una franja de 16.385 nodos no cabe aunque sus celdas sean pocas: el motivo es el eje", () => {
    const shape = terrainGridShape(16384, 1, 1)!;
    expect(shape.cols).toBe(MAX_TERRAIN_GRID_DIMENSION + 1);
    expect(shape.cells).toBeLessThanOrEqual(MAX_TERRAIN_GRID_CELLS);
    expect(shape).toMatchObject({ fits: false, limit: "axis" });
    expect(terrainGridShape(1, 16384, 1)).toMatchObject({ fits: false, limit: "axis", rows: 16385 });
  });
  it("16.383 m (la última admisible) cabe", () => {
    expect(terrainGridShape(16383, 1, 1)).toMatchObject({ cols: 16384, fits: true, limit: null });
  });
  it("el eje tiene prioridad sobre las celdas cuando se pasan ambos", () => {
    expect(terrainGridShape(20000, 20000, 1)!.limit).toBe("axis");
    expect(terrainGridShape(16384, 10, 1)).toMatchObject({ fits: false, limit: "axis", cells: 16385 * 11 });
  });
  it("sin eje pasado, el motivo son las celdas", () => {
    expect(terrainGridShape(1000, 1000, 1)).toMatchObject({ fits: false, limit: "cells" });
  });
});

describe("fittingTerrainResolution", () => {
  it("el paso de 5 m del control existe: 4999 × 4999 m con 1 m → 5 m", () => {
    expect(fittingTerrainResolution(4999, 4999, 1)).toBe(5);
  });
  it("terreno degenerado a la preferida: devuelve la preferida y deja decidir al importador", () => {
    expect(fittingTerrainResolution(0.4, 100, 1)).toBe(1);
    expect(fittingTerrainResolution(100, 0, 1)).toBe(1);
    expect(fittingTerrainResolution(Number.NaN, 100, 1)).toBe(1);
    expect(fittingTerrainResolution(Number.POSITIVE_INFINITY, 100, 1)).toBe(1);
  });
  it("una franja que pasa el tope por eje busca una resolución mayor", () => {
    expect(fittingTerrainResolution(16384, 10, 1)).toBe(1.5);
  });
  it("si cabe a la preferida, devuelve la preferida", () => {
    expect(fittingTerrainResolution(900, 900, 1)).toBe(1);
  });
  it("2254 × 1896 m con 1 m → 2,5 m", () => {
    expect(fittingTerrainResolution(2254, 1896, 1)).toBe(2.5);
  });
  it("1369 × 1085 m con 1 m → 1,5 m", () => {
    expect(fittingTerrainResolution(1369, 1085, 1)).toBe(1.5);
  });
  it("1600 × 1300 m con 1 m → 1,5 m (no 2 m: a 1,5 m caben 1068 × 868)", () => {
    expect(fittingTerrainResolution(1600, 1300, 1)).toBe(1.5);
  });
  it("borde exacto de 1 000 000 celdas: cabe", () => {
    // 1000 × 1000 nodos = 999 × 999 intervalos a 1 m
    expect(gridNodeCountForSpan(999, 1) ** 2).toBe(MAX_TERRAIN_GRID_CELLS);
    expect(fittingTerrainResolution(999, 999, 1)).toBe(1);
    // un metro más: 1001 × 1001 > tope
    expect(fittingTerrainResolution(1000, 1000, 1)).toBe(1.5);
  });
  it("respeta una preferida de 0,5 m si cabe", () => {
    expect(fittingTerrainResolution(400, 400, 0.5)).toBe(0.5);
    expect(fittingTerrainResolution(900, 900, 0.5)).toBe(1);
  });
  it("nunca baja de la preferida", () => {
    expect(fittingTerrainResolution(100, 100, 3)).toBe(3);
  });
  it("una extensión que obliga a más de 5 m usa los pasos NICE", () => {
    expect(fittingTerrainResolution(8000, 6000, 1)).toBe(10);
  });
  it("lanza un error claro si nada cabe", () => {
    expect(() => fittingTerrainResolution(1e9, 1e9, 1)).toThrow(/no cabe/u);
  });
});

describe("formatTerrainNumber", () => {
  it("usa coma decimal, punto de miles y sin ceros sobrantes", () => {
    expect(formatTerrainNumber(1)).toBe("1");
    expect(formatTerrainNumber(2.5)).toBe("2,5");
    expect(formatTerrainNumber(1000000)).toBe("1.000.000");
    expect(formatTerrainNumber(1234)).toBe("1.234");
    expect(formatTerrainNumber(999)).toBe("999");
  });
  it("absorbe el error de coma flotante", () => {
    expect(formatTerrainNumber(0.1 + 0.2)).toBe("0,3");
    expect(formatTerrainNumber(0.1 + 0.2 + 0.3)).toBe("0,6");
  });
});
