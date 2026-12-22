/** Este archivo contiene el trazador que usa el Worker del LOS (movido sin cambios) y el rayo entre antenas. */
import { LOSCellState, type Point3D } from "../types/api";
import {
  forEachIncidentTriangle,
  heightOnTriangle,
  sampleTerrainAtCoordinates,
  snapGridCoordinate,
} from "./terrainSample";

export const LOS_RUNTIME_CHECK_INTERVAL = 1_024;

/** Per-compute monotonic deadline; one instance per computeLOS call, never shared across requests. */
export interface LOSRuntimeDeadline {
  check: () => void;
}

type RayTraceState = typeof LOSCellState.VISIBLE | typeof LOSCellState.SHADOW | typeof LOSCellState.UNKNOWN_RAY;

interface SegmentParameterRange {
  start: number;
  end: number;
}

function clipSegmentToGrid(
  startX: number,
  startY: number,
  deltaX: number,
  deltaY: number,
  cols: number,
  rows: number,
): SegmentParameterRange | null {
  const range: SegmentParameterRange = { start: 0, end: 1 };
  const clipAxis = (origin: number, delta: number, maximum: number): boolean => {
    if (delta === 0) return origin >= 0 && origin <= maximum;
    const first = -origin / delta;
    const second = (maximum - origin) / delta;
    range.start = Math.max(range.start, Math.min(first, second));
    range.end = Math.min(range.end, Math.max(first, second));
    return range.start <= range.end;
  };

  if (!clipAxis(startX, deltaX, cols - 1) || !clipAxis(startY, deltaY, rows - 1)) return null;
  if (!Number.isFinite(range.start) || !Number.isFinite(range.end)) return null;
  return range;
}

/** Return the next strict crossing of the integer-line family without storing events. */
function nextCrossingParameter(startCoordinate: number, delta: number, afterParameter: number): number {
  if (delta === 0) return Infinity;
  const coordinate = startCoordinate + afterParameter * delta;
  if (!Number.isFinite(coordinate)) {
    throw new RangeError("LOS ray traversal left finite grid coordinates");
  }

  let line = delta > 0 ? Math.floor(coordinate) + 1 : Math.ceil(coordinate) - 1;
  for (let attempt = 0; attempt < 8; attempt++) {
    const parameter = (line - startCoordinate) / delta;
    if (parameter > afterParameter) return parameter;
    line += delta > 0 ? 1 : -1;
  }
  throw new RangeError("LOS ray traversal cannot advance at floating-point precision");
}

function traceVerticalRayAtPoint(
  grid: number[][],
  rows: number,
  cols: number,
  x: number,
  y: number,
  startParameter: number,
  endParameter: number,
  startZ: number,
  endZ: number,
  deltaZ: number,
): RayTraceState {
  x = snapGridCoordinate(x);
  y = snapGridCoordinate(y);
  let shadowed = false;
  const hasSurface = forEachIncidentTriangle(grid, rows, cols, x, y,
    (row, col, topLeft, topRight, bottomLeft, bottomRight, secondTriangle) => {
      const height = heightOnTriangle(
        topLeft, topRight, bottomLeft, bottomRight, x - col, y - row, secondTriangle,
      );
      // Parameter 1 is the target node itself: its ray height is endZ exactly.
      const rayAtStart = startParameter === 1 ? endZ : startZ + startParameter * deltaZ;
      const rayAtEnd = endParameter === 1 ? endZ : startZ + endParameter * deltaZ;
      if (Number.isFinite(height) && (height > rayAtStart || height > rayAtEnd)) shadowed = true;
    });
  if (shadowed) return LOSCellState.SHADOW;
  return hasSurface ? LOSCellState.VISIBLE : LOSCellState.UNKNOWN_RAY;
}

