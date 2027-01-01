import { useState, useMemo, useRef } from "react";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { computeQualitySummary, metricLabel } from "../utils/qualityMetrics";
import type { QualityMetric, QualitySummary } from "../utils/qualityMetrics";
import { QualitySummaryView } from "./QualitySummaryView";
import { Section } from "./ui/Section";
import { radarMarkerColor, sameTerrain, useActiveAoiMask } from "../hooks/useGlobalQuality";
import { useAoiStore } from "../store/aoiStore";
import { formatRadarScan, radarScanTime, scanGridFromMetadata } from "../utils/scanTime";
import { entryIdentity } from "../utils/analysisIdentity";
import "../styles/history.css";

const formatPercent = (value: number | null | undefined) =>
  value != null && Number.isFinite(value) ? `${value.toFixed(1)}%` : "Sin datos";

const metricForMode = (mode: "QUALITY" | "SENSITIVITY"): QualityMetric =>
  mode === "SENSITIVITY" ? "PROJECTION" : "INCIDENCE";

export function AnalysisHistory() {
  const history = useAnalysisStore((s) => s.history);
  const activeSnapshot = useAnalysisStore((s) => s.activeSnapshot);
  const [openEntries, setOpenEntries] = useState<Set<string>>(() => new Set());
  const legacyObjectIds = useRef(new WeakMap<object, number>());
  const nextLegacyObjectId = useRef(0);
  const clearHistory = useAnalysisStore((s) => s.clearHistory);
  const toggleHistoryEntrySelection = useAnalysisStore((s) => s.toggleHistoryEntrySelection);
  const removeHistoryEntry = useAnalysisStore((s) => s.removeHistoryEntry);
  const terrainGrid = useTerrainStore((s) => s.grid);
  const terrainMetadata = useTerrainStore((s) => s.metadata);
  const terrainKey = useTerrainStore((s) => s.terrainKey);
  const visualizationMode = useVectorStore((s) => s.visualizationMode);
  const policy = useQualityPolicyStore((s) => s.policy);
  function legacyObjectId(value: object): number {
    const existing = legacyObjectIds.current.get(value);
    if (existing !== undefined) return existing;
    const id = nextLegacyObjectId.current++;
    legacyObjectIds.current.set(value, id);
    return id;
  }
  const entryKeys = history.map((entry) => {
    const analysisId = entry.snapshot?.analysisId;
    if (typeof analysisId === "string" && analysisId.length > 0) return `analysis:${analysisId}`;
    const sourceIds = entry.snapshot?.sourceAnalysisIds;
    if (sourceIds?.length) return `analysis-set:${JSON.stringify(sourceIds)}`;
    // El store copia la entrada al cambiar la selección y conserva posición y resultado.
    return `legacy:${JSON.stringify([entry.radarId, entry.timestamp, legacyObjectId(entry.position), legacyObjectId(entry.result)])}`;
  });
  const mask = useActiveAoiMask(entryKeys.some((key) => openEntries.has(key)));
  const areaKey = useAoiStore((s) => s.terrainKey);
  const metric = metricForMode(visualizationMode);

  // Per-entry current quality summary with terrain/epoch guards; reclassified
  // live by policy edits without rerunning any LOS analysis.
  const summaries = useMemo(
    () => history.map((entry): QualitySummary | null => {
      if (!terrainGrid || !terrainMetadata) return null;
      const resultKey = entry.snapshot?.terrainKey ?? null;
      // A missing snapshot or terrain key is not proof of currency while the
      // terrain state is active: no current quality, recalculate instead.
      if (!terrainKey || !resultKey) return null;
      return computeQualitySummary({
        metric,
        policy,
        losResult: entry.result,
        terrainGrid,
        // Expected dimensions and resolution come from the ACTIVE metadata.
        terrainResolution: terrainMetadata.resolution,
        terrainKey,
        snapshot: entry.snapshot ?? null,
      });
    }),
    [history, terrainGrid, terrainMetadata, terrainKey, metric, policy],
  );

  const scanCache = useRef(new WeakMap<object, { deps: readonly unknown[]; text: string }>());
  const scans = history.map((entry, index) => {
    const key = entryKeys[index]!;
    if (!openEntries.has(key)) return "Sin datos";
    const radar = entry.snapshot?.radars[0];
    if (!radar || !terrainMetadata || !sameTerrain(terrainKey, entry.snapshot?.terrainKey)) return "Sin datos";
    const activeMask = sameTerrain(areaKey, entry.snapshot?.terrainKey) ? mask : null;
    const deps = [radar, terrainMetadata, activeMask];
    const prior = scanCache.current.get(entry.result);
    if (prior && deps.every((value, i) => value === prior.deps[i])) return prior.text;
    const text = formatRadarScan(radarScanTime(radar, entry.result, scanGridFromMetadata(terrainMetadata), activeMask));
    scanCache.current.set(entry.result, { deps, text });
    return text;
  });

  if (history.length === 0) return null;

  return (
    <Section id="history" title="Historial" defaultOpen storageKey="geotradar-collapse-history"
      summary={`${history.filter((entry) => entry.selected).length} de ${history.length} seleccionados`}
      actions={<button type="button" className="history-clear" onClick={clearHistory}>Borrar todo</button>}>
      <div className="history-list">
        {history.map((entry, idx) => {
          const key = entryKeys[idx]!;
          const open = openEntries.has(key);
          const summary = summaries[idx] ?? null;
          const snapshotIndex = activeSnapshot?.radars.findIndex((radar) => radar.radarId === entry.radarId) ?? -1;
          const identity = entryIdentity(entry);
          const color = identity?.color ?? radarMarkerColor(snapshotIndex >= 0 ? snapshotIndex : idx);
          const number = identity?.number ?? idx + 1;
          const toggleDetail = () => setOpenEntries((previous) => {
            const next = new Set(previous);
            if (next.has(key)) next.delete(key); else next.add(key);
            return next;
          });
          return (
            <div className="history-entry" key={key}>
              <div className="history-row">
                <label className="history-select">
                  <input type="checkbox" checked={!!entry.selected}
                    aria-label={`Seleccionar radar ${number}`}
                    onChange={() => toggleHistoryEntrySelection(idx)} />
                </label>
                <div className="history-row-toggle" role="button" tabIndex={0} aria-expanded={open}
                  onClick={toggleDetail}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      toggleDetail();
                    }
                  }}>
                  <span className="history-color" aria-hidden="true" style={{ backgroundColor: color }} />
                  <span className="history-name">R {number}</span>
                  <span className="history-metrics">útil {formatPercent(summary?.usefulCoveragePct)} · vis {formatPercent(entry.coveragePct)}</span>
                </div>
                <button type="button" className="history-remove" title="Quitar del historial"
                  aria-label="Quitar del historial" onClick={() => removeHistoryEntry(idx)}>×</button>
              </div>
              {open && <div className="history-detail">
                <div>E {entry.position.x.toFixed(0)} · N {entry.position.y.toFixed(0)} · Cota {entry.position.z.toFixed(0)} m</div>
                <div>{entry.timestamp}</div>
                <div className="history-scan">Escaneo de la pared: {scans[idx]}</div>
                <QualitySummaryView compact summary={summary} metricLabel={metricLabel(metric)}
                  coveragePct={entry.coveragePct} completenessPct={entry.result.completeness_pct ?? null} />
              </div>}
            </div>
          );
        })}
      </div>
    </Section>
  );
}
