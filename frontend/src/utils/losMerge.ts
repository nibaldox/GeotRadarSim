import { LOSCellState } from "../types/api";
import type { LOSResponse } from "../types/api";

const UNION_PRIORITY: Readonly<Partial<Record<number, number>>> = {
  [LOSCellState.OUT_OF_RANGE]: 1,
  [LOSCellState.OUTSIDE_FOV]: 2,
  [LOSCellState.SHADOW]: 3,
  [LOSCellState.UNKNOWN_RAY]: 4,
  [LOSCellState.VISIBLE]: 5,
};

export function mergeResults(
  results: LOSResponse[], { materializeLayers = true }: { materializeLayers?: boolean } = {},
): LOSResponse {
  if (results.length === 0) throw new Error("No hay resultados que combinar.");
  if (results.length === 1) return results[0]!;

  const first = results[0]!;
  const { grid_rows: rows, grid_cols: cols, resolution } = first;
  if (!Number.isInteger(rows) || rows <= 0 || !Number.isInteger(cols) || cols <= 0 || !Number.isFinite(resolution) || resolution <= 0) {
    throw new Error("Los resultados LOS deben indicar dimensiones de malla y resolución válidas.");
  }
  const size = rows * cols;
  for (const result of results) {
    if (result.grid_rows !== rows || result.grid_cols !== cols || result.resolution !== resolution) {
      throw new Error("No se pueden combinar resultados LOS con distintas dimensiones de malla o resolución.");
    }
    if (!(result.cell_states instanceof Uint8Array) || result.cell_states.length !== size) {
      throw new Error("Las dimensiones de los estados de celda LOS no coinciden con la malla declarada.");
    }
  }

  const cell_states = new Uint8Array(size);
  const flat_quality_grid = new Float32Array(size);
  flat_quality_grid.fill(-1);
  const flat_projection_grid = new Float32Array(size);
  flat_projection_grid.fill(Number.NaN);
  const allVersioned = results.every((result) => result.quality_model === "geometric-v2");
  const shadow_grid: boolean[][] = materializeLayers ? Array.from({ length: rows }, () => Array(cols).fill(false)) : [];
  const quality_grid: number[][] | undefined = materializeLayers
    ? Array.from({ length: rows }, () => Array(cols).fill(0)) : undefined;
  let visibleCount = 0;
  let shadowCount = 0;
  let unknownRayCount = 0;

  for (let idx = 0; idx < size; idx++) {
    let mergedState: number = LOSCellState.OUT_OF_RANGE;
    let priority = 1;
    for (const result of results) {
      const state = result.cell_states[idx]!;
      if (state === LOSCellState.NODATA) {
        mergedState = state;
        break;
      }
      const rank = UNION_PRIORITY[state] ?? 0;
      if (rank > priority) {
        mergedState = state;
        priority = rank;
      }
    }

    cell_states[idx] = mergedState;
    const row = Math.floor(idx / cols);
    const col = idx % cols;
    if (mergedState === LOSCellState.VISIBLE) {
      visibleCount++;
      let bestQuality: number | undefined;
      let projectionSumSquares = 0;
      let projectionContributors = 0;
      for (const result of results) {
        if (result.cell_states[idx] !== LOSCellState.VISIBLE) continue;
        const flatQuality = result.flat_quality_grid?.[idx];
        const gridQuality = result.quality_grid?.[row]?.[col];
        const quality = flatQuality !== undefined && Number.isFinite(flatQuality) && flatQuality >= 0
          ? flatQuality
          : gridQuality !== undefined && Number.isFinite(gridQuality) && gridQuality >= 0
            ? gridQuality
            : undefined;
        if (quality !== undefined && (bestQuality === undefined || quality > bestQuality)) {
          bestQuality = quality;
        }
        // Only individual VISIBLE finite projections contribute; missing/legacy
        // projections are excluded instead of being counted as zeros.
        const projection = result.flat_projection_grid?.[idx];
        if (projection !== undefined && Number.isFinite(projection)) {
          projectionSumSquares += projection * projection;
          projectionContributors++;
        }
      }
      const mergedQuality = bestQuality ?? Number.NaN;
      if (quality_grid) quality_grid[row]![col] = mergedQuality;
      flat_quality_grid[idx] = mergedQuality;
      flat_projection_grid[idx] = projectionContributors > 0
        ? Math.sqrt(projectionSumSquares / projectionContributors)
        : Number.NaN;
    } else if (mergedState === LOSCellState.SHADOW) {
      shadowCount++;
      if (materializeLayers) shadow_grid[row]![col] = true;
    } else if (mergedState === LOSCellState.UNKNOWN_RAY) {
      unknownRayCount++;
    }
  }

  const coverage_polygon = materializeLayers ? results
    .flatMap((result) => result.coverage_polygon)
    .filter(([x, y], index, points) => points.findIndex(([otherX, otherY]) => otherX === x && otherY === y) === index)
    .slice(0, 500) : [];

  const candidateCount = visibleCount + shadowCount + unknownRayCount;
  return {
    shadow_grid,
    cell_states,
    grid_rows: rows,
    grid_cols: cols,
    resolution,
    ...(quality_grid ? { quality_grid } : {}),
    flat_quality_grid,
    ...(allVersioned ? { quality_model: "geometric-v2" as const } : {}),
    flat_projection_grid,
    coverage_pct: candidateCount > 0 ? Number(((visibleCount / candidateCount) * 100).toFixed(2)) : null,
    completeness_pct: candidateCount > 0
      ? Number((((visibleCount + shadowCount) / candidateCount) * 100).toFixed(2))
      : null,
    visible_area_m2: visibleCount * resolution * resolution,
    coverage_polygon,
    shadow_zones: materializeLayers ? collectShadowZones(cell_states, rows, cols) : [],
  };
}

function collectShadowZones(cell_states: Uint8Array, rows: number, cols: number): LOSResponse["shadow_zones"] {
  const shadow_zones: Array<{ zone_id: number; cell_count: number }> = [];
  const visited = new Uint8Array(cell_states.length);
  let zoneId = 0;
  for (let idx = 0; idx < cell_states.length; idx++) {
    if (cell_states[idx] !== LOSCellState.SHADOW || visited[idx]) continue;
    zoneId++;
    const queue = [idx];
    visited[idx] = 1;
    let cellCount = 0;
    for (let head = 0; head < queue.length; head++) {
      const current = queue[head]!;
      const row = Math.floor(current / cols);
      const col = current % cols;
      cellCount++;
      const neighbors: Array<[number, number]> = [[row - 1, col], [row + 1, col], [row, col - 1], [row, col + 1]];
      for (const [nextRow, nextCol] of neighbors) {
        if (nextRow < 0 || nextRow >= rows || nextCol < 0 || nextCol >= cols) continue;
        const nextIndex = nextRow * cols + nextCol;
        if (!visited[nextIndex] && cell_states[nextIndex] === LOSCellState.SHADOW) {
          visited[nextIndex] = 1;
          queue.push(nextIndex);
        }
      }
    }
    shadow_zones.push({ zone_id: zoneId, cell_count: cellCount });
  }

  return shadow_zones;
}
