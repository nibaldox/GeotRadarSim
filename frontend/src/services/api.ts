/**
 * Local API Client for the Radar Monitoring Simulator WebApp.
 *
 * This replaces the previous HTTP fetch-based client. It delegates heavy processing
 * to local Web Workers and synchronous operations to local services, enabling
 * a 100% serverless WebApp deployable on GitHub Pages.
 */

import type {
  DTMMetadata,
  TerrainGridResponse,
  RadarConfig,
  SyntheticTerrainRequest,
  LOSRequest,
  AnalysisSnapshot,
  JobResponse,
  JobStatusResponse,
  SensitivityMapRequest,
  SensitivityMapResponse,
} from "../types/api";
import { LOSCellState } from "../types/api";

import { generateSyntheticTerrain } from "./terrainEngine";
import {
  SAMPLE_TERRAIN_DATA_FILE,
  SAMPLE_TERRAIN_DIR,
  SAMPLE_TERRAIN_LOAD_ERROR,
  SAMPLE_TERRAIN_MANIFEST_FILE,
  decodeSampleTerrain,
  parseSampleTerrainManifest,
  resampleSampleTerrain,
  sampleTerrainResolution,
} from "./sampleTerrain";
import {
  saveLocalTerrain,
  getLocalTerrain,
  identifyLocalTerrainImport,
  activateLocalTerrain as activateCachedTerrain,
  releaseLocalTerrain as releaseProvisionalTerrain,
  acquireLocalTerrainLease,
} from "./localDataStore";
import type { TerrainWorkerInput, TerrainWorkerMessage, TerrainWorkerOutput, TerrainBoundsWorkerOutput } from "../workers/terrainWorker";
import type { LOSWorkerInput, LOSWorkerOutput, LOSWorkerRequest } from "../workers/losWorker";
import type { SensitivityWorkerInput, SensitivityWorkerOutput } from "../workers/vectorWorker";
import { getComputeEngineSelection } from "./computeEngine";
import { losWorkerBudget, selectLOSPartitionCount } from "../utils/losParallelPolicy";
import { getLOSPerformanceMode } from "./losPerformance";
import { createModuleWorker } from "./moduleWorker";
import { acquireReusableLOSWorker, claimLOSParallelCoordinator, keepLOSWorkerIdle, resetLOSWorkerReuse, terminateLOSWorker } from "./losWorkerReuse";
import { loadCustomRadars } from "./customRadars";
import terrainWorkerUrl from "../workers/terrainWorker.ts?worker&url";
import losWorkerUrl from "../workers/losWorker.ts?worker&url";
import vectorWorkerUrl from "../workers/vectorWorker.ts?worker&url";
import { generatePDFBlob, generateCSVBlob } from "./exportEngine";
import type { LOSResponse } from "../types/api";
import type { QualityExportContext } from "../utils/qualityReport";
import {
  TERRAIN_IMPORT_DEADLINE_MS,
  TERRAIN_PREVIEW_DEADLINE_MS,
  validateTerrainFileSize,
  validateTerrainGridDimensions,
  validateTerrainResolution,
} from "../utils/terrainLimits";
import { scopedTerrainAbortSignal, terrainAbortError } from "./terrainAbort";
import { terrainGradientAt } from "../utils/sensitivity";

// Simulated Job Store for long-running worker tasks
const jobStore = new Map<string, JobStatusResponse>();
const losJobIds = new Set<string>();
const sensitivityJobIds = new Set<string>();
const activeLOSWorkers = new Map<string, Worker>();
const activeSensitivityWorkers = new Map<string, Worker>();
const jobTerrainLeaseReleases = new Map<string, () => void>();
let nextLOSJobSequence = 0;
let nextSensitivityJobSequence = 0;

function releaseJobTerrainLease(jobId: string): void {
  const release = jobTerrainLeaseReleases.get(jobId);
  if (!release) return;
  jobTerrainLeaseReleases.delete(jobId);
  release();
}

// Wall-time watchdog around the active LOS worker lifetime: it covers worker
// construction, message transport, and execution. A LOS job whose worker is
// still running after this budget is marked FAILED, its worker terminated,
// and its terrain lease released. Sensitivity workers are not watched; terrain workers have
// their own deadlines (see superviseTerrainWorker).
const LOS_WORKER_WATCHDOG_MS = 125_000;
const LOS_WORKER_WATCHDOG_ERROR =
  "El análisis LOS superó el tiempo máximo de 125 segundos y fue cancelado. " +
  "Aumente el tamaño de celda (m), reduzca el área o disminuya el alcance del radar e intente nuevamente.";

const losJobWatchdogs = new Map<string, ReturnType<typeof setTimeout>>();

function clearLosJobWatchdog(jobId: string): void {
  const timer = losJobWatchdogs.get(jobId);
  if (!timer) return;
  losJobWatchdogs.delete(jobId);
  clearTimeout(timer);
}

function detachLOSJobWorker(jobId: string): Worker | undefined {
  const worker = activeLOSWorkers.get(jobId);
  activeLOSWorkers.delete(jobId);
  clearLosJobWatchdog(jobId);
  return worker;
}

function terminateLOSJobWorker(jobId: string): void {
  const worker = detachLOSJobWorker(jobId);
  if (worker) terminateLOSWorker(worker);
}

// ────────────────────────────────────────────
// Radar Definitions (Hardcoded for local app)
// ────────────────────────────────────────────

