import type { DTMMetadata } from '../types/api';
import {
  ENDPOINT_RELATIVE_TOLERANCE,
  gridNodeCountForSpan,
  MAX_TERRAIN_GRID_CELLS,
  validateTerrainGridDimensions,
  validateTerrainResolution,
} from '../utils/terrainLimits';
import type { DTMResult, TerrainPointExtent } from './terrainDtm';

/**
 * STL importer by triangle rasterization: every facet of the file is projected onto the terrain grid and each
 * node takes the z of the triangle that contains it (linear interpolation); where triangles overlap the highest
 * z wins, and nodes no triangle covers stay NaN. No facet is ever skipped or decimated.
 */

export type StlMesh =
  | { readonly kind: 'binary'; readonly view: DataView; readonly triangleCount: number }
  | { readonly kind: 'ascii'; readonly coords: Float64Array; readonly triangleCount: number }; // coords[9t+3v+k]

type StlRead = { mesh: StlMesh; extent: TerrainPointExtent };

// Upper bound on candidate nodes evaluated: a legitimate TIN visits 1-4 times the node count, so 1 000 times the
// grid cap only stops pathological piles of overlapping layers (local on purpose: terrainLimits.ts is not touched).
const MAX_STL_RASTER_VISITS = 1_000 * MAX_TERRAIN_GRID_CELLS;
const STL_NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const STL_HEADER_BYTES = 84;
const STL_FACET_BYTES = 50;
const ASCII_INITIAL_FACETS = 4096;

const OVERLAP_BUDGET_MESSAGE = 'El STL tiene demasiados triángulos superpuestos en planta para convertirlo en malla.';
const NO_COVERAGE_MESSAGE =
  'El STL no cubre ningún nodo de la malla: sus triángulos son verticales o degenerados en planta.';

/**
 * Detects ASCII/binary STL, validates it and measures the extent of ALL its vertices.
 * Binary files with zero facets fail with 'No usable points found in file'.
 */
export function readStlMesh(buffer: ArrayBuffer): StlRead {
  const read = parseStl(buffer);
  if (read.mesh.triangleCount === 0) throw new Error('No usable points found in file');
  return read;
}

function parseStl(buffer: ArrayBuffer): StlRead {
  let asciiError: Error | undefined;

  try {
    const ascii = readAsciiStl(buffer);
    if (ascii !== null) return ascii;
  } catch (err) {
    asciiError = err instanceof Error ? err : new Error(String(err));
  }

  try {
    return readBinaryStl(buffer);
  } catch (binaryError) {
    if (asciiError) throw asciiError;
    throw binaryError;
  }
}

class ExtentAccumulator {
  minX = Infinity;
  maxX = -Infinity;
  minY = Infinity;
  maxY = -Infinity;
  minZ = Infinity;
  maxZ = -Infinity;

  add(x: number, y: number, z: number): void {
    if (x < this.minX) this.minX = x;
    if (x > this.maxX) this.maxX = x;
    if (y < this.minY) this.minY = y;
    if (y > this.maxY) this.maxY = y;
    if (z < this.minZ) this.minZ = z;
    if (z > this.maxZ) this.maxZ = z;
  }

  result(): TerrainPointExtent {
    const { minX, maxX, minY, maxY, minZ, maxZ } = this;
    return { minX, maxX, minY, maxY, minZ, maxZ };
  }
}

function readBinaryStl(buffer: ArrayBuffer): StlRead {
  if (buffer.byteLength < STL_HEADER_BYTES) throw new Error('Invalid STL file size: binary header is truncated');

  const view = new DataView(buffer);
  const triangleCount = view.getUint32(80, true);
  const expectedLength = STL_HEADER_BYTES + triangleCount * STL_FACET_BYTES;
  if (expectedLength > buffer.byteLength) {
    throw new Error(`Truncated binary STL: expected ${expectedLength} bytes, received ${buffer.byteLength}`);
  }

  const extent = new ExtentAccumulator();
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const facetOffset = STL_HEADER_BYTES + triangle * STL_FACET_BYTES + 12;
    for (let vertex = 0; vertex < 3; vertex++) {
      const offset = facetOffset + vertex * 12;
      const x = view.getFloat32(offset, true);
      const y = view.getFloat32(offset + 4, true);
      const z = view.getFloat32(offset + 8, true);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new Error('Invalid binary STL: vertex coordinates must be finite');
      }
      extent.add(x, y, z);
    }
  }
  return { mesh: { kind: 'binary', view, triangleCount }, extent: extent.result() };
}

