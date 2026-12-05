import { PLAN_SCHEMA, PLAN_SCHEMA_VERSION, PLAN_MAX_PERIODS, PLAN_MIN_THRESHOLD_M, PLAN_MAX_THRESHOLD_M } from "../types/plan";
import { validatePlanTerrainRef } from "../utils/planCalc";
import type { Plan, PlanPlacement, PlanRadar, PlanPeriod, PlanTerrainRef } from "../types/plan";
import { ANALYSIS_COLORS } from "../utils/analysisIdentity";
import { validateTerrainGridDimensions, validateTerrainResolution } from "../utils/terrainLimits";
import { validateAoiPolygon } from "../utils/aoi/aoiPolygon";
import { isValidScanTimeMin } from "../utils/scanTime";
import { SAMPLE_QUINQUENNIUM_ASSETS } from "./sampleTerrain";

export class PlanDocumentError extends Error {
  constructor(message = "El archivo no es un plan válido de GeotRadarSim.") {
    super(message);
    this.name = "PlanDocumentError";
  }
}
const fail = (): never => {
  throw new PlanDocumentError();
};
function object(v: unknown, keys: readonly string[]): Record<string, any> {
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null)
  )
    return fail();
  const o = v as Record<string, any>,
    found = Object.keys(o);
  if (
    found.length !== keys.length ||
    found.some((k) => k === "__proto__" || k === "constructor" || k === "prototype" || !keys.includes(k)) ||
    keys.some((k) => !Object.prototype.hasOwnProperty.call(o, k))
  )
    return fail();
  return o;
}
function list(v: unknown, min: number, max: number): any[] {
  if (!Array.isArray(v) || v.length < min || v.length > max) return fail();
  return v;
}
function num(v: unknown, min = -Number.MAX_VALUE, max = Number.MAX_VALUE): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) return fail();
  return Object.is(v, -0) ? 0 : v;
}
function text(v: unknown): string {
  if (
    typeof v !== "string" ||
    v.length < 1 ||
    v.length > 60 ||
    v.trim() !== v ||
    /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(v)
  )
    return fail();
  return v;
}
function id(v: unknown, pattern: RegExp): string {
  if (typeof v !== "string" || !pattern.test(v)) return fail();
  return v;
}
function nullableNum(v: unknown, min = -Number.MAX_VALUE, max = Number.MAX_VALUE): number | null {
  return v === null ? null : num(v, min, max);
}
function date(v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return fail();
  const d = new Date(`${v}T00:00:00Z`);
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== v) return fail();
  return v;
}
function terrain(v: unknown): PlanTerrainRef | null {
  if (v === null) return null;
  const o = object(v, [
    "format",
    "sampleAsset",
    "fileSha256",
    "fileBytes",
    "resolution",
    "rows",
    "cols",
    "bounds",
    "gridSha256",
  ]);
  if (o.format === "SAMPLE" && ["p1", "p2", "p3"].includes(o.sampleAsset)) {
    throw new PlanDocumentError("Este plan usa terrenos del ejemplo anterior, que ya no están disponibles. Para ver el ejemplo nuevo, recarga la página y elige «Plan de ejemplo».");
  }
  if (
    !["STL", "DXF", "SAMPLE"].includes(o.format) ||
    (o.format === "SAMPLE" ? !["base", ...SAMPLE_QUINQUENNIUM_ASSETS.map((a) => a.key)].includes(o.sampleAsset) : o.sampleAsset !== null)
  )
    return fail();
  for (const h of [o.fileSha256, o.gridSha256])
    if (typeof h !== "string" || !/^[0-9a-f]{64}$/.test(h)) return fail();
  const fileBytes = num(o.fileBytes, 1, Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(fileBytes)) return fail();
  const rows = num(o.rows),
    cols = num(o.cols),
    resolution = num(o.resolution);
  validateTerrainGridDimensions(rows, cols);
  validateTerrainResolution(resolution);
  const b = object(o.bounds, ["min_x", "min_y", "max_x", "max_y", "min_z", "max_z"]);
  const bounds = {
    min_x: num(b.min_x, -1e8, 1e8),
    min_y: num(b.min_y, -1e8, 1e8),
    max_x: num(b.max_x, -1e8, 1e8),
    max_y: num(b.max_y, -1e8, 1e8),
    min_z: num(b.min_z, -1e8, 1e8),
    max_z: num(b.max_z, -1e8, 1e8),
  };
  const ref: PlanTerrainRef = {
    format: o.format,
    sampleAsset: o.sampleAsset,
    fileSha256: o.fileSha256,
    fileBytes,
    resolution,
    rows,
    cols,
    bounds: Object.freeze(bounds),
    gridSha256: o.gridSha256,
  };
  validatePlanTerrainRef(ref);
  return Object.freeze(ref);
}
function radar(v: unknown): PlanRadar {
  const o = object(v, ["id", "number", "params"]),
    rid = id(o.id, /^R[1-8]$/),
    number = num(o.number, 1, 8);
  if (number !== Number(rid.slice(1))) return fail();
  const p = object(o.params, ["modelId", "modelName", "overrides", "scan", "effective"]),
    raw = object(p.overrides, ["rangeMin", "rangeMax", "elMin", "elMax", "azCenter", "azWidth"]);
  const overrides = Object.freeze({
    rangeMin: nullableNum(raw.rangeMin, 0),
    rangeMax: nullableNum(raw.rangeMax, 0),
    elMin: nullableNum(raw.elMin, -90, 90),
    elMax: nullableNum(raw.elMax, -90, 90),
    azCenter: nullableNum(raw.azCenter, -360, 360),
    azWidth: nullableNum(raw.azWidth, 0, 360),
  });
  if (
    (overrides.rangeMin !== null && overrides.rangeMax !== null && overrides.rangeMin > overrides.rangeMax) ||
    (overrides.elMin !== null && overrides.elMax !== null && overrides.elMin > overrides.elMax)
  )
    return fail();
  let scan = null;
  if (p.scan !== null) {
    const s = object(p.scan, ["timeMin", "overridden", "factorySweepDeg"]);
    if (!isValidScanTimeMin(s.timeMin) || typeof s.overridden !== "boolean") return fail();
    const factorySweepDeg = num(s.factorySweepDeg, Number.MIN_VALUE, 360);
    scan = Object.freeze({ timeMin: s.timeMin, overridden: s.overridden, factorySweepDeg });
  }
  const e = object(p.effective, [
    "min_range_m",
    "max_range_m",
    "elevation_min_deg",
    "elevation_max_deg",
    "h_beam_width_deg",
    "scan_pattern",
    "azimuth_range_deg",
  ]);
  const min_range_m = num(e.min_range_m),
    max_range_m = num(e.max_range_m),
    elevation_min_deg = num(e.elevation_min_deg),
    elevation_max_deg = num(e.elevation_max_deg);
  // Copia textual de services/api.ts:189-199; no se exporta desde ese módulo.
  const radar = { min_range_m, max_range_m, elevation_min_deg, elevation_max_deg };
  if (!Number.isFinite(radar.min_range_m) || !Number.isFinite(radar.max_range_m) ||
      radar.min_range_m < 0 || radar.min_range_m > radar.max_range_m) {
    throw new RangeError("Los límites de rango LOS deben ser finitos, no negativos y estar en orden.");
  }
  if (!Number.isFinite(radar.elevation_min_deg) || !Number.isFinite(radar.elevation_max_deg) ||
      radar.elevation_min_deg < -90 || radar.elevation_max_deg > 90 ||
      radar.elevation_min_deg > radar.elevation_max_deg) {
    throw new RangeError("Los límites de elevación LOS deben ser finitos, estar entre -90 y 90, y estar en orden.");
  }
  const h_beam_width_deg = num(e.h_beam_width_deg, Number.MIN_VALUE, 360);
  if (e.scan_pattern !== "RAR" && e.scan_pattern !== "SAR360") return fail();
  const azimuth_range_deg =
    e.azimuth_range_deg === null
      ? null
      : (Object.freeze(list(e.azimuth_range_deg, 2, 2).map((n) => num(n, -360, 360))) as readonly [
          number,
          number,
        ]);
  const effective = Object.freeze({
    min_range_m,
    max_range_m,
    elevation_min_deg,
    elevation_max_deg,
    h_beam_width_deg,
    scan_pattern: e.scan_pattern,
    azimuth_range_deg,
  });
  return Object.freeze({
    id: rid as PlanRadar["id"],
    number,
    color: ANALYSIS_COLORS[number - 1]!,
    params: Object.freeze({
      modelId: text(p.modelId),
      modelName: text(p.modelName),
      overrides,
      scan,
      effective,
    }),
  });
}
function placement(v: unknown): { radarId: PlanRadar["id"]; placement: PlanPlacement } {
  if (!v || typeof v !== "object") return fail();
  const kind = (v as Record<string, unknown>).kind;
  if (kind === "not_installed") {
    const o = object(v, ["radarId", "kind"]);
    return Object.freeze({
      radarId: id(o.radarId, /^R[1-8]$/) as PlanRadar["id"],
      placement: Object.freeze({ kind: "not_installed" }),
    });
  }
  if (kind !== "installed") return fail();
  const o = object(v, [
    "radarId",
    "kind",
    "x",
    "y",
    "heightAboveGroundM",
    "installGroundZ",
    "installedInPeriodId",
    "azCenterDeg",
    "source",
  ]);
  if (!["manual", "copied", "suggested"].includes(o.source)) return fail();
  return Object.freeze({
    radarId: id(o.radarId, /^R[1-8]$/) as PlanRadar["id"],
    placement: Object.freeze({
      kind: "installed",
      x: num(o.x, -1e8, 1e8),
      y: num(o.y, -1e8, 1e8),
      heightAboveGroundM: num(o.heightAboveGroundM, 0, 100),
      installGroundZ: num(o.installGroundZ, -1e8, 1e8),
      installedInPeriodId: id(o.installedInPeriodId, /^P[1-9][0-9]?$/) as `P${number}`,
      azCenterDeg: nullableNum(o.azCenterDeg, -360, 360),
      source: o.source,
    }),
  });
}
/**
 * Equipos en orden canónico (por `number`) y, en cada período, sus colocaciones en el mismo orden. Se aplica después de
 * validar que las colocaciones siguen el orden del archivo, así que ninguna colocación cambia de equipo.
 */
