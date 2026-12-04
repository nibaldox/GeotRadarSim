/**
 * F5 · M2 de la lente 2: `buildPlanCsv` es pura y acepta cualquier `Plan`, así que un valor no finito en el umbral de
 * minado, en la altura de la antena o en el tiempo de escaneo deja la celda vacía; nunca «NaN» ni «Infinity».
 */
import { describe, expect, it } from "vitest";
import { buildPlanCsv, PLAN_CSV_COLUMNS } from "./planCsv";
import type { PlanCsvInput } from "./planCsv";
import { LOSCellState } from "../types/api";
import type { LOSResponse } from "../types/api";
import type {
  Plan, PlanCoverage, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanPlacement, PlanRadar, PlanRadarId,
} from "../types/plan";
import { createPlanPeriodTerrain, planEvaluationKey as pureKey, planPeriodResult, planRadarViews } from "../utils/planCalc";
import { DEFAULT_QUALITY_POLICY } from "../utils/qualityMetrics";

const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const PARAMS: PlanRadar["params"] = { modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES,
  scan: null, effective: { min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60,
    h_beam_width_deg: 150, scan_pattern: "RAR", azimuth_range_deg: [-75, 75] } };
const ROWS = 30, COLS = 40, RES = 10;

function terrain(id: PlanPeriodId, epoch: number): PlanPeriodTerrain {
  const grid = Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => 100));
  return createPlanPeriodTerrain(grid, { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: RES, rows: ROWS, cols: COLS, bounds: { min_x: 0, min_y: 0, max_x: (COLS - 1) * RES, max_y: (ROWS - 1) * RES,
      min_z: 90, max_z: 110 }, gridSha256: `${id.length}`.repeat(64).slice(0, 64) }, { terrain_id: `plan-test-${id}`, epoch });
}
const at = (x: number, y: number, period: PlanPeriodId, height: number): PlanPlacement =>
  ({ kind: "installed", x, y, heightAboveGroundM: height, installGroundZ: 100, installedInPeriodId: period, azCenterDeg: null, source: "manual" });

function fakeLos(x: number, y: number): LOSResponse {
  const n = ROWS * COLS;
  const states = new Uint8Array(n), quality = new Float32Array(n).fill(-1), projection = new Float32Array(n).fill(Number.NaN);
  let visible = 0;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const i = r * COLS + c;
      if (Math.hypot(c * RES - x, r * RES - y) > 130) states[i] = LOSCellState.OUT_OF_RANGE;
      else { states[i] = LOSCellState.VISIBLE; quality[i] = 0.8; projection[i] = 0.5; visible++; }
    }
  }
  return { shadow_grid: [], cell_states: states, grid_rows: ROWS, grid_cols: COLS, resolution: RES, coverage_polygon: [],
    coverage_pct: 100, completeness_pct: 100, visible_area_m2: visible * 100, shadow_zones: [], flat_quality_grid: quality,
    flat_projection_grid: projection, quality_model: "geometric-v2" };
}

/** Un período y dos equipos instalados con altura 2 m, escaneo de 4 min y umbral de minado de 2 m. */
function baseInput(): PlanCsvInput {
  const id = "P1" as PlanPeriodId;
  const terrains = new Map<PlanPeriodId, PlanPeriodTerrain>([[id, terrain(id, 1)]]);
  const scan = { timeMin: 4, overridden: false, factorySweepDeg: 360 };
  const radars: PlanRadar[] = [1, 2].map((number) => ({ id: `R${number}` as PlanRadarId, number, color: ["#ff4444", "#4488ff"][number - 1]!,
    params: { ...PARAMS, scan } }));
  const spots: [number, number][] = [[50, 50], [250, 150]];
  const placements = spots.map(([x, y]) => at(x, y, id, 2));
  const plan: Plan = { name: "Plan sintético", minedThresholdM: 2, radars, nextPeriodNumber: 2, nextRadarNumber: 3,
    periods: [{ id, name: "Actual", date: "2026-12-04", terrainRef: terrains.get(id)!.ref, areas: [],
      placements: radars.map((radar, k) => ({ radarId: radar.id, placement: placements[k]! })) }] };
  const policy = { ...DEFAULT_QUALITY_POLICY };
  const keys = new Map([[id, pureKey(plan, id, terrains.get(id)!, policy, "INCIDENCE")] as const]);
  const los = new Map<PlanRadarId, LOSResponse>(radars.map((radar, k) => [radar.id, fakeLos(...spots[k]!)] as const));
  const results = new Map<PlanPeriodId, PlanPeriodResult>([[id, planPeriodResult(plan, id, terrains, los, new Map(), policy, "INCIDENCE")]]);
  const views = new Map([[id, planRadarViews(plan, id, terrains, results, keys)] as const]);
  const unions = new Map<PlanPeriodId, PlanCoverage | null>([[id, results.get(id)!.union]]);
  return { plan, views, unions, policy, metric: "INCIDENCE", now: new Date(2026, 11, 4, 9, 30) };
}

const column = (name: (typeof PLAN_CSV_COLUMNS)[number]): number => PLAN_CSV_COLUMNS.indexOf(name);
/** Las filas de datos (una por equipo y la de la red), separadas por comas; el contenido sintético no lleva comas entre comillas. */
const dataRows = (csv: string): string[][] =>
  csv.split("\n").filter((line) => !line.startsWith("#")).slice(1).map((line) => line.split(","));

describe("F5 · M2: CSV del plan con valores no finitos", () => {
  it("control: con valores finitos salen el umbral, la altura y el tiempo de escaneo", () => {
    const csv = buildPlanCsv(baseInput());
    expect(csv.split("\n")).toContain("# Umbral de minado m,2");
    const rows = dataRows(csv);
    expect(rows).toHaveLength(3);
    for (const row of rows.slice(0, 2)) {
      expect(row[column("altura_antena_m")]).toBe("2");
      expect(row[column("tiempo_escaneo_min")]).toBe("4");
    }
  });
  for (const bad of [Number.NaN, Infinity, -Infinity]) {
    it(`con ${bad} en el umbral, la altura y el tiempo de escaneo, las celdas quedan vacías`, () => {
      const base = baseInput();
      const [first, second] = base.plan.radars;
      const period = base.plan.periods[0]!;
      const plan: Plan = {
        ...base.plan, minedThresholdM: bad,
        radars: [{ ...first!, params: { ...first!.params, scan: { timeMin: bad, overridden: true, factorySweepDeg: 360 } } }, second!],
        periods: [{ ...period, placements: [
          { radarId: first!.id, placement: { ...(period.placements[0]!.placement as Extract<PlanPlacement, { kind: "installed" }>), heightAboveGroundM: bad } },
          period.placements[1]!] }],
      };
      const csv = buildPlanCsv({ ...base, plan });
      expect(csv).not.toMatch(/NaN|Infinity/);
      expect(csv.split("\n")).toContain("# Umbral de minado m,");
      const [affected, healthy] = dataRows(csv);
      expect(affected![column("altura_antena_m")]).toBe("");
      expect(affected![column("tiempo_escaneo_min")]).toBe("");
      // El otro equipo no se ve afectado: la celda vacía es del valor, no de la fila.
      expect(healthy![column("altura_antena_m")]).toBe("2");
      expect(healthy![column("tiempo_escaneo_min")]).toBe("4");
      expect(affected).toHaveLength(PLAN_CSV_COLUMNS.length);
    });
  }
});
