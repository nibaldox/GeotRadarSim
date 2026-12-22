/**
 * useGlobalQuality — single source of the global quality figures.
 *
 * Moves, WITHOUT logic changes:
 * - the `useMemo` that `QualityDashboard` used to compute the global
 *   `QualitySummary` (same guards: loading/multi-loading/terrain transition,
 *   missing result/grid/metadata, missing active or result terrain key), plus
 *   `coverage_pct` and `completeness_pct` read straight from `losResult`;
 * - the area-of-interest coverage that `AoiCoverageView` computed inline
 *   (same currency conditions and the same try/catch), now with the mask
 *   memoised.
 *
 * `QualityDashboard`, `AoiCoverageView` and `KpiBar` all read from here.
 * Each computation goes through a module-level single-entry cache keyed by the
 * identity of its inputs, so the three surfaces share one result object for
 * the same store state instead of recomputing it per component.
 */

import { useMemo } from "react";
import { useAnalysisStore, RADAR_COLORS } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useAoiStore } from "../store/aoiStore";
import { computeQualitySummary } from "../utils/qualityMetrics";
import type { QualityMetric, QualitySummary } from "../utils/qualityMetrics";
import { aoiMaskForGrid, computeAoiCoverage } from "../utils/aoi";
import { individualResultsFor, scanGridFromMetadata, summarizeScanTimes } from "../utils/scanTime";
import type { ScanTimeSummary } from "../utils/scanTime";
import { entryIdentity, radarColor, radarLabel } from "../utils/analysisIdentity";
import { assessInterference, worstInterferenceLevel } from "../utils/interference";
import type { InterferenceAssessment, InterferencePair, InterferenceRadarInput } from "../utils/interference";
import {
  formatInterferenceDistance,
  interferenceLevelLabel,
  interferenceReasonText,
  interferenceScopeText,
} from "../utils/interferenceText";
import type { AnalysisRadarBeam, AnalysisSnapshot, LOSResponse, Point3D } from "../types/api";
import type { HistoryEntry } from "../store/analysisStore";
type TerrainKey = AnalysisSnapshot["terrainKey"];

export const metricForMode = (mode: "QUALITY" | "SENSITIVITY"): QualityMetric =>
  mode === "SENSITIVITY" ? "PROJECTION" : "INCIDENCE";

/** Same color the viewer uses for the i-th radar of the active snapshot (TerrainViewer markers). */
export const radarMarkerColor = (index: number): string =>
  RADAR_COLORS[index % RADAR_COLORS.length] || "#ff4444";

// ─── Shared single-entry caches (identity-keyed, no logic of their own) ─────

interface CacheSlot<T> { deps: readonly unknown[]; value: T }

function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((dep, i) => Object.is(dep, b[i]));
}

function cached<T>(slot: { current: CacheSlot<T> | null }, deps: readonly unknown[], compute: () => T): T {
  if (slot.current && sameDeps(slot.current.deps, deps)) return slot.current.value;
  const value = compute();
  slot.current = { deps, value };
  return value;
}

const summarySlot: { current: CacheSlot<QualitySummary | null> | null } = { current: null };
type MaskOutcome = { ok: true; mask: ReturnType<typeof aoiMaskForGrid> } | { ok: false };
const maskSlot: { current: CacheSlot<MaskOutcome> | null } = { current: null };
type AoiCoverage = ReturnType<typeof computeAoiCoverage> | null;
const coverageSlot: { current: CacheSlot<AoiCoverage> | null } = { current: null };
const scanSlot: { current: CacheSlot<ScanTimeSummary> | null } = { current: null };
const interferenceSlot: { current: CacheSlot<InterferenceView> | null } = { current: null };
export const sameTerrain = (a: TerrainKey | null | undefined, b: TerrainKey | null | undefined): boolean => !!a && !!b && a.terrain_id === b.terrain_id && a.epoch === b.epoch;

/** Test-only: drop the shared caches so a test starts from a cold state. */
export function resetGlobalQualityCacheForTests(): void {
  summarySlot.current = null;
  maskSlot.current = null;
  coverageSlot.current = null;
  scanSlot.current = null;
  interferenceSlot.current = null;
}

// ─── Global summary (moved from QualityDashboard) ───────────────────────────