const LOCAL_RADARS: Array<RadarConfig & { scan_time_min: number }> = [
  {
    model_id: "groundprobe-ssr-fx",
    display_name: "GroundProbe SSR-FX",
    manufacturer: "GroundProbe",
    min_range_m: 50.0,
    max_range_m: 2500.0,
    h_beam_width_deg: 150.0,
    v_beam_width_deg: 30.0,
    elevation_min_deg: -60.0,
    elevation_max_deg: 60.0,
    scan_pattern: "RAR",
    azimuth_range_deg: [-75.0, 75.0],
    scan_time_min: 4
  },
  {
    model_id: "ibis-arcsar360",
    display_name: "IBIS-ArcSAR360",
    manufacturer: "IDS GeoRadar",
    min_range_m: 50.0,
    max_range_m: 2500.0,
    h_beam_width_deg: 360.0,
    v_beam_width_deg: 40.0,
    elevation_min_deg: -60.0,
    elevation_max_deg: 60.0,
    scan_pattern: "SAR360",
    azimuth_range_deg: null,
    scan_time_min: 4
  },
  {
    model_id: "reutech-msr",
    display_name: "Reutech MSR",
    manufacturer: "Reutech Radar Systems",
    min_range_m: 50.0,
    max_range_m: 2500.0,
    h_beam_width_deg: 150.0,
    v_beam_width_deg: 30.0,
    elevation_min_deg: -60.0,
    elevation_max_deg: 60.0,
    scan_pattern: "RAR",
    azimuth_range_deg: [-75.0, 75.0],
    scan_time_min: 4
  },
  {
    model_id: "chcnav-ps-2000",
    display_name: "CHCNAV PS-2000",
    manufacturer: "CHC Navigation",
    min_range_m: 50.0,
    max_range_m: 5000.0,
    h_beam_width_deg: 360.0,
    v_beam_width_deg: 60.0,
    elevation_min_deg: -30.0,
    elevation_max_deg: 30.0,
    scan_pattern: "SAR360",
    azimuth_range_deg: null,
    scan_time_min: 2
  }
];

export function setApiBaseUrl(_url: string): void {
  // No-op in serverless mode
}

export function normalizeAzimuthRange(center: number, width: number): [number, number] | null {
  if (!Number.isFinite(center)) {
    throw new RangeError("El centro del azimut debe ser un número finito.");
  }
  if (!Number.isFinite(width) || width <= 0) {
    throw new RangeError("La apertura del azimut debe ser un número finito mayor que 0.");
  }
  if (width >= 360) return null;

  const normalizeAngle = (angle: number): number => {
    const normalized = ((angle % 360) + 360) % 360;
    return normalized > 180 ? normalized - 360 : normalized;
  };
  const normalizedCenter = normalizeAngle(center);
  const halfWidth = width / 2;

  return [
    normalizeAngle(normalizedCenter - halfWidth),
    normalizeAngle(normalizedCenter + halfWidth),
  ];
}

function validateRadarLimits(radar: RadarConfig): void {
  if (!Number.isFinite(radar.min_range_m) || !Number.isFinite(radar.max_range_m) ||
      radar.min_range_m < 0 || radar.min_range_m > radar.max_range_m) {
    throw new RangeError("Los límites de rango LOS deben ser finitos, no negativos y estar en orden.");
  }
  if (!Number.isFinite(radar.elevation_min_deg) || !Number.isFinite(radar.elevation_max_deg) ||
      radar.elevation_min_deg < -90 || radar.elevation_max_deg > 90 ||
      radar.elevation_min_deg > radar.elevation_max_deg) {
    throw new RangeError("Los límites de elevación LOS deben ser finitos, estar entre -90 y 90, y estar en orden.");
  }
}

// Every terrain Worker job (bounds preview or full import) is supervised the same way: it ends
// with the Worker's reply, a Worker error, its AbortSignal, or its deadline, whichever comes
// first. Each ending clears the handlers, the deadline and the abort listener, and terminates
// the Worker exactly once, so a cancelled or stuck parse never keeps a core busy.
function terrainDeadlineError(deadlineMs: number): Error {
  return new Error(
    `El procesamiento del terreno superó ${deadlineMs / 1000} s y se detuvo; revisa que el archivo sea válido.`,
  );
}

function throwIfTerrainAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw terrainAbortError();
}

function superviseTerrainWorker<T>(
  input: TerrainWorkerInput,
  deadlineMs: number,
  signal: AbortSignal | undefined,
  onReply: (data: TerrainWorkerMessage) => T,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let worker: Worker | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let settled = false;

    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      if (deadline !== undefined) clearTimeout(deadline);
      signal?.removeEventListener("abort", onAbort);
      if (worker) {
        worker.onmessage = null;
        worker.onerror = null;
        try {
          worker.terminate();
        } catch {
          // Preserve the first result or failure.
        }
      }
      settle();
    };
    const onAbort = (): void => finish(() => reject(terrainAbortError()));

    if (signal?.aborted) {
      reject(terrainAbortError());
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      worker = createModuleWorker(terrainWorkerUrl);
      deadline = setTimeout(() => finish(() => reject(terrainDeadlineError(deadlineMs))), deadlineMs);
      worker.onmessage = (e: MessageEvent<TerrainWorkerMessage>) => {
        finish(() => {
          try {
            resolve(onReply(e.data));
          } catch (error) {
            reject(error);
          }
        });
      };
      worker.onerror = (e) => finish(() => reject(new Error("Error del proceso de cálculo: " + e.message)));
      // Transfer, not copy, the file bytes: this ArrayBuffer is detached here and never read again
      // on the main thread (each upload or preview reads the File into its own buffer).
      worker.postMessage(input, [input.fileData]);
    } catch (error) {
      finish(() => reject(error));
    }
  });
}

