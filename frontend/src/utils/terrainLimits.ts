// 400 MiB (419 430 400 bytes) admits a «400 MB» file under either convention while bounding reads. ASCII STL is
// decoded whole into one JS string, so the cap must stay below V8's maximum string length (2^29 − 24 characters,
// ~512 MiB); going past it would need a streaming ASCII parser (terrainSecurity.test.ts pins this).
export const MAX_TERRAIN_FILE_BYTES = 400 * 1024 * 1024;
// DXF parsing expands text into objects; cap it more tightly than binary STL.
export const MAX_DXF_TEXT_BYTES = 64 * 1024 * 1024;
export const MAX_DXF_ENTITIES = 250_000;
// Vertices of a DXF are kept as JS arrays and fed to the IDW. An STL has no facet cap: the importer
// rasterizes every triangle (workers/stlTin.ts), so only the file size and the grid size bound it.
export const MAX_DXF_VERTICES = 1_500_000;

// Watchdog for one terrain Worker job, from Worker start to its reply. Measured worst legitimate
// jobs (synthetic, fast desktop CPU, Node 22.23, 4 GB heap): with the triangle rasterizer
// (2026-12-09, evidence/writer-A/results.jsonl) a 400 MiB ASCII STL takes 3.0 s to preview and up to 3.05 s
// to import at ~1 M cells; a 400 MiB binary STL 0.07 s / 0.27 s. The DXF path (IDW, unchanged; Node 22.23 and
// Chromium 156 Worker, evidence/c2a/measure): a 60 MB DXF with 1.5 M vertices 1.2 s / 2.2 s; 250 000 DXF
// points 0.4 s / 0.7 s. The deadlines leave 40× (preview, ASCII STL) and 98× (import, ASCII STL) over the
// slowest of those, so slower user machines still finish legitimate files.
export const TERRAIN_PREVIEW_DEADLINE_MS = 120_000;
export const TERRAIN_IMPORT_DEADLINE_MS = 300_000;

export function validateTerrainFileSize(bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_TERRAIN_FILE_BYTES) {
    const actual = (bytes / 1024 / 1024).toFixed(2);
    throw new RangeError(`El archivo de terreno mide ${actual} MB (${bytes} bytes); el límite es ${MAX_TERRAIN_FILE_BYTES / 1024 / 1024} MB (${MAX_TERRAIN_FILE_BYTES} bytes).`);
  }
}

export function validateDxfComplexity(entities: number, vertices: number): void {
  if (entities > MAX_DXF_ENTITIES) throw new RangeError(`El DXF supera el límite de ${MAX_DXF_ENTITIES} entidades.`);
  if (vertices > MAX_DXF_VERTICES) throw new RangeError(`El DXF supera el límite de ${MAX_DXF_VERTICES} vértices.`);
}

export const MAX_TERRAIN_GRID_DIMENSION = 16_384;
export const MAX_TERRAIN_GRID_CELLS = 1_000_000;
// Cap the additional concatenated masks at 512 MiB; WASM and other buffers need separate headroom.
export const WASM_SENSITIVITY_MASK_BUDGET_BYTES = 512 * 1024 * 1024;

/**
 * Coarse-friendly resolution steps the UI uses when snapping a computed
 * suggestion to a value users can pick from a dropdown/slider. Kept in
 * ascending order so {@link suggestResolutionForSpan} can stop at the first
 * step that fits within the cell budget.
 */
export const NICE_RESOLUTION_STEPS = [
  0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000,
] as const;

export const ENDPOINT_RELATIVE_TOLERANCE = 1e-9;