export interface GlobalSummaryState {
  summary: QualitySummary | null;
  guarded: boolean;
  metric: QualityMetric;
  /** `losResult.coverage_pct ?? null` («Visibilidad (candidatos)»), or null without a result. */
  visibility: number | null;
  /** `losResult.completeness_pct ?? null`, or null without a result. */
  completeness: number | null;
  hasResult: boolean;
}

export function useGlobalSummary(): GlobalSummaryState {
  const policy = useQualityPolicyStore((s) => s.policy);
  const visualizationMode = useVectorStore((s) => s.visualizationMode);
  const terrainGrid = useTerrainStore((s) => s.grid);
  const terrainMetadata = useTerrainStore((s) => s.metadata);
  const terrainKey = useTerrainStore((s) => s.terrainKey);
  const losResult = useAnalysisStore((s) => s.losResult);
  const activeSnapshot = useAnalysisStore((s) => s.activeSnapshot);
  const loading = useAnalysisStore((s) => s.loading);
  const multiLoading = useAnalysisStore((s) => s.multiLoading);
  const terrainTransitioning = useAnalysisStore((s) => s.terrainTransitioning);
  const metric: QualityMetric = metricForMode(visualizationMode);

  const guarded = loading || multiLoading || terrainTransitioning;

  const summary: QualitySummary | null = useMemo(() => {
    if (guarded || !losResult || !terrainGrid || !terrainMetadata) return null;
    const resultKey = activeSnapshot?.terrainKey ?? null;
    // Missing snapshot or terrain key is not proof of currency.
    if (!terrainKey || !resultKey) return null;
    return cached(summarySlot, [losResult, activeSnapshot, terrainGrid, terrainMetadata, terrainKey, metric, policy], () =>
      computeQualitySummary({
        metric,
        policy,
        losResult,
        terrainGrid,
        // Expected dimensions and resolution come from the ACTIVE metadata.
        terrainResolution: terrainMetadata.resolution,
        terrainKey,
        snapshot: activeSnapshot,
      }),
    );
  }, [guarded, losResult, activeSnapshot, terrainGrid, terrainMetadata, terrainKey, metric, policy]);

  return {
    summary,
    guarded,
    metric,
    visibility: losResult ? losResult.coverage_pct ?? null : null,
    completeness: losResult ? losResult.completeness_pct ?? null : null,
    hasResult: !!losResult,
  };
}

// ─── Area-of-interest coverage (moved from AoiCoverageView) ─────────────────

export interface AoiCoverageState {
  hasPolygon: boolean;
  coverage: AoiCoverage;
}

export function useActiveAoiMask(enabled = true): Uint8Array | null {
  const polygon = useAoiStore((s) => s.polygon);
  const areaKey = useAoiStore((s) => s.terrainKey);
  const grid = useTerrainStore((s) => s.grid);
  const metadata = useTerrainStore((s) => s.metadata);
  const terrainKey = useTerrainStore((s) => s.terrainKey);
  const loading = useTerrainStore((s) => s.loading);
  const transitioning = useAnalysisStore((s) => s.terrainTransitioning);
  if (!enabled || !polygon || !grid || !metadata || loading || transitioning || !sameTerrain(terrainKey, areaKey) || metadata.terrain_id !== terrainKey?.terrain_id) return null;
  const outcome = cached(maskSlot, [grid, metadata.bounds, metadata.resolution, polygon], (): MaskOutcome => {
    try { return { ok: true, mask: aoiMaskForGrid({ grid, bounds: metadata.bounds, resolution: metadata.resolution }, polygon) }; }
    catch { return { ok: false }; }
  });
  return outcome.ok ? outcome.mask : null;
}

