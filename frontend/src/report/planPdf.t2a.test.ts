import { expect, it, vi } from "vitest";
import { buildPlanReportModel } from "./planReport";
import type { PlanReportInput, PlanReportModel } from "./planReport";
import { generatePlanReportPdf } from "./planPdf";
import { LOSCellState } from "../types/api";
import type { LOSResponse } from "../types/api";
import type {
  Plan, PlanCoverage, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanPlacement, PlanRadar, PlanRadarId,
} from "../types/plan";
import { createPlanPeriodTerrain, planEvaluationKey as pureKey, planPeriodResult, planRadarViews } from "../utils/planCalc";
import { DEFAULT_QUALITY_POLICY } from "../utils/qualityMetrics";
import type { ReportRaster } from "./types";

const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const PARAMS: PlanRadar["params"] = { modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES,
  scan: null, effective: { min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60,
    h_beam_width_deg: 150, scan_pattern: "RAR", azimuth_range_deg: [-75, 75] } };
const ROWS = 30, COLS = 40, RES = 10;

/** Terreno sintético: plano a 100 m, con un hueco de datos; `edit` modifica una región según el período. */
function terrain(id: PlanPeriodId, epoch: number, edit?: (x: number, y: number) => number | null): PlanPeriodTerrain {
  const grid = Array.from({ length: ROWS }, (_, r) => Array.from({ length: COLS }, (_, c) => {
    if (r === 25 && c === 10) return Number.NaN;
    return 100 + (edit?.(c * RES, r * RES) ?? 0);
  }));
  return createPlanPeriodTerrain(grid, { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: RES, rows: ROWS, cols: COLS, bounds: { min_x: 0, min_y: 0, max_x: (COLS - 1) * RES, max_y: (ROWS - 1) * RES,
      min_z: 90, max_z: 110 }, gridSha256: `${id.length}`.repeat(64).slice(0, 64) }, { terrain_id: `plan-test-${id}`, epoch });
}
const at = (x: number, y: number, period: PlanPeriodId, source: "manual" | "copied" = "manual"): PlanPlacement =>
  ({ kind: "installed", x, y, heightAboveGroundM: 2, installGroundZ: 100, installedInPeriodId: period, azCenterDeg: null, source });

/** LOS sintético: visible a ≤ 130 m del equipo. */
function fakeLos(terr: PlanPeriodTerrain, x: number, y: number): LOSResponse {
  const n = ROWS * COLS;
  const states = new Uint8Array(n), quality = new Float32Array(n).fill(-1), projection = new Float32Array(n).fill(Number.NaN);
  let visible = 0, shadow = 0;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const i = r * COLS + c;
      if (!Number.isFinite(terr.grid[r]![c])) states[i] = LOSCellState.NODATA;
      else if (Math.hypot(c * RES - x, r * RES - y) > 130) states[i] = LOSCellState.OUT_OF_RANGE;
      else if (r % 7 === 3) { states[i] = LOSCellState.SHADOW; shadow++; }
      else { states[i] = LOSCellState.VISIBLE; quality[i] = 0.4 + ((r + c) % 5) * 0.1; projection[i] = 0.5; visible++; }
    }
  }
  return { shadow_grid: [], cell_states: states, grid_rows: ROWS, grid_cols: COLS, resolution: RES, coverage_polygon: [],
    coverage_pct: visible + shadow ? 100 * visible / (visible + shadow) : null, completeness_pct: 100, visible_area_m2: visible * 100,
    shadow_zones: [], flat_quality_grid: quality, flat_projection_grid: projection, quality_model: "geometric-v2" };
}

/**
 * Tres períodos y tres equipos:
 * - Equipo 1 (50, 50): «+12 meses» queda minado (-6 m) y se reubica a (300, 200).
 * - Equipo 2 (250, 150): operativo siempre.
 * - Equipo 3 (350, 40): «+12 meses» queda cubierto por relleno (+6 m) y no se reubica.
 */
