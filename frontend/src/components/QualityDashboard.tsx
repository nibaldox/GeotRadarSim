/**
 * QualityDashboard — global quality summary for the current selected set
 * (the active LOS result, merged from the selected history entries by the
 * analysis store). Uses the same shared QualitySummaryView and policy as the
 * per-card summaries so every surface reports identical numbers.
 *
 * Guards: active terrain metadata (dimensions + resolution) is the expected
 * source of truth, never the result's own resolution; exact terrain epoch with
 * result provenance is required (a missing snapshot or terrain key is not proof
 * of currency); loading and terrain transitions pause the summary instead of
 * showing stale numbers.
 *
 * The figures come from `useGlobalSummary` (hooks/useGlobalQuality.ts), the
 * same source the viewer KPI bar reads. «Sugerir ubicación» is mounted by
 * App.tsx in its own sidebar slot, not here.
 */

import { metricLabel } from "../utils/qualityMetrics";
import { useGlobalQuality } from "../hooks/useGlobalQuality";
import { formatRadarScan, formatScanDuration, formatScanSummary } from "../utils/scanTime";
import type { RadarScanTime } from "../utils/scanTime";
import { QualitySummaryView } from "./QualitySummaryView";
import { AoiCoverageView } from "./AoiCoverageView";
import { useAnalysisStore } from "../store/analysisStore";
import "../styles/results.css";

function radarDetail(radar: RadarScanTime): string {
  const arc = radar.arcDeg === null ? "—" : radar.arcDeg.toFixed(1);
  const sweep = radar.factorySweepDeg === null ? "—" : radar.factorySweepDeg.toFixed(1);
  return `arco de ${arc}° de ${sweep}° en ${formatScanDuration(radar.timeMin === null ? null : radar.timeMin * 60)}`;
}

export function QualityDashboard() {
  const { summary, guarded, metric, visibility, completeness, scan, radarColors, radarLabels } = useGlobalQuality();
  const hasResult = useAnalysisStore((s) => !!s.losResult);
  const scope = scan ? `${scan.scope === "aoi" ? "Arco de lo visible dentro del área a monitorear" : "Arco de todo lo visible"}${scan.radars.length >= 2 ? ` · ${scan.radars.length} radares en paralelo: cuenta el más lento` : ""}` : "";
  const slowest = scan?.slowestIndex == null ? null : scan.radars[scan.slowestIndex];
  // A result (or a restored history entry) can outlive its custom profile; the snapshot keeps
  // only the model id, so say so instead of leaving the model-dependent figures unexplained.
  const missingProfile = useAnalysisStore((s) =>
    s.radars.length > 0 &&
    !!s.activeSnapshot?.radars.some((radar) => !s.radars.some((model) => model.model_id === radar.radarModelId)),
  );

  return (
    <section
      aria-label="Resumen global de calidad"
      data-testid="quality-global-summary"
      className="quality-dashboard results-section"
    >
      {guarded ? (
        <div role="status" data-testid="quality-global-summary-guarded">
          Resumen de calidad en pausa: análisis en curso o terreno en transición.
        </div>
      ) : hasResult ? (
        <QualitySummaryView
          variant="dense"
          summary={summary}
          metricLabel={metricLabel(metric)}
          coveragePct={visibility}
          completenessPct={completeness}
        />
      ) : (
        <div>
          Sin análisis seleccionado. Ejecute un análisis o seleccione entradas
          del historial para ver el resumen de calidad.
        </div>
      )}
      {!guarded && hasResult && scan && <div className="results-scan">
        <div title={slowest ? `${radarLabels[scan.slowestIndex!] ?? `Radar ${scan.slowestIndex! + 1}`}: ${radarDetail(slowest)}` : undefined}><strong>Escaneo de la pared:</strong> {formatScanSummary(scan)}</div>
        <div className="results-scan-scope" title={scope}>{scope}</div>
        {scan.radars.length >= 2 && <div className="results-scan-radars" title={scan.radars.map((radar, i) => `${radarLabels[i] ?? `Radar ${i + 1}`}: ${formatRadarScan(radar)}`).join(" · ")}><strong>Por radar:</strong> {scan.radars.map((radar, i) => <span key={i} aria-label={`${radarLabels[i] ?? `Radar ${i + 1}`}: ${formatRadarScan(radar)}`} title={`${radarLabels[i] ?? `Radar ${i + 1}`}: ${formatRadarScan(radar)} · ${radarDetail(radar)}`}>{i > 0 && " · "}<span className="results-scan-dot" aria-hidden="true" style={{ backgroundColor: radarColors[i] }} />{formatRadarScan(radar)}</span>)}</div>}
      </div>}
      {missingProfile && (
        <div role="note" data-testid="quality-missing-profile">
          El perfil de este análisis ya no existe; los parámetros del modelo no están disponibles.
        </div>
      )}
      <AoiCoverageView current={!!summary && !guarded} />
    </section>
  );
}