function canonicalOrder(
  radars: readonly PlanRadar[], periods: readonly PlanPeriod[],
): { radars: readonly PlanRadar[]; periods: readonly PlanPeriod[] } {
  const order = radars.map((_, index) => index).sort((a, b) => radars[a]!.number - radars[b]!.number);
  if (order.every((index, position) => index === position)) return { radars, periods };
  return {
    radars: order.map((index) => radars[index]!),
    periods: periods.map((period) => Object.freeze({
      ...period,
      placements: Object.freeze(order.map((index) => period.placements[index]!)),
    })),
  };
}
function parsePlan(v: unknown): Plan {
  const p = object(v, [
    "name",
    "minedThresholdM",
    "nextPeriodNumber",
    "nextRadarNumber",
    "radars",
    "periods",
  ]);
  const radars = list(p.radars, 0, 8).map(radar),
    periods: PlanPeriod[] = [];
  if (new Set(radars.map((r) => r.id)).size !== radars.length) return fail();
  for (const raw of list(p.periods, 1, PLAN_MAX_PERIODS)) {
    const o = object(raw, ["id", "name", "date", "terrain", "areas", "placements"]),
      pid = id(o.id, /^P[1-9][0-9]?$/) as `P${number}`;
    const areas = list(o.areas, 0, 1).map((a) => {
      const q = object(a, ["name", "vertices"]);
      if (q.name !== "Área a monitorear") return fail();
      const vertices = list(q.vertices, 3, 64).map((x) => {
        const pair = list(x, 2, 2);
        return Object.freeze({ x: num(pair[0], -1e8, 1e8), y: num(pair[1], -1e8, 1e8) });
      });
      const validated = validateAoiPolygon({ vertices });
      return Object.freeze({
        name: "Área a monitorear" as const,
        vertices: Object.freeze(validated.vertices.map((v) => Object.freeze({ x: v.x, y: v.y }))),
      });
    });
    const placements = list(o.placements, radars.length, radars.length).map(placement);
    if (placements.some((x, i) => x.radarId !== radars[i]!.id)) return fail();
    if (periods.some((x) => x.id === pid)) return fail();
    const result = Object.freeze({
      id: pid,
      name: text(o.name),
      date: date(o.date),
      terrainRef: terrain(o.terrain),
      areas: Object.freeze(areas),
      placements: Object.freeze(placements),
    });
    for (let i = 0; i < placements.length; i++) {
      const pp = placements[i]!.placement;
      if (pp.kind !== "installed") continue;
      const ix = periods.findIndex((x) => x.id === pp.installedInPeriodId);
      if (pp.installedInPeriodId !== pid) {
        if (ix < 0) return fail();
        const old = periods[ix]!.placements[i]!.placement;
        if (
          old.kind !== "installed" ||
          old.x !== pp.x ||
          old.y !== pp.y ||
          old.installGroundZ !== pp.installGroundZ ||
          old.installedInPeriodId !== pp.installedInPeriodId
        )
          return fail();
      }
    }
    periods.push(result);
  }
  const resolutions = periods.map((x) => x.terrainRef?.resolution).filter((x) => x !== undefined);
  if (resolutions.some((x) => x !== resolutions[0])) return fail();
  const canonical = canonicalOrder(radars, periods);
  const nextPeriodNumber = num(p.nextPeriodNumber, 1, 99),
    nextRadarNumber = num(p.nextRadarNumber, 1, 99);
  if (
    !Number.isInteger(nextPeriodNumber) ||
    !Number.isInteger(nextRadarNumber) ||
    periods.some((x) => Number(x.id.slice(1)) >= nextPeriodNumber) ||
    radars.some((x) => x.number >= nextRadarNumber)
  )
    return fail();
  return Object.freeze({
    name: text(p.name),
    minedThresholdM: num(p.minedThresholdM, PLAN_MIN_THRESHOLD_M, PLAN_MAX_THRESHOLD_M),
    nextPeriodNumber,
    nextRadarNumber,
    radars: Object.freeze(canonical.radars),
    periods: Object.freeze(canonical.periods),
  });
}
export function parsePlanDocument(input: string): Plan {
  try {
    if (typeof input !== "string" || input.length > 1048576)
      throw new PlanDocumentError("El archivo es demasiado grande para ser un plan.");
    const root = object(JSON.parse(input), ["format", "version", "savedAt", "plan"]);
    if (root.format !== PLAN_SCHEMA) return fail();
    if (typeof root.version === "number" && root.version > PLAN_SCHEMA_VERSION)
      throw new PlanDocumentError("Este plan se guardó con una versión más nueva de la app.");
    if (
      root.version !== PLAN_SCHEMA_VERSION ||
      typeof root.savedAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(root.savedAt) ||
      date(root.savedAt.slice(0, 10)) === null ||
      !Number.isFinite(Date.parse(root.savedAt))
    )
      return fail();
    return parsePlan(root.plan);
  } catch (e) {
    if (e instanceof PlanDocumentError) throw e;
    throw new PlanDocumentError();
  }
}
export function serializePlanDocument(plan: Plan, savedAt: string): string {
  const wire = {
    format: PLAN_SCHEMA,
    version: PLAN_SCHEMA_VERSION,
    savedAt,
    plan: {
      name: plan.name,
      minedThresholdM: plan.minedThresholdM,
      nextPeriodNumber: plan.nextPeriodNumber,
      nextRadarNumber: plan.nextRadarNumber,
      radars: plan.radars.map((r) => ({ id: r.id, number: r.number, params: r.params })),
      periods: plan.periods.map((p) => ({
        id: p.id,
        name: p.name,
        date: p.date,
        terrain: p.terrainRef,
        areas: p.areas.map((a) => ({ name: a.name, vertices: a.vertices.map((v) => [v.x, v.y]) })),
        placements: p.placements.map(({ radarId, placement: p }) =>
          p.kind === "not_installed"
            ? { radarId, kind: p.kind }
            : {
                radarId,
                kind: p.kind,
                x: p.x,
                y: p.y,
                heightAboveGroundM: p.heightAboveGroundM,
                installGroundZ: p.installGroundZ,
                installedInPeriodId: p.installedInPeriodId,
                azCenterDeg: p.azCenterDeg,
                source: p.source,
              },
        ),
      })),
    },
  };
  const result = JSON.stringify(wire, (_key, value: unknown) => {
    if (typeof value === "number" && !Number.isFinite(value)) return fail();
    return Object.is(value, -0) ? 0 : value;
  });
  parsePlanDocument(result);
  return result;
}