// Helper to run the terrain worker in full (DTM-build) mode. Returns the
// stored metadata; persists the provisional grid in the local store as well.
function runTerrainWorkerFull(input: TerrainWorkerInput, signal?: AbortSignal): Promise<DTMMetadata> {
  return superviseTerrainWorker(input, TERRAIN_IMPORT_DEADLINE_MS, signal, (data) => {
    const output = data as TerrainWorkerOutput;
    if (output.error) throw new Error(output.error);
    const metadata = identifyLocalTerrainImport(output.metadata!);
    saveLocalTerrain({ metadata, grid: output.grid! });
    return metadata;
  });
}

// Helper to run the terrain worker in bounds (preview) mode. Returns the
// X/Y/Z envelope of the parsed file without building a grid or persisting
// any state — used by the upload UI to suggest a safe resolution.
function runTerrainWorkerBounds(input: TerrainWorkerInput, signal?: AbortSignal): Promise<TerrainBoundsWorkerOutput> {
  return superviseTerrainWorker(input, TERRAIN_PREVIEW_DEADLINE_MS, signal, (data) => {
    if ('error' in data && data.error) throw new Error(data.error);
    if (data.mode !== 'bounds') {
      throw new Error('Terrain worker returned non-bounds output for a preview request');
    }
    return data;
  });
}

/** Read the File for a terrain job, refusing to start (or to continue) once `signal` aborted. */
async function readTerrainFile(file: File, signal: AbortSignal | undefined): Promise<ArrayBuffer> {
  validateTerrainFileSize(file.size);
  throwIfTerrainAborted(signal);
  const fileData = await file.arrayBuffer();
  throwIfTerrainAborted(signal);
  return fileData;
}

// ────────────────────────────────────────────
// Terrain endpoints
// ────────────────────────────────────────────

/** Result of a bounds preview; the upload dialog uses it to suggest a resolution that fits the cell cap. */
export interface TerrainBoundsPreview {
  source: 'STL' | 'DXF';
  pointCount: number;
  /** Facets of the STL (all of them); absent for DXF. */
  triangleCount?: number;
  bbox: {
    minX: number; maxX: number;
    minY: number; maxY: number;
    minZ: number; maxZ: number;
  };
  span: { x: number; y: number; z: number };
}

/**
 * Imports a DXF grid provisionally; service callers must activate or release its terrain ID.
 * Aborting `signal` (default: the one scoped by `withTerrainAbortSignal`) terminates the Worker
 * and rejects with an `AbortError`.
 *
 * The terrain job functions MUST read `scopedTerrainAbortSignal()` before their first `await`
 * (here, in the default parameter): the scope only lasts while `withTerrainAbortSignal` runs
 * synchronously, so a read after an `await` gets no signal and cancellation silently stops
 * reaching the Worker. apiTerrainCancel.test.ts fails if the read moves.
 */
export async function uploadDXF(
  file: File,
  resolution?: number,
  signal: AbortSignal | undefined = scopedTerrainAbortSignal(),
): Promise<DTMMetadata> {
  const fileData = await readTerrainFile(file, signal);
  return runTerrainWorkerFull({ fileData, filename: file.name, resolution: resolution || 1.0 }, signal);
}

/** Imports an STL grid provisionally; same contract (and same synchronous signal read) as {@link uploadDXF}. */
export async function uploadSTL(
  file: File,
  resolution?: number,
  signal: AbortSignal | undefined = scopedTerrainAbortSignal(),
): Promise<DTMMetadata> {
  const fileData = await readTerrainFile(file, signal);
  return runTerrainWorkerFull({ fileData, filename: file.name, resolution: resolution || 1.0 }, signal);
}

/**
 * Read the file's X/Y/Z envelope without allocating a DTM. The upload UI uses this
 * to compute a per-file resolution that stays under the 1M-cell cap. Cancellable like
 * {@link uploadDXF}; it must also read the scoped signal before its first `await`.
 */
export async function previewTerrainBounds(
  file: File,
  signal: AbortSignal | undefined = scopedTerrainAbortSignal(),
): Promise<TerrainBoundsPreview> {
  const fileData = await readTerrainFile(file, signal);
  const result = await runTerrainWorkerBounds({
    fileData,
    filename: file.name,
    resolution: 1.0,
    mode: 'bounds',
  }, signal);
  return {
    source: result.source,
    pointCount: result.pointCount,
    triangleCount: result.triangleCount,
    bbox: result.bbox,
    span: result.span,
  };
}

/** Generates a synthetic grid provisionally; service callers must activate or release its terrain ID. */
export async function generateSynthetic(params: SyntheticTerrainRequest): Promise<DTMMetadata> {
  // Can be synchronous because it's fast
  const res = params.resolution || 2.0;
  const result = generateSyntheticTerrain(params.size_x, params.size_y, params.depth, res);
  const metadata = identifyLocalTerrainImport(result.metadata);
  saveLocalTerrain({ metadata, grid: result.grid });
  return metadata;
}

/**
 * Loads the bundled sample open pit (public/samples/, precomputed with the STL importer at 2 m)
 * provisionally, like an import; service callers must activate or release its terrain ID.
 *
 * The files come from this site (`connect-src 'self'`). Their size, SHA-256 and valid-cell count
 * are checked against the manifest. The resolution is `max(resolution, 2)`: coarser grids are
 * rebuilt from the 2 m base with the importer's criterion (see `resampleSampleTerrain`). Any
 * failure rejects with {@link SAMPLE_TERRAIN_LOAD_ERROR}.
 */
