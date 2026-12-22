import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { exportPDF, exportCSV } from "./api";
import { buildQualityExportContext, metricForVisualizationMode } from "../utils/qualityReport";
import type { QualityExportContext } from "../utils/qualityReport";
import type { AnalysisSnapshot, DTMMetadata, LOSResponse } from "../types/api";
import { useAoiStore } from "../store/aoiStore";
import { aoiMaskForGrid } from "../utils/aoi";
import { individualResultsFor, scanGridFromMetadata, summarizeScanTimes } from "../utils/scanTime";
import type { ScanTimeExport } from "../utils/scanTime";
import { validIdentity } from "../utils/analysisIdentity";
import type { AnalysisRadarSnapshot } from "../types/api";
import { radarLabel } from "../utils/analysisIdentity";
import { assessInterference } from "../utils/interference";
import type { InterferenceAssessment, InterferencePair, InterferenceRadarInput } from "../utils/interference";
import type { InterferenceExport } from "./exportEngine";

const safeIdentity = (radar: AnalysisRadarSnapshot) => {
  try { return validIdentity(radar.identity) ?? undefined; } catch { return undefined; }
};

export type ExportFormat = "pdf" | "csv" | "png";
export type ExportErrorCode = "INVALID_FORMAT" | "NOT_AVAILABLE" | "SUPERSEDED" | "CANVAS_NOT_FOUND" | "IMAGE_EMPTY" | "EXPORT_FAILED";
export class ExportError extends Error {
  constructor(public readonly code: ExportErrorCode, public readonly cause?: unknown) {
    super(code);
    this.name = "ExportError";
  }
}
/** The original pair is retained so callers can recheck it immediately before download. */
export interface ExportProvenance { snapshot: AnalysisSnapshot; result: LOSResponse }
export interface PreparedExport { blob: Blob; filename: string; provenance: ExportProvenance }

export const sameTerrainKey = (
  left: Readonly<{ terrain_id: string; epoch: number }> | null,
  right: Readonly<{ terrain_id: string; epoch: number }> | null,
): boolean => !!left && !!right && left.terrain_id === right.terrain_id && left.epoch === right.epoch;

const two = (value: number): string => String(value).padStart(2, "0");

/** `prefijo-AAAA-MM-DD-HHMM.ext` en hora local, el mismo sello que `informe-reunion`. */
export function analysisExportFilename(prefix: string, extension: ExportFormat, now: Date = new Date()): string {
  const date = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  return `${prefix}-${date}-${two(now.getHours())}${two(now.getMinutes())}.${extension}`;
}

export function cloneAnalysisSnapshot(snapshot: AnalysisSnapshot): AnalysisSnapshot {
  return {
    terrainKey: { ...snapshot.terrainKey }, analysisId: snapshot.analysisId,
    sourceAnalysisIds: [...snapshot.sourceAnalysisIds], generation: snapshot.generation,
    radars: snapshot.radars.map((radar) => {
      const identity = safeIdentity(radar);
      return {
        radarId: radar.radarId, radarModelId: radar.radarModelId,
        position: { ...radar.position }, overrides: { ...radar.overrides },
        ...(radar.scan ? { scan: { timeMin: radar.scan.timeMin, overridden: radar.scan.overridden, factorySweepDeg: radar.scan.factorySweepDeg } } : {}),
        ...(identity ? { identity } : {}),
      };
    }),
  };
}

export function isCurrentExport(snapshot: AnalysisSnapshot, result: LOSResponse): boolean {
  const analysis = useAnalysisStore.getState();
  const terrain = useTerrainStore.getState();
  return analysis.activeSnapshot === snapshot && analysis.losResult === result &&
    !analysis.terrainTransitioning && sameTerrainKey(snapshot.terrainKey, analysis.terrainKey) &&
    sameTerrainKey(snapshot.terrainKey, terrain.terrainKey) &&
    terrain.metadata?.terrain_id === snapshot.terrainKey.terrain_id;
}

export function captureQualityContext(snapshot: AnalysisSnapshot, result: LOSResponse): QualityExportContext | null {
  const terrain = useTerrainStore.getState();
  return buildQualityExportContext({
    snapshot, losResult: result,
    metric: metricForVisualizationMode(useVectorStore.getState().visualizationMode),
    policy: useQualityPolicyStore.getState().policy,
    terrainGrid: terrain.grid, terrainMetadata: terrain.metadata, terrainKey: terrain.terrainKey,
  });
}

