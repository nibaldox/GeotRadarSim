/**
 * Zustand store for LOS analysis state management.
 *
 * Owns result/history provenance and fences asynchronous analyses whenever
 * their terrain, radar selection, position, or deployed network changes.
 */

import { create } from "zustand";
import * as apiModule from "../services/api";
import {
  runLOSAnalysis as apiRunLOS,
  listRadars as apiListRadars,
  getRadarCatalog as apiGetRadarCatalog,
  getBuiltinRadars as apiGetBuiltinRadars,
  getLOSJob,
} from "../services/api";
import { CUSTOM_RADAR_NOT_FOUND_ERROR, deleteCustomRadar, isCustomRadarId, saveCustomRadar } from "../services/customRadars";
import type { CustomRadarInput } from "../services/customRadars";
import type {
  AnalysisRadarIdentity,
  AnalysisRadarOverrides,
  AnalysisRadarScan,
  AnalysisRadarSnapshot,
  AnalysisSnapshot,
  Point3D,
  RadarConfig,
  LOSResponse,
} from "../types/api";
import { LOSCellState } from "../types/api";
import { HISTORY_LIMIT, nextAnalysisIdentity } from "../utils/analysisIdentity";
import { freezeRadarScan, isValidScanTimeMin, SCAN_TIME_RANGE_ERROR } from "../utils/scanTime";

export interface TerrainKey {
  terrain_id: string;
  epoch: number;
}

export interface HistoryEntry {
  origin?: "agent" | "user";
  position: Point3D;
  coveragePct: number | null;
  timestamp: string;
  result: LOSResponse;
  radarId: string;
  selected?: boolean;
  /** Optional only for legacy/test-created entries; new results always set both. */
  terrain_id?: string;
  terrain_epoch?: number;
  /** Immutable provenance for newly produced history items. */
  snapshot?: AnalysisSnapshot;
}

// ─── Multi-Radar types ───────────────────────────────────────────────────────

export const RADAR_COLORS = [
  "#ff4444", "#44aaff", "#44ff88", "#ffaa00",
  "#cc44ff", "#ff88cc", "#00ffcc", "#ffff44",
];

export interface DeployedRadar {
  id: string;
  modelId: string;
  position: Point3D;
  color: string;
  // Per-radar overrides
  rangeMin?: number;
  rangeMax?: number;
  elMin?: number;
  elMax?: number;
  azCenter?: number;
  azWidth?: number;
  scanTimeMin?: number;
  // Result from its own analysis
  result?: LOSResponse;
}

type RadarOverrides = AnalysisRadarOverrides;
export type CustomRadarActionResult = { ok: true; modelId: string } | { ok: false; error: string };
export const CUSTOM_RADAR_MISSING_PROFILE_ERROR =
  "El perfil seleccionado ya no existe; elige otro modelo antes de ubicar el radar.";
export const CUSTOM_RADAR_DEPLOYED_ERROR =
  "No se puede eliminar: hay radares ubicados con este perfil. Quítalos primero.";
/** `reason` is set only for `cancelled`: "user" = the app's Cancel button, "agent" = the waiter's own signal. */
export type AnalysisOutcome = { status: "published" | "superseded" | "failed" | "cancelled"; analysisId: string | null; error: string | null; terrainId: string; epoch: number | null; reason?: "user" | "agent" };
type InternalOutcome = Omit<AnalysisOutcome, "terrainId" | "epoch">;

interface SingleAnalysisSnapshot {
  terrainKey: TerrainKey;
  radarId: string;
  position: Point3D;
  overrides: RadarOverrides;
  scanTimeOverride: number | null;
  scan: AnalysisRadarScan | undefined;
}

// ─── Store interface ─────────────────────────────────────────────────────────

export interface AnalysisState {
  radars: RadarConfig[];
  selectedRadarId: string | null;
  radarPosition: Point3D | null;
  losResult: LOSResponse | null;
  /** Provenance paired atomically with losResult; absent for legacy results. */
  activeSnapshot: AnalysisSnapshot | null;
  loading: boolean;
  inFlightOrigin: "agent" | "user" | null;
  error: string | null;
  rangeMinOverride: number | null;
  rangeMaxOverride: number | null;
  elMinOverride: number | null;
  elMaxOverride: number | null;
  azCenterOverride: number | null;
  azWidthOverride: number | null;
  scanTimeOverride: number | null;
  history: HistoryEntry[];
  terrainKey: TerrainKey | null;
  terrainTransitioning: boolean;

  // Multi-radar
  deployedRadars: DeployedRadar[];
  unifiedLos: LOSResponse | null;
  multiLoading: boolean;

  loadRadars: () => Promise<void>;
  selectRadar: (modelId: string | null) => void;
  /** Validate, persist and select a new custom profile (same reset path as `selectRadar`). */
  addCustomRadar: (input: CustomRadarInput) => CustomRadarActionResult;
  /** Delete a custom profile; refused while a deployed radar uses it. History is kept. */
  removeCustomRadar: (modelId: string) => CustomRadarActionResult;
  /** Re-read the custom profiles from localStorage (another tab changed them). */
  refreshCustomRadars: () => void;
  setRadarPosition: (position: Point3D) => void;
  setRangeOverrides: (min: number | null, max: number | null) => void;
  setElevationOverrides: (min: number | null, max: number | null) => void;
  setAzimuthOverrides: (center: number | null, width: number | null) => void;
  setScanTimeOverride: (minutes: number | null) => void;
  runAnalysis: (terrainId: string) => Promise<void>;
  runAnalysisAndWait: (terrainId: string, options?: { signal?: AbortSignal }) => Promise<AnalysisOutcome>;
  setOverrides: (overrides: Partial<RadarOverrides>) => void;
  setHistorySelection: (analysisIds: string[]) => boolean;
  /** Cancel any in-flight single or multi LOS analysis (never the radar catalog load). */
  cancelAnalysis: () => void;
  clearResult: () => void;
  clearHistory: () => void;
  restoreHistoryEntry: (index: number) => void;
  toggleHistoryEntrySelection: (index: number) => void;
  removeHistoryEntry: (index: number) => void;
  beginTerrainTransition: () => void;
  activateTerrain: (terrainKey: TerrainKey) => void;
  restoreTerrainAfterFailure: (terrainKey: TerrainKey | null) => void;