export async function loadSampleTerrain(resolution: number): Promise<DTMMetadata> {
  const target = sampleTerrainResolution(resolution);
  let terrain;
  try {
    const base = `${import.meta.env.BASE_URL}${SAMPLE_TERRAIN_DIR}`;
    const manifestResponse = await fetch(`${base}${SAMPLE_TERRAIN_MANIFEST_FILE}`);
    if (!manifestResponse.ok) throw new Error(`HTTP ${manifestResponse.status} (manifiesto)`);
    const manifest = parseSampleTerrainManifest(await manifestResponse.json());
    const dataResponse = await fetch(`${base}${SAMPLE_TERRAIN_DATA_FILE}`);
    if (!dataResponse.ok) throw new Error(`HTTP ${dataResponse.status} (datos)`);
    const decoded = await decodeSampleTerrain(manifest, await dataResponse.arrayBuffer());
    terrain = resampleSampleTerrain(decoded, manifest.source_extent, target);
  } catch (error) {
    console.warn("[sample terrain]", error);
    throw new Error(SAMPLE_TERRAIN_LOAD_ERROR);
  }
  const metadata = identifyLocalTerrainImport(terrain.metadata);
  saveLocalTerrain({ metadata, grid: terrain.grid });
  return metadata;
}

export async function getTerrainGrid(terrainId: string): Promise<TerrainGridResponse> {
  const terrain = getLocalTerrain(terrainId);
  if (!terrain) {
    throw new Error(`No se encontró el terreno '${terrainId}' en este equipo.`);
  }
  return {
    terrain_id: terrainId,
    metadata: terrain.metadata,
    grid: terrain.grid,
  };
}

/** Promote a generated terrain's provisional grid to the active cache owner. */
export function activateTerrain(terrainId: string): void {
  activateCachedTerrain(terrainId);
}

/**
 * Release the provisional grid returned by uploadDXF/uploadSTL/generateSynthetic/loadSampleTerrain.
 * Direct service callers should call this when abandoning an import or after a
 * worker has synchronously acquired its terrain lease; active grids are safe.
 */
export function releaseTerrain(terrainId: string): void {
  releaseProvisionalTerrain(terrainId);
}

// ────────────────────────────────────────────
// Analysis endpoints
// ────────────────────────────────────────────

function effectiveLOSRadar(req: LOSRequest): RadarConfig {
  const radar = resolveRadar(req.radar_model_id);
  if (!radar) throw new Error("No se encontró el modelo de radar.");

  const effectiveRadar: RadarConfig = { ...radar };
  delete effectiveRadar.scan_time_min;
  if (req.range_min_m !== undefined) effectiveRadar.min_range_m = req.range_min_m;
  if (req.range_max_m !== undefined) effectiveRadar.max_range_m = req.range_max_m;
  if (req.el_min_deg !== undefined) effectiveRadar.elevation_min_deg = req.el_min_deg;
  if (req.el_max_deg !== undefined) effectiveRadar.elevation_max_deg = req.el_max_deg;
  validateRadarLimits(effectiveRadar);

  if (req.az_center_deg !== undefined || req.az_width_deg !== undefined) {
    const center = req.az_center_deg !== undefined ? req.az_center_deg : 0;
    const width = req.az_width_deg !== undefined ? req.az_width_deg : radar.h_beam_width_deg;

    effectiveRadar.azimuth_range_deg = normalizeAzimuthRange(center, width);
    effectiveRadar.scan_pattern = "RAR"; // Azimuth overrides use the RAR path; null range remains full-circle.
  }

  return effectiveRadar;
}

/** A costly WASM batch reuses one coordinator and its resident terrain. Otherwise
 * run independent single-worker jobs within the same hardware and mode budget. */
export function selectLOSBatchConcurrency(requests: readonly LOSRequest[]): number {
  if (requests.length < 2) return 1;
  const terrain = getLocalTerrain(requests[0]!.terrain_id);
  if (!terrain) throw new Error("No hay terreno cargado.");
  const { grid_rows: rows, grid_cols: cols, bounds, resolution } = terrain.metadata;
  const mode = getLOSPerformanceMode();
  const budget = losWorkerBudget(rows * cols, mode);
  if (budget > 1 && getComputeEngineSelection().engine === "wasm") {
    for (const req of requests) {
      const radar = effectiveLOSRadar(req);
      const { x, y, z } = req.radar_position;
      const az = radar.scan_pattern === "SAR360" ? null : radar.azimuth_range_deg;
      const partitions = selectLOSPartitionCount(
        [rows, cols, bounds.min_x, bounds.min_y, resolution],
        [x, y, z, radar.min_range_m, radar.max_range_m, radar.elevation_min_deg, radar.elevation_max_deg,
          !!az, az?.[0] ?? NaN, az?.[1] ?? NaN],
        mode,
      );
      if (partitions > 1) return 1;
    }
  }
  return Math.min(requests.length, budget);
}

const losCompletions = new Map<string, Set<(job: JobStatusResponse) => void>>();

function notifyLOSCompletion(job: JobStatusResponse): void {
  const listeners = losCompletions.get(job.job_id);
  losCompletions.delete(job.job_id);
  listeners?.forEach(resolve => resolve(job));
}

