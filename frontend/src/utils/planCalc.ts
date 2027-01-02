import { PLAN_MAX_THRESHOLD_M, PLAN_MIN_THRESHOLD_M } from "../types/plan";
import type {
  Plan, PlanArea, PlanCoverage, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanPlacement,
  PlanRadar, PlanRadarId, PlanRadarStatus, PlanRadarView, PlanTerrainRef, PlanUnusable,
} from "../types/plan";
import type { LOSResponse } from "../types/api";
import { sampleTerrainAtCoordinates } from "./terrainSample";
import { computeQualitySummaryAndArea } from "./qualityMetrics";
import type { QualityMetric, QualityPolicy } from "./qualityMetrics";
import { validateAoiPolygon } from "./aoi/aoiPolygon";
import { planAreaCache } from "./planAreaCache";
import { mergeResults } from "./losMerge";
import { restoreLos, type StoredLos } from "./planLosCache";
import { validateTerrainGridDimensions, validateTerrainResolution } from "./terrainLimits";

export interface PlanExclusion {
  readonly mask: Uint8Array;
  readonly terrainKey: Readonly<{ terrain_id: string; epoch: number }>;
  readonly hash: string;
  readonly count: number;
}
export type PlanGround = { kind: "ok"; z: number } | { kind: "outside" } | { kind: "no_data" };

/** Bounds describen los nodos efectivos, con tolerancia relativa al tramo, no al origen. */
export function validatePlanTerrainRef(ref: PlanTerrainRef): void {
  const { rows, cols, resolution, bounds: b } = ref;
  if (rows < 2 || cols < 2) throw new RangeError("El terreno debe tener al menos dos nodos por eje.");
  validateTerrainGridDimensions(rows, cols, "Terreno del período");
  validateTerrainResolution(resolution, "Terreno del período");
  if (!b || ![b.min_x, b.max_x, b.min_y, b.max_y, b.min_z, b.max_z].every(Number.isFinite)) {
    throw new RangeError("Los límites del terreno deben ser finitos.");
  }
  const sx = (cols - 1) * resolution;
  const sy = (rows - 1) * resolution;
  if (b.min_x > b.max_x || b.min_y > b.max_y || b.min_z > b.max_z ||
      !Number.isFinite(sx) || !Number.isFinite(sy) ||
      Math.abs(b.max_x - (b.min_x + sx)) > 1e-6 * Math.max(1, sx) ||
      Math.abs(b.max_y - (b.min_y + sy)) > 1e-6 * Math.max(1, sy)) {
    throw new RangeError("Los límites del terreno no corresponden a la grilla.");
  }
}

export function createPlanPeriodTerrain(
  grid: readonly (readonly number[])[], ref: PlanTerrainRef, key: PlanPeriodTerrain["key"],
): PlanPeriodTerrain {
  validatePlanTerrainRef(ref);
  if (!Array.isArray(grid) || grid.length !== ref.rows ||
      grid.some((row) => !Array.isArray(row) || row.length !== ref.cols)) {
    throw new RangeError("La grilla del terreno debe ser rectangular y coincidir con sus dimensiones.");
  }
  return Object.freeze({ grid, ref, key });
}

function checkTerrain(terrain: PlanPeriodTerrain): void {
  if (!terrain || !Array.isArray(terrain.grid) || terrain.grid.length !== terrain.ref.rows ||
      !Array.isArray(terrain.grid[0]) || terrain.grid[0].length !== terrain.ref.cols) {
    throw new RangeError("La grilla no coincide con el terreno del período.");
  }
}

function checkThreshold(thresholdM: number): void {
  if (!Number.isFinite(thresholdM) || thresholdM < PLAN_MIN_THRESHOLD_M || thresholdM > PLAN_MAX_THRESHOLD_M) {
    throw new RangeError("El umbral debe estar entre 0,1 y 50 m.");
  }
}

/** El borde cerrado puede dar NO_DATA a resolución decimal si el muestreador cae fuera al normalizar. */
export function planGroundZ(terrain: PlanPeriodTerrain, x: number, y: number): PlanGround {
  checkTerrain(terrain);
  const { grid, ref } = terrain;
  const { min_x, min_y } = ref.bounds;
  const res = ref.resolution;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < min_x || y < min_y ||
      x > min_x + (ref.cols - 1) * res || y > min_y + (ref.rows - 1) * res) {
    return { kind: "outside" };
  }
  const z = sampleTerrainAtCoordinates(grid as number[][], ref.bounds, res, x, y);
  return z === null || !Number.isFinite(z) ? { kind: "no_data" } : { kind: "ok", z };
}

