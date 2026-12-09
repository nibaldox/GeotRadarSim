/// <reference lib="webworker" />
import DxfParser from 'dxf-parser';
import type { DTMMetadata } from '../types/api';
import { preflightDxf } from '../utils/dxfPreflight';
import { MAX_DXF_TEXT_BYTES, validateDxfComplexity, validateTerrainFileSize } from '../utils/terrainLimits';
import { generateDTM } from './terrainDtm';
import { rasterizeStlMesh, readStlMesh } from './stlTin';

export interface TerrainWorkerInput {
  fileData: ArrayBuffer;
  filename: string;
  resolution: number;
  /**
   * `full` (default) parses the file and builds the DTM grid (STL: rasterizes its triangles; DXF: IDW).
   * `bounds` parses the file only far enough to compute the X/Y/Z min/max
   * envelope, returning the result without allocating the grid or rasterizing.
   * Used by the upload UI to suggest a resolution that fits under the cell cap.
   */
  mode?: 'full' | 'bounds';
}

/** Output of the worker when `mode: 'full'` (the default). */
export interface TerrainWorkerOutput {
  mode?: 'full';
  grid?: number[][];
  metadata?: DTMMetadata;
  warnings?: string[];
  error?: string;
}

/** Output of the worker when `mode: 'bounds'`. */
export interface TerrainBoundsWorkerOutput {
  mode: 'bounds';
  source: 'STL' | 'DXF';
  pointCount: number;
  /** Facets of the STL (all of them, no decimation); absent for DXF. */
  triangleCount?: number;
  bbox: {
    minX: number; maxX: number;
    minY: number; maxY: number;
    minZ: number; maxZ: number;
  };
  span: {
    x: number;
    y: number;
    z: number;
  };
}

export type TerrainWorkerMessage = TerrainWorkerOutput | TerrainBoundsWorkerOutput;

self.onmessage = async (e: MessageEvent<TerrainWorkerInput>) => {
  try {
    const { fileData, filename, resolution, mode = 'full' } = e.data;
    validateTerrainFileSize(fileData.byteLength);
    const isStl = filename.toLowerCase().endsWith('.stl');
    if (!isStl && fileData.byteLength > MAX_DXF_TEXT_BYTES) {
      throw new RangeError(`El DXF supera el límite de ${MAX_DXF_TEXT_BYTES / 1024 / 1024} MB de texto.`);
    }
    if (isStl) {
      handleStl(fileData, resolution, mode);
      return;
    }

    // DXF requires a string
    const decoder = new TextDecoder('utf-8');
    const text = decoder.decode(fileData);
    const points = parseDXF(text);
    if (points.length === 0) {
      throw new Error("No usable points found in file");
    }

    if (mode === 'bounds') {
      const bounds = computeBounds('DXF', points);
      self.postMessage(bounds);
      return;
    }

    const result = generateDTM(points, resolution);
    self.postMessage(result);
  } catch (err: any) {
    self.postMessage({ error: err.message || String(err) });
  }
};

/**
 * Walk the parsed point array once to compute the X/Y/Z envelope. O(points)
 * with no auxiliary allocations — the goal is to return the file's true
 * extent so the upload UI can suggest a resolution that fits the cell cap
 * without first paying the cost of building a full grid.
 */
function computeBounds(source: 'STL' | 'DXF', points: TerrainPoint[]): TerrainBoundsWorkerOutput {
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (const [x, y, z] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(minZ)) {
    throw new Error('Could not compute terrain bounds: no finite coordinates parsed');
  }
  return {
    mode: 'bounds',
    source,
    pointCount: points.length,
    bbox: { minX, maxX, minY, maxY, minZ, maxZ },
    span: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
  };
}

type TerrainPoint = [number, number, number];

/**
 * STL path: both modes read the whole mesh with the same function (so the preview extent is the extent that gets
 * rasterized); `full` rasterizes every triangle onto the grid, `bounds` only reports the envelope and the counts.
 */
function handleStl(fileData: ArrayBuffer, resolution: number, mode: 'full' | 'bounds'): void {
  const { mesh, extent } = readStlMesh(fileData);
  if (mode === 'bounds') {
    const bounds: TerrainBoundsWorkerOutput = {
      mode: 'bounds',
      source: 'STL',
      pointCount: 3 * mesh.triangleCount,
      triangleCount: mesh.triangleCount,
      bbox: extent,
      span: { x: extent.maxX - extent.minX, y: extent.maxY - extent.minY, z: extent.maxZ - extent.minZ },
    };
    self.postMessage(bounds);
    return;
  }
  self.postMessage(rasterizeStlMesh(mesh, resolution, extent));
}

type DxfCoordinate = { x?: unknown; y?: unknown; z?: unknown };
type DxfEntity = {
  type?: string;
  position?: DxfCoordinate;
  vertices?: DxfCoordinate[];
  elevation?: unknown;
};

function parseDXF(text: string): TerrainPoint[] {
  // dxf-parser@1.1.2 can loop forever on some malformed structures: reject them (and apply the
  // entity/vertex limits) in one linear pass before the parser ever sees the text.
  preflightDxf(text);
  const parser = new DxfParser();
  const dxf = parser.parseSync(text);
  const points: TerrainPoint[] = [];

  if (!dxf || !dxf.entities) return points;

  // Check the entire parsed entity set before allocating coordinate arrays.
  let vertices = 0;
  validateDxfComplexity(dxf.entities.length, 0);
  for (const entity of dxf.entities) {
    const ent = entity as unknown as DxfEntity;
    if (ent.type === 'POINT') vertices++;
    else if (ent.type === '3DFACE' || ent.type === 'LINE' || ent.type === 'POLYLINE' || ent.type === 'LWPOLYLINE') {
      vertices += ent.vertices?.length ?? 0;
    }
    validateDxfComplexity(dxf.entities.length, vertices);
  }

  const appendCoordinate = (
    coordinate: DxfCoordinate | undefined,
    entityElevation: unknown,
    context: string,
  ): void => {
    if (!coordinate) {
      throw new Error(`Invalid DXF: ${context} coordinates are missing`);
    }

    const z = coordinate.z === undefined ? entityElevation : coordinate.z;
    if (!Number.isFinite(coordinate.x) || !Number.isFinite(coordinate.y) || !Number.isFinite(z)) {
      throw new Error(`Invalid DXF: ${context} coordinates and Z elevation must be finite`);
    }

    points.push([coordinate.x as number, coordinate.y as number, z as number]);
  };

  for (const entity of dxf.entities) {
    const ent = entity as unknown as DxfEntity;
    switch (ent.type) {
      case 'POINT':
        appendCoordinate(ent.position, undefined, 'POINT');
        break;
      case '3DFACE':
      case 'LINE':
      case 'POLYLINE':
      case 'LWPOLYLINE':
        for (const vertex of ent.vertices ?? []) {
          const elevation = ent.type === 'POLYLINE' || ent.type === 'LWPOLYLINE'
            ? ent.elevation
            : undefined;
          appendCoordinate(vertex, elevation, `${ent.type} vertex`);
        }
        break;
    }
  }

  return points;
}