/** `current` keeps its old meaning: the caller asserts the global summary is current. */
export function useAoiCoverage(current: boolean): AoiCoverageState {
  const polygon = useAoiStore((s) => s.polygon);
  const areaKey = useAoiStore((s) => s.terrainKey);
  const grid = useTerrainStore((s) => s.grid);
  const metadata = useTerrainStore((s) => s.metadata);
  const terrainKey = useTerrainStore((s) => s.terrainKey);
  const terrainLoading = useTerrainStore((s) => s.loading);
  const mask = useActiveAoiMask(current);
  const losResult = useAnalysisStore((s) => s.losResult);
  const activeSnapshot = useAnalysisStore((s) => s.activeSnapshot);
  const analysisKey = useAnalysisStore((s) => s.terrainKey);
  const loading = useAnalysisStore((s) => s.loading);
  const multiLoading = useAnalysisStore((s) => s.multiLoading);
  const terrainTransitioning = useAnalysisStore((s) => s.terrainTransitioning);
  const policy = useQualityPolicyStore((s) => s.policy);
  const mode = useVectorStore((s) => s.visualizationMode);
  const same = (a: typeof terrainKey, b: typeof terrainKey) => !!a && !!b && a.terrain_id === b.terrain_id && a.epoch === b.epoch;
  let coverage: AoiCoverage = null;
  if (current && polygon && grid && metadata && losResult && !loading && !multiLoading && !terrainLoading && !terrainTransitioning && same(terrainKey, areaKey) && same(terrainKey, analysisKey) && same(terrainKey, activeSnapshot?.terrainKey ?? null) && metadata.terrain_id === terrainKey?.terrain_id) {
    try {
      if (!mask) throw new Error("AOI mask unavailable");
      const metric = mode === 'SENSITIVITY' ? 'PROJECTION' : 'INCIDENCE';
      coverage = cached(coverageSlot, [losResult, mask, policy, metric, grid, metadata.resolution, terrainKey, activeSnapshot], () =>
        computeAoiCoverage(losResult, mask, policy, {
          metric,
          terrainGrid: grid,
          terrainResolution: metadata.resolution,
          terrainKey,
          snapshot: activeSnapshot,
        }),
      );
    } catch { /* The area has no valid grid cells. */ }
  }
  return { hasPolygon: !!polygon, coverage };
}

// ─── Interference risk (one hook for Resultados, KpiBar, historial, sensibilidad 3D and the viewer) ───

/**
 * Riesgo de interferencia vigente. `scope: "anchor"`: la entrada seleccionada contra las demás del historial del
 * mismo terreno; `scope: "all"`: solo los pares de la selección. Los índices de `assessment.pairs` apuntan a
 * `labels`, `colors`, `keys` y `positions`, que salen del snapshot publicado (nunca de `radarPosition`).
 */
export interface InterferenceView {
  scope: "anchor" | "all";
  /** Radares frente a los que se compara: todos menos el ancla (anchor) o menos uno (all). */
  others: number;
  /** Índice del ancla en `labels`; null en alcance `all`. */
  anchor: number | null;
  /** `Radar n` de cada radar de la llamada. */
  labels: string[];
  colors: string[];
  /** `analysisId` de cada radar (o su sustituto cuando una entrada no tiene snapshot). */
  keys: string[];
  positions: Readonly<Point3D>[];
  assessment: InterferenceAssessment;
}

interface InterferenceSource {
  key: string;
  label: string;
  color: string;
  input: InterferenceRadarInput;
}

function sourceOf(
  key: string,
  label: string,
  color: string,
  position: Readonly<Point3D>,
  beam: AnalysisRadarBeam | null,
  result: LOSResponse | null | undefined,
): InterferenceSource {
  return { key, label, color, input: { key, position, beam, cellStates: result?.cell_states ?? null } };
}

function entryOnTerrain(entry: HistoryEntry, key: AnalysisSnapshot["terrainKey"]): boolean {
  return entry.terrain_id === key.terrain_id && entry.terrain_epoch === key.epoch;
}

/** `prefix`: «Radar» (Resultados, visor) o «R» (como la fila del historial). */
function historySource(entry: HistoryEntry, index: number, prefix: string): InterferenceSource {
  const radar = entry.snapshot?.radars?.[0];
  const identity = entryIdentity(entry);
  const key = entry.snapshot?.analysisId ?? `${entry.radarId}-${entry.timestamp}-${index}`;
  const label = `${prefix} ${identity?.number ?? index + 1}`;
  const color = identity?.color ?? radarMarkerColor(index);
  return sourceOf(key, label, color, radar?.position ?? entry.position, radar?.beam ?? null, entry.result);
}

function isAnchorEntry(entry: HistoryEntry, snapshot: AnalysisSnapshot, losResult: LOSResponse | null): boolean {
  if (entry.snapshot === snapshot) return true;
  const id = snapshot.analysisId;
  if (id !== null && entry.snapshot?.analysisId === id) return true;
  return losResult !== null && entry.result === losResult;
}