/** Captura sincrónica; cualquier fuente irresoluble produce cifras no disponibles. */
export function captureScanExport(snapshot: AnalysisSnapshot, result: LOSResponse): ScanTimeExport | undefined {
  if (!snapshot.radars.some(radar => radar.scan !== undefined)) return undefined;
  const fallback: ScanTimeExport = {
    generation: snapshot.generation, sourceAnalysisIds: [...snapshot.sourceAnalysisIds],
    summary: { status: "unavailable", networkSeconds: null, slowestIndex: null, scope: "visible", radars: snapshot.radars.map(() => ({ status: "unavailable", timeMin: null, factorySweepDeg: null, arcDeg: null, wallSeconds: null })) },
  };
  try {
    const terrain = useTerrainStore.getState(), analysis = useAnalysisStore.getState(), area = useAoiStore.getState();
    if (!terrain.metadata || !terrain.grid || !sameTerrainKey(terrain.terrainKey, snapshot.terrainKey) || terrain.metadata.terrain_id !== snapshot.terrainKey.terrain_id) return fallback;
    let mask: Uint8Array | null = null;
    if (area.polygon && sameTerrainKey(area.terrainKey, snapshot.terrainKey)) {
      try { mask = aoiMaskForGrid({ grid: terrain.grid, bounds: terrain.metadata.bounds, resolution: terrain.metadata.resolution }, area.polygon); } catch { mask = null; }
    }
    const results = individualResultsFor(snapshot, { losResult: result, unifiedLos: analysis.unifiedLos, history: analysis.history, deployedRadars: analysis.deployedRadars });
    return { generation: fallback.generation, sourceAnalysisIds: fallback.sourceAnalysisIds, summary: summarizeScanTimes(snapshot, results, scanGridFromMetadata(terrain.metadata), mask) };
  } catch { return fallback; }
}

type TerrainKeyLike = Readonly<{ terrain_id: string; epoch: number }>;

/** Una malla vigente: la del store, con la clave del análisis y las dimensiones de sus metadatos. */
function currentTerrainGrid(snapshot: AnalysisSnapshot): { grid: number[][]; metadata: DTMMetadata } | null {
  const terrain = useTerrainStore.getState();
  const { grid, metadata } = terrain;
  if (!grid || !metadata || !sameTerrainKey(terrain.terrainKey, snapshot.terrainKey)) return null;
  if (metadata.terrain_id !== snapshot.terrainKey.terrain_id) return null;
  if (grid.length !== metadata.grid_rows || grid.some((row) => row.length !== metadata.grid_cols)) return null;
  return { grid, metadata };
}

/** El resultado individual vale solo si es de esta malla: filas, columnas y resolución iguales, un estado por celda. */
function currentCellStates(result: LOSResponse | null, metadata: DTMMetadata): Uint8Array | null {
  if (!result || !(result.cell_states instanceof Uint8Array)) return null;
  const sameGrid = result.grid_rows === metadata.grid_rows && result.grid_cols === metadata.grid_cols &&
    result.resolution === metadata.resolution;
  return sameGrid && result.cell_states.length === metadata.grid_rows * metadata.grid_cols ? result.cell_states : null;
}

/** En el historial, la entrada de ese análisis debe ser del mismo terreno y de la misma carga. */
function historyEntryIsCurrent(id: string, key: TerrainKeyLike): boolean {
  const analysis = useAnalysisStore.getState();
  if (analysis.unifiedLos !== null && analysis.losResult === analysis.unifiedLos) return true;
  const entry = analysis.history.find((candidate) =>
    candidate.snapshot?.sourceAnalysisIds.length === 1 && candidate.snapshot.sourceAnalysisIds[0] === id);
  return entry !== undefined && entry.terrain_id === key.terrain_id && entry.terrain_epoch === key.epoch;
}

function interferenceInputs(
  snapshot: AnalysisSnapshot,
  result: LOSResponse,
  metadata: DTMMetadata,
): InterferenceRadarInput[] {
  const analysis = useAnalysisStore.getState();
  const results = individualResultsFor(snapshot, {
    losResult: result, unifiedLos: analysis.unifiedLos, history: analysis.history,
    deployedRadars: analysis.deployedRadars,
  });
  return snapshot.radars.map((radar, index): InterferenceRadarInput => {
    const key = snapshot.sourceAnalysisIds[index] ?? "";
    const current = historyEntryIsCurrent(key, snapshot.terrainKey);
    return {
      key, position: radar.position, beam: radar.beam ?? null,
      cellStates: current ? currentCellStates(results[index] ?? null, metadata) : null,
    };
  });
}