function readAsciiStl(buffer: ArrayBuffer): StlRead | null {
  const prefix = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 256)));
  const firstNonEmptyPrefixLine = prefix.split(/\r\n|\n|\r/).find((line) => line.trim().length > 0);
  if (!firstNonEmptyPrefixLine || firstNonEmptyPrefixLine.trim().split(/\s+/, 1)[0]?.toLowerCase() !== 'solid') {
    return null;
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new Error('Invalid ASCII STL: file is not valid UTF-8 text');
  }

  // A single pass; the coordinate array is returned as grown (not trimmed) to avoid one more full-size copy.
  const { coords, triangleCount } = scanAsciiStl(text);
  const extent = new ExtentAccumulator();
  for (let i = 0; i < triangleCount * 9; i += 3) extent.add(coords[i]!, coords[i + 1]!, coords[i + 2]!);
  return { mesh: { kind: 'ascii', coords, triangleCount }, extent: extent.result() };
}

function scanAsciiStl(text: string): { coords: Float64Array; triangleCount: number } {
  let cursor = 0;
  const readLine = (): string | null => {
    while (cursor < text.length) {
      const start = cursor;
      while (cursor < text.length && text[cursor] !== '\r' && text[cursor] !== '\n') cursor++;
      const line = text.slice(start, cursor).trim();
      if (text[cursor] === '\r' && text[cursor + 1] === '\n') cursor += 2;
      else if (cursor < text.length) cursor++;
      if (line) return line;
    }
    return null;
  };

  const invalid = (detail: string): Error => new Error(`Invalid ASCII STL: ${detail}`);
  const tokensOf = (line: string): string[] => line.split(/\s+/);
  const firstLine = readLine();
  if (!firstLine || tokensOf(firstLine)[0]?.toLowerCase() !== 'solid') {
    throw invalid("expected a 'solid' header");
  }

  const expectKeywordLine = (keyword: string, secondaryKeyword?: string): string[] => {
    const line = readLine();
    const tokens = line ? tokensOf(line) : [];
    const matches = tokens[0]?.toLowerCase() === keyword
      && (secondaryKeyword === undefined
        ? tokens.length === 1
        : tokens[1]?.toLowerCase() === secondaryKeyword && tokens.length === 2);
    if (!matches) throw invalid(`expected '${[keyword, secondaryKeyword].filter(Boolean).join(' ')}'`);
    return tokens;
  };
  const parseNumber = (token: string, context: string): number => {
    if (!STL_NUMBER_PATTERN.test(token)) throw invalid(`invalid ${context} value '${token}'`);
    const value = Number(token);
    if (!Number.isFinite(value)) throw invalid(`non-finite ${context} value '${token}'`);
    return value;
  };

  let triangleCount = 0;
  let coords: Float64Array = new Float64Array(9 * ASCII_INITIAL_FACETS);
  let line = readLine();
  while (line !== null && tokensOf(line)[0]?.toLowerCase() !== 'endsolid') {
    const facetTokens = tokensOf(line);
    if (facetTokens.length !== 5
      || facetTokens[0]?.toLowerCase() !== 'facet'
      || facetTokens[1]?.toLowerCase() !== 'normal') {
      throw invalid("expected 'facet normal nx ny nz'");
    }
    parseNumber(facetTokens[2]!, 'normal');
    parseNumber(facetTokens[3]!, 'normal');
    parseNumber(facetTokens[4]!, 'normal');
    expectKeywordLine('outer', 'loop');

    if ((triangleCount + 1) * 9 > coords.length) coords = growCoordinates(coords);
    for (let vertexIndex = 0; vertexIndex < 3; vertexIndex++) {
      const vertexLine = readLine();
      const vertexTokens = vertexLine ? tokensOf(vertexLine) : [];
      if (vertexTokens.length !== 4 || vertexTokens[0]?.toLowerCase() !== 'vertex') {
        throw invalid('expected exactly three finite vertex coordinates');
      }
      const offset = triangleCount * 9 + vertexIndex * 3;
      coords[offset] = parseNumber(vertexTokens[1]!, 'vertex');
      coords[offset + 1] = parseNumber(vertexTokens[2]!, 'vertex');
      coords[offset + 2] = parseNumber(vertexTokens[3]!, 'vertex');
    }
    expectKeywordLine('endloop');
    expectKeywordLine('endfacet');

    triangleCount++;
    line = readLine();
  }

  if (line === null) throw invalid("missing 'endsolid' footer");
  if (readLine() !== null) throw invalid('unexpected content after the solid footer');
  if (triangleCount === 0) throw invalid('no facets found');
  return { coords, triangleCount };
}

function growCoordinates(coords: Float64Array): Float64Array {
  const grown = new Float64Array(coords.length * 2);
  grown.set(coords);
  return grown;
}