/** Una entrada seleccionada: ella y las demás del historial del mismo terreno, en el orden del historial. */
function anchorSources(
  history: readonly HistoryEntry[],
  snapshot: AnalysisSnapshot,
  losResult: LOSResponse | null,
): { sources: InterferenceSource[]; anchor: number } {
  const sources: InterferenceSource[] = [];
  let anchor = -1;
  history.forEach((entry, index) => {
    if (!entryOnTerrain(entry, snapshot.terrainKey)) return;
    if (anchor < 0 && isAnchorEntry(entry, snapshot, losResult)) anchor = sources.length;
    sources.push(historySource(entry, index, "Radar"));
  });
  if (anchor >= 0) return { sources, anchor };
  // La entrada ancla ya no está en el historial: se compara igual, desde su snapshot.
  const radar = snapshot.radars[0]!;
  const key = snapshot.analysisId ?? radar.radarId;
  const label = radarLabel(snapshot, 0);
  const color = radarColor(snapshot, 0, radarMarkerColor(0));
  const own = sourceOf(key, label, color, radar.position, radar.beam ?? null, losResult);
  return { sources: [own, ...sources], anchor: 0 };
}

/** Dos o más seleccionadas: los radares del snapshot activo con sus LOS individuales. */
function selectionSources(
  snapshot: AnalysisSnapshot,
  results: readonly (LOSResponse | null)[],
): InterferenceSource[] {
  return snapshot.radars.map((radar, index) => sourceOf(
    snapshot.sourceAnalysisIds[index] ?? `${radar.radarId}-${index}`,
    radarLabel(snapshot, index),
    radarColor(snapshot, index, radarMarkerColor(index)),
    radar.position,
    radar.beam ?? null,
    results[index],
  ));
}

function interferenceDeps(
  grid: unknown,
  metadata: unknown,
  anchor: number | null,
  sources: readonly InterferenceSource[],
): unknown[] {
  const looks = sources.map((source) => `${source.label}|${source.color}`).join(";");
  const deps: unknown[] = [grid, metadata, anchor, looks];
  for (const { input } of sources) deps.push(input.key, input.position, input.beam, input.cellStates);
  return deps;
}

function useInterferenceView(summary: QualitySummary | null, guarded: boolean): InterferenceView | null {
  const activeSnapshot = useAnalysisStore((s) => s.activeSnapshot);
  const losResult = useAnalysisStore((s) => s.losResult);
  const unifiedLos = useAnalysisStore((s) => s.unifiedLos);
  const history = useAnalysisStore((s) => s.history);
  const deployedRadars = useAnalysisStore((s) => s.deployedRadars);
  const grid = useTerrainStore((s) => s.grid);
  const metadata = useTerrainStore((s) => s.metadata);
  const terrainKey = useTerrainStore((s) => s.terrainKey);
  if (!summary || guarded || !activeSnapshot || !grid || !metadata ||
      !sameTerrain(terrainKey, activeSnapshot.terrainKey) || activeSnapshot.radars.length === 0) {
    interferenceSlot.current = null;
    return null;
  }
  const single = activeSnapshot.radars.length === 1;
  const anchored = single ? anchorSources(history, activeSnapshot, losResult) : null;
  const sources = anchored
    ? anchored.sources
    : selectionSources(
      activeSnapshot,
      individualResultsFor(activeSnapshot, { losResult, unifiedLos, history, deployedRadars }),
    );
  if (sources.length < 2) {
    interferenceSlot.current = null;
    return null;
  }
  const anchor = anchored ? anchored.anchor : null;
  return cached(interferenceSlot, interferenceDeps(grid, metadata, anchor, sources), (): InterferenceView => {
    const bounds = { min_x: metadata.bounds.min_x, min_y: metadata.bounds.min_y };
    const terrain = { grid, bounds, resolution: metadata.resolution };
    const scope = anchor === null ? { kind: "all" as const } : { kind: "anchor" as const, index: anchor };
    return {
      scope: anchor === null ? "all" : "anchor",
      others: sources.length - 1,
      anchor,
      labels: sources.map((source) => source.label),
      colors: sources.map((source) => source.color),
      keys: sources.map((source) => source.key),
      positions: sources.map((source) => source.input.position),
      assessment: assessInterference(sources.map((source) => source.input), terrain, scope),
    };
  });
}