export async function runLOSAnalysis(req: LOSRequest, options?: { parallel?: boolean }): Promise<JobResponse> {
  const terrain = getLocalTerrain(req.terrain_id);
  if (!terrain) throw new Error("No hay terreno cargado.");

  const metadataRows = terrain.metadata.grid_rows;
  const metadataCols = terrain.metadata.grid_cols;
  validateTerrainGridDimensions(metadataRows, metadataCols, "Terrain");
  validateTerrainResolution(terrain.metadata.resolution, "Terrain");
  const gridRows = terrain.grid.length;
  const gridCols = terrain.grid[0]?.length ?? 0;
  validateTerrainGridDimensions(gridRows, gridCols, "Terrain");
  if (gridRows !== metadataRows || gridCols !== metadataCols ||
      terrain.grid.some((row) => !Array.isArray(row) || row.length !== gridCols)) {
    throw new RangeError("Las dimensiones de la malla del terreno no coinciden con los metadatos.");
  }

  const effectiveRadar = effectiveLOSRadar(req);
  const jobId = `los-job-${Date.now().toString(16)}-${nextLOSJobSequence++}`;
  const createdAt = new Date().toISOString();
  losJobIds.add(jobId);
  jobStore.set(jobId, { job_id: jobId, status: "PENDING", created_at: createdAt });

  const selection = getComputeEngineSelection();
  const radarInput = {
    radar_position: [req.radar_position.x, req.radar_position.y, req.radar_position.z],
    radar_config: effectiveRadar,
    engine: selection.engine,
    engine_explicit: selection.explicit,
  } satisfies Pick<LOSWorkerInput, "radar_position" | "radar_config" | "engine" | "engine_explicit">;
  jobTerrainLeaseReleases.set(jobId, acquireLocalTerrainLease(req.terrain_id));
  const complete = (job: JobStatusResponse) => {
    jobStore.set(jobId, job);
    releaseJobTerrainLease(jobId);
    notifyLOSCompletion(job);
  };
  const markFailed = (error: string) => {
    if (!losJobIds.has(jobId) || jobStore.get(jobId)?.status !== "PENDING") return;
    complete({ job_id: jobId, status: "FAILED", error, created_at: createdAt });
  };

  // Arm the watchdog around the whole active worker lifetime. Every terminal
  // path (completion, worker error, construction or postMessage failure,
  // cancellation) must clear it; late timers after those paths are ignored.
  losJobWatchdogs.set(jobId, setTimeout(() => {
    if (!losJobIds.has(jobId) || jobStore.get(jobId)?.status !== "PENDING") return;
    markFailed(LOS_WORKER_WATCHDOG_ERROR);
    terminateLOSJobWorker(jobId);
  }, LOS_WORKER_WATCHDOG_MS));

  let synchronousFailure = false;
  try {
    if (selection.engine !== "wasm") resetLOSWorkerReuse();
    const reusable = selection.engine === "wasm" ? acquireReusableLOSWorker(req.terrain_id) : undefined;
    const activeWorker = reusable?.worker ?? createModuleWorker(losWorkerUrl);
    // An overlapping batch already has one worker per radar. At most one active LOS job
    // can fan out, and a multi-radar caller can reserve the threads for its own jobs.
    const allowParallel = selection.engine === "wasm" && options?.parallel !== false &&
      activeLOSWorkers.size === 0 && claimLOSParallelCoordinator(activeWorker);
    const workerRadarInput = selection.engine === "wasm"
      ? { ...radarInput, performance_mode: getLOSPerformanceMode(), ...(allowParallel ? { allow_parallel: true } : {}) }
      : radarInput;
    const workerInput: LOSWorkerRequest = reusable?.worker
      ? { ...workerRadarInput, engine: "wasm", job_id: jobId, terrain_id: req.terrain_id }
      : {
          ...workerRadarInput,
          ...(reusable ? { job_id: jobId, terrain_id: req.terrain_id } : {}),
          grid: terrain.grid,
          bounds: terrain.metadata.bounds,
          resolution: terrain.metadata.resolution,
        };
    activeLOSWorkers.set(jobId, activeWorker);
    const isActive = () => losJobIds.has(jobId) &&
      activeLOSWorkers.get(jobId) === activeWorker && jobStore.get(jobId)?.status === "PENDING";

    activeWorker.onmessage = (e: MessageEvent<LOSWorkerOutput>) => {
      if (!isActive()) return;
      const replyJobId = e.data?.job_id;
      const matchesJob = replyJobId === jobId;
      // A legacy untagged reply is only accepted from a fresh worker. On a
      // reused worker, a duplicate or late reply must never settle the new job.
      if (!matchesJob && (replyJobId !== undefined || reusable?.worker !== undefined)) return;
      let keepWorker = false;
      try {
        if (typeof e.data.error === "string") {
          markFailed(e.data.error);
        } else {
          const { job_id: _replyJobId, terrain_id: replyTerrainId, ...resultData } = e.data;
          const confirmsTerrain = replyTerrainId === req.terrain_id &&
            resultData.engine_used === "wasm" && resultData.engine_fallback === undefined;
          if ((reusable?.worker !== undefined || replyTerrainId !== undefined) && !confirmsTerrain) {
            markFailed("El worker LOS no confirmó el terreno del análisis.");
            return;
          }
          if (resultData.flat_quality_grid && (!resultData.shadow_grid || !resultData.quality_grid)) {
            const { shadow_grid, quality_grid } = inflateLOSResult(
              resultData.flat_quality_grid,
              terrain.metadata.grid_rows,
              terrain.metadata.grid_cols,
              resultData.cell_states
            );
            resultData.shadow_grid = shadow_grid;
            resultData.quality_grid = quality_grid;
          }
          complete({
            job_id: jobId,
            status: "COMPLETED",
            result: resultData,
            created_at: createdAt
          });
          keepWorker = matchesJob && confirmsTerrain && getLocalTerrain(req.terrain_id) === terrain;
        }
      } catch (error) {
        markFailed(error instanceof Error ? error.message : String(error));
      } finally {
        detachLOSJobWorker(jobId);
        if (!(keepWorker && reusable && keepLOSWorkerIdle(activeWorker, reusable.generation))) {
          terminateLOSWorker(activeWorker);
        }
      }
    };

    const failWorker = (message: string) => {
      if (!isActive()) return;
      markFailed(message);
      terminateLOSJobWorker(jobId);
    };
    activeWorker.onerror = (event) => failWorker(event.message);
    activeWorker.onmessageerror = () => failWorker("No se pudo recibir el resultado del análisis LOS.");

    activeWorker.postMessage(workerInput);
  } catch (err) {
    synchronousFailure = true;
    markFailed(err instanceof Error ? err.message : String(err));
    terminateLOSJobWorker(jobId);
  }

  return { job_id: jobId, status: synchronousFailure ? "FAILED" : "PENDING" };
}