function fixture(): PlanReportInput & { results: Map<PlanPeriodId, PlanPeriodResult>; los: Map<PlanPeriodId, ReadonlyMap<PlanRadarId, LOSResponse>> } {
  const ids = ["P1", "P2", "P3"] as const;
  const terrains = new Map<PlanPeriodId, PlanPeriodTerrain>([
    ["P1", terrain("P1", 1)], ["P2", terrain("P2", 2)],
    ["P3", terrain("P3", 3, (x, y) => (x <= 120 && y <= 120 ? -6 : x >= 330 && y <= 80 ? 6 : 0))],
  ]);
  const radars: PlanRadar[] = [1, 2, 3].map((number) => ({ id: `R${number}` as PlanRadarId, number, color: ["#ff4444", "#4488ff", "#33aa55"][number - 1]!, params: PARAMS }));
  const r1 = at(50, 50, "P1"), r1b = at(300, 200, "P3"), r2 = at(250, 150, "P1"), r3 = at(350, 40, "P1");
  const copy = (p: PlanPlacement): PlanPlacement => (p.kind === "installed" ? { ...p, source: "copied" } : p);
  const byPeriod = [[r1, r2, r3], [copy(r1), copy(r2), copy(r3)], [r1b, copy(r2), copy(r3)]];
  const plan: Plan = { name: "Plan sintético", minedThresholdM: 2, radars, nextPeriodNumber: 4, nextRadarNumber: 4,
    periods: ids.map((id, i) => ({ id, name: ["Actual", "+6 meses", "+12 meses"][i]!, date: i === 0 ? "2026-12-04" : null,
      terrainRef: terrains.get(id)!.ref, areas: i === 1 ? [{ name: "Área a monitorear" as const, vertices: [
        { x: 100, y: 60 }, { x: 300, y: 60 }, { x: 300, y: 240 }, { x: 100, y: 240 }] }] : [],
      placements: radars.map((radar, k) => ({ radarId: radar.id, placement: byPeriod[i]![k]! })) })) };
  const policy = { ...DEFAULT_QUALITY_POLICY };
  const keys = new Map(ids.map((id) => [id, pureKey(plan, id, terrains.get(id)!, policy, "INCIDENCE")] as const));
  const los = new Map<PlanPeriodId, Map<PlanRadarId, LOSResponse>>();
  const results = new Map<PlanPeriodId, PlanPeriodResult>();
  for (const [i, id] of ids.entries()) {
    const perRadar = new Map<PlanRadarId, LOSResponse>();
    for (const [k, radar] of radars.entries()) {
      const p = byPeriod[i]![k]!;
      const status = planRadarViews(plan, id, terrains, new Map(), keys)[k]!.status;
      if (p.kind === "installed" && status === "OPERATIONAL") perRadar.set(radar.id, fakeLos(terrains.get(id)!, p.x, p.y));
    }
    los.set(id, perRadar);
    results.set(id, planPeriodResult(plan, id, terrains, perRadar, new Map(), policy, "INCIDENCE"));
  }
  const views = new Map(ids.map((id) => [id, planRadarViews(plan, id, terrains, results, keys)] as const));
  const unions = new Map<PlanPeriodId, PlanCoverage | null>(ids.map((id) => [id, results.get(id)!.union] as const));
  return { plan, terrains, views, unions, los, policy, metric: "INCIDENCE", title: "Plan sintético", now: new Date(2026, 11, 4, 9, 30), results };
}


const pdfText = async (blob: Blob): Promise<string> => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let result = "";
  for (let i = 0; i < bytes.length; i += 32768) result += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return result;
};
const raster = (): ReportRaster => ({ width: 4, height: 3, rgba: new Uint8ClampedArray(48).fill(190),
  worldToPx: (x, y) => ({ px: x / 100, py: 2 - y / 145 }), metersPerPx: 100,
  legend: [{ label: "Visto por 1 radar", color: "#9ecae1" }, { label: "Visto por 2 radares", color: "#4292c6" },
    { label: "Visto por 3 o más radares", color: "#08519c" }] });
const model = (): PlanReportModel => buildPlanReportModel(fixture());

const captured = vi.hoisted(() => ({ headingY: 0, firstPadding: 0, headers: [] as {text: string; x: number; width: number}[] }));
vi.mock("jspdf", async (original) => {
  const real = await original<typeof import("jspdf")>();
  const Capturing = function (...args: ConstructorParameters<typeof real.jsPDF>) {
    const doc = new real.jsPDF(...args);
    const text = doc.text.bind(doc) as (...args: unknown[]) => unknown;
    (doc as unknown as {text: (...args: unknown[]) => unknown}).text = (...a) => {
      if (a[0] === "Qué pasa y cuándo") captured.headingY = Number(a[2]);
      return text(...a);
    };
    return doc;
  } as unknown as typeof real.jsPDF;
  return {...real, jsPDF: Capturing, default: Capturing};
});