/** Riesgo de interferencia vigente, o null si no hay nada que avisar (guardas, terreno distinto, un solo radar). */
export function useInterferenceRisk(): InterferenceView | null {
  const { summary, guarded } = useGlobalSummary();
  return useInterferenceView(summary, guarded);
}

// ─── Texts of the interference risk (everything composed from utils/interferenceText) ───

export const INTERFERENCE_TITLE = "Riesgo de interferencia";
export const INTERFERENCE_MODEL_NOTE =
  "Estimación geométrica: banda, línea de vista entre antenas, sector y pared compartida. " +
  "No calcula potencia ni probabilidad.";
export const INTERFERENCE_ANCHOR_NOTE =
  "El historial puede mezclar posiciones descartadas con equipos que operarán juntos. " +
  "Para ver solo los pares de la red, selecciona esos radares.";

/** El ancla va primero en alcance `anchor` (puede ser `a` o `b`); en `all`, el orden del par. */
export function interferencePairOrder(view: InterferenceView, pair: InterferencePair): [number, number] {
  return view.anchor === pair.b ? [pair.b, pair.a] : [pair.a, pair.b];
}

/**
 * Nombre de un radar para pantalla: el espacio de «Radar 3» es duro (U+00A0) y no se parte entre dos líneas.
 * Solo en lo que se pinta; `InterferenceView.labels`, el PDF y el CSV conservan el espacio normal.
 */
export function screenName(label: string): string {
  return label.replace(/\s/g, "\u00a0");
}

export function interferencePairName(view: InterferenceView, pair: InterferencePair): string {
  const [first, second] = interferencePairOrder(view, pair);
  return `${screenName(view.labels[first] ?? "")} – ${screenName(view.labels[second] ?? "")}`;
}

export function interferencePairReason(view: InterferenceView, pair: InterferencePair): string {
  const first = screenName(view.labels[pair.a] ?? "");
  const second = screenName(view.labels[pair.b] ?? "");
  return interferenceReasonText(pair, first, second, ".");
}

/** `Riesgo alto · Radar 3 – Radar 1 · 804 m` (peor par, tras «Riesgo de interferencia:»). */
export function interferenceWorstText(view: InterferenceView, pair: InterferencePair): string {
  const level = interferenceLevelLabel(pair.level);
  return `${level} · ${interferencePairName(view, pair)} · ${formatInterferenceDistance(pair.distanceM)}`;
}

/** `Radar 2 – Radar 1 · Riesgo bajo · 655 m` (una línea por par). */
export function interferencePairLine(view: InterferenceView, pair: InterferencePair): string {
  const level = interferenceLevelLabel(pair.level);
  return `${interferencePairName(view, pair)} · ${level} · ${formatInterferenceDistance(pair.distanceM)}`;
}

export function interferenceScopeLine(view: InterferenceView): string {
  return interferenceScopeText({
    scope: view.scope,
    radars: view.labels.length,
    pairs: view.assessment.pairs.length,
    omittedSamePosition: view.assessment.omittedSamePosition,
  });
}

/** Primera línea de Resultados; null si no hay un solo par evaluado (solo omitidos). */
export function interferenceHeadline(view: InterferenceView): string | null {
  const worst = view.assessment.pairs[0];
  return worst ? `${INTERFERENCE_TITLE}: ${interferenceWorstText(view, worst)}` : null;
}

/** Peor par de una entrada del historial contra las demás del mismo terreno (línea del detalle abierto). */
export interface EntryInterference {
  /** `Riesgo alto con R 3 (804 m)`. */
  text: string;
  /** Motivo del par, para `title`. */
  reason: string;
}

export interface EntryInterferenceTerrain {
  grid: number[][];
  metadata: { bounds: { min_x: number; min_y: number }; resolution: number };
  terrainKey: AnalysisSnapshot["terrainKey"];
}