/**
 * Compare the ray against every triangle it crosses. The integer grid lines and TerrainViewer's
 * x + y = integer diagonals form a monotone event stream, so only the next crossing is retained.
 *
 * The ray ends exactly at the target node (targetRow, targetCol), whose elevation is endZ: the
 * endpoint (t = 1) uses the integer node coordinates and endZ, never `start + 1 * delta`, so the
 * target cannot occlude itself by rounding. Each triangle's entry is still compared.
 */
export function traceTerrainRay(
  grid: number[][],
  minX: number,
  minY: number,
  resolution: number,
  startX: number,
  startY: number,
  startZ: number,
  targetRow: number,
  targetCol: number,
  endZ: number,
  deadline: LOSRuntimeDeadline,
): RayTraceState {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  if (rows < 2 || cols < 2) return LOSCellState.UNKNOWN_RAY;

  const gridStartX = snapGridCoordinate((startX - minX) / resolution);
  const gridStartY = snapGridCoordinate((startY - minY) / resolution);
  const gridEndX = targetCol;
  const gridEndY = targetRow;
  const gridStartDiagonal = snapGridCoordinate(gridStartX + gridStartY);
  const gridEndDiagonal = targetCol + targetRow;
  const deltaX = gridEndX - gridStartX;
  const deltaY = gridEndY - gridStartY;
  const deltaDiagonal = gridEndDiagonal - gridStartDiagonal;
  const deltaZ = endZ - startZ;
  if (![gridStartX, gridStartY, gridEndX, gridEndY, deltaX, deltaY, deltaDiagonal, deltaZ].every(Number.isFinite)) {
    return LOSCellState.UNKNOWN_RAY;
  }

  const clip = clipSegmentToGrid(gridStartX, gridStartY, deltaX, deltaY, cols, rows);
  if (!clip) return LOSCellState.UNKNOWN_RAY;
  if (deltaX === 0 && deltaY === 0) {
    return traceVerticalRayAtPoint(
      grid, rows, cols, gridStartX, gridStartY, clip.start, clip.end, startZ, endZ, deltaZ,
    );
  }
  if (clip.start === clip.end) {
    const x = clip.start === 1 ? targetCol : gridStartX + clip.start * deltaX;
    const y = clip.start === 1 ? targetRow : gridStartY + clip.start * deltaY;
    return traceVerticalRayAtPoint(grid, rows, cols, x, y, clip.start, clip.end, startZ, endZ, deltaZ);
  }

  let rayUnknown = false;
  let intervalStart = clip.start;
  let intervalIndex = 0;
  while (intervalStart < clip.end) {
    // Clock is read only once per LOS_RUNTIME_CHECK_INTERVAL intervals, never per interval.
    if ((++intervalIndex & (LOS_RUNTIME_CHECK_INTERVAL - 1)) === 0) deadline.check();
    const intervalEnd = Math.min(
      clip.end,
      nextCrossingParameter(gridStartX, deltaX, intervalStart),
      nextCrossingParameter(gridStartY, deltaY, intervalStart),
      nextCrossingParameter(gridStartDiagonal, deltaDiagonal, intervalStart),
    );
    if (!(intervalEnd > intervalStart)) {
      throw new RangeError("LOS ray traversal did not advance to the next grid intersection");
    }

    const midpoint = intervalStart + (intervalEnd - intervalStart) / 2;
    const midpointX = gridStartX + midpoint * deltaX;
    const midpointY = gridStartY + midpoint * deltaY;
    // The node's integer crossings make the last intervalEnd exactly 1: the target node.
    const endsAtTarget = intervalEnd === 1;
    let intervalShadowed = false;
    const intervalHasSurface = forEachIncidentTriangle(
      grid, rows, cols, midpointX, midpointY,
      (row, col, topLeft, topRight, bottomLeft, bottomRight, secondTriangle) => {
        const startLocalX = gridStartX + intervalStart * deltaX - col;
        const startLocalY = gridStartY + intervalStart * deltaY - row;
        const endLocalX = endsAtTarget ? targetCol - col : gridStartX + intervalEnd * deltaX - col;
        const endLocalY = endsAtTarget ? targetRow - row : gridStartY + intervalEnd * deltaY - row;
        const terrainAtStart = heightOnTriangle(
          topLeft, topRight, bottomLeft, bottomRight, startLocalX, startLocalY, secondTriangle,
        );
        const terrainAtEnd = heightOnTriangle(
          topLeft, topRight, bottomLeft, bottomRight, endLocalX, endLocalY, secondTriangle,
        );
        const rayAtStart = startZ + intervalStart * deltaZ;
        const rayAtEnd = endsAtTarget ? endZ : startZ + intervalEnd * deltaZ;
        if (terrainAtStart > rayAtStart || terrainAtEnd > rayAtEnd) intervalShadowed = true;
      },
    );
    if (intervalShadowed) return LOSCellState.SHADOW;
    if (!intervalHasSurface) rayUnknown = true;
    intervalStart = intervalEnd;
  }

  return rayUnknown ? LOSCellState.UNKNOWN_RAY : LOSCellState.VISIBLE;
}