vi.mock("jspdf-autotable", async (original) => {
  const real = await original<typeof import("jspdf-autotable")>();
  return {...real, default: (doc: Parameters<typeof real.default>[0], options: Parameters<typeof real.default>[1]) => {
    const previous = options.didDrawCell;
    return real.default(doc, {...options, didDrawCell: (data) => {
      if (data.section === "head" && data.column.index > 0 && data.table.columns.length === 11) {
        captured.headers.push({text: data.cell.text.join(" "), x: data.cell.x, width: data.cell.width});
      }
      if (data.section === "body" && data.column.index === 0 && data.table.columns.length === 11) {
        captured.firstPadding = data.cell.padding("left");
      }
      previous?.(data);
    }});
  }};
});

it("diez períodos y ocho equipos conservan la línea de tiempo, las cifras y fuentes legibles", async () => {
  const m = model();
  const base = m.periods[2]!;
  const rows = Array.from({length: 8}, (_, i) => ({...base.rows[i % 3]!, number: i + 1, label: `Equipo ${i + 1}`}));
  const periods = Array.from({length: 10}, (_, i) => ({...base, index: i, name: `Fase ${i + 1} ${"avance largo ".repeat(4)}`.slice(0, 60), heading: `Fase ${i + 1}`, rows,
    pins: rows.map((r, k) => ({label: r.label, color: "#4488ff", x: 40 + k * 40, y: 100, muted: false}))}));
  const big: PlanReportModel = {...m, periods, pageCount: 15, timeline: {head: ["Equipo", ...periods.map(p => p.name)],
    rows: rows.map(r => ({label: r.label, color: "#4488ff", cells: [r.label, ...periods.map(() => "Operativa")]})),
    events: Array.from({length: 60}, (_, i) => `Equipo ${i % 8 + 1}: instalar → Este 100, Norte 200`)},
    figures: {...m.figures, rows: periods.map(p => [p.name, "8", "0", "10,0 %", "1,00 ha", "Sin área", "20,0 %"])}};
  const blob = generatePlanReportPdf(big, {render: raster});
  const processInfo = (globalThis as unknown as { process?: { env: Record<string, string | undefined> } }).process;
  const output = processInfo?.env.T2A_PDF_PATH;
  if (output) {
    const fsName = "node:fs";
    const fs = await import(/* @vite-ignore */ fsName) as { writeFileSync(path: string, data: Uint8Array): void };
    fs.writeFileSync(output, new Uint8Array(await blob.arrayBuffer()));
  }
  const text = await pdfText(blob);
  expect(text).toContain("/Count 15");
  expect(captured.headingY).toBeLessThanOrEqual(115);
  expect(captured.firstPadding).toBeGreaterThanOrEqual(2.1);
  expect(Math.min(...[...text.matchAll(/\/(?:F\d+)\s+([\d.]+)\s+Tf/g)].map(m => Number(m[1])))).toBeGreaterThanOrEqual(8);
  expect(captured.headers).toHaveLength(10);
  captured.headers.forEach((h, i) => {
    expect(h.text.replace(/\s+/g, " ").trim()).toBe(periods[i]!.name.trim());
    if (i) expect(h.x).toBeGreaterThanOrEqual(captured.headers[i - 1]!.x + captured.headers[i - 1]!.width - 0.001);
  });
  expect(text).toMatch(/Hay \d+ líneas de eventos más/);
  const tall = {...big, figures: {...big.figures, rows: periods.map((_, i) => [`${i + 1}${"W".repeat(59)}`.slice(0, 60), "8", "0", "10,0 %", "1,00 ha", "Sin área", "20,0 %"])}};
  const continued = await pdfText(generatePlanReportPdf(tall, {render: raster}));
  expect(Number(/\/Count (\d+)/.exec(continued)?.[1])).toBeGreaterThan(15);
  expect((continued.match(/Equipos operativos/g) ?? []).length).toBeGreaterThanOrEqual(2);
});
