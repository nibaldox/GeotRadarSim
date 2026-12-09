import { describe, expect, it } from "vitest";
import { countInteriorNodata, formatHolesPercent } from "./terrainHoles";

const NO_DATA = Number.NaN;

function makeGrid(rows: number, cols: number): number[][] {
  return Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => r + c));
}

function fillBlock(grid: number[][], row0: number, col0: number, rows: number, cols: number, value = NO_DATA): void {
  for (let r = row0; r < row0 + rows; r++) {
    for (let c = col0; c < col0 + cols; c++) {
      grid[r]![c] = value;
    }
  }
}

describe("countInteriorNodata", () => {
  it("returns 0 / 0 for a grid without NaN", () => {
    expect(countInteriorNodata(makeGrid(5, 7))).toEqual({ interior: 0, nodata: 0, total: 35 });
  });

  it("returns zeros for an empty grid and for rows without nodes", () => {
    expect(countInteriorNodata([])).toEqual({ interior: 0, nodata: 0, total: 0 });
    expect(countInteriorNodata([[], []])).toEqual({ interior: 0, nodata: 0, total: 0 });
  });

  it("does not count NaN that sit on the border or connect to it", () => {
    const grid = makeGrid(10, 10);
    fillBlock(grid, 0, 0, 1, 10);
    fillBlock(grid, 0, 9, 10, 1);
    fillBlock(grid, 4, 9, 1, 1);
    const result = countInteriorNodata(grid);
    expect(result.interior).toBe(0);
    expect(result.nodata).toBe(19);
    expect(result.total).toBe(100);
  });

  it("does not count NaN that touch only the bottom border (the contour is open downwards)", () => {
    const grid = makeGrid(21, 21);
    fillBlock(grid, 12, 6, 9, 9);
    expect(countInteriorNodata(grid)).toEqual({ interior: 0, nodata: 81, total: 441 });
  });

  it("does not count NaN that touch only the right border (the contour is open to the right)", () => {
    const grid = makeGrid(21, 21);
    fillBlock(grid, 6, 12, 9, 9);
    expect(countInteriorNodata(grid)).toEqual({ interior: 0, nodata: 81, total: 441 });
  });

  it("counts a 9 x 9 hole in the middle of a 21 x 21 grid", () => {
    const grid = makeGrid(21, 21);
    fillBlock(grid, 6, 6, 9, 9);
    expect(countInteriorNodata(grid)).toEqual({ interior: 81, nodata: 81, total: 441 });
  });

  it("does not count a hole that touches the border through a single node", () => {
    const grid = makeGrid(21, 21);
    fillBlock(grid, 0, 6, 9, 9);
    expect(countInteriorNodata(grid)).toEqual({ interior: 0, nodata: 81, total: 441 });
  });

  it("counts only the hole that is not connected to the border", () => {
    const grid = makeGrid(30, 30);
    fillBlock(grid, 10, 0, 3, 3);
    fillBlock(grid, 15, 15, 4, 4);
    expect(countInteriorNodata(grid)).toEqual({ interior: 16, nodata: 25, total: 900 });
  });

  it("does not count a NaN ring connected to the border that encloses a finite island", () => {
    const grid = makeGrid(15, 15);
    fillBlock(grid, 4, 4, 7, 7);
    fillBlock(grid, 5, 5, 5, 5, 1);
    fillBlock(grid, 0, 7, 4, 1);
    const result = countInteriorNodata(grid);
    expect(result.interior).toBe(0);
    expect(result.nodata).toBe(24 + 4);
  });

  it("uses 4-neighbourhood: a diagonal chain does not connect to the border", () => {
    const grid = makeGrid(7, 7);
    grid[0]![0] = NO_DATA;
    grid[1]![1] = NO_DATA;
    grid[2]![2] = NO_DATA;
    expect(countInteriorNodata(grid)).toEqual({ interior: 2, nodata: 3, total: 49 });
  });

  it("counts Infinity and -Infinity as no data", () => {
    const grid = makeGrid(9, 9);
    grid[4]![4] = Number.POSITIVE_INFINITY;
    grid[4]![5] = Number.NEGATIVE_INFINITY;
    grid[0]![0] = Number.POSITIVE_INFINITY;
    expect(countInteriorNodata(grid)).toEqual({ interior: 2, nodata: 3, total: 81 });
  });

  it("does not throw on rows of different length: counts over the existing nodes, interior is 0", () => {
    const grid = [[1, NO_DATA, 3], [NO_DATA, NO_DATA], [4, 5, 6, NO_DATA]];
    expect(countInteriorNodata(grid)).toEqual({ interior: 0, nodata: 4, total: 9 });
  });

  it("reports interior 0 for a ragged grid even when a hole is evidently inside it", () => {
    const grid = makeGrid(21, 21);
    fillBlock(grid, 6, 6, 9, 9);
    grid[20] = grid[20]!.slice(0, 20);
    expect(countInteriorNodata(grid)).toEqual({ interior: 0, nodata: 81, total: 440 });
  });

  it("formats the percentage threshold: 0.0499 % is « < 0,1 », 0.05 % is «0,1»", () => {
    expect(formatHolesPercent(499, 1_000_000)).toBe("< 0,1");
    expect(formatHolesPercent(500, 1_000_000)).toBe("0,1");
  });

  it("handles a single row or a single column as all border", () => {
    expect(countInteriorNodata([[1, NO_DATA, 3]])).toEqual({ interior: 0, nodata: 1, total: 3 });
    expect(countInteriorNodata([[1], [NO_DATA], [3]])).toEqual({ interior: 0, nodata: 1, total: 3 });
  });

  it("processes 1001 x 1001 nodes with an interior hole in under 200 ms", () => {
    const grid = makeGrid(1001, 1001);
    fillBlock(grid, 300, 300, 400, 400);
    const start = performance.now();
    const result = countInteriorNodata(grid);
    const elapsed = performance.now() - start;
    expect(result).toEqual({ interior: 160000, nodata: 160000, total: 1002001 });
    expect(elapsed).toBeLessThan(200);
  });
});
