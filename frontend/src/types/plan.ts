import type { AnalysisRadarOverrides, AnalysisRadarScan } from "./api";

export const PLAN_SCHEMA = "geotradar-radar-plan" as const;
export const PLAN_SCHEMA_VERSION = 1 as const;
export const PLAN_MAX_PERIODS = 10;
export const PLAN_MAX_RADARS = 8;            // = RADAR_COLORS.length y MAX_REPORT_RADARS
export const PLAN_MAX_AREAS_PER_PERIOD = 1;  // D12 v1
export const PLAN_NAME_MAX = 60;             // nombre del plan y de cada período (caracteres)
export const DEFAULT_MINED_THRESHOLD_M = 2;  // D10
export const PLAN_MIN_THRESHOLD_M = 0.1;
export const PLAN_MAX_THRESHOLD_M = 50;
export const DEFAULT_PLAN_HEIGHT_ABOVE_GROUND_M = 2; // = DEFAULT_HEIGHT_ABOVE_GROUND_M del optimizador

/** "P1"…"P6": asignado por un contador del plan, nunca reutilizado dentro del mismo plan. */
export type PlanPeriodId = `P${number}`;
/** "R1"…"R8": identidad física continua (D9); nunca se renumera al borrar otro radar. */
export type PlanRadarId = `R${number}`;

/** Procedencia ARCHIVADA de un terreno (va al JSON). Nunca lleva nombre de archivo ni terrain_id. */
export interface PlanTerrainRef {
  readonly format: "STL" | "DXF" | "SAMPLE";
  /** Solo SAMPLE: base o clave de los terrenos sintéticos del quinquenio. */
  readonly sampleAsset: "base" | (typeof import("../services/sampleTerrain").SAMPLE_QUINQUENNIUM_ASSETS)[number]["key"] | null;
  /** SHA-256 (hex minúsculas) de los bytes que el usuario entrega (STL/DXF) o del `.bin` del ejemplo. */
  readonly fileSha256: string;
  readonly fileBytes: number;
  /** Resolución con la que se importó (m); al reabrir se importa con esta misma. */
  readonly resolution: number;
  readonly rows: number;
  readonly cols: number;
  readonly bounds: Readonly<{ min_x: number; min_y: number; max_x: number; max_y: number; min_z: number; max_z: number }>;
  /** SHA-256 de la grilla canónica (§6.4): detecta un importador que reconstruye distinto. */
  readonly gridSha256: string;
}

/** Terreno EN EJECUCIÓN de un período (nunca se serializa). */
export interface PlanPeriodTerrain {
  readonly ref: PlanTerrainRef;
  /** Fila mayor como en terrainStore: fila r → y = min_y + r·res; columna c → x = min_x + c·res; NaN = NODATA. */
  readonly grid: readonly (readonly number[])[];
  /** Clave propia del plan (§3.2); NO es un terrain_id de localDataStore. */
  readonly key: Readonly<{ terrain_id: string; epoch: number }>;
}

/** Parámetros del radar CONGELADOS al agregarlo al plan (no se releen del store en vivo). */
export interface PlanRadarParams {
  readonly modelId: string;
  /** display_name del perfil al agregarlo; el PDF lo usa aunque el perfil personalizado ya no exista. */
  readonly modelName: string;
  readonly overrides: AnalysisRadarOverrides;          // misma forma que el snapshot del historial
  readonly scan: AnalysisRadarScan | null;             // freezeRadarScan(profile, scanTimeOverride)
  /** Radar efectivo que usa el LOS: `effectiveRadar(profile, overrides)` (suggestPositions.ts:207). */
  readonly effective: Readonly<{
    min_range_m: number; max_range_m: number; elevation_min_deg: number; elevation_max_deg: number;
    h_beam_width_deg: number; scan_pattern: "RAR" | "SAR360"; azimuth_range_deg: readonly [number, number] | null;
  }>;
}

export interface PlanRadar {
  readonly id: PlanRadarId;
  /** 1..8 = número del id; color = ANALYSIS_COLORS[number − 1] (los 8 primeros = RADAR_COLORS). */
  readonly number: number;
  readonly color: string;
  readonly params: PlanRadarParams;
}