  // Multi-radar actions
  deployCurrentRadar: () => void;
  removeDeployedRadar: (id: string) => void;
  clearDeployedRadars: () => void;
  runMultiAnalysis: (terrainId: string) => Promise<void>;
}

// ─── Helper: merge multiple LOSResponse results into one ────────────────────

/**
 * Merge individual LOS results into their union view. Geometric quality v2:
 * merged incidence = max over individual VISIBLE finite incidence values;
 * merged projection = RMS over individual VISIBLE finite projections only.
 * Missing/legacy projections stay unavailable (NaN), never fabricated zeros,
 * and the merge only claims the geometric-v2 tag when every source result does.
 */
export function mergeResults(results: LOSResponse[]): LOSResponse {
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
  const shadow_grid: boolean[][] = Array.from({ length: rows }, () => Array(cols).fill(false));
  const quality_grid: number[][] = Array.from({ length: rows }, () => Array(cols).fill(0));
  let visibleCount = 0;
  let shadowCount = 0;
  let unknownRayCount = 0;

  for (let idx = 0; idx < size; idx++) {
    const states = results.map((result) => result.cell_states[idx]!);
    let mergedState: number;
    if (states.includes(LOSCellState.NODATA)) mergedState = LOSCellState.NODATA;
    else if (states.includes(LOSCellState.VISIBLE)) mergedState = LOSCellState.VISIBLE;
    else if (states.includes(LOSCellState.UNKNOWN_RAY)) mergedState = LOSCellState.UNKNOWN_RAY;
    else if (states.includes(LOSCellState.SHADOW)) mergedState = LOSCellState.SHADOW;
    else if (states.includes(LOSCellState.OUTSIDE_FOV)) mergedState = LOSCellState.OUTSIDE_FOV;
    else mergedState = LOSCellState.OUT_OF_RANGE;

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
      quality_grid[row]![col] = mergedQuality;
      flat_quality_grid[idx] = mergedQuality;
      flat_projection_grid[idx] = projectionContributors > 0
        ? Math.sqrt(projectionSumSquares / projectionContributors)
        : Number.NaN;
    } else if (mergedState === LOSCellState.SHADOW) {
      shadowCount++;
      shadow_grid[row]![col] = true;
    } else if (mergedState === LOSCellState.UNKNOWN_RAY) {
      unknownRayCount++;
    }
  }

  const coverage_polygon = results
    .flatMap((result) => result.coverage_polygon)
    .filter(([x, y], index, points) => points.findIndex(([otherX, otherY]) => otherX === x && otherY === y) === index)
    .slice(0, 500);

  const shadow_zones: Array<{ zone_id: number; cell_count: number }> = [];
  const visited = new Uint8Array(size);
  let zoneId = 0;
  for (let idx = 0; idx < size; idx++) {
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

  const candidateCount = visibleCount + shadowCount + unknownRayCount;
  return {
    shadow_grid,
    cell_states,
    grid_rows: rows,
    grid_cols: cols,
    resolution,
    quality_grid,
    flat_quality_grid,
    ...(allVersioned ? { quality_model: "geometric-v2" as const } : {}),
    flat_projection_grid,
    coverage_pct: candidateCount > 0 ? Number(((visibleCount / candidateCount) * 100).toFixed(2)) : null,
    completeness_pct: candidateCount > 0
      ? Number((((visibleCount + shadowCount) / candidateCount) * 100).toFixed(2))
      : null,
    visible_area_m2: visibleCount * resolution * resolution,
    coverage_polygon,
    shadow_zones,
  };
}

const samePoint = (left: Point3D | null, right: Point3D): boolean =>
  left !== null && left.x === right.x && left.y === right.y && left.z === right.z;

const sameTerrainKey = (left: TerrainKey | null, right: TerrainKey): boolean =>
  left !== null && left.terrain_id === right.terrain_id && left.epoch === right.epoch;

const clearDeployedResults = (radars: DeployedRadar[]): DeployedRadar[] =>
  radars.map((radar) => {
    const clean = { ...radar, position: { ...radar.position } };
    delete clean.result;
    return clean;
  });

type SnapshotRadarInput = Omit<AnalysisRadarSnapshot, "scan" | "identity"> & { readonly scan: AnalysisRadarScan | undefined; readonly identity: AnalysisRadarIdentity | undefined };

const createAnalysisSnapshot = (
  terrainKey: TerrainKey,
  radars: readonly SnapshotRadarInput[],
  sourceAnalysisIds: readonly string[],
  generation: number,
): AnalysisSnapshot => {
  const sourceIds = Object.freeze([...new Set(sourceAnalysisIds)]);
  const immutableRadars = Object.freeze(radars.map((radar) => Object.freeze({
    radarId: radar.radarId,
    radarModelId: radar.radarModelId,
    position: Object.freeze({ ...radar.position }),
    overrides: Object.freeze({ ...radar.overrides }),
    ...(radar.scan ? { scan: Object.freeze({ timeMin: radar.scan.timeMin, overridden: radar.scan.overridden, factorySweepDeg: radar.scan.factorySweepDeg }) } : {}),
    ...(radar.identity ? { identity: Object.freeze({ number: radar.identity.number, color: radar.identity.color }) } : {}),
  })));
  return Object.freeze({
    terrainKey: Object.freeze({ ...terrainKey }),
    analysisId: sourceIds.length === 1 ? sourceIds[0]! : null,
    sourceAnalysisIds: sourceIds,
    generation,
    radars: immutableRadars,
  });
};

// ─── Store ───────────────────────────────────────────────────────────────────