// Etiquetas de los llamadores (api, workers, terrainEngine) en español para los mensajes que llegan a la UI.
const ETIQUETAS_ES: Record<string, string> = {
  Terrain: "Terreno",
  "Sensitivity terrain": "Terreno de sensibilidad",
  "Sensitivity terrain grid": "Malla de sensibilidad",
  "Synthetic terrain": "Terreno sintético",
  "Synthetic terrain width": "Ancho del terreno sintético",
  "Synthetic terrain height": "Alto del terreno sintético",
  "Terrain width": "Ancho del terreno",
  "Terrain height": "Alto del terreno",
  LOS: "LOS",
};
const etiqueta = (label: string): string => ETIQUETAS_ES[label] ?? label;
// Con la etiqueta «LOS» el mensaje conserva el inglés: radar-core/src/los.rs emite el mismo texto y
// losDifferential.test.ts compara TS y WASM byte a byte. Traducirlo rompería esa paridad.
const mensaje = (label: string, en: string, es: string): string => (label === "LOS" ? en : `${etiqueta(label)}: ${es}`);

/** Count nodes, admitting the next lattice point only for a tightly near-divisible span. */
export function gridNodeCountForSpan(span: number, resolution: number, label = "Terrain"): number {
  if (!Number.isFinite(span) || span <= 0) {
    throw new RangeError(mensaje(label, `${label} span must be finite and positive`, `el tramo debe ser finito y positivo.`));
  }
  if (!Number.isFinite(resolution) || resolution <= 0) {
    throw new RangeError(mensaje(label, `${label} resolution must be finite and positive`, `la resolución debe ser finita y positiva.`));
  }

  const intervals = span / resolution;
  if (!Number.isFinite(intervals)) {
    throw new RangeError(mensaje(label, `${label} span and resolution do not produce a finite grid dimension`, `el tramo y la resolución no producen una dimensión de malla finita.`));
  }
  if (intervals >= MAX_TERRAIN_GRID_DIMENSION) {
    throw new RangeError(
      mensaje(label, `${label} grid dimension exceeds the maximum of ${MAX_TERRAIN_GRID_DIMENSION.toLocaleString("en-US")} nodes`, `la dimensión de la malla supera el máximo de ${MAX_TERRAIN_GRID_DIMENSION.toLocaleString("en-US")} nodos.`),
    );
  }

  const completeIntervals = Math.floor(intervals);
  const nextIndex = completeIntervals + 1;
  let intervalCount = completeIntervals;

  // Compare only local distances, never the absolute world-coordinate magnitude.
  // This bounded tolerance absorbs subtraction noise from shifted origins while
  // keeping endpoint inclusion within one billionth of a resolution.
  const nextNodeOffset = nextIndex * resolution;
  const endpointDistance = nextNodeOffset - span;
  const endpointTolerance = resolution * ENDPOINT_RELATIVE_TOLERANCE;
  if (Number.isFinite(nextNodeOffset) && Number.isFinite(endpointDistance)
    && Math.abs(endpointDistance) <= endpointTolerance) {
    intervalCount = nextIndex;
  }

  if (intervalCount < 1) {
    throw new RangeError(mensaje(label, `${label} must span at least one resolution in both axes (minimum 2 nodes per axis)`, `debe abarcar al menos una resolución en ambos ejes (mínimo 2 nodos por eje).`));
  }

  return intervalCount + 1;
}

/** Validate a grid shape before constructing rows, result buffers, or worker state. */
export function validateTerrainGridDimensions(
  rows: number,
  cols: number,
  label = "Terrain",
): number {
  if (!Number.isSafeInteger(rows) || rows <= 0 || !Number.isSafeInteger(cols) || cols <= 0) {
    throw new RangeError(mensaje(label, `${label} grid dimensions must be positive safe integers`, `las dimensiones de la malla deben ser enteros seguros positivos.`));
  }
  if (rows > MAX_TERRAIN_GRID_DIMENSION || cols > MAX_TERRAIN_GRID_DIMENSION) {
    throw new RangeError(
      mensaje(label, `${label} grid dimension exceeds the maximum of ${MAX_TERRAIN_GRID_DIMENSION.toLocaleString("en-US")} nodes`, `la dimensión de la malla supera el máximo de ${MAX_TERRAIN_GRID_DIMENSION.toLocaleString("en-US")} nodos.`),
    );
  }

  const cells = rows * cols;
  if (!Number.isSafeInteger(cells) || cells > MAX_TERRAIN_GRID_CELLS) {
    throw new RangeError(
      mensaje(label, `${label} grid exceeds the maximum size of ${MAX_TERRAIN_GRID_CELLS.toLocaleString("en-US")} cells`, `la malla supera el tamaño máximo de ${MAX_TERRAIN_GRID_CELLS.toLocaleString("en-US")} celdas.`),
    );
  }
  return cells;
}