/** Immediate status by default (also used for sensitivity). LOS consumers may
 * subscribe atomically: no await separates the status check and registration. */
export async function getLOSJob(jobId: string, options?: { waitForCompletion?: boolean }): Promise<JobStatusResponse> {
  const job = jobStore.get(jobId);
  if (!job) throw new Error("No se encontró el trabajo.");
  if (!options?.waitForCompletion || job.status !== "PENDING") return job;
  if (!losJobIds.has(jobId)) throw new Error("El trabajo no corresponde a un análisis LOS.");
  return new Promise(resolve => {
    const listeners = losCompletions.get(jobId) ?? new Set();
    listeners.add(resolve);
    losCompletions.set(jobId, listeners);
  });
}

/** Release a terminal LOS job after its result or failure has been consumed. */
export function releaseLOSJob(jobId: string): void {
  if (!losJobIds.has(jobId)) return;
  const job = jobStore.get(jobId);
  if (job?.status === "PENDING") return;
  jobStore.delete(jobId);
  losJobIds.delete(jobId);
  releaseJobTerrainLease(jobId);
}

/** Cancel an obsolete LOS job and discard any eventual worker message. */
export function cancelLOSAnalysis(jobId: string): void {
  if (!losJobIds.has(jobId)) return;
  const job = jobStore.get(jobId);
  losJobIds.delete(jobId);
  jobStore.delete(jobId);
  releaseJobTerrainLease(jobId);
  terminateLOSJobWorker(jobId);
  if (job?.status === "PENDING") {
    notifyLOSCompletion({ ...job, status: "FAILED", error: "El análisis LOS fue cancelado." });
  }
}

// ────────────────────────────────────────────
// Radar endpoints
// ────────────────────────────────────────────

/**
 * Resolve a radar model by id: bundled profiles first, then the user's custom profiles
 * (re-read and re-derived from `localStorage` on every call, so a deleted profile is gone).
 */
export function resolveRadar(modelId: string): RadarConfig | undefined {
  return LOCAL_RADARS.find(r => r.model_id === modelId) ??
    loadCustomRadars(LOCAL_RADARS).find(r => r.model_id === modelId);
}

/** Synchronous catalog: bundled profiles in their fixed order, then the custom ones. */
export function getRadarCatalog(): RadarConfig[] {
  return [...LOCAL_RADARS, ...loadCustomRadars(LOCAL_RADARS)];
}

/** Bundled profiles only (used to check custom-profile name and id uniqueness). */
export function getBuiltinRadars(): RadarConfig[] {
  return [...LOCAL_RADARS];
}

export async function listRadars(): Promise<RadarConfig[]> {
  return getRadarCatalog();
}

export async function getRadar(modelId: string): Promise<RadarConfig> {
  const radar = resolveRadar(modelId);
  if (!radar) throw new Error("No se encontró el radar.");
  return radar;
}

// ────────────────────────────────────────────
// Export endpoints
// ────────────────────────────────────────────

export async function exportPDF(
  snapshot: AnalysisSnapshot,
  customResult?: LOSResponse,
  context?: QualityExportContext,
  radarModelNames?: readonly (string | null)[]
): Promise<Blob> {
  if (!snapshot || !customResult) {
    throw new Error("No hay datos de análisis para exportar. Calcula primero la cobertura LOS.");
  }
  // Sin nombres se conserva la llamada de tres argumentos, como en `exportCSV` con `scan`.
  return radarModelNames === undefined
    ? generatePDFBlob(snapshot, customResult, context)
    : generatePDFBlob(snapshot, customResult, context, radarModelNames);
}

export async function exportCSV(
  snapshot: AnalysisSnapshot,
  customResult?: LOSResponse,
  context?: QualityExportContext,
  scan?: import("../utils/scanTime").ScanTimeExport,
): Promise<Blob> {
  if (!snapshot || !customResult) {
    throw new Error("No hay datos de análisis para exportar. Calcula primero la cobertura LOS.");
  }
  return scan === undefined ? generateCSVBlob(snapshot, customResult, context) : generateCSVBlob(snapshot, customResult, context, scan);
}

function inflateLOSResult(
  flatQuality: Float32Array,
  rows: number,
  cols: number,
  cellStates?: Uint8Array
): { shadow_grid: boolean[][]; quality_grid: number[][] } {
  if (cellStates && cellStates.length !== rows * cols) {
    throw new RangeError("Las dimensiones de los estados de celda LOS no coinciden con la malla del terreno.");
  }
  const shadow_grid: boolean[][] = [];
  const quality_grid: number[][] = [];

  for (let r = 0; r < rows; r++) {
    const shadowRow = new Array<boolean>(cols);
    const qualityRow = new Array<number>(cols);
    const rowOffset = r * cols;
    for (let c = 0; c < cols; c++) {
      const idx = rowOffset + c;
      const q = flatQuality[idx] ?? -1;
      shadowRow[c] = cellStates?.[idx] === LOSCellState.SHADOW;
      qualityRow[c] = Number.isFinite(q) && q >= 0 ? q : 0;
    }
    shadow_grid.push(shadowRow);
    quality_grid.push(qualityRow);
  }

  return { shadow_grid, quality_grid };
}