export const useAnalysisStore = create<AnalysisState>((set, get) => {
  let requestGeneration = 0;
  let lastHistoryNumber = 0;
  const waiters = new Map<number, (outcome: InternalOutcome) => void>();
  const finish = (id: number, outcome: InternalOutcome) => { const resolve = waiters.get(id); waiters.delete(id); resolve?.(outcome); };
  let radarListGeneration = 0;
  // Bumped whenever a custom profile is added or removed: a catalog load that started
  // before the change must not overwrite the newer list (and resurrect a deleted model).
  let catalogRevision = 0;
  let preTransitionTerrainKey: TerrainKey | null = null;
  let preTransitionRadarPosition: Point3D | null = null;
  const trackedLOSJobs = new Map<number, Set<string>>();

  const trackLOSJob = (requestId: number, jobId: string): void => {
    const jobs = trackedLOSJobs.get(requestId) ?? new Set<string>();
    jobs.add(jobId);
    trackedLOSJobs.set(requestId, jobs);
  };

  const callLOSJobControl = (operation: "cancelLOSAnalysis" | "releaseLOSJob", jobId: string): void => {
    const exports = apiModule as unknown as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(exports, operation)) return;
    const control = exports[operation];
    if (typeof control === "function") control(jobId);
  };

  const resolveScanProfile = (state: AnalysisState, id: string): RadarConfig | undefined => {
    const local = state.radars.find(r => r.model_id === id);
    if (local) return local;
    const exports = apiModule as unknown as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(exports, "resolveRadar")) return undefined;
    const resolve = exports.resolveRadar;
    return typeof resolve === "function" ? resolve(id) ?? undefined : undefined;
  };

  const settleLOSJob = (requestId: number, jobId: string, cancel: boolean): void => {
    callLOSJobControl(cancel ? "cancelLOSAnalysis" : "releaseLOSJob", jobId);
    const jobs = trackedLOSJobs.get(requestId);
    jobs?.delete(jobId);
    if (jobs?.size === 0) trackedLOSJobs.delete(requestId);
  };

  const cancelRequestLOSJobs = (requestId: number): void => {
    for (const jobId of [...(trackedLOSJobs.get(requestId) ?? [])]) {
      settleLOSJob(requestId, jobId, true);
    }
  };

  const releaseRequestLOSJobs = (requestId: number): void => {
    for (const jobId of [...(trackedLOSJobs.get(requestId) ?? [])]) {
      settleLOSJob(requestId, jobId, false);
    }
  };

  const advanceRequestGeneration = (pendingOutcome: InternalOutcome = { status: "superseded", analysisId: null, error: null }): number => {
    requestGeneration += 1;
    for (const id of waiters.keys()) finish(id, { ...pendingOutcome });
    for (const requestId of [...trackedLOSJobs.keys()]) cancelRequestLOSJobs(requestId);
    return requestGeneration;
  };

  const overridesFor = (state: AnalysisState): RadarOverrides => ({
    rangeMin: state.rangeMinOverride,
    rangeMax: state.rangeMaxOverride,
    elMin: state.elMinOverride,
    elMax: state.elMaxOverride,
    azCenter: state.azCenterOverride,
    azWidth: state.azWidthOverride,
  });

  const sameOverrides = (left: RadarOverrides, right: RadarOverrides): boolean =>
    left.rangeMin === right.rangeMin && left.rangeMax === right.rangeMax &&
    left.elMin === right.elMin && left.elMax === right.elMax &&
    left.azCenter === right.azCenter && left.azWidth === right.azWidth;

  const currentTerrainMatches = (state: AnalysisState, key: TerrainKey): boolean => {
    if (state.terrainTransitioning) return false;
    if (state.terrainKey) return sameTerrainKey(state.terrainKey, key);
    // Direct store callers without an activated terrain key retain the legacy epoch-0 path.
    return key.epoch === 0;
  };

  const entryMatchesTerrain = (entry: HistoryEntry, state: AnalysisState): boolean => {
    if (state.terrainTransitioning) return false;
    if (state.terrainKey) {
      return entry.terrain_id === state.terrainKey.terrain_id && entry.terrain_epoch === state.terrainKey.epoch;
    }
    return entry.terrain_epoch === 0;
  };

  const entryMatchesKey = (entry: HistoryEntry, key: TerrainKey): boolean =>
    entry.terrain_id === key.terrain_id && entry.terrain_epoch === key.epoch;

  const invalidateCurrentResults = (state: AnalysisState): Partial<AnalysisState> => ({
    losResult: null,
    activeSnapshot: null,
    loading: false,
    inFlightOrigin: null,
    error: null,
    history: state.history.map((entry) => ({ ...entry, selected: false })),
    deployedRadars: clearDeployedResults(state.deployedRadars),
    unifiedLos: null,
    multiLoading: false,
  });

  const snapshotIsCurrent = (state: AnalysisState, snapshot: SingleAnalysisSnapshot): boolean =>
    currentTerrainMatches(state, snapshot.terrainKey) &&
    state.selectedRadarId === snapshot.radarId &&
    samePoint(state.radarPosition, snapshot.position) &&
    sameOverrides(overridesFor(state), snapshot.overrides) && state.scanTimeOverride === snapshot.scanTimeOverride;

  const isCurrentSingleRequest = (requestId: number, snapshot: SingleAnalysisSnapshot): boolean =>
    requestId === requestGeneration && snapshotIsCurrent(get(), snapshot);

  const deployedSnapshotMatches = (state: AnalysisState, expected: DeployedRadar[]): boolean => {
    if (state.deployedRadars.length !== expected.length) return false;
    return expected.every((radar, index) => {
      const current = state.deployedRadars[index];
      return !!current && current.id === radar.id && current.modelId === radar.modelId &&
        samePoint(current.position, radar.position) && current.rangeMin === radar.rangeMin &&
        current.rangeMax === radar.rangeMax && current.elMin === radar.elMin &&
        current.elMax === radar.elMax && current.azCenter === radar.azCenter &&
        current.azWidth === radar.azWidth && current.scanTimeMin === radar.scanTimeMin;
    });
  };

  const isCurrentMultiRequest = (
    requestId: number,
    terrainKey: TerrainKey,
    deployedSnapshot: DeployedRadar[],
  ): boolean => {
    const state = get();
    return requestId === requestGeneration && currentTerrainMatches(state, terrainKey) &&
      deployedSnapshotMatches(state, deployedSnapshot);
  };

  const invalidateForConfigurationChange = (pendingOutcome?: InternalOutcome): Partial<AnalysisState> => {
    advanceRequestGeneration(pendingOutcome);
    return invalidateCurrentResults(get());
  };

  const recomputeSelectedHistory = (history: HistoryEntry[], state: AnalysisState): LOSResponse | null => {
    const selected = history.filter((entry) => entry.selected && entryMatchesTerrain(entry, state));
    if (selected.length === 0) return null;
    if (selected.length === 1) return selected[0]!.result;
    const [first, ...rest] = selected;
    if (rest.some((entry) => !entryMatchesKey(entry, {
      terrain_id: first!.terrain_id ?? "",
      epoch: first!.terrain_epoch ?? -1,
    }))) {
      return first!.result;
    }
    return mergeResults(selected.map((entry) => entry.result));
  };

  const snapshotForSelectedHistory = (
    history: HistoryEntry[],
    state: AnalysisState,
    generation: number,
  ): AnalysisSnapshot | null => {
    const selected = history.filter((entry) => entry.selected && entryMatchesTerrain(entry, state));
    if (selected.length === 0 || selected.some((entry) => !entry.snapshot)) return null;
    if (selected.length === 1) return selected[0]!.snapshot!;
    const snapshots = selected.map((entry) => entry.snapshot!);
    const sourceIds = snapshots.flatMap((snapshot) => snapshot.sourceAnalysisIds);
    const radars = snapshots.flatMap((snapshot) => snapshot.radars.map((radar) => ({ ...radar, scan: radar.scan, identity: radar.identity })));
    return createAnalysisSnapshot(snapshots[0]!.terrainKey, radars, sourceIds, generation);
  };

  const startAnalysis = async (terrainId: string, resolve?: (outcome: InternalOutcome) => void, signal?: AbortSignal) => {
      const initialState = get();
      if (initialState.terrainTransitioning) { resolve?.({ status: "superseded", analysisId: null, error: null }); return; }
      const { selectedRadarId, radarPosition } = initialState;
      if (resolve && signal?.aborted) { resolve({ status: "cancelled", analysisId: null, error: null, reason: "agent" }); return; }
      if (!resolve && radarPosition && (![radarPosition.x, radarPosition.y, radarPosition.z].every(Number.isFinite) || Object.values(overridesFor(initialState)).some(v => v !== null && !Number.isFinite(v)))) {
        advanceRequestGeneration();
        set({ loading: false, multiLoading: false, inFlightOrigin: null, error: "La posición y los ajustes del radar deben ser números finitos." });
        return;
      }
      if (resolve && radarPosition && (![radarPosition.x, radarPosition.y, radarPosition.z].every(Number.isFinite) || Object.values(overridesFor(initialState)).some(v => v !== null && !Number.isFinite(v)))) {
        resolve({ status: "failed", analysisId: null, error: "INVALID_ARGUMENT" }); return;
      }
      if (initialState.scanTimeOverride !== null && !isValidScanTimeMin(initialState.scanTimeOverride)) {
        if (resolve) resolve({ status: "failed", analysisId: null, error: "INVALID_ARGUMENT" });
        else { advanceRequestGeneration(); set({ loading: false, multiLoading: false, inFlightOrigin: null, error: SCAN_TIME_RANGE_ERROR }); }
        return;
      }
      if (!selectedRadarId || !radarPosition) {
        set({ error: "Elige un modelo de radar y ubícalo antes de calcular.", loading: false });
        resolve?.({ status: "failed", analysisId: null, error: "Elige un modelo de radar y ubícalo antes de calcular." });
        return;
      }

      const terrainKey = initialState.terrainKey ?? { terrain_id: terrainId, epoch: 0 };
      if (terrainKey.terrain_id !== terrainId) { resolve?.({ status: "superseded", analysisId: null, error: null }); return; }
      const model = resolveScanProfile(initialState, selectedRadarId);
      const snapshot: SingleAnalysisSnapshot = {
        terrainKey: { ...terrainKey },
        radarId: selectedRadarId,
        position: { ...radarPosition },
        overrides: overridesFor(initialState),
        scanTimeOverride: initialState.scanTimeOverride,
        scan: model ? freezeRadarScan(model, initialState.scanTimeOverride) ?? undefined : undefined,
      };
      const requestId = advanceRequestGeneration();
      if (resolve) {
        const abort = () => {
          if (requestGeneration !== requestId || !waiters.has(requestId)) return;
          finish(requestId, { status: "cancelled", analysisId: null, error: null, reason: "agent" });
          set({ ...invalidateForConfigurationChange() });
        };
        signal?.addEventListener("abort", abort, { once: true });
        waiters.set(requestId, outcome => { signal?.removeEventListener("abort", abort); resolve(outcome); });
      }
      set({
        loading: true,
        inFlightOrigin: resolve ? "agent" : "user",
        multiLoading: false,
        error: null,
        losResult: null,
        activeSnapshot: null,
        unifiedLos: null,
        deployedRadars: clearDeployedResults(get().deployedRadars),
        history: get().history.map((entry) => ({ ...entry, selected: false })),
      });

      try {
        const jobResp = await apiRunLOS({
          terrain_id: snapshot.terrainKey.terrain_id,
          radar_position: { ...snapshot.position },
          radar_model_id: snapshot.radarId,
          range_min_m: snapshot.overrides.rangeMin ?? undefined,
          range_max_m: snapshot.overrides.rangeMax ?? undefined,
          el_min_deg: snapshot.overrides.elMin ?? undefined,
          el_max_deg: snapshot.overrides.elMax ?? undefined,
          az_center_deg: snapshot.overrides.azCenter ?? undefined,
          az_width_deg: snapshot.overrides.azWidth ?? undefined,
        });
        trackLOSJob(requestId, jobResp.job_id);
        if (!isCurrentSingleRequest(requestId, snapshot)) {
          settleLOSJob(requestId, jobResp.job_id, true);
          finish(requestId, { status: "superseded", analysisId: null, error: null });
          return;
        }

        const poll = async () => {
          if (!isCurrentSingleRequest(requestId, snapshot)) {
            cancelRequestLOSJobs(requestId);
            finish(requestId, { status: "superseded", analysisId: null, error: null });
            return;
          }
          try {
            const statusResp = await getLOSJob(jobResp.job_id);
            if (!isCurrentSingleRequest(requestId, snapshot)) {
              cancelRequestLOSJobs(requestId);
              finish(requestId, { status: "superseded", analysisId: null, error: null });
              return;
            }
            if (statusResp.status === "COMPLETED" && statusResp.result) {
              let published = false;
              try { set((state) => {
                if (requestId !== requestGeneration || !snapshotIsCurrent(state, snapshot)) return {};
                const currentHistory = state.history
                  .filter((historyEntry) => entryMatchesKey(historyEntry, snapshot.terrainKey))
                  .map((historyEntry) => ({ ...historyEntry, selected: false }));
                const identity = nextAnalysisIdentity(currentHistory, lastHistoryNumber);
                const analysisSnapshot = createAnalysisSnapshot(
                  snapshot.terrainKey,
                  [{
                    radarId: snapshot.radarId,
                    radarModelId: snapshot.radarId,
                    position: snapshot.position,
                    overrides: snapshot.overrides,
                    scan: snapshot.scan,
                    identity,
                  }],
                  [jobResp.job_id],
                  requestId,
                );
                const entry: HistoryEntry = {
                  ...(resolve ? { origin: "agent" as const } : {}),
                  position: { ...snapshot.position },
                  coveragePct: statusResp.result.coverage_pct,
                  timestamp: new Date().toLocaleTimeString(),
                  result: statusResp.result,
                  radarId: snapshot.radarId,
                  selected: true,
                  terrain_id: snapshot.terrainKey.terrain_id,
                  terrain_epoch: snapshot.terrainKey.epoch,
                  snapshot: analysisSnapshot,
                };
                lastHistoryNumber = identity.number;
                published = true;
                return {
                  losResult: statusResp.result,
                  activeSnapshot: analysisSnapshot,
                  loading: false,
                  inFlightOrigin: null,
                  error: null,
                  history: [entry, ...currentHistory].slice(0, HISTORY_LIMIT),
                };
              }); } finally {
                finish(requestId, published ? { status: "published", analysisId: jobResp.job_id, error: null } : { status: "superseded", analysisId: null, error: null });
                settleLOSJob(requestId, jobResp.job_id, !published);
              }
            } else if (statusResp.status === "FAILED") {
              if (!isCurrentSingleRequest(requestId, snapshot)) {
                cancelRequestLOSJobs(requestId);
                finish(requestId, { status: "superseded", analysisId: null, error: null });
                return;
              }
              set({ error: statusResp.error || "El análisis falló.", loading: false, inFlightOrigin: null, losResult: null });
              settleLOSJob(requestId, jobResp.job_id, false);
              finish(requestId, { status: "failed", analysisId: null, error: statusResp.error || "El análisis falló." });
            } else {
              setTimeout(resolve ? () => { void poll().catch(err => finish(requestId, { status: "failed", analysisId: null, error: err instanceof Error ? err.message : "Error desconocido." })); } : poll, 1000);
            }
          } catch (err) {
            if (resolve && get().activeSnapshot?.analysisId === jobResp.job_id) return;
            if (!isCurrentSingleRequest(requestId, snapshot)) {
              cancelRequestLOSJobs(requestId);
              finish(requestId, { status: "superseded", analysisId: null, error: null });
              return;
            }
            set({
              error: err instanceof Error ? err.message : "Error al consultar el estado del trabajo.",
              loading: false,
              inFlightOrigin: null,
            });
            cancelRequestLOSJobs(requestId);
            finish(requestId, { status: "failed", analysisId: null, error: err instanceof Error ? err.message : "Error al consultar el estado del trabajo." });
          }
        };

        if (isCurrentSingleRequest(requestId, snapshot)) setTimeout(resolve ? () => { void poll().catch(err => finish(requestId, { status: "failed", analysisId: null, error: err instanceof Error ? err.message : "Error desconocido." })); } : poll, 1000);
        else { cancelRequestLOSJobs(requestId); finish(requestId, { status: "superseded", analysisId: null, error: null }); }
      } catch (err) {
        if (!isCurrentSingleRequest(requestId, snapshot)) { finish(requestId, { status: "superseded", analysisId: null, error: null }); return; }
        set({
          error: err instanceof Error ? err.message : "Error desconocido.",
          loading: false,
          inFlightOrigin: null,
        });
        finish(requestId, { status: "failed", analysisId: null, error: err instanceof Error ? err.message : "Error desconocido." });
      }
    };

  return {
    radars: [],
    selectedRadarId: null,
    radarPosition: null,
    losResult: null,
    activeSnapshot: null,
    loading: false,
    inFlightOrigin: null,
    error: null,
    rangeMinOverride: null,
    rangeMaxOverride: null,
    elMinOverride: null,
    elMaxOverride: null,
    azCenterOverride: null,
    azWidthOverride: null,
    scanTimeOverride: null,
    history: [],
    terrainKey: null,
    terrainTransitioning: false,
    deployedRadars: [],
    unifiedLos: null,
    multiLoading: false,

    loadRadars: async () => {
      const requestId = ++radarListGeneration;
      const revision = catalogRevision;
      set({ loading: true, error: null });
      try {
        const radars = await apiListRadars();
        if (requestId !== radarListGeneration) return;
        if (revision !== catalogRevision) { set({ loading: false }); return; }
        set({ radars, loading: false });
      } catch (err) {
        if (requestId !== radarListGeneration) return;
        set({ error: err instanceof Error ? err.message : "Error desconocido.", loading: false });
      }
    },

    selectRadar: (modelId) => {
      const state = get();
      const changed = state.selectedRadarId !== modelId || state.rangeMinOverride !== null ||
        state.rangeMaxOverride !== null || state.elMinOverride !== null || state.elMaxOverride !== null ||
        state.azCenterOverride !== null || state.azWidthOverride !== null || state.scanTimeOverride !== null;
      if (!changed) return;
      set({
        ...invalidateForConfigurationChange(),
        selectedRadarId: modelId,
        rangeMinOverride: null,
        rangeMaxOverride: null,
        elMinOverride: null,
        elMaxOverride: null,
        azCenterOverride: null,
        azWidthOverride: null,
        scanTimeOverride: null,
      });
    },

    addCustomRadar: (input) => {
      const saved = saveCustomRadar(input, apiGetBuiltinRadars());
      if (!saved.ok) return { ok: false, error: saved.error };
      catalogRevision += 1;
      set({ radars: apiGetRadarCatalog() });
      get().selectRadar(saved.radar.model_id);
      return { ok: true, modelId: saved.radar.model_id };
    },

    removeCustomRadar: (modelId) => {
      if (get().deployedRadars.some((radar) => radar.modelId === modelId)) {
        return { ok: false, error: CUSTOM_RADAR_DEPLOYED_ERROR };
      }
      const deleted = deleteCustomRadar(modelId, apiGetBuiltinRadars());
      if (!deleted.ok) {
        // Already gone (another tab deleted it): refresh so the selector stops offering it.
        if (deleted.error === CUSTOM_RADAR_NOT_FOUND_ERROR) get().refreshCustomRadars();
        return { ok: false, error: deleted.error };
      }
      catalogRevision += 1;
      set({ radars: apiGetRadarCatalog() });
      // Deleting the active model goes through the deselection reset, which also fences any
      // in-flight LOS job launched with it. History entries keep their own snapshots.
      if (get().selectedRadarId === modelId) get().selectRadar(null);
      return { ok: true, modelId };
    },

    refreshCustomRadars: () => {
      catalogRevision += 1;
      set({ radars: apiGetRadarCatalog() });
    },

    setRadarPosition: (position) => {
      const state = get();
      if (state.terrainTransitioning || samePoint(state.radarPosition, position)) return;
      set({ ...invalidateForConfigurationChange(), radarPosition: { ...position } });
    },

    setRangeOverrides: (min, max) => {
      const state = get();
      if (state.rangeMinOverride === min && state.rangeMaxOverride === max) return;
      set({ ...invalidateForConfigurationChange(), rangeMinOverride: min, rangeMaxOverride: max });
    },

    setElevationOverrides: (min, max) => {
      const state = get();
      if (state.elMinOverride === min && state.elMaxOverride === max) return;
      set({ ...invalidateForConfigurationChange(), elMinOverride: min, elMaxOverride: max });
    },

    setAzimuthOverrides: (center, width) => {
      const state = get();
      if (state.azCenterOverride === center && state.azWidthOverride === width) return;
      set({ ...invalidateForConfigurationChange(), azCenterOverride: center, azWidthOverride: width });
    },

    setScanTimeOverride: (minutes) => {
      if (minutes !== null && (typeof minutes !== "number" || !Number.isFinite(minutes))) return;
      if (get().scanTimeOverride === minutes) return;
      set({ ...invalidateForConfigurationChange(), scanTimeOverride: minutes });
    },

    runAnalysis: (terrainId) => startAnalysis(terrainId),
    runAnalysisAndWait: (terrainId, options) => new Promise((resolve) => {
      const key = get().terrainKey;
      const epoch = key?.terrain_id === terrainId ? key.epoch : (!key && !get().terrainTransitioning ? 0 : null);
      const done = (outcome: InternalOutcome) => resolve({ ...outcome, terrainId, epoch });
      const initialGeneration = requestGeneration;
      void startAnalysis(terrainId, done, options?.signal).catch(err => {
        const failure: InternalOutcome = { status: "failed", analysisId: null, error: err instanceof Error ? err.message : "Error desconocido." };
        if (requestGeneration === initialGeneration + 1 && waiters.has(requestGeneration)) {
          finish(requestGeneration, failure);
          try { set({ ...invalidateForConfigurationChange() }); } catch { /* state is already applied */ }
        } else done(failure);
      });
    }),

    setOverrides: (overrides) => {
      const state = get();
      const next = { ...overridesFor(state) };
      for (const key of Object.keys(next) as (keyof RadarOverrides)[]) {
        const value = overrides[key];
        if (value === undefined) continue;
        if (value !== null && (typeof value !== "number" || !Number.isFinite(value))) throw new RangeError("INVALID_ARGUMENT");
        next[key] = value;
      }
      if (sameOverrides(overridesFor(state), next)) return;
      set({ ...invalidateForConfigurationChange(), rangeMinOverride: next.rangeMin, rangeMaxOverride: next.rangeMax,
        elMinOverride: next.elMin, elMaxOverride: next.elMax, azCenterOverride: next.azCenter, azWidthOverride: next.azWidth });
    },

    setHistorySelection: (ids) => {
      const state = get();
      const requested = new Set(ids);
      if (requested.size !== ids.length || state.terrainTransitioning) return false;
      const matches = state.history.filter((entry) => entryMatchesTerrain(entry, state) && entry.snapshot?.analysisId && requested.has(entry.snapshot.analysisId));
      if (matches.length !== requested.size || ids.some((id) => matches.filter((entry) => entry.snapshot?.analysisId === id).length !== 1)) return false;
      const currentIds = state.history.filter(entry => entry.selected).map(entry => entry.snapshot?.analysisId);
      if (currentIds.length === requested.size && currentIds.every((id) => id != null && requested.has(id))) return true;
      const history = state.history.map((entry) => ({ ...entry, selected: !!entry.snapshot?.analysisId && matches.includes(entry) }));
      const losResult = recomputeSelectedHistory(history, state);
      advanceRequestGeneration();
      const activeSnapshot = snapshotForSelectedHistory(history, state, requestGeneration);
      set({ history, losResult, activeSnapshot, loading: false, inFlightOrigin: null, multiLoading: false, error: null, unifiedLos: null });
      return true;
    },

    cancelAnalysis: () => {
      const state = get();
      // Only a running single/multi analysis may be cancelled: finished results
      // are preserved and the shared loadRadars catalog fetch is left alone
      // (the UI hides the control while the radar catalog is loading).
      if (!state.loading && !state.multiLoading) return;
      // advanceRequestGeneration fences every pending single/multi poll and
      // terminates all tracked LOS jobs via cancelLOSAnalysis; jobs created
      // afterwards settle stale and get cancelled on arrival. A pending
      // `runAnalysisAndWait` learns that the USER cancelled (R4 WP4B-10).
      set({ ...invalidateForConfigurationChange({ status: "cancelled", analysisId: null, error: null, reason: "user" }) });
    },

    clearResult: () => {
      advanceRequestGeneration();
      set({ losResult: null, activeSnapshot: null, loading: false, inFlightOrigin: null });
    },

    clearHistory: () => {
      advanceRequestGeneration();
      set({ history: [], losResult: null, activeSnapshot: null, loading: false, inFlightOrigin: null, error: null });
    },

    restoreHistoryEntry: (index) => {
      const state = get();
      const entry = state.history[index];
      if (!entry || !entryMatchesTerrain(entry, state)) return;
      advanceRequestGeneration();
      const history = state.history.map((candidate, idx) => ({
        ...candidate,
        selected: idx === index && entryMatchesTerrain(candidate, state),
      }));
      const radarSnapshot = entry.snapshot?.radars[0];
      set({
        history,
        losResult: entry.result,
        activeSnapshot: entry.snapshot ?? null,
        radarPosition: radarSnapshot ? { ...radarSnapshot.position } : { ...entry.position },
        selectedRadarId: radarSnapshot?.radarModelId ?? entry.radarId,
        ...(radarSnapshot ? {
          rangeMinOverride: radarSnapshot.overrides.rangeMin,
          rangeMaxOverride: radarSnapshot.overrides.rangeMax,
          elMinOverride: radarSnapshot.overrides.elMin,
          elMaxOverride: radarSnapshot.overrides.elMax,
          azCenterOverride: radarSnapshot.overrides.azCenter,
          azWidthOverride: radarSnapshot.overrides.azWidth,
          scanTimeOverride: radarSnapshot.scan?.overridden && isValidScanTimeMin(radarSnapshot.scan.timeMin) ? radarSnapshot.scan.timeMin : null,
        } : {}),
        loading: false,
        inFlightOrigin: null,
        multiLoading: false,
        error: null,
        unifiedLos: null,
      });
    },

    toggleHistoryEntrySelection: (index) => {
      const state = get();
      const entry = state.history[index];
      if (!entry || !entryMatchesTerrain(entry, state)) return;
      advanceRequestGeneration();
      const history = state.history.map((candidate, idx) => {
        if (!entryMatchesTerrain(candidate, state)) return { ...candidate, selected: false };
        if (idx === index) return { ...candidate, selected: !candidate.selected };
        return candidate;
      });
      const losResult = recomputeSelectedHistory(history, state);
      const activeSnapshot = snapshotForSelectedHistory(history, state, requestGeneration);
      set({ history, losResult, activeSnapshot, loading: false, inFlightOrigin: null, multiLoading: false, error: null, unifiedLos: null });
    },

    removeHistoryEntry: (index) => {
      const state = get();
      advanceRequestGeneration();
      const history = state.history.filter((_, idx) => idx !== index);
      const losResult = recomputeSelectedHistory(history, state);
      const activeSnapshot = snapshotForSelectedHistory(history, state, requestGeneration);
      set({ history, losResult, activeSnapshot, loading: false, inFlightOrigin: null, multiLoading: false, error: null });
    },

    beginTerrainTransition: () => {
      advanceRequestGeneration();
      const state = get();
      if (!state.terrainTransitioning) {
        preTransitionTerrainKey = state.terrainKey ? { ...state.terrainKey } : null;
        preTransitionRadarPosition = state.radarPosition ? { ...state.radarPosition } : null;
      }
      set({
        ...invalidateCurrentResults(state),
        terrainKey: null,
        terrainTransitioning: true,
        radarPosition: null,
        history: [],
        deployedRadars: [],
        unifiedLos: null,
      });
    },

    activateTerrain: (terrainKey) => {
      advanceRequestGeneration();
      const state = get();
      const changed = !sameTerrainKey(state.terrainKey, terrainKey);
      preTransitionTerrainKey = null;
      preTransitionRadarPosition = null;
      set({
        ...(changed ? invalidateCurrentResults(state) : {}),
        terrainKey: { ...terrainKey },
        terrainTransitioning: false,
        ...(changed ? { history: [], deployedRadars: [], unifiedLos: null, radarPosition: null } : {}),
      });
    },

    restoreTerrainAfterFailure: (terrainKey) => {
      advanceRequestGeneration();
      // A failed import leaves A active, so restore its position only with A's exact key.
      const restorePosition = terrainKey && sameTerrainKey(preTransitionTerrainKey, terrainKey)
        ? preTransitionRadarPosition
        : null;
      preTransitionTerrainKey = null;
      preTransitionRadarPosition = null;
      set({
        terrainKey: terrainKey ? { ...terrainKey } : null,
        terrainTransitioning: false,
        radarPosition: restorePosition ? { ...restorePosition } : null,
      });
    },

    deployCurrentRadar: () => {
      const state = get();
      const {
        selectedRadarId, radarPosition, deployedRadars,
        rangeMinOverride, rangeMaxOverride,
        elMinOverride, elMaxOverride,
        azCenterOverride, azWidthOverride,
      } = state;

      if (!selectedRadarId || !radarPosition) {
        set({ error: "Elige un modelo de radar y ubícalo en el terreno antes de calcular." });
        return;
      }
      if (state.scanTimeOverride !== null && !isValidScanTimeMin(state.scanTimeOverride)) { set({ error: SCAN_TIME_RANGE_ERROR }); return; }
      // A profile that is no longer in the catalog (deleted here or in another tab) must not
      // enter the network. An empty catalog only proves it has not loaded yet, except for a
      // custom id, which can only come from the catalog.
      const inCatalog = state.radars.some((radar) => radar.model_id === selectedRadarId);
      if (!inCatalog && (state.radars.length > 0 || isCustomRadarId(selectedRadarId))) {
        set({ error: CUSTOM_RADAR_MISSING_PROFILE_ERROR });
        return;
      }

      const colorIndex = deployedRadars.length % RADAR_COLORS.length;
      const color = RADAR_COLORS[colorIndex]!;
      const newRadar: DeployedRadar = {
        id: `radar-${Date.now()}`,
        modelId: selectedRadarId,
        position: { ...radarPosition },
        color,
        rangeMin: rangeMinOverride ?? undefined,
        rangeMax: rangeMaxOverride ?? undefined,
        elMin: elMinOverride ?? undefined,
        elMax: elMaxOverride ?? undefined,
        azCenter: azCenterOverride ?? undefined,
        azWidth: azWidthOverride ?? undefined,
        scanTimeMin: state.scanTimeOverride ?? undefined,
      };
      set({
        ...invalidateForConfigurationChange(),
        deployedRadars: [...clearDeployedResults(deployedRadars), newRadar],
        error: null,
      });
    },

    removeDeployedRadar: (id) => {
      const state = get();
      const invalidated = invalidateForConfigurationChange();
      set({
        ...invalidated,
        deployedRadars: clearDeployedResults(state.deployedRadars.filter((radar) => radar.id !== id)),
        unifiedLos: null,
        losResult: null,
      });
    },

    clearDeployedRadars: () => {
      set({
        ...invalidateForConfigurationChange(),
        deployedRadars: [],
        unifiedLos: null,
        losResult: null,
      });
    },

    runMultiAnalysis: async (terrainId) => {
      const state = get();
      if (state.terrainTransitioning) return;
      const terrainKey = state.terrainKey ?? { terrain_id: terrainId, epoch: 0 };
      if (terrainKey.terrain_id !== terrainId) return;
      if (state.deployedRadars.length === 0) {
        set({ error: "Ubica al menos un radar.", multiLoading: false });
        return;
      }

      if (state.deployedRadars.some(r => r.scanTimeMin !== undefined && !isValidScanTimeMin(r.scanTimeMin))) { set({ error: SCAN_TIME_RANGE_ERROR, multiLoading: false }); return; }
      const deployedSnapshot = clearDeployedResults(state.deployedRadars);
      const scans = deployedSnapshot.map(r => { const model = resolveScanProfile(state, r.modelId); return model ? freezeRadarScan(model, r.scanTimeMin ?? null) ?? undefined : undefined; });
      const requestId = advanceRequestGeneration();
      set({
        multiLoading: true,
        inFlightOrigin: "user",
        loading: false,
        error: null,
        losResult: null,
        activeSnapshot: null,
        unifiedLos: null,
        history: state.history.map((entry) => ({ ...entry, selected: false })),
        deployedRadars: deployedSnapshot,
      });

      const snapshotIsCurrent = () => isCurrentMultiRequest(requestId, terrainKey, deployedSnapshot);
      try {
        const jobs = await Promise.all(deployedSnapshot.map(async (radar) => {
          const job = await apiRunLOS({
            terrain_id: terrainKey.terrain_id,
            radar_position: { ...radar.position },
            radar_model_id: radar.modelId,
            range_min_m: radar.rangeMin,
            range_max_m: radar.rangeMax,
            el_min_deg: radar.elMin,
            el_max_deg: radar.elMax,
            az_center_deg: radar.azCenter,
            az_width_deg: radar.azWidth,
          });
          trackLOSJob(requestId, job.job_id);
          if (!snapshotIsCurrent()) settleLOSJob(requestId, job.job_id, true);
          return job;
        }));
        if (!snapshotIsCurrent()) {
          cancelRequestLOSJobs(requestId);
          return;
        }

        const pollJob = (jobId: string): Promise<LOSResponse | null> =>
          new Promise((resolve, reject) => {
            const check = async () => {
              if (!snapshotIsCurrent()) {
                cancelRequestLOSJobs(requestId);
                resolve(null);
                return;
              }
              try {
                const response = await getLOSJob(jobId);
                if (!snapshotIsCurrent()) {
                  cancelRequestLOSJobs(requestId);
                  resolve(null);
                  return;
                }
                if (response.status === "COMPLETED" && response.result) resolve(response.result);
                else if (response.status === "FAILED") reject(new Error(response.error ?? "El análisis falló."));
                else setTimeout(check, 1000);
              } catch (err) {
                if (!snapshotIsCurrent()) {
                  cancelRequestLOSJobs(requestId);
                  resolve(null);
                } else reject(err);
              }
            };
            setTimeout(check, 1000);
          });

        const results = await Promise.all(jobs.map((job) => pollJob(job.job_id)));
        if (!snapshotIsCurrent() || results.some((result) => result === null)) {
          cancelRequestLOSJobs(requestId);
          return;
        }
        const completedResults = results as LOSResponse[];
        const unified = mergeResults(completedResults);
        if (!snapshotIsCurrent()) {
          cancelRequestLOSJobs(requestId);
          return;
        }

        const updatedRadars = deployedSnapshot.map((radar, index) => ({
          ...radar,
          result: completedResults[index],
        }));
        const analysisSnapshot = createAnalysisSnapshot(
          terrainKey,
          deployedSnapshot.map((radar, index) => ({
            scan: scans[index],
            identity: undefined,
            radarId: radar.id,
            radarModelId: radar.modelId,
            position: radar.position,
            overrides: {
              rangeMin: radar.rangeMin ?? null,
              rangeMax: radar.rangeMax ?? null,
              elMin: radar.elMin ?? null,
              elMax: radar.elMax ?? null,
              azCenter: radar.azCenter ?? null,
              azWidth: radar.azWidth ?? null,
            },
          })),
          jobs.map((job) => job.job_id),
          requestId,
        );
        let published = false;
        set((current) => {
          if (!snapshotIsCurrent() || !deployedSnapshotMatches(current, deployedSnapshot)) return {};
          published = true;
          return {
            deployedRadars: updatedRadars,
            unifiedLos: unified,
            losResult: unified,
            activeSnapshot: analysisSnapshot,
            multiLoading: false,
            inFlightOrigin: null,
            error: null,
          };
        });
        if (published) releaseRequestLOSJobs(requestId);
        else cancelRequestLOSJobs(requestId);
      } catch (err) {
        if (!snapshotIsCurrent()) {
          cancelRequestLOSJobs(requestId);
          return;
        }
        set({
          error: err instanceof Error ? err.message : "El análisis múltiple falló.",
          multiLoading: false,
          inFlightOrigin: null,
        });
        cancelRequestLOSJobs(requestId);
      }
    },
  };
});
