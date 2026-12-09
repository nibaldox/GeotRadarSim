/**
 * Holes inside the terrain contour: nodes without elevation that cannot be reached from the
 * border of the grid by walking through other nodes without elevation (4-neighbourhood).
 * Nodes without elevation that do connect to the border are the normal outside of an irregular
 * contour and are not interior.
 *
 * Pure and deterministic; iterative flood fill with an `Int32Array` queue (no recursion).
 */

import { formatTerrainNumber } from "./terrainLimits";

/** Node counts of a grid. `nodata` counts every non-finite node; `interior` those not reachable from the border. */
export interface InteriorNodataCount {
  readonly interior: number;
  readonly nodata: number;
  readonly total: number;
}

const NODATA = 1;
const OUTSIDE = 2;

function hasUniformRows(grid: readonly (readonly number[])[], cols: number): boolean {
  return grid.every((row) => row.length === cols);
}

/** Counts without flood fill: used for ragged grids, where "border" and "neighbour" are not defined. */
function countRagged(grid: readonly (readonly number[])[]): InteriorNodataCount {
  let nodata = 0;
  let total = 0;
  for (const row of grid) {
    total += row.length;
    for (let c = 0; c < row.length; c++) {
      if (!Number.isFinite(row[c]!)) nodata++;
    }
  }
  return { interior: 0, nodata, total };
}

function classifyNodes(grid: readonly (readonly number[])[], rows: number, cols: number): [Uint8Array, number] {
  const state = new Uint8Array(rows * cols);
  let nodata = 0;
  for (let r = 0; r < rows; r++) {
    const row = grid[r]!;
    for (let c = 0; c < cols; c++) {
      if (Number.isFinite(row[c]!)) continue;
      state[r * cols + c] = NODATA;
      nodata++;
    }
  }
  return [state, nodata];
}

/** Marks as OUTSIDE every NODATA node connected to the border; returns how many were marked. */
function floodFromBorder(state: Uint8Array, rows: number, cols: number): number {
  const queue = new Int32Array(rows * cols);
  let head = 0;
  let tail = 0;
  const seed = (index: number): void => {
    if (state[index] !== NODATA) return;
    state[index] = OUTSIDE;
    queue[tail++] = index;
  };
  for (let c = 0; c < cols; c++) {
    seed(c);
    seed((rows - 1) * cols + c);
  }
  for (let r = 0; r < rows; r++) {
    seed(r * cols);
    seed(r * cols + cols - 1);
  }
  while (head < tail) {
    const index = queue[head++]!;
    const col = index % cols;
    if (index >= cols) seed(index - cols);
    if (index < (rows - 1) * cols) seed(index + cols);
    if (col > 0) seed(index - 1);
    if (col < cols - 1) seed(index + 1);
  }
  return tail;
}

/**
 * `nodata`: non-finite nodes (`NaN`, `±Infinity`). `interior`: those not reachable from the border
 * moving through non-finite nodes. `total`: nodes of the grid.
 * Empty grid: all zeros. Rows of different length: `nodata` and `total` are counted over the existing
 * nodes and `interior` is 0 (the contour of a ragged grid is undefined); it never throws.
 */
export function countInteriorNodata(grid: readonly (readonly number[])[]): InteriorNodataCount {
  const rows = grid.length;
  const cols = rows > 0 ? grid[0]!.length : 0;
  if (rows === 0 || cols === 0 || !hasUniformRows(grid, cols)) return countRagged(grid);
  const [state, nodata] = classifyNodes(grid, rows, cols);
  if (nodata === 0) return { interior: 0, nodata: 0, total: rows * cols };
  const outside = floodFromBorder(state, rows, cols);
  return { interior: nodata - outside, nodata, total: rows * cols };
}

/** Share of interior nodes with one decimal and comma (`18,4`); `< 0,1` when above 0 and below 0.05 %. */
export function formatHolesPercent(interior: number, total: number): string {
  if (interior <= 0 || total <= 0) return "0,0";
  const percent = (interior / total) * 100;
  if (percent < 0.05) return "< 0,1";
  return percent.toFixed(1).replace(".", ",");
}

/** Visible notice for interior holes, or `null` when there are none. */
export function terrainHolesNotice(count: InteriorNodataCount): string | null {
  if (count.interior < 1) return null;
  const nodes = count.interior === 1 ? "1 nodo" : `${formatTerrainNumber(count.interior)} nodos`;
  const percent = formatHolesPercent(count.interior, count.total);
  return `Terreno con huecos: ${nodes} sin dato dentro del contorno (${percent} %). `
    + "Se ven oscuros y quedan fuera del análisis.";
}
