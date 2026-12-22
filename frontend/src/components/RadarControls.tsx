/**
 * RadarControls — sidebar panel for radar model selection and position display.
 *
 * Shows a dropdown of available radar models loaded from the API.
 * Displays current radar position when placed on terrain.
 */

import { useEffect, useState, useCallback } from "react";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { Section } from "./ui/Section";
import { factoryAzimuthSector } from "../utils/radarSector";
import { profileScanTimeMin } from "../utils/scanTime";

const formatScanMinutes = (minutes: number): string => String(Number(minutes.toFixed(2)));
import { CUSTOM_RADARS_STORAGE_KEY, isCustomRadarId } from "../services/customRadars";
import type { CustomRadarPattern } from "../services/customRadars";
import { isValidRadarBand } from "../utils/radarBeam";
import type { RadarBand } from "../types/api";
import "../styles/panels.css";

interface CustomRadarDraft {
  name: string;
  manufacturer: string;
  minRangeM: string;
  maxRangeM: string;
  elMinDeg: string;
  elMaxDeg: string;
  pattern: CustomRadarPattern;
  apertureDeg: string;
  /** Vacío = sin especificar (se guarda como ausente). */
  band: RadarBand | "";
  scanTimeMin: string;
}

const EMPTY_DRAFT: CustomRadarDraft = {
  name: "",
  manufacturer: "",
  minRangeM: "50",
  maxRangeM: "2500",
  elMinDeg: "-30",
  elMaxDeg: "30",
  pattern: "SAR360",
  apertureDeg: "120",
  band: "",
  scanTimeMin: "4",
};

/** Empty or non-numeric text becomes NaN so validation rejects it instead of reading 0. */
const draftNumber = (text: string): number => (text.trim() === "" ? Number.NaN : Number(text));