/** Sin terreno vigente no hay geometría: cada par queda «sin datos», nunca «sin riesgo». */
function unavailableAssessment(snapshot: AnalysisSnapshot): InterferenceAssessment {
  const pairs: InterferencePair[] = [];
  let omittedSamePosition = 0;
  snapshot.radars.forEach((first, a) => {
    snapshot.radars.forEach((second, b) => {
      if (b <= a) return;
      if (first.position.x === second.position.x && first.position.y === second.position.y) {
        omittedSamePosition++;
        return;
      }
      pairs.push({
        a, b, level: "sin-datos", reason: { kind: "sin-resultado" }, distanceM: null,
        bandA: first.beam?.band ?? null, bandB: second.beam?.band ?? null,
      });
    });
  });
  return { pairs, omittedSamePosition };
}

/**
 * Captura sincrónica del riesgo de interferencia sobre el snapshot original (`cloneAnalysisSnapshot` no copia `beam`).
 * Con menos de dos radares no hay pares: `undefined`. Con terreno o resultados no vigentes los pares salen «sin datos»,
 * el mismo criterio que `captureScanExport`.
 */
export function captureInterferenceExport(
  snapshot: AnalysisSnapshot,
  result: LOSResponse,
): InterferenceExport | undefined {
  if (snapshot.radars.length < 2) return undefined;
  const labels = snapshot.radars.map((_, index) => radarLabel(snapshot, index));
  const context = { generation: snapshot.generation, sourceAnalysisIds: [...snapshot.sourceAnalysisIds], labels };
  try {
    const terrain = currentTerrainGrid(snapshot);
    if (!terrain || snapshot.sourceAnalysisIds.length !== snapshot.radars.length) {
      return { ...context, assessment: unavailableAssessment(snapshot) };
    }
    const grid = { grid: terrain.grid, bounds: terrain.metadata.bounds, resolution: terrain.metadata.resolution };
    const radars = interferenceInputs(snapshot, result, terrain.metadata);
    return { ...context, assessment: assessInterference(radars, grid, { kind: "all" }) };
  } catch {
    return { ...context, assessment: unavailableAssessment(snapshot) };
  }
}

/** Nombre de cada perfil como lo muestra la interfaz (catálogo del store); null si el perfil ya no existe. */
function radarModelNamesFor(snapshot: AnalysisSnapshot): (string | null)[] {
  const catalog = useAnalysisStore.getState().radars;
  return snapshot.radars.map((radar) => {
    const profile = catalog.find((model) => model.model_id === radar.radarModelId);
    return profile?.display_name ?? null;
  });
}

/** Prepare only; the caller must confirm and recheck provenance before downloading. */
export async function prepareExport(format: ExportFormat): Promise<PreparedExport> {
  if (format !== "pdf" && format !== "csv" && format !== "png") throw new ExportError("INVALID_FORMAT");
  const { activeSnapshot: snapshot, losResult: result } = useAnalysisStore.getState();
  if (!snapshot || !result || !isCurrentExport(snapshot, result)) throw new ExportError("NOT_AVAILABLE");
  const provenance = { snapshot, result };
  try {
    let blob: Blob | null;
    let filename: string;
    if (format === "png") {
      const canvas = document.querySelector("canvas");
      if (!canvas) throw new ExportError("CANVAS_NOT_FOUND");
      blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      filename = analysisExportFilename("vista-terreno", "png");
    } else {
      const qualityContext = captureQualityContext(snapshot, result);
      const exportableSnapshot = cloneAnalysisSnapshot(snapshot);
      const scanExport = format === "csv" ? captureScanExport(snapshot, result) : undefined;
      const interferenceExport = format === "csv" ? captureInterferenceExport(snapshot, result) : undefined;
      if (format === "pdf") {
        blob = await exportPDF(exportableSnapshot, result, qualityContext ?? undefined, radarModelNamesFor(snapshot));
      } else if (interferenceExport === undefined) {
        blob = await exportCSV(exportableSnapshot, result, qualityContext ?? undefined, scanExport);
      } else {
        blob = await exportCSV(exportableSnapshot, result, qualityContext ?? undefined, scanExport, interferenceExport);
      }
      filename = format === "pdf"
        ? analysisExportFilename("informe-tecnico", "pdf")
        : analysisExportFilename("datos-cobertura", "csv");
    }
    if (!isCurrentExport(snapshot, result)) throw new ExportError("SUPERSEDED");
    if (!blob) throw new ExportError("IMAGE_EMPTY");
    return { blob, filename, provenance };
  } catch (error) {
    if (!isCurrentExport(snapshot, result)) throw new ExportError("SUPERSEDED", error);
    if (error instanceof ExportError) throw error;
    throw new ExportError("EXPORT_FAILED", error);
  }
}
