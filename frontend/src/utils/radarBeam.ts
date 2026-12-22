/**
 * Banda y haz congelados de un radar (D9–D12, E5). Módulo puro: importa solo tipos, para que lo use un Worker.
 *
 * `freezeRadarBeam` recibe la configuración YA efectiva (la que arma `buildEffectiveRadar` en `services/api`) y la
 * banda del perfil original: `buildEffectiveRadar` quita `band` para que nunca llegue al Worker LOS.
 */

import type { AnalysisRadarBeam, RadarBand, RadarConfig } from "../types/api";

export function isValidRadarBand(value: unknown): value is RadarBand {
  return value === "X" || value === "Ku" || value === "otra";
}

function isFinitePair(value: unknown): value is readonly [number, number] {
  if (!Array.isArray(value) || value.length !== 2) return false;
  return Number.isFinite(value[0]) && Number.isFinite(value[1]);
}

function freezeSector(range: readonly [number, number] | null): readonly [number, number] | null {
  if (range === null) return null;
  return Object.freeze([range[0], range[1]] as [number, number]);
}

/** Copia congelada de un haz: el objeto y el par del sector. */
export function copyRadarBeam(beam: AnalysisRadarBeam): AnalysisRadarBeam {
  return Object.freeze({
    band: beam.band,
    azimuthRangeDeg: freezeSector(beam.azimuthRangeDeg),
    elevationMinDeg: beam.elevationMinDeg,
    elevationMaxDeg: beam.elevationMaxDeg,
  });
}

/**
 * El haz de una configuración efectiva: sector de azimut (null = 360°, como el Worker LOS con SAR360 o sin rango),
 * límites de elevación y banda. Devuelve null si algún límite no es finito.
 */
export function freezeRadarBeam(effective: RadarConfig, band: unknown): AnalysisRadarBeam | null {
  const elevationMin = effective.elevation_min_deg;
  const elevationMax = effective.elevation_max_deg;
  if (!Number.isFinite(elevationMin) || !Number.isFinite(elevationMax)) return null;
  const range = effective.scan_pattern === "SAR360" ? null : (effective.azimuth_range_deg ?? null);
  if (range !== null && !isFinitePair(range)) return null;
  return copyRadarBeam({
    band: isValidRadarBand(band) ? band : null,
    azimuthRangeDeg: range,
    elevationMinDeg: elevationMin,
    elevationMaxDeg: elevationMax,
  });
}
