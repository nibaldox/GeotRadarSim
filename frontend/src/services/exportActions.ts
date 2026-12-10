import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { exportPDF, exportCSV } from "./api";
import { attachRadarModelNames } from "./exportEngine";
import { buildQualityExportContext, metricForVisualizationMode } from "../utils/qualityReport";
import type { QualityExportContext } from "../utils/qualityReport";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";
import { useAoiStore } from "../store/aoiStore";
import { aoiMaskForGrid } from "../utils/aoi";
import { individualResultsFor, scanGridFromMetadata, summarizeScanTimes } from "../utils/scanTime";
import type { ScanTimeExport } from "../utils/scanTime";
import { validIdentity } from "../utils/analysisIdentity";
import type { AnalysisRadarSnapshot } from "../types/api";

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
      attachRadarModelNames(exportableSnapshot, radarModelNamesFor(snapshot));
      const scanExport = format === "csv" ? captureScanExport(snapshot, result) : undefined;
      blob = format === "pdf"
        ? await exportPDF(exportableSnapshot, result, qualityContext ?? undefined)
        : await exportCSV(exportableSnapshot, result, qualityContext ?? undefined, scanExport);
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