/** Shared resolution guard: area must remain representable by a finite non-zero number. */
export function validateTerrainResolution(resolution: number, label = "Terrain"): number {
  if (!Number.isFinite(resolution) || resolution <= 0) {
    throw new RangeError(mensaje(label, `${label} resolution must be finite and positive`, `la resolución debe ser finita y positiva.`));
  }
  const cellArea = resolution * resolution;
  if (!Number.isFinite(cellArea) || cellArea <= 0) {
    throw new RangeError(mensaje(label, `${label} resolution squared must be finite and non-zero to represent cell area`, `el cuadrado de la resolución debe ser finito y distinto de cero para representar el área de celda.`));
  }
  return cellArea;
}

/** Validate that finite per-cell area stays representable across the whole grid. */
export function validateTerrainTotalArea(cellArea: number, cellCount: number, label = "Terrain"): number {
  if (!Number.isFinite(cellArea) || cellArea <= 0 || !Number.isSafeInteger(cellCount) || cellCount <= 0) {
    throw new RangeError(mensaje(label, `${label} total grid area inputs must be finite and positive`, `los datos del área total de la malla deben ser finitos y positivos.`));
  }
  const totalArea = cellArea * cellCount;
  if (!Number.isFinite(totalArea)) {
    throw new RangeError(mensaje(label, `${label} total grid area must be finite`, `el área total de la malla debe ser finita.`));
  }
  return totalArea;
}

/**
 * Pick a resolution that fits a span into the given cell budget.
 *
 * The candidate steps (in ascending order) come from {@link NICE_RESOLUTION_STEPS}.
 * For each step, the resulting cell count is the exact product `(spanX / r + 1) * (spanY / r + 1)`,
 * which is what {@link gridNodeCountForSpan} actually allocates per axis.
 *
 * `safetyFactor` reserves a fraction of the budget for sparse rows that the IDW step might
 * densify, so we never sit right on the limit. Defaults to 0.85 (15% headroom).
 *
 * Returns the largest {@link NICE_RESOLUTION_STEPS} entry when even that step cannot keep the
 * grid under budget — callers should treat that as "the terrain is genuinely too large at any
 * supported resolution" and surface the underlying {@link validateTerrainGridDimensions} error.
 */
export function suggestResolutionForSpan(
  spanX: number,
  spanY: number,
  maxCells: number = MAX_TERRAIN_GRID_CELLS,
  safetyFactor: number = 0.85,
): number {
  if (!Number.isFinite(spanX) || spanX <= 0 || !Number.isFinite(spanY) || spanY <= 0) {
    throw new RangeError("Los valores del tramo deben ser finitos y positivos.");
  }
  if (!Number.isFinite(maxCells) || maxCells <= 0) {
    throw new RangeError("maxCells debe ser finito y positivo.");
  }
  if (!Number.isFinite(safetyFactor) || safetyFactor <= 0 || safetyFactor > 1) {
    throw new RangeError("safetyFactor debe estar en el intervalo (0, 1].");
  }

  const budget = maxCells * safetyFactor;
  for (const step of NICE_RESOLUTION_STEPS) {
    const cells = (spanX / step + 1) * (spanY / step + 1);
    if (cells <= budget) {
      return step;
    }
  }
  return NICE_RESOLUTION_STEPS[NICE_RESOLUTION_STEPS.length - 1]!;
}

/** Tope que impide la malla: `axis` = más de `MAX_TERRAIN_GRID_DIMENSION` nodos en un eje; `cells` = celdas. */
export type TerrainGridLimit = "cells" | "axis" | null;