/** Mutable state of one rasterization: the accumulated grid plus the work and coverage counters. */
interface RasterState {
  readonly acc: Float64Array;
  readonly rows: number;
  readonly cols: number;
  readonly maxVisits: number;
  readonly rowSpan: Float64Array; // [left, right] candidate columns of the current row
  visits: number;
  covered: number;
}

/**
 * Rasterizes every triangle of `mesh` onto the grid whose origin is `extent.minX/minY` (node (r, c) sits at
 * x = minX + c·res, y = minY + r·res). Throws RangeError/Error in Spanish for the resolution, the grid size,
 * the work budget and for a mesh that covers no node.
 */
export function rasterizeStlMesh(
  mesh: StlMesh,
  resolution: number,
  extent: TerrainPointExtent,
  terrainIdPrefix = 'dtm',
  options: { maxVisits?: number } = {},
): DTMResult {
  validateTerrainResolution(resolution, 'Terrain');
  const cols = gridNodeCountForSpan(extent.maxX - extent.minX, resolution, 'Terrain width');
  const rows = gridNodeCountForSpan(extent.maxY - extent.minY, resolution, 'Terrain height');
  validateTerrainGridDimensions(rows, cols, 'Terrain');

  const state: RasterState = {
    acc: new Float64Array(rows * cols).fill(Number.NaN),
    rows,
    cols,
    maxVisits: options.maxVisits ?? MAX_STL_RASTER_VISITS,
    rowSpan: new Float64Array(2),
    visits: 0,
    covered: 0,
  };
  rasterizeMesh(mesh, resolution, extent, state);
  if (state.covered === 0) throw new Error(NO_COVERAGE_MESSAGE);

  return {
    grid: accumulatorToRows(state.acc, rows, cols),
    metadata: buildMetadata(extent, resolution, rows, cols, terrainIdPrefix),
    warnings: [],
  };
}

function rasterizeMesh(mesh: StlMesh, resolution: number, extent: TerrainPointExtent, state: RasterState): void {
  // Local coordinates in node units, float64: u = (X - minX) / res, v = (Y - minY) / res, z untouched.
  const triangle = new Float64Array(9);
  for (let index = 0; index < mesh.triangleCount; index++) {
    loadLocalTriangle(mesh, index, extent, resolution, triangle);
    rasterizeTriangle(state, triangle);
  }
}

/** Fills `out` with [u0, v0, z0, u1, v1, z1, u2, v2, z2] of one facet; the same vertex always gives the same (u, v). */
function loadLocalTriangle(
  mesh: StlMesh,
  index: number,
  extent: TerrainPointExtent,
  resolution: number,
  out: Float64Array,
): void {
  for (let vertex = 0; vertex < 3; vertex++) {
    let x: number;
    let y: number;
    let z: number;
    if (mesh.kind === 'binary') {
      const offset = STL_HEADER_BYTES + index * STL_FACET_BYTES + 12 + vertex * 12;
      x = mesh.view.getFloat32(offset, true);
      y = mesh.view.getFloat32(offset + 4, true);
      z = mesh.view.getFloat32(offset + 8, true);
    } else {
      const offset = index * 9 + vertex * 3;
      x = mesh.coords[offset]!;
      y = mesh.coords[offset + 1]!;
      z = mesh.coords[offset + 2]!;
    }
    out[vertex * 3] = snapToNode((x - extent.minX) / resolution);
    out[vertex * 3 + 1] = snapToNode((y - extent.minY) / resolution);
    out[vertex * 3 + 2] = z;
  }
}

/**
 * A coordinate within the node tolerance of `gridNodeCountForSpan` of a whole node count lands exactly on it, so the
 * extreme vertex falls on the last row/column that function admits. It depends only on the vertex (same input, same
 * operations), so every triangle sharing that vertex sees the same (u, v) and the edge function stays watertight.
 */
function snapToNode(coordinate: number): number {
  const nearest = Math.round(coordinate);
  return Math.abs(coordinate - nearest) <= ENDPOINT_RELATIVE_TOLERANCE ? nearest : coordinate;
}

