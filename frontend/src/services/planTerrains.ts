import type { DTMMetadata } from "../types/api";
import type { PlanPeriodId, PlanPeriodTerrain, PlanTerrainRef } from "../types/plan";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import { getTerrainGrid, releaseTerrain, uploadDXF, uploadSTL } from "./api";
import {
  decodeSampleTerrain, parseSampleTerrainManifest, resampleSampleTerrain, sha256Hex,
  SAMPLE_QUINQUENNIUM_ASSETS, SAMPLE_TERRAIN_DATA_FILE, SAMPLE_TERRAIN_MANIFEST_FILE, SAMPLE_TERRAIN_DIR,
} from "./sampleTerrain";

let revision = 0;
let instance = 0;
export function nextPlanInstance(): number { return ++instance; }

/** Serialización canónica inyectiva, independiente de la representación de NaN. */
export async function gridSha256(
  grid: readonly (readonly number[])[], minX: number, minY: number, resolution: number,
): Promise<string> {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  if (rows < 2 || cols < 2 || grid.some((row) => row.length !== cols)) {
    throw new RangeError("La grilla del terreno debe ser rectangular.");
  }
  const header = new TextEncoder().encode("geotradar-plan-grid-v1\n");
  const bytes = new Uint8Array(header.length + 32 + rows * cols * 8);
  bytes.set(header);
  const view = new DataView(bytes.buffer);
  let offset = header.length;
  view.setUint32(offset, rows, true); offset += 4;
  view.setUint32(offset, cols, true); offset += 4;
  for (const value of [minX, minY, resolution]) { view.setFloat64(offset, value, true); offset += 8; }
  for (const row of grid) {
    for (const value of row) {
      if (Number.isNaN(value)) view.setBigUint64(offset, 0x7ff8000000000000n, true);
      else view.setFloat64(offset, value, true);
      offset += 8;
    }
  }
  return sha256Hex(bytes);
}

async function makeTerrain(
  grid: number[][], metadata: DTMMetadata, source: Pick<PlanTerrainRef, "format" | "sampleAsset" | "fileSha256" | "fileBytes">,
  planInstance: number, periodId: PlanPeriodId,
): Promise<PlanPeriodTerrain> {
  const ref: PlanTerrainRef = {
    ...source, resolution: metadata.resolution, rows: metadata.grid_rows, cols: metadata.grid_cols,
    bounds: { ...metadata.bounds },
    gridSha256: await gridSha256(grid, metadata.bounds.min_x, metadata.bounds.min_y, metadata.resolution),
  };
  return createPlanPeriodTerrain(grid, ref, { terrain_id: `plan-${planInstance}-${periodId}`, epoch: ++revision });
}

export async function loadPlanSampleTerrain(
  asset: NonNullable<PlanTerrainRef["sampleAsset"]>, resolution: number, planInstance: number, periodId: PlanPeriodId,
): Promise<PlanPeriodTerrain> {
  const names = asset === "base" ? { manifest: SAMPLE_TERRAIN_MANIFEST_FILE, data: SAMPLE_TERRAIN_DATA_FILE }
    : SAMPLE_QUINQUENNIUM_ASSETS.find((entry) => entry.key === asset);
  if (!names) throw new RangeError("Terreno de ejemplo desconocido.");
  const root = `${import.meta.env.BASE_URL}${SAMPLE_TERRAIN_DIR}`;
  const manifestResponse = await fetch(root + names.manifest);
  if (!manifestResponse.ok) throw new Error("No se pudo cargar el manifiesto del terreno de ejemplo.");
  const manifest = parseSampleTerrainManifest(await manifestResponse.json(), names.data);
  const dataResponse = await fetch(root + names.data);
  if (!dataResponse.ok) throw new Error("No se pudo cargar el terreno de ejemplo.");
  const bytes = await dataResponse.arrayBuffer();
  const decoded = await decodeSampleTerrain(manifest, bytes);
  const sample = resampleSampleTerrain(decoded, manifest.source_extent, resolution);
  return makeTerrain(sample.grid, sample.metadata, {
    format: "SAMPLE", sampleAsset: asset, fileSha256: manifest.data.sha256, fileBytes: bytes.byteLength,
  }, planInstance, periodId);
}

export const IMPORT_FAILED = "No se pudo importar el terreno: el archivo no es un STL o DXF válido o está dañado.";
const GRID_FAILED = "No se pudo recuperar la malla del terreno importado.";

/** El detalle del importador va a la consola: puede venir en inglés o traer identificadores internos. */
async function withPublicError<T>(work: () => Promise<T>, publicMessage: string): Promise<T> {
  try {
    return await work();
  } catch (error) {
    console.warn(publicMessage, error);
    throw new Error(publicMessage);
  }
}

export const UNSUPPORTED_FORMAT = "Elige un archivo STL o DXF.";

/** Formato del archivo según su extensión, o `null` si no es STL ni DXF. */
export function terrainFileFormat(file: Pick<File, "name">): "STL" | "DXF" | null {
  return /\.stl$/i.test(file.name) ? "STL" : /\.dxf$/i.test(file.name) ? "DXF" : null;
}

/** `bytes` es el contenido ya leído del archivo: con él no se vuelve a leer. */
export async function loadPlanFileTerrain(
  file: File, resolution: number, planInstance: number, periodId: PlanPeriodId, bytes?: ArrayBuffer,
): Promise<PlanPeriodTerrain> {
  const format = terrainFileFormat(file);
  if (!format) throw new Error(UNSUPPORTED_FORMAT);
  const content = bytes ?? await file.arrayBuffer();
  const fileSha256 = await sha256Hex(content);
  const metadata = await withPublicError(
    async () => (format === "STL" ? uploadSTL(file, resolution) : uploadDXF(file, resolution)), IMPORT_FAILED,
  );
  try {
    const result = await withPublicError(() => getTerrainGrid(metadata.terrain_id), GRID_FAILED);
    return await makeTerrain(result.grid, result.metadata, {
      format, sampleAsset: null, fileSha256, fileBytes: content.byteLength,
    }, planInstance, periodId);
  } finally {
    releaseTerrain(metadata.terrain_id);
  }
}