/** Estado del rayo entre dos antenas; los dos últimos impiden trazarlo. */
export type AntennaRayState = "visible" | "blocked" | "holes" | "outside" | "below-ground";

/** Estado de una antena frente al terreno: fuera de la malla (o sobre un hueco), bajo el suelo o utilizable. */
export type AntennaGroundState = "ok" | "outside" | "below-ground";

const NO_DEADLINE: LOSRuntimeDeadline = { check(): void {} };

/**
 * Una posición no finita, una malla vacía o irregular, una resolución no válida y un punto sobre un hueco
 * cuentan como "outside". Con z === suelo la antena es "ok". No escribe en la malla.
 */
export function antennaGroundState(
  grid: number[][],
  bounds: { min_x: number; min_y: number },
  resolution: number,
  antenna: Readonly<Point3D>,
): AntennaGroundState {
  if (!Number.isFinite(antenna.x) || !Number.isFinite(antenna.y) || !Number.isFinite(antenna.z)) return "outside";
  const ground = sampleTerrainAtCoordinates(grid, bounds, resolution, antenna.x, antenna.y);
  if (ground === null) return "outside";
  return antenna.z < ground ? "below-ground" : "ok";
}

function isTracedFirst(first: Readonly<Point3D>, second: Readonly<Point3D>): boolean {
  if (first.x !== second.x) return first.x < second.x;
  if (first.y !== second.y) return first.y < second.y;
  return first.z < second.z;
}

function antennaRayStateFromTrace(state: RayTraceState): AntennaRayState {
  if (state === LOSCellState.VISIBLE) return "visible";
  if (state === LOSCellState.SHADOW) return "blocked";
  return "holes";
}

/**
 * Rayo entre dos antenas con el trazador del LOS. Siempre traza de la antena menor (x, luego y, luego z) a la
 * mayor, así que A→B y B→A dan lo mismo. Comparaciones estrictas, sin tolerancia. No escribe en la malla.
 */
export function traceAntennaRay(
  grid: number[][],
  bounds: { min_x: number; min_y: number },
  resolution: number,
  a: Readonly<Point3D>,
  b: Readonly<Point3D>,
): AntennaRayState {
  const groundA = antennaGroundState(grid, bounds, resolution, a);
  const groundB = antennaGroundState(grid, bounds, resolution, b);
  if (groundA === "outside" || groundB === "outside") return "outside";
  if (groundA === "below-ground" || groundB === "below-ground") return "below-ground";
  const first = isTracedFirst(b, a) ? b : a;
  const second = first === a ? b : a;
  const state = traceTerrainRay(
    grid,
    bounds.min_x,
    bounds.min_y,
    resolution,
    first.x,
    first.y,
    first.z,
    (second.y - bounds.min_y) / resolution,
    (second.x - bounds.min_x) / resolution,
    second.z,
    NO_DEADLINE,
  );
  return antennaRayStateFromTrace(state);
}