export function RadarControls() {
  const radars = useAnalysisStore((s) => s.radars);
  const selectedRadarId = useAnalysisStore((s) => s.selectedRadarId);
  const radarPosition = useAnalysisStore((s) => s.radarPosition);
  const terrainTransitioning = useAnalysisStore((s) => s.terrainTransitioning);
  const loadRadars = useAnalysisStore((s) => s.loadRadars);
  const selectRadar = useAnalysisStore((s) => s.selectRadar);
  const rangeMinOverride = useAnalysisStore((s) => s.rangeMinOverride);
  const rangeMaxOverride = useAnalysisStore((s) => s.rangeMaxOverride);
  const setRangeOverrides = useAnalysisStore((s) => s.setRangeOverrides);
  const elMinOverride = useAnalysisStore((s) => s.elMinOverride);
  const elMaxOverride = useAnalysisStore((s) => s.elMaxOverride);
  const setElevationOverrides = useAnalysisStore((s) => s.setElevationOverrides);
  const azCenterOverride = useAnalysisStore((s) => s.azCenterOverride);
  const azWidthOverride = useAnalysisStore((s) => s.azWidthOverride);
  const setAzimuthOverrides = useAnalysisStore((s) => s.setAzimuthOverrides);
  const scanTimeOverride = useAnalysisStore((s) => s.scanTimeOverride);
  const setScanTimeOverride = useAnalysisStore((s) => s.setScanTimeOverride);
  const addCustomRadar = useAnalysisStore((s) => s.addCustomRadar);
  const removeCustomRadar = useAnalysisStore((s) => s.removeCustomRadar);
  const refreshCustomRadars = useAnalysisStore((s) => s.refreshCustomRadars);
  const deployedRadars = useAnalysisStore((s) => s.deployedRadars);
  const analysisTerrainKey = useAnalysisStore((s) => s.terrainKey);

  const [customOpen, setCustomOpen] = useState(false);
  const [draft, setDraft] = useState<CustomRadarDraft>(EMPTY_DRAFT);
  const [customError, setCustomError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  // Manual coordinate entry local states
  const [inputX, setInputX] = useState<string>("");
  const [inputY, setInputY] = useState<string>("");
  const [inputZ, setInputZ] = useState<string>("");

  const terrainMetadata = useTerrainStore((s) => s.metadata);
  const setRadarPosition = useAnalysisStore((s) => s.setRadarPosition);
  const runAnalysis = useAnalysisStore((s) => s.runAnalysis);

  // Sync inputs with store's radarPosition when it changes
  useEffect(() => {
    if (radarPosition) {
      setInputX(radarPosition.x.toFixed(1));
      setInputY(radarPosition.y.toFixed(1));
      setInputZ(radarPosition.z.toFixed(1));
    } else {
      setInputX("");
      setInputY("");
      setInputZ("");
    }
  }, [radarPosition]);

  const handleApplyPosition = useCallback(async () => {
    if (useAnalysisStore.getState().terrainTransitioning) return;
    if (!inputX || !inputY || !inputZ) return;
    
    const x = Number(inputX);
    const y = Number(inputY);
    const z = Number(inputZ);
    
    if (isNaN(x) || isNaN(y) || isNaN(z)) return;
    
    setRadarPosition({ x, y, z });
    
    if (terrainMetadata) {
      await runAnalysis(terrainMetadata.terrain_id);
    }
  }, [inputX, inputY, inputZ, terrainMetadata, setRadarPosition, runAnalysis]);

  useEffect(() => {
    if (radars.length === 0) {
      void loadRadars();
    }
  }, [radars.length, loadRadars]);

  const selectedRadar = radars.find((r) => r.model_id === selectedRadarId);
  const builtinRadars = radars.filter((r) => !isCustomRadarId(r.model_id));
  const customRadars = radars.filter((r) => isCustomRadarId(r.model_id));
  const selectedIsCustom = !!selectedRadar && isCustomRadarId(selectedRadar.model_id);

  // Errors must not outlive the state they describe: a form error is about the catalog it was
  // checked against, a delete refusal is about the current network and terrain.
  useEffect(() => { setRemoveError(null); }, [selectedRadarId, deployedRadars, analysisTerrainKey]);
  useEffect(() => { setCustomError(null); }, [radars]);

  // Another tab added or deleted profiles (`key === null` is a full `localStorage.clear()`).
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onStorage = (event: StorageEvent) => {
      if (event.key === CUSTOM_RADARS_STORAGE_KEY || event.key === null) refreshCustomRadars();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [refreshCustomRadars]);

  const updateDraft = (field: keyof CustomRadarDraft, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setCustomError(null);
  };

  const updateBand = (value: string) => {
    setDraft((current) => ({ ...current, band: isValidRadarBand(value) ? value : "" }));
    setCustomError(null);
  };

  const handleSaveCustom = () => {
    const result = addCustomRadar({
      name: draft.name,
      manufacturer: draft.manufacturer,
      minRangeM: draftNumber(draft.minRangeM),
      maxRangeM: draftNumber(draft.maxRangeM),
      elMinDeg: draftNumber(draft.elMinDeg),
      elMaxDeg: draftNumber(draft.elMaxDeg),
      pattern: draft.pattern,
      apertureDeg: draftNumber(draft.apertureDeg),
      ...(draft.band === "" ? {} : { band: draft.band }),
      scanTimeMin: draftNumber(draft.scanTimeMin),
    });
    if (!result.ok) {
      setCustomError(result.error);
      return;
    }
    setDraft(EMPTY_DRAFT);
    setCustomError(null);
    setCustomOpen(false);
  };

  const handleCancelCustom = () => {
    setDraft(EMPTY_DRAFT);
    setCustomError(null);
    setCustomOpen(false);
  };

  const handleRemoveCustom = () => {
    if (!selectedRadar) return;
    const result = removeCustomRadar(selectedRadar.model_id);
    setRemoveError(result.ok ? null : result.error);
    if (result.ok) setCustomError(null);
  };

  const displayNumber = (value: number | null | undefined) =>
    value != null && Number.isFinite(value) ? String(value) : "—";
  // Factory sector from the profile, with the same rule the LOS Worker applies.
  const factorySector = selectedRadar ? factoryAzimuthSector(selectedRadar) : null;
  const factoryWidth = factorySector?.widthDeg ?? 360;
  const factoryCenter = factorySector?.centerDeg ?? 0;
  const adjustedCount = selectedRadar ? [
    [rangeMinOverride, selectedRadar.min_range_m],
    [rangeMaxOverride, selectedRadar.max_range_m],
    [elMinOverride, selectedRadar.elevation_min_deg],
    [elMaxOverride, selectedRadar.elevation_max_deg],
    [azCenterOverride, factoryCenter],
    [azWidthOverride, factoryWidth],
    [scanTimeOverride, profileScanTimeMin(selectedRadar)],
  ].filter(([value, factory]) => value != null && value !== factory).length : 0;
  const summary = selectedRadar
    ? `${selectedRadar.display_name ?? "—"} · ${displayNumber(rangeMinOverride ?? selectedRadar.min_range_m ?? null)}–${displayNumber(rangeMaxOverride ?? selectedRadar.max_range_m ?? null)} m · ${displayNumber(azWidthOverride ?? factorySector?.widthDeg)}°`
    : "Sin modelo";

  return (
    <Section id="radar" title="Radar" summary={summary} defaultOpen storageKey="geotradar-collapse-radar">
      <div className="panel-fields">
        <label className="cs-label" htmlFor="radar-select">Modelo de radar</label>
        <select id="radar-select" aria-label="Modelo de radar" className="select-box" value={selectedRadarId ?? ""} onChange={(e) => selectRadar(e.target.value || null)} disabled={terrainTransitioning}>
          <option value="">Elige un modelo</option>
          {builtinRadars.map((r) => <option key={r.model_id} value={r.model_id}>{r.display_name}</option>)}
          {customRadars.length > 0 && <optgroup label="Personalizados">
            {customRadars.map((r) => <option key={r.model_id} value={r.model_id}>{r.display_name}</option>)}
          </optgroup>}
        </select>
        <div className="panel-custom-actions">
          <button type="button" className="btn-compact" aria-expanded={customOpen} aria-controls="custom-radar-form" onClick={() => (customOpen ? handleCancelCustom() : setCustomOpen(true))} disabled={terrainTransitioning}>Radar personalizado</button>
          {selectedIsCustom && <button type="button" className="btn-compact" onClick={handleRemoveCustom} disabled={terrainTransitioning}>Eliminar perfil</button>}
        </div>
        {removeError && <span className="panel-custom-error" role="alert" title={removeError}>{removeError}</span>}
        {customOpen && <div id="custom-radar-form" className="panel-custom-form" role="group" aria-label="Nuevo radar personalizado">
          <div className="panel-custom-grid field-row">
            <label htmlFor="custom-radar-name">Nombre<input id="custom-radar-name" type="text" className="select-box" maxLength={40} value={draft.name} onChange={(e) => updateDraft("name", e.target.value)} disabled={terrainTransitioning} /></label>
            <label htmlFor="custom-radar-manufacturer">Fabricante<input id="custom-radar-manufacturer" type="text" className="select-box" maxLength={40} placeholder="Perfil local" value={draft.manufacturer} onChange={(e) => updateDraft("manufacturer", e.target.value)} disabled={terrainTransitioning} /></label>
            <label htmlFor="custom-radar-range-min">Rango mín (m)<input id="custom-radar-range-min" type="number" className="select-box" value={draft.minRangeM} onChange={(e) => updateDraft("minRangeM", e.target.value)} disabled={terrainTransitioning} /></label>
            <label htmlFor="custom-radar-range-max">Rango máx (m)<input id="custom-radar-range-max" type="number" className="select-box" value={draft.maxRangeM} onChange={(e) => updateDraft("maxRangeM", e.target.value)} disabled={terrainTransitioning} /></label>
            <label htmlFor="custom-radar-el-min">Elev. mín (°)<input id="custom-radar-el-min" type="number" className="select-box" value={draft.elMinDeg} onChange={(e) => updateDraft("elMinDeg", e.target.value)} disabled={terrainTransitioning} /></label>
            <label htmlFor="custom-radar-el-max">Elev. máx (°)<input id="custom-radar-el-max" type="number" className="select-box" value={draft.elMaxDeg} onChange={(e) => updateDraft("elMaxDeg", e.target.value)} disabled={terrainTransitioning} /></label>
            <label htmlFor="custom-radar-pattern">Cobertura<select id="custom-radar-pattern" className="select-box" value={draft.pattern} onChange={(e) => updateDraft("pattern", e.target.value)} disabled={terrainTransitioning}>
              <option value="SAR360">360°</option>
              <option value="RAR">Sector</option>
            </select></label>
            <label htmlFor="custom-radar-aperture">Apertura (°)<input id="custom-radar-aperture" type="number" className="select-box" value={draft.apertureDeg} onChange={(e) => updateDraft("apertureDeg", e.target.value)} disabled={draft.pattern !== "RAR" || terrainTransitioning} /></label>
            <label htmlFor="custom-radar-band">Banda<select
              id="custom-radar-band"
              className="select-box"
              value={draft.band}
              onChange={(e) => updateBand(e.target.value)}
              disabled={terrainTransitioning}
            >
              <option value="">Sin especificar</option>
              <option value="X">X</option>
              <option value="Ku">Ku</option>
              <option value="otra">Otra</option>
            </select></label>
            <label htmlFor="custom-radar-scan-time">Tiempo de escaneo (min)<input id="custom-radar-scan-time" type="number" min="0.1" max="60" step="0.1" className="select-box" value={draft.scanTimeMin} onChange={(e) => updateDraft("scanTimeMin", e.target.value)} disabled={terrainTransitioning} /></label>
          </div>
          <div className="panel-custom-actions">
            <button type="button" className="btn-compact" onClick={handleSaveCustom} disabled={terrainTransitioning}>Guardar</button>
            <button type="button" className="btn-compact" onClick={handleCancelCustom}>Cancelar</button>
          </div>
          {customError && <span className="panel-custom-error" role="alert" title={customError}>{customError}</span>}
        </div>}
        {selectedRadar && <Section id="radar-params" title="Parámetros" summary={adjustedCount === 0 ? "de fábrica" : `${adjustedCount} ${adjustedCount === 1 ? "ajustado" : "ajustados"}`} defaultOpen={false} storageKey="geotradar-collapse-radar-params">
          <div className="panel-muted">Fábrica: rango {selectedRadar.min_range_m}–{selectedRadar.max_range_m} m, apertura {factoryWidth}°{factorySector?.centerDeg != null ? ` (azimut ${factorySector.centerDeg}°)` : ""}{selectedRadar.h_beam_width_deg !== factoryWidth ? ` · haz ${selectedRadar.h_beam_width_deg}°` : ""} · Escáner: {selectedRadar.scan_pattern} · barrido completo en {formatScanMinutes(profileScanTimeMin(selectedRadar))} min</div>
          <div className="panel-overrides field-row">
            <label htmlFor="radar-range-min">Rango mín (m)<input id="radar-range-min" type="number" className="select-box" placeholder={String(selectedRadar.min_range_m)} value={rangeMinOverride ?? ""} onChange={(e) => setRangeOverrides(e.target.value ? Number(e.target.value) : null, rangeMaxOverride)} disabled={terrainTransitioning} /></label>
            <label htmlFor="radar-range-max">Rango máx (m)<input id="radar-range-max" type="number" className="select-box" placeholder={String(selectedRadar.max_range_m)} value={rangeMaxOverride ?? ""} onChange={(e) => setRangeOverrides(rangeMinOverride, e.target.value ? Number(e.target.value) : null)} disabled={terrainTransitioning} /></label>
            <label htmlFor="radar-el-min">Elev. mín (°)<input id="radar-el-min" type="number" className="select-box" placeholder={String(selectedRadar.elevation_min_deg)} value={elMinOverride ?? ""} onChange={(e) => setElevationOverrides(e.target.value ? Number(e.target.value) : null, elMaxOverride)} disabled={terrainTransitioning} /></label>
            <label htmlFor="radar-el-max">Elev. máx (°)<input id="radar-el-max" type="number" className="select-box" placeholder={String(selectedRadar.elevation_max_deg)} value={elMaxOverride ?? ""} onChange={(e) => setElevationOverrides(elMinOverride, e.target.value ? Number(e.target.value) : null)} disabled={terrainTransitioning} /></label>
            <label htmlFor="radar-az-center">Azimut (°)<input id="radar-az-center" type="number" className="select-box" placeholder={String(factoryCenter)} value={azCenterOverride ?? ""} onChange={(e) => setAzimuthOverrides(e.target.value ? Number(e.target.value) : null, azWidthOverride)} disabled={terrainTransitioning} /></label>
            <label htmlFor="radar-az-width">Apertura (°)<input id="radar-az-width" type="number" className="select-box" placeholder={String(factoryWidth)} value={azWidthOverride ?? ""} onChange={(e) => setAzimuthOverrides(azCenterOverride, e.target.value ? Number(e.target.value) : null)} disabled={terrainTransitioning} /></label>
            <label htmlFor="radar-scan-time">Tiempo de escaneo (min)<input id="radar-scan-time" type="number" min="0.1" max="60" step="0.1" className="select-box" placeholder={formatScanMinutes(profileScanTimeMin(selectedRadar))} value={scanTimeOverride ?? ""} onChange={(e) => setScanTimeOverride(e.target.value ? Number(e.target.value) : null)} disabled={terrainTransitioning} /></label>
          </div>
        </Section>}
        <span className="cs-label">Posición</span>
        <div className="panel-position field-row">
          <label htmlFor="radar-coord-x">E<input id="radar-coord-x" type="number" step="0.1" className="select-box" placeholder="Este" value={inputX} onChange={(e) => setInputX(e.target.value)} disabled={terrainTransitioning} /></label>
          <label htmlFor="radar-coord-y">N<input id="radar-coord-y" type="number" step="0.1" className="select-box" placeholder="Norte" value={inputY} onChange={(e) => setInputY(e.target.value)} disabled={terrainTransitioning} /></label>
          <label htmlFor="radar-coord-z">Cota<input id="radar-coord-z" type="number" step="0.1" className="select-box" placeholder="Cota" value={inputZ} onChange={(e) => setInputZ(e.target.value)} disabled={terrainTransitioning} /></label>
          <button className="btn-compact" onClick={handleApplyPosition} disabled={!inputX || !inputY || !inputZ || !selectedRadarId || terrainTransitioning}>Aplicar</button>
        </div>
        {!radarPosition && <span className="panel-muted">Haz clic en el terreno con «Agregar radar» para ubicarlo.</span>}
      </div>
    </Section>
  );
}