export interface TerrainGridShape {
  /** Nodos en X. */
  cols: number;
  /** Nodos en Y. */
  rows: number;
  cells: number;
  /** `limit === null`: la malla cabe. */
  fits: boolean;
  /** Motivo por el que no cabe; el tope por eje tiene prioridad sobre el de celdas. */
  limit: TerrainGridLimit;
}

/**
 * Forma de la malla que producirá `generateDTM` para esta extensión: el mismo `gridNodeCountForSpan` por eje.
 * Una dimensión que supera el máximo no cabe (se informa con el conteo aproximado); un tramo degenerado (menor que
 * la resolución, no finito) devuelve `null` y lo informa el importador.
 */
export function terrainGridShape(spanX: number, spanY: number, resolution: number): TerrainGridShape | null {
  const axis = (span: number): number | null => {
    try {
      return gridNodeCountForSpan(span, resolution);
    } catch (error) {
      const intervals = span / resolution;
      const tooLong = Number.isFinite(intervals) && intervals >= MAX_TERRAIN_GRID_DIMENSION;
      if (tooLong && Number.isSafeInteger(Math.floor(intervals) + 1)) return Math.floor(intervals) + 1;
      if (error instanceof RangeError) return null;
      throw error;
    }
  };
  const cols = axis(spanX);
  const rows = axis(spanY);
  if (cols === null || rows === null) return null;
  const cells = cols * rows;
  let limit: TerrainGridLimit = null;
  if (cols > MAX_TERRAIN_GRID_DIMENSION || rows > MAX_TERRAIN_GRID_DIMENSION) limit = "axis";
  else if (cells > MAX_TERRAIN_GRID_CELLS) limit = "cells";
  return { cols, rows, cells, fits: limit === null, limit };
}

// Pasos del control «Resolución de importación» (0,5 a 5 m, de a 0,5 m).
const IMPORT_RESOLUTION_STEPS: readonly number[] = Array.from({ length: 10 }, (_, i) => (i + 1) * 0.5);
const FALLBACK_RESOLUTIONS: readonly number[] = [
  ...IMPORT_RESOLUTION_STEPS, ...NICE_RESOLUTION_STEPS.filter((step) => step > 5),
];

/**
 * Resolución con la que se importa un terreno cuando el plan aún no fija ninguna: la preferida si la malla cabe;
 * si no, la más fina de los pasos del control de importación (0,5–5 m) y de `NICE_RESOLUTION_STEPS` (>5 m) que sea
 * mayor que la preferida y quepa en `MAX_TERRAIN_GRID_CELLS`. Sin factor de seguridad: es el mismo límite que aplica
 * `generateDTM`. Si a la preferida la extensión no produce malla (tramo no finito o menor que la resolución) devuelve
 * la preferida: lo informa el importador. Lanza `RangeError` en español solo si una extensión válida no cabe en
 * ninguna resolución.
 */
export function fittingTerrainResolution(spanX: number, spanY: number, preferred: number): number {
  const shape = terrainGridShape(spanX, spanY, preferred);
  if (!shape || shape.fits) return preferred;
  for (const candidate of FALLBACK_RESOLUTIONS) {
    if (candidate > preferred && terrainGridShape(spanX, spanY, candidate)?.fits) return candidate;
  }
  throw new RangeError(
    `El terreno no cabe en ninguna resolución disponible (máximo ${formatTerrainNumber(MAX_TERRAIN_GRID_CELLS)} celdas): `
    + "reduce su extensión o divídelo en partes.",
  );
}

/** Número en formato es-CL independiente del ICU del navegador: coma decimal, punto de miles, sin ceros sobrantes. */
export function formatTerrainNumber(value: number): string {
  const [integer = "", fraction] = String(Math.round(value * 1e6) / 1e6).split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/gu, ".");
  return fraction ? `${grouped},${fraction}` : grouped;
}