function sameSensitivityTerrainKey(
  left: AnalysisSnapshot["terrainKey"],
  right: AnalysisSnapshot["terrainKey"],
): boolean {
  return left.terrain_id === right.terrain_id && left.epoch === right.epoch;
}

function prepareSensitivityWorkerInput(
  req: SensitivityMapRequest,
): { terrain: ReturnType<typeof getLocalTerrain> & {}; input: SensitivityWorkerInput } {
  const terrainKey = req?.terrainKey;
  if (!terrainKey || !terrainKey.terrain_id || !Number.isSafeInteger(terrainKey.epoch) || terrainKey.epoch < 0) {
    throw new RangeError("La clave del terreno para la sensibilidad no es válida.");
  }
  const terrain = getLocalTerrain(terrainKey.terrain_id);
  if (!terrain) throw new Error("No hay terreno cargado.");
  if (terrain.metadata.terrain_id !== terrainKey.terrain_id) {
    throw new RangeError("La clave del terreno para la sensibilidad no coincide con el terreno cargado.");
  }

  const rows = terrain.metadata.grid_rows;
  const cols = terrain.metadata.grid_cols;
  validateTerrainGridDimensions(rows, cols, "Sensitivity terrain");
  validateTerrainResolution(terrain.metadata.resolution, "Sensitivity terrain");
  const gridRows = Array.isArray(terrain.grid) ? terrain.grid.length : 0;
  const gridCols = terrain.grid[0]?.length ?? 0;
  validateTerrainGridDimensions(gridRows, gridCols, "Sensitivity terrain grid");
  if (gridRows !== rows || gridCols !== cols ||
      terrain.grid.some((row) => !Array.isArray(row) || row.length !== cols)) {
    throw new RangeError("Las dimensiones de la malla para la sensibilidad no coinciden con los metadatos.");
  }
  if (!Number.isFinite(terrain.metadata.bounds.min_x) || !Number.isFinite(terrain.metadata.bounds.min_y)) {
    throw new RangeError("El origen del terreno para la sensibilidad debe ser finito.");
  }

  if (!Array.isArray(req.observations) || req.observations.length === 0 || req.observations.length > 0xffff) {
    throw new RangeError("La sensibilidad requiere entre 1 y 65535 observaciones de radar individuales.");
  }
  const ids = new Set<string>();
  const cellCount = rows * cols;
  for (const observation of req.observations) {
    if (!observation || typeof observation.analysisId !== "string" || !observation.analysisId || ids.has(observation.analysisId)) {
      throw new RangeError("Las observaciones de sensibilidad requieren IDs de análisis estables y únicos.");
    }
    ids.add(observation.analysisId);
    const snapshot = observation.snapshot;
    if (!snapshot || snapshot.analysisId !== observation.analysisId ||
        !Array.isArray(snapshot.sourceAnalysisIds) || snapshot.sourceAnalysisIds.length !== 1 ||
        snapshot.sourceAnalysisIds[0] !== observation.analysisId ||
        !sameSensitivityTerrainKey(snapshot.terrainKey, terrainKey)) {
      throw new RangeError("La instantánea del análisis no coincide con el terreno activo ni con el ID del análisis.");
    }
    if (!Array.isArray(snapshot.radars) || snapshot.radars.length !== 1) {
      throw new RangeError("La sensibilidad requiere una instantánea individual del radar para cada análisis.");
    }
    const radar = snapshot.radars[0]!;
    if (typeof radar.radarId !== "string" || !radar.radarId || typeof radar.radarModelId !== "string" ||
        !radar.radarModelId || !radar.position || !Number.isFinite(radar.position.x) ||
        !Number.isFinite(radar.position.y) || !Number.isFinite(radar.position.z)) {
      throw new RangeError("El origen del radar para la sensibilidad requiere un ID estable y una posición finita.");
    }
    if (observation.grid_rows !== rows || observation.grid_cols !== cols ||
        observation.resolution !== terrain.metadata.resolution ||
        !(observation.cell_states instanceof Uint8Array) || observation.cell_states.length !== cellCount) {
      throw new RangeError("Las dimensiones, la resolución o la longitud de los estados de celda de la observación no coinciden con el terreno activo.");
    }
  }

  const selection = getComputeEngineSelection();
  return {
    terrain,
    input: {
      type: "SENSITIVITY",
      terrainKey: { ...terrainKey },
      grid: terrain.grid,
      grid_rows: rows,
      grid_cols: cols,
      resolution: terrain.metadata.resolution,
      bounds: terrain.metadata.bounds,
      observations: req.observations,
      engine: selection.engine,
      engine_explicit: selection.explicit,
    },
  };
}