export type PlacementSource = "manual" | "copied" | "suggested";

export type PlanPlacement =
  | { readonly kind: "not_installed" }
  | {
      readonly kind: "installed";
      readonly x: number;
      readonly y: number;
      /** Altura de la antena sobre el terreno AL INSTALAR (m); default 2. */
      readonly heightAboveGroundM: number;
      /** Cota del terreno en (x, y) en el período de instalación (D10). */
      readonly installGroundZ: number;
      /** Período donde se adoptó esta posición; copiar a los siguientes conserva este valor. */
      readonly installedInPeriodId: PlanPeriodId;
      /** Centro de azimut propio de esta posición; null = el de `params.overrides.azCenter`. */
      readonly azCenterDeg: number | null;
      readonly source: PlacementSource;
    };

export interface PlanArea {
  readonly name: "Área a monitorear";
  /** Anillo canónico de validateAoiPolygon (3–64 vértices), mismo marco que la posición del radar. */
  readonly vertices: readonly Readonly<{ x: number; y: number }>[];
}

export interface PlanPeriod {
  readonly id: PlanPeriodId;
  readonly name: string;                 // 1..PLAN_NAME_MAX, recortado
  readonly date: string | null;          // "AAAA-MM-DD" o null
  readonly terrainRef: PlanTerrainRef | null;  // null hasta cargar su terreno
  readonly areas: readonly PlanArea[];   // 0..1
  /** Una entrada por radar del plan, en el orden de `Plan.radars`. */
  readonly placements: readonly Readonly<{ radarId: PlanRadarId; placement: PlanPlacement }>[];
}

export interface Plan {
  readonly name: string;
  readonly minedThresholdM: number;
  readonly radars: readonly PlanRadar[];     // 0..8
  readonly periods: readonly PlanPeriod[];   // 1..6, en el orden que fija el usuario (cronológico)
  readonly nextPeriodNumber: number;         // contador de ids P#
  readonly nextRadarNumber: number;          // contador de ids R#
}

// ---- Resultados congelados (cálculo puro §4; nunca se leen del store en vivo) ----

export type PlanRadarStatus =
  | "NOT_INSTALLED" | "OPERATIONAL" | "MINED" | "FILLED" | "NO_DATA" | "OUTSIDE";

export type PlanUnusable =
  | { readonly kind: "from"; readonly periodId: PlanPeriodId }
  | { readonly kind: "never" }
  | { readonly kind: "unknown"; readonly missingPeriodId: PlanPeriodId };

export interface PlanRadarView extends PlanRadarPeriodResult {
  readonly unusable: PlanUnusable;
  readonly usefulLossPts: number | null;
}

export interface PlanRadarPeriodResult {
  readonly radarId: PlanRadarId;
  readonly periodId: PlanPeriodId;
  readonly status: PlanRadarStatus;
  /** Cota del terreno del período en la posición; null si NO_DATA/OUTSIDE/NOT_INSTALLED. */
  readonly groundZ: number | null;
  /** groundZ − installGroundZ (m, negativo = excavación); null si no hay groundZ. */
  readonly deltaZ: number | null;
  /** Cifras LOS: null si el radar no se evalúa (no OPERATIONAL) o la evaluación no existe aún. */
  readonly coverage: PlanCoverage | null;
}

export interface PlanCoverage {
  readonly visiblePct: number | null;     // LOSResponse.coverage_pct
  readonly usefulPct: number | null;      // QualitySummary.usefulCoveragePct
  readonly usefulAreaM2: number | null;
  readonly areaUsefulPct: number | null;  // AoiCoverage.usefulPct; null sin área
}

export interface PlanPeriodResult {
  readonly periodId: PlanPeriodId;
  /** Clave de evaluación (§3.3) con la que se obtuvieron TODAS las cifras de este período. */
  readonly evaluationKey: string;
  readonly radars: readonly PlanRadarPeriodResult[];
  /** Unión de los radares OPERATIONAL (mergeResults); null con 0 operativos o sin evaluar. */
  readonly union: PlanCoverage | null;
  readonly operationalCount: number;
}