export function planRadarStatus(
  placement: PlanPlacement, terrain: PlanPeriodTerrain | null, thresholdM: number,
): { status: PlanRadarStatus; groundZ: number | null; deltaZ: number | null } {
  checkThreshold(thresholdM);
  if (terrain) checkTerrain(terrain);
  if (placement.kind === "not_installed") return { status: "NOT_INSTALLED", groundZ: null, deltaZ: null };
  if (!terrain) return { status: "NO_DATA", groundZ: null, deltaZ: null };
  const ground = planGroundZ(terrain, placement.x, placement.y);
  if (ground.kind !== "ok") {
    return { status: ground.kind === "outside" ? "OUTSIDE" : "NO_DATA", groundZ: null, deltaZ: null };
  }
  const delta = ground.z - placement.installGroundZ;
  if (!Number.isFinite(delta)) return { status: "NO_DATA", groundZ: null, deltaZ: null };
  const status = delta < -thresholdM ? "MINED" : delta > thresholdM ? "FILLED" : "OPERATIONAL";
  return { status, groundZ: ground.z, deltaZ: delta };
}

export function unusableFromPeriodId(
  placement: PlanPlacement, later: readonly { id: PlanPeriodId; terrain: PlanPeriodTerrain | null }[],
  thresholdM: number,
): PlanUnusable {
  checkThreshold(thresholdM);
  if (placement.kind === "not_installed") return { kind: "never" };
  for (const period of later) {
    if (!period.terrain) return { kind: "unknown", missingPeriodId: period.id };
    if (planRadarStatus(placement, period.terrain, thresholdM).status !== "OPERATIONAL") {
      return { kind: "from", periodId: period.id };
    }
  }
  return { kind: "never" };
}

// Copia textual de terrainSample.ts:12-16: mantiene el mismo redondeo privado.
function snapGridCoordinate(coordinate: number): number {
  const nearestInteger = Math.round(coordinate);
  const roundingTolerance = Number.EPSILON * Math.max(1, Math.abs(nearestInteger));
  return Math.abs(coordinate - nearestInteger) <= roundingTolerance ? nearestInteger : coordinate;
}

function nodeSample(t: PlanPeriodTerrain, r: number, c: number, x: number, y: number): number | null {
  const { grid, ref } = t;
  const { min_x, min_y } = ref.bounds;
  const res = ref.resolution;
  if (snapGridCoordinate((x - min_x) / res) !== c || snapGridCoordinate((y - min_y) / res) !== r) {
    return sampleTerrainAtCoordinates(grid as number[][], ref.bounds, res, x, y);
  }
  const z = grid[r]?.[c];
  if (!Number.isFinite(z)) return null;
  for (let rr = Math.max(0, r - 1); rr <= Math.min(r, ref.rows - 2); rr++) {
    for (let cc = Math.max(0, c - 1); cc <= Math.min(c, ref.cols - 2); cc++) {
      if ([grid[rr]?.[cc], grid[rr]?.[cc + 1], grid[rr + 1]?.[cc], grid[rr + 1]?.[cc + 1]]
        .every(Number.isFinite)) return z!;
    }
  }
  return null;
}

export function planExclusionMask(
  period: PlanPeriodTerrain, later: readonly PlanPeriodTerrain[], thresholdM: number,
): Uint8Array {
  checkThreshold(thresholdM);
  checkTerrain(period);
  later.forEach(checkTerrain);
  const { ref, grid } = period;
  const mask = new Uint8Array(ref.rows * ref.cols);
  for (let r = 0; r < ref.rows; r++) {
    for (let c = 0; c < ref.cols; c++) {
      if (!Number.isFinite(grid[r]?.[c])) continue;
      const x = ref.bounds.min_x + c * ref.resolution;
      const y = ref.bounds.min_y + r * ref.resolution;
      const initial = nodeSample(period, r, c, x, y);
      const idx = r * ref.cols + c;
      if (initial === null || !Number.isFinite(initial)) {
        mask[idx] = 1;
        continue;
      }
      for (const t of later) {
        const same = t.ref.rows === ref.rows && t.ref.cols === ref.cols && t.ref.resolution === ref.resolution &&
          t.ref.bounds.min_x === ref.bounds.min_x && t.ref.bounds.min_y === ref.bounds.min_y;
        if (same) {
          const z = nodeSample(t, r, c, x, y);
          if (z === null || !Number.isFinite(z) || !Number.isFinite(z - initial) ||
              Math.abs(z - initial) > thresholdM) {
            mask[idx] = 1;
            break;
          }
        } else {
          const ground = planGroundZ(t, x, y);
          if (ground.kind !== "ok" || !Number.isFinite(ground.z - initial) ||
              Math.abs(ground.z - initial) > thresholdM) {
            mask[idx] = 1;
            break;
          }
        }
      }
    }
  }
  return mask;
}