function validateSensitivityWorkerOutput(
  data: SensitivityWorkerOutput,
  req: SensitivityMapRequest,
  terrain: NonNullable<ReturnType<typeof getLocalTerrain>>,
): SensitivityMapResponse {
  const { grid_rows: rows, grid_cols: cols, resolution } = terrain.metadata;
  const expectedIds = req.observations.map((observation) => observation.analysisId);
  const validIds = Array.isArray(data.sourceAnalysisIds) && data.sourceAnalysisIds.length === expectedIds.length &&
    data.sourceAnalysisIds.every((id, index) => id === expectedIds[index]);
  if (!data.terrainKey || !sameSensitivityTerrainKey(data.terrainKey, req.terrainKey) || !validIds ||
      data.grid_rows !== rows || data.grid_cols !== cols || data.resolution !== resolution ||
      !(data.flat_sensitivity_grid instanceof Float32Array) || data.flat_sensitivity_grid.length !== rows * cols ||
      !(data.observer_count instanceof Uint16Array) || data.observer_count.length !== rows * cols ||
      "sensitivityGrid" in data) {
    throw new RangeError("El proceso de sensibilidad devolvió un origen o unas dimensiones de mapa no válidas.");
  }

  for (let index = 0; index < rows * cols; index++) {
    const row = Math.floor(index / cols);
    const col = index % cols;
    const gradientAvailable = terrainGradientAt(terrain.grid, row, col, resolution) !== null;
    const expectedObserverCount = gradientAvailable
      ? req.observations.reduce((count, observation) => count + Number(observation.cell_states[index] === LOSCellState.VISIBLE), 0)
      : 0;
    const count = data.observer_count[index]!;
    const value = data.flat_sensitivity_grid[index]!;
    if (count !== expectedObserverCount ||
        (count === 0 ? !Number.isNaN(value) : !Number.isFinite(value) || value < 0 || value > 1.00001)) {
      throw new RangeError("La máscara, el gradiente o el número de observadores del proceso de sensibilidad no coinciden con los estados de celda LOS individuales.");
    }
  }
  return data;
}

export async function runSensitivityAnalysis(req: SensitivityMapRequest): Promise<JobResponse> {
  const { terrain, input } = prepareSensitivityWorkerInput(req);
  const jobId = `job-${Date.now().toString(16)}-${nextSensitivityJobSequence++}`;
  const createdAt = new Date().toISOString();
  sensitivityJobIds.add(jobId);
  jobStore.set(jobId, { job_id: jobId, status: "PENDING", created_at: createdAt });
  jobTerrainLeaseReleases.set(jobId, acquireLocalTerrainLease(req.terrainKey.terrain_id));

  const markFailed = (error: string) => {
    if (!sensitivityJobIds.has(jobId) || jobStore.get(jobId)?.status !== "PENDING") return;
    jobStore.set(jobId, { job_id: jobId, status: "FAILED", error, created_at: createdAt });
    releaseJobTerrainLease(jobId);
  };
  let worker: Worker | undefined;
  let cleanupWorker: (() => void) | null = null;
  let synchronousFailure = false;

  try {
    worker = createModuleWorker(vectorWorkerUrl);
    const activeWorker = worker;
    activeSensitivityWorkers.set(jobId, activeWorker);
    let workerCleaned = false;
    cleanupWorker = () => {
      if (workerCleaned) return;
      workerCleaned = true;
      if (activeSensitivityWorkers.get(jobId) === activeWorker) activeSensitivityWorkers.delete(jobId);
      activeWorker.onmessage = null;
      activeWorker.onerror = null;
      try {
        activeWorker.terminate();
      } catch {
        // Keep the terminal result or failure already recorded for this job.
      }
    };
    const isActive = () => sensitivityJobIds.has(jobId) &&
      activeSensitivityWorkers.get(jobId) === activeWorker && jobStore.get(jobId)?.status === "PENDING";

    activeWorker.onmessage = (event: MessageEvent<SensitivityWorkerOutput>) => {
      if (!isActive()) return;
      if (event.data.error) {
        markFailed(event.data.error);
      } else {
        try {
          const result = validateSensitivityWorkerOutput(event.data, req, terrain);
          jobStore.set(jobId, { job_id: jobId, status: "COMPLETED", result, created_at: createdAt });
          releaseJobTerrainLease(jobId);
        } catch (error) {
          markFailed(error instanceof Error ? error.message : String(error));
        }
      }
      cleanupWorker?.();
    };

    activeWorker.onerror = (event) => {
      if (!isActive()) return;
      markFailed(event.message);
      cleanupWorker?.();
    };

    activeWorker.postMessage(input);
  } catch (error) {
    synchronousFailure = true;
    markFailed(error instanceof Error ? error.message : String(error));
    if (worker) {
      if (cleanupWorker) {
        cleanupWorker();
      } else {
        if (activeSensitivityWorkers.get(jobId) === worker) activeSensitivityWorkers.delete(jobId);
        worker.onmessage = null;
        worker.onerror = null;
        try {
          worker.terminate();
        } catch {
          // Keep the original job failure if termination also throws.
        }
      }
    }
  }

  return { job_id: jobId, status: synchronousFailure ? "FAILED" : "PENDING" };
}

/** Release a terminal sensitivity job after its result or failure has been consumed. */
export function releaseSensitivityJob(jobId: string): void {
  if (!sensitivityJobIds.has(jobId)) return;
  const job = jobStore.get(jobId);
  if (!job || job.status === "PENDING") return;
  jobStore.delete(jobId);
  sensitivityJobIds.delete(jobId);
  releaseJobTerrainLease(jobId);
}

export function cancelSensitivityAnalysis(jobId: string): void {
  if (!sensitivityJobIds.has(jobId)) return;
  const job = jobStore.get(jobId);
  if (job && job.status !== "PENDING") return;
  jobStore.delete(jobId);
  sensitivityJobIds.delete(jobId);
  releaseJobTerrainLease(jobId);
  const worker = activeSensitivityWorkers.get(jobId);
  if (!worker) return;
  activeSensitivityWorkers.delete(jobId);
  worker.onmessage = null;
  worker.onerror = null;
  try {
    worker.terminate();
  } catch {
    // The job has already been removed, so late worker messages are fenced off.
  }
}
