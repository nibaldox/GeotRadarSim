import { useMemo, useRef } from "react";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useVectorStore } from "../store/vectorStore";
import { sameTerrain } from "../hooks/useGlobalQuality";
import { computeQualitySummary } from "../utils/qualityMetrics";
import type { LOSResponse } from "../types/api";
import { formatKpiPercent } from "./KpiBar";
import { Section } from "./ui/Section";
import "./MultiRadarPanel.css";

interface Props {
  autoAnalyze: boolean;
  onAutoAnalyzeChange: (enabled: boolean) => void;
}

function NetworkMetrics({ result, useful }: { result: LOSResponse; useful: number | null }) {
  return (
    <dl className="network-metrics">
      <dt>Cobertura útil (incidencia)</dt>
      <dd>{formatKpiPercent(useful)}</dd>
      <dt>Visibilidad (candidatos)</dt>
      <dd>{formatKpiPercent(result.coverage_pct)}</dd>
      <dt>Completitud</dt>
      <dd>{formatKpiPercent(result.completeness_pct)}</dd>
    </dl>
  );
}

export function MultiRadarPanel({ autoAnalyze, onAutoAnalyzeChange }: Props) {
  const deployedRadars = useAnalysisStore((s) => s.deployedRadars);
  const multiLoading = useAnalysisStore((s) => s.multiLoading);
  const singleLoading = useAnalysisStore((s) => s.loading);
  const terrainTransitioning = useAnalysisStore((s) => s.terrainTransitioning);
  const unifiedLos = useAnalysisStore((s) => s.unifiedLos);
  const snapshot = useAnalysisStore((s) => s.activeSnapshot);
  const deployCurrentRadar = useAnalysisStore((s) => s.deployCurrentRadar);
  const removeDeployedRadar = useAnalysisStore((s) => s.removeDeployedRadar);
  const clearDeployedRadars = useAnalysisStore((s) => s.clearDeployedRadars);
  const runMultiAnalysis = useAnalysisStore((s) => s.runMultiAnalysis);
  const cancelAnalysis = useAnalysisStore((s) => s.cancelAnalysis);
  const radarPosition = useAnalysisStore((s) => s.radarPosition);
  const radars = useAnalysisStore((s) => s.radars);
  const selectedRadarId = useAnalysisStore((s) => s.selectedRadarId);
  const metadata = useTerrainStore((s) => s.metadata);
  const grid = useTerrainStore((s) => s.grid);
  const terrainKey = useTerrainStore((s) => s.terrainKey);
  const terrainLoading = useTerrainStore((s) => s.loading);
  const policy = useQualityPolicyStore((s) => s.policy);
  const addButton = useRef<HTMLButtonElement>(null);
  const runButton = useRef<HTMLButtonElement>(null);

  const terrainId = metadata?.terrain_id;
  const canEdit = !singleLoading && !multiLoading && !terrainLoading && !terrainTransitioning;
  const selectedRadar = radars.find((radar) => radar.model_id === selectedRadarId);
  const placed = radarPosition !== null && [radarPosition.x, radarPosition.y, radarPosition.z].every(Number.isFinite);
  const addHint = terrainLoading || terrainTransitioning ? "Cargando terreno…"
    : !terrainId ? "Carga un terreno para armar la red."
    : singleLoading ? "Calculando el radar actual…"
    : !selectedRadar ? "Elige un modelo en Radar."
    : !placed ? "Ubica el radar en el visor o aplica sus coordenadas en Radar."
    : "Agrega la posición activa y los parámetros de Radar.";
  const canAdd = canEdit && !!terrainId && !!selectedRadar && placed;
  const count = deployedRadars.length;
  const calculatingNetwork = multiLoading && count > 0;
  const currentResult = canEdit && terrainId === terrainKey?.terrain_id &&
    sameTerrain(terrainKey, snapshot?.terrainKey) &&
    snapshot?.radars.length === count &&
    snapshot.radars.every((radar, index) => radar.radarId === deployedRadars[index]?.id)
    ? unifiedLos : null;

  const metrics = useMemo(() => {
    if (!currentResult || !grid || !metadata) return null;
    const useful = (result: LOSResponse | undefined) => result
      ? computeQualitySummary({
        metric: "INCIDENCE",
        policy,
        losResult: result,
        terrainGrid: grid,
        terrainResolution: metadata.resolution,
        terrainKey,
        snapshot,
      })?.usefulCoveragePct ?? null
      : null;

    return {
      union: useful(currentResult),
      individual: deployedRadars.map((radar) => useful(radar.result)),
    };
  }, [currentResult, deployedRadars, grid, metadata, policy, snapshot, terrainKey]);

  function focusAction(canCalculate: boolean) {
    if (canAdd) addButton.current?.focus();
    else if (canCalculate) runButton.current?.focus();
    else runButton.current?.closest("section")?.querySelector<HTMLButtonElement>(".cs-section-toggle")?.focus();
  }

  return (
    <Section
      id="radar-network"
      title="Red de radares"
      summary={calculatingNetwork ? "Calculando…" : count === 1 ? "1 radar" : `${count} radares`}
      defaultOpen
      storageKey="geotradar-collapse-radar-network"
    >
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={autoAnalyze}
          disabled={multiLoading}
          title="Ejecuta un análisis individual al ubicar el radar en el visor o al aplicar sus coordenadas."
          onChange={(event) => onAutoAnalyzeChange(event.target.checked)}
        />
        Calcular al ubicar
      </label>
      {!multiLoading && <p id="network-add-hint" className="network-hint">{addHint}</p>}
      <button
        type="button"
        className="btn-compact"
        ref={addButton}
        aria-describedby={multiLoading ? undefined : "network-add-hint"}
        disabled={!canAdd}
        onClick={deployCurrentRadar}
      >
        Agregar a la red
      </button>

      {count > 0 && (
        <ul className="network-list" role="list" aria-label="Radares de la red">
          {deployedRadars.map((radar, index) => {
            const label = `Radar ${index + 1}`;
            const model = radars.find((profile) => profile.model_id === radar.modelId);
            const { x, y, z } = radar.position;
            return (
              <li key={radar.id} className="network-card">
                <div className="network-card-header">
                  <span className="network-dot" style={{ backgroundColor: radar.color }} aria-hidden="true" />
                  <span className="network-card-name">{label} · {model?.display_name ?? radar.modelId}</span>
                  <button
                    type="button"
                    className="btn-compact network-remove"
                    aria-label={`Quitar radar ${index + 1}`}
                    disabled={!canEdit}
                    onClick={() => {
                      focusAction(count > 1);
                      removeDeployedRadar(radar.id);
                    }}
                  >
                    Quitar
                  </button>
                </div>
                <div className="network-coordinates" title="Coordenadas en metros">
                  <span>E {x.toFixed(1)}</span><span>N {y.toFixed(1)}</span><span>Cota {z.toFixed(1)}</span>
                </div>
                {currentResult && radar.result && (
                  <NetworkMetrics result={radar.result} useful={metrics?.individual[index] ?? null} />
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="network-actions">
        <button
          type="button"
          className={calculatingNetwork ? "btn-compact" : "btn-compact primary"}
          ref={runButton}
          disabled={!calculatingNetwork && (!canEdit || count === 0 || !terrainId)}
          onClick={() => {
            if (calculatingNetwork) cancelAnalysis();
            else if (terrainId) {
              useVectorStore.getState().setVisualizationMode("QUALITY");
              void runMultiAnalysis(terrainId);
            }
          }}
        >
          {calculatingNetwork ? "Cancelar cálculo de red" : "Calcular red"}
        </button>
        {count > 0 && (
          <button
            type="button"
            className="btn-compact"
            disabled={!canEdit}
            onClick={() => {
              focusAction(false);
              clearDeployedRadars();
            }}
          >
            Vaciar red
          </button>
        )}
      </div>
      {count > 0 && (
        <p className="network-hint" role="status">
          {calculatingNetwork ? "Calculando cobertura de la red…" : currentResult ? "Cálculo de red listo." : "Red sin calcular."}
        </p>
      )}
      {currentResult && (
        <div className="network-card network-union">
          <h3>Red (unión)</h3>
          <NetworkMetrics result={currentResult} useful={metrics?.union ?? null} />
          <p className="network-hint">Cobertura útil sobre toda la topografía válida, según las bandas de incidencia.</p>
        </div>
      )}
    </Section>
  );
}