function finite(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function planCoverage(
  stored: StoredLos, terrain: PlanPeriodTerrain, policy: QualityPolicy, metric: QualityMetric, area: PlanArea | null,
): PlanCoverage {
  return planCoverageWithMask(stored, terrain, policy, metric, () => area && planAreaCache.footprint(terrain, area));
}

function planCoverageWithMask(
  stored: StoredLos, terrain: PlanPeriodTerrain, policy: QualityPolicy, metric: QualityMetric,
  getMask: () => Uint8Array | null,
): PlanCoverage {
  checkTerrain(terrain);
  const packed = "indices" in stored;
  const los = packed ? stored.base : stored;
  const { rows, cols, resolution } = terrain.ref;
  if (los.grid_rows !== rows || los.grid_cols !== cols || los.resolution !== resolution ||
      !(los.cell_states instanceof Uint8Array) || los.cell_states.length !== rows * cols) {
    throw new RangeError("El resultado LOS no corresponde al terreno del período.");
  }
  const snapshot = { terrainKey: terrain.key, analysisId: null, sourceAnalysisIds: [], generation: 0, radars: [] };
  const mask = getMask();
  const totals = computeQualitySummaryAndArea({
    metric, terrainGrid: terrain.grid, terrainResolution: resolution, terrainKey: terrain.key, snapshot,
    policy, losResult: los, visibleMetricPairs: packed
      ? new Float32Array(stored.indices.buffer, stored.indices.byteOffset, stored.indices.length)
      : undefined,
  }, mask && (metric === "INCIDENCE" || metric === "PROJECTION") ? { mask, footprint: true } : undefined);
  return {
    visiblePct: finite(los.coverage_pct), usefulPct: finite(totals?.summary.usefulCoveragePct),
    usefulAreaM2: finite(totals?.summary.usefulAreaM2), areaUsefulPct: finite(totals?.area?.usefulCoveragePct),
  };
}

export function planUnionCoverage(
  results: readonly { number: number; result: LOSResponse }[], terrain: PlanPeriodTerrain,
  policy: QualityPolicy, metric: QualityMetric, area: PlanArea | null,
): PlanCoverage | null {
  const union = planNetworkLos(results);
  return union && planCoverage(union, terrain, policy, metric, area);
}

/** El orden de equipo fija la suma de proyecciones, incluso si los LOS llegan en otro orden. */
export function planNetworkLos(results: readonly { number: number; result: StoredLos }[]): LOSResponse | null {
  if (!results.length) return null;
  const sorted = [...results].sort((a, b) => a.number - b.number).map((item) => restoreLos(item.result));
  return mergeResults(sorted, { materializeLayers: false });
}

export function usefulLossPts(current: PlanCoverage | null, installation: PlanCoverage | null): number | null {
  if (current?.usefulPct == null || installation?.usefulPct == null) return null;
  return finite(current.usefulPct - installation.usefulPct);
}

export function planPeriodResult(
  plan: Plan, periodId: PlanPeriodId, terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>,
  los: ReadonlyMap<PlanRadarId, StoredLos>, _previous: ReadonlyMap<PlanPeriodId, PlanPeriodResult>,
  policy: QualityPolicy, metric: QualityMetric, networkLos?: StoredLos | null,
): PlanPeriodResult {
  const index = plan.periods.findIndex((p) => p.id === periodId);
  const terrain = terrains.get(periodId);
  if (index < 0 || !terrain) throw new RangeError("Falta el terreno del período.");
  checkTerrain(terrain);
  const period = plan.periods[index]!;
  const area = period.areas[0];
  let mask: Uint8Array | null | undefined;
  const getMask = () => mask === undefined ? (mask = area ? planAreaCache.footprint(terrain, area) : null) : mask;
  const operational: { number: number; result: StoredLos }[] = [];
  let operationalCount = 0;
  const radars = plan.radars.map((radar, i) => {
    const entry = period.placements[i];
    if (!entry || entry.radarId !== radar.id) throw new RangeError("Colocaciones incompatibles.");
    const geometry = planRadarStatus(entry.placement, terrain, plan.minedThresholdM);
    let coverage: PlanCoverage | null = null;
    if (geometry.status === "OPERATIONAL") {
      operationalCount++;
      const response = los.get(radar.id);
      if (response) {
        operational.push({ number: radar.number, result: response });
        coverage = planCoverageWithMask(response, terrain, policy, metric, getMask);
      }
    }
    return Object.freeze({ radarId: radar.id, periodId, ...geometry, coverage: coverage && Object.freeze(coverage) });
  });
  const unionLos = operationalCount > 0 && operational.length === operationalCount
    ? networkLos ?? planNetworkLos(operational) : null;
  const union = unionLos && planCoverageWithMask(unionLos, terrain, policy, metric, getMask);
  return Object.freeze({
    periodId, evaluationKey: planEvaluationKey(plan, periodId, terrain, policy, metric),
    radars: Object.freeze(radars), union: union && Object.freeze(union), operationalCount,
  });
}

/** Construye cifras interperíodo al vuelo: ninguna se guarda bajo la clave de un solo período. */
export function planRadarViews(
  plan: Plan, periodId: PlanPeriodId, terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>,
  results: ReadonlyMap<PlanPeriodId, PlanPeriodResult>, currentKeys: ReadonlyMap<PlanPeriodId, string>,
): readonly PlanRadarView[] {
  const index = plan.periods.findIndex((p) => p.id === periodId);
  if (index < 0) throw new RangeError("Período inexistente.");
  const period = plan.periods[index]!;
  const terrain = terrains.get(periodId) ?? null;
  const currentKey = currentKeys.get(periodId);
  const cached = results.get(periodId);
  const current = currentKey !== undefined && cached?.evaluationKey === currentKey ? cached : undefined;
  const later = plan.periods.slice(index + 1).map((p) => ({ id: p.id, terrain: terrains.get(p.id) ?? null }));
  return plan.radars.map((radar, i) => {
    const entry = period.placements[i];
    if (!entry || entry.radarId !== radar.id) throw new RangeError("Colocaciones incompatibles.");
    const placement = entry.placement;
    const geometry = planRadarStatus(placement, terrain, plan.minedThresholdM);
    const coverage = geometry.status === "OPERATIONAL"
      ? current?.radars.find((r) => r.radarId === radar.id)?.coverage ?? null : null;
    const unusable = !terrain && placement.kind === "installed"
      ? { kind: "unknown" as const, missingPeriodId: periodId }
      : unusableFromPeriodId(placement, later, plan.minedThresholdM);
    let loss: number | null = null;
    if (placement.kind === "installed" && coverage) {
      const installKey = currentKeys.get(placement.installedInPeriodId);
      const install = results.get(placement.installedInPeriodId);
      if (installKey !== undefined && install?.evaluationKey === installKey) {
        loss = usefulLossPts(coverage, install.radars.find((r) => r.radarId === radar.id)?.coverage ?? null);
      }
    }
    return { radarId: radar.id, periodId, ...geometry, coverage, unusable, usefulLossPts: loss };
  });
}

/** Entradas de azimut que usa el canal para el LOS de un equipo en una colocación; null = sector de fábrica. */
export function planAzimuthInputs(
  radar: PlanRadar, placement: PlanPlacement,
): { readonly centerDeg: number; readonly widthDeg: number } | null {
  const overrides = radar.params.overrides;
  const centerDeg = placement.kind === "installed" ? placement.azCenterDeg ?? overrides.azCenter : overrides.azCenter;
  if (centerDeg === null || centerDeg === undefined) return null;
  return { centerDeg, widthDeg: overrides.azWidth ?? radar.params.effective.h_beam_width_deg };
}

export function planEvaluationKey(
  plan: Plan, periodId: PlanPeriodId, terrain: PlanPeriodTerrain, policy: QualityPolicy, metric: QualityMetric,
): string {
  const period = plan.periods.find((p) => p.id === periodId);
  if (!period) throw new RangeError("Período inexistente.");
  const radars = plan.radars.map((radar, i) => {
    const p = period.placements[i]?.placement;
    if (!p) throw new RangeError("Falta una colocación.");
    const azimuth = planAzimuthInputs(radar, p);
    const position = p.kind === "installed"
      ? [p.x, p.y, p.installGroundZ, p.heightAboveGroundM, p.installedInPeriodId] : "not_installed";
    return [radar.id, radar.params.effective, azimuth, position];
  });
  return JSON.stringify([
    terrain.key.terrain_id, terrain.key.epoch, terrain.ref.gridSha256, policy.mediumMin, policy.highMin,
    metric, plan.minedThresholdM, period.areas[0] ? validateAoiPolygon(period.areas[0]).vertices : null, radars,
  ]);
}