function triangleArea(u0: number, v0: number, u1: number, v1: number, u2: number, v2: number): number {
  return (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
}

/**
 * Canonical edge function. Both triangles that share an edge evaluate the same expression with the same operands
 * (the endpoints are ordered lexicographically), so their values are exact opposites: a node on the shared edge
 * gives 0 in both and a node to either side is inside at least one. Do not "optimize" (DESIGN §8, risk 1).
 */
function edgeFunction(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
  if (ax < bx || (ax === bx && ay < by)) return (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  return -((ax - bx) * (py - by) - (ay - by) * (px - bx));
}

/** Widens `span` with the point where the edge a→b crosses the row `row` (a horizontal edge on it adds both ends). */
function addRowCrossing(
  ua: number, va: number, ub: number, vb: number, row: number, span: Float64Array,
): void {
  if (va === vb) {
    if (va !== row) return;
    span[0] = Math.min(span[0]!, ua, ub);
    span[1] = Math.max(span[1]!, ua, ub);
    return;
  }
  if ((va - row) * (vb - row) > 0) return;
  const u = ua + ((row - va) * (ub - ua)) / (vb - va);
  if (u < span[0]!) span[0] = u;
  if (u > span[1]!) span[1] = u;
}

/** Candidate columns of a row: crossings of the 3 edges, padded by one node (the edge test decides membership). */
function candidateColumns(tri: Float64Array, row: number, state: RasterState): boolean {
  const span = state.rowSpan;
  span[0] = Infinity;
  span[1] = -Infinity;
  addRowCrossing(tri[0]!, tri[1]!, tri[3]!, tri[4]!, row, span);
  addRowCrossing(tri[3]!, tri[4]!, tri[6]!, tri[7]!, row, span);
  addRowCrossing(tri[6]!, tri[7]!, tri[0]!, tri[1]!, row, span);
  return span[0]! <= span[1]!;
}

function rasterizeTriangle(state: RasterState, tri: Float64Array): void {
  const u0 = tri[0]!;
  const v0 = tri[1]!;
  const z0 = tri[2]!;
  const u1 = tri[3]!;
  const v1 = tri[4]!;
  const z1 = tri[5]!;
  const u2 = tri[6]!;
  const v2 = tri[7]!;
  const z2 = tri[8]!;
  const area = triangleArea(u0, v0, u1, v1, u2, v2);
  if (!(area !== 0)) return; // vertical or degenerate in plan: its neighbours cover the border
  const sign = area > 0 ? 1 : -1;

  const firstRow = Math.max(0, Math.ceil(Math.min(v0, v1, v2)));
  const lastRow = Math.min(state.rows - 1, Math.floor(Math.max(v0, v1, v2)));
  const minCol = Math.max(0, Math.ceil(Math.min(u0, u1, u2)));
  const maxCol = Math.min(state.cols - 1, Math.floor(Math.max(u0, u1, u2)));
  // No node column inside the box: nothing to visit, and without this every row of a tall sliver would be walked.
  if (maxCol < minCol) return;
  for (let r = firstRow; r <= lastRow; r++) {
    if (!candidateColumns(tri, r, state)) continue;
    const firstCol = Math.max(minCol, Math.ceil(state.rowSpan[0]!) - 1);
    const lastCol = Math.min(maxCol, Math.floor(state.rowSpan[1]!) + 1);
    if (lastCol < firstCol) continue;
    state.visits += lastCol - firstCol + 1;
    if (state.visits > state.maxVisits) throw new RangeError(OVERLAP_BUDGET_MESSAGE);
    for (let c = firstCol; c <= lastCol; c++) {
      const w0 = sign * edgeFunction(u1, v1, u2, v2, c, r);
      if (w0 < 0) continue;
      const w1 = sign * edgeFunction(u2, v2, u0, v0, c, r);
      if (w1 < 0) continue;
      const w2 = sign * edgeFunction(u0, v0, u1, v1, c, r);
      if (w2 < 0) continue;
      const sum = w0 + w1 + w2;
      if (!(sum > 0)) continue;
      const z = (w0 * z0 + w1 * z1 + w2 * z2) / sum; // convex combination: stays within [min z_i, max z_i]
      const k = r * state.cols + c;
      state.covered++;
      if (!(state.acc[k]! >= z)) state.acc[k] = z; // highest z wins; NaN loses against any number
    }
  }
}

function accumulatorToRows(acc: Float64Array, rows: number, cols: number): number[][] {
  const grid: number[][] = new Array(rows);
  for (let r = 0; r < rows; r++) grid[r] = Array.from(acc.subarray(r * cols, (r + 1) * cols));
  return grid;
}

/** Same shape as generateDTM; min_z/max_z come from the file's vertices, not from the grid. */
function buildMetadata(
  extent: TerrainPointExtent,
  resolution: number,
  rows: number,
  cols: number,
  terrainIdPrefix: string,
): DTMMetadata {
  const { minX, minY, minZ, maxZ } = extent;
  return {
    terrain_id: `${terrainIdPrefix}-${Math.floor(minX)}-${Math.floor(minY)}-${resolution}`,
    bounds: {
      min_x: minX,
      min_y: minY,
      min_z: minZ,
      max_x: minX + (cols - 1) * resolution,
      max_y: minY + (rows - 1) * resolution,
      max_z: maxZ,
    },
    resolution,
    grid_rows: rows,
    grid_cols: cols,
  };
}