export function entryInterference(
  history: readonly HistoryEntry[],
  index: number,
  terrain: EntryInterferenceTerrain,
): EntryInterference | null {
  const sources: InterferenceSource[] = [];
  let anchor = -1;
  history.forEach((entry, position) => {
    if (!entryOnTerrain(entry, terrain.terrainKey)) return;
    if (position === index) anchor = sources.length;
    sources.push(historySource(entry, position, "R"));
  });
  if (anchor < 0 || sources.length < 2) return null;
  const bounds = { min_x: terrain.metadata.bounds.min_x, min_y: terrain.metadata.bounds.min_y };
  const grid = { grid: terrain.grid, bounds, resolution: terrain.metadata.resolution };
  const { pairs } = assessInterference(sources.map((source) => source.input), grid, { kind: "anchor", index: anchor });
  const worst = pairs[0];
  if (!worst) return null;
  const labelA = screenName(sources[worst.a]!.label);
  const labelB = screenName(sources[worst.b]!.label);
  const other = worst.a === anchor ? labelB : labelA;
  const level = interferenceLevelLabel(worst.level);
  return {
    text: `${level} con ${other} (${formatInterferenceDistance(worst.distanceM)})`,
    reason: interferenceReasonText(worst, labelA, labelB, "."),
  };
}

export function interferenceWorstLabel(view: InterferenceView): string | null {
  const level = worstInterferenceLevel(view.assessment.pairs);
  return level === null ? null : interferenceLevelLabel(level);
}

// ─── Combined source for the KPI bar and the results section ────────────────

export interface GlobalQuality {
  summary: QualitySummary | null;
  guarded: boolean;
  metric: QualityMetric;
  visibility: number | null;
  completeness: number | null;
  aoi: { usefulPct: number | null; visiblePct: number | null; cellCount: number } | null;
  scan: ScanTimeSummary | null;
  /** Viewer marker colors of the radars in the active union (snapshot order). */
  radarColors: string[];
  radarLabels: string[];
  /** Riesgo de interferencia vigente (D2/D3), o null. */
  interference: InterferenceView | null;
}

export function useGlobalQuality(): GlobalQuality {
  const { summary, guarded, metric, visibility, completeness } = useGlobalSummary();
  // Same `current` the dashboard has always passed to the area view.
  const { coverage } = useAoiCoverage(!!summary && !guarded);
  const activeSnapshot = useAnalysisStore((s) => s.activeSnapshot);
  const losResult = useAnalysisStore((s) => s.losResult);
  const unifiedLos = useAnalysisStore((s) => s.unifiedLos);
  const history = useAnalysisStore((s) => s.history);
  const deployedRadars = useAnalysisStore((s) => s.deployedRadars);
  const metadata = useTerrainStore((s) => s.metadata);
  const terrainKey = useTerrainStore((s) => s.terrainKey);
  const areaKey = useAoiStore((s) => s.terrainKey);
  const activeMask = useActiveAoiMask(!!summary && !guarded);
  const interference = useInterferenceView(summary, guarded);
  let scan: ScanTimeSummary | null = null;
  if (summary && !guarded && activeSnapshot && metadata && sameTerrain(terrainKey, activeSnapshot.terrainKey)) {
    const mask = sameTerrain(areaKey, activeSnapshot.terrainKey) ? activeMask : null;
    const results = individualResultsFor(activeSnapshot, { losResult, unifiedLos, history, deployedRadars });
    scan = cached(scanSlot, [activeSnapshot, metadata, mask, ...results], () => summarizeScanTimes(activeSnapshot, results, scanGridFromMetadata(metadata), mask));
  } else {
    // Drop individual LOS references as soon as the selection is no longer current.
    scanSlot.current = null;
  }
  const radarColors = useMemo(
    () => (summary && activeSnapshot ? activeSnapshot.radars.map((_, index) => radarColor(activeSnapshot, index, radarMarkerColor(index))) : []),
    [summary, activeSnapshot],
  );
  const radarLabels = useMemo(
    () => (summary && activeSnapshot ? activeSnapshot.radars.map((_, index) => radarLabel(activeSnapshot, index)) : []),
    [summary, activeSnapshot],
  );
  const aoi = useMemo(
    () => (coverage ? { usefulPct: coverage.usefulPct, visiblePct: coverage.visiblePct, cellCount: coverage.aoiCellCount } : null),
    [coverage],
  );
  return { summary, guarded, metric, visibility, completeness, aoi, scan, radarColors, radarLabels, interference };
}
