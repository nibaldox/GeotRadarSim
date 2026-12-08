/**
 * F5 · B-L2-05 y M6/M7 de la lente 2: el PDF recorta con «…» lo que no cabe tras llegar al tamaño mínimo, el tamaño de los
 * encabezados no baja de su mínimo y el aviso largo de la celda «Estado» sale recortado. Datos sintéticos.
 */
import { describe, expect, it, vi } from "vitest";
import { jsPDF } from "jspdf";
import { buildPlanReportModel } from "./planReport";
import type { PlanReportInput } from "./planReport";
import { generatePlanReportPdf, winAnsiText } from "./planPdf";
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
/** Página A4 apaisada y margen del PDF (`planPdf.ts`), en mm. */
const W = 297, M = 12;
const TOLERANCE = 0.2;
const HEADING_MIN = 11;
const COVER_TITLE_MIN = 14;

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
 * Un período por nombre y `radarCount` equipos. El equipo 1 se reubica en el último período (su posición se mina) y el
 * último equipo se retira en él; por eso el equipo 1 lleva un aviso «Se mina en «<último período>»» en los demás.
 */
function fixture(names: readonly string[], radarCount: number, date: string | null, planName: string): PlanReportInput {
  const ids = names.map((_, i) => `P${i + 1}` as PlanPeriodId);
  const terrains = new Map<PlanPeriodId, PlanPeriodTerrain>(
    ids.map((id, i) => [id, terrain(id, i + 1, i === ids.length - 1 ? (x, y) => (x <= 120 && y <= 120 ? -6 : 0) : undefined)] as const));
  const radars: PlanRadar[] = Array.from({ length: radarCount }, (_, i) => ({
    id: `R${i + 1}` as PlanRadarId, number: i + 1, color: ["#ff4444", "#4488ff", "#33aa55", "#aa33aa"][i]!, params: PARAMS }));
  const spots: [number, number][] = [[50, 50], [250, 150], [350, 40], [120, 250]];
  const byPeriod = ids.map((_, i) => radars.map((_, k) => {
    const [x, y] = spots[k]!;
    if (i === 0) return at(x, y, "P1");
    if (i === ids.length - 1 && k === 0) return at(300, 200, ids[i]!);
    if (i === ids.length - 1 && k === radarCount - 1) return { kind: "not_installed" as const };
    return at(x, y, "P1", "copied");
  }));
  const plan: Plan = { name: planName, minedThresholdM: 2, radars, nextPeriodNumber: ids.length + 1, nextRadarNumber: radarCount + 1,
    periods: ids.map((id, i) => ({ id, name: names[i]!, date: date ?? (i === 0 ? "2026-12-04" : null),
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
  return { plan, terrains, views, unions, los, policy, metric: "INCIDENCE", title: planName, now: new Date(2026, 11, 4, 9, 30) };
}

const raster = (): ReportRaster => ({ width: 4, height: 3, rgba: new Uint8ClampedArray(48).fill(190),
  worldToPx: (x, y) => ({ px: x / 100, py: 2 - y / 145 }), metersPerPx: 100,
  legend: [{ label: "Visto por 1 radar", color: "#9ecae1" }] });

/** Cada cadena que recibe `text()` de jsPDF, con su x de inicio (según la alineación), su y, su tamaño y su ancho medido. */
interface Draw { s: string; left: number; right: number; y: number; size: number; page: number }
interface TableCall { head: unknown[][]; body: unknown[][] }
const captured = vi.hoisted(() => ({ draws: [] as Array<{ s: string; left: number; right: number; y: number; size: number; page: number }>,
  tables: [] as Array<{ head: unknown[][]; body: unknown[][] }> }));
vi.mock("jspdf", async (importOriginal) => {
  const real = await importOriginal<typeof import("jspdf")>();
  const Capturing = function (this: unknown, ...args: ConstructorParameters<typeof real.jsPDF>) {
    const doc = new real.jsPDF(...args);
    const original = doc.text.bind(doc) as (...a: unknown[]) => unknown;
    (doc as unknown as { text: (...a: unknown[]) => unknown }).text = (...a: unknown[]) => {
      const first = a[0];
      const x = Number(a[1]), y = Number(a[2]);
      const align = (a[3] as { align?: string } | undefined)?.align;
      for (const piece of Array.isArray(first) ? first : [first]) {
        if (typeof piece !== "string") continue;
        const width = doc.getTextWidth(piece);
        const left = align === "center" ? x - width / 2 : align === "right" ? x - width : x;
        captured.draws.push({ s: piece, left, right: left + width, y, size: doc.getFontSize(), page: doc.getCurrentPageInfo().pageNumber });
      }
      return original(...a);
    };
    return doc;
  } as unknown as typeof real.jsPDF;
  return { ...real, jsPDF: Capturing, default: Capturing };
});
vi.mock("jspdf-autotable", async (importOriginal) => {
  const real = await importOriginal<typeof import("jspdf-autotable")>();
  const spy = (doc: unknown, options: TableCall): unknown => {
    captured.tables.push({ head: options.head, body: options.body });
    return (real.default as unknown as (d: unknown, o: unknown) => unknown)(doc, options);
  };
  return { ...real, default: spy };
});

function draw(input: PlanReportInput): Draw[] {
  captured.draws.length = 0;
  captured.tables.length = 0;
  generatePlanReportPdf(buildPlanReportModel(input), { render: raster });
  return [...captured.draws];
}
/** Huella cyrb53 (sin dependencias de Node) de la lista de cadenas dibujadas, para comparar con la salida de antes. */
function fingerprint(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}
const rightEdge = (d: Draw): string => `${d.right.toFixed(1)} mm (p${d.page}, ${d.size} pt) «${d.s.slice(0, 40)}»`;
const names = (n: string): string[] => [n, n, n];
const BASELINE_COUNT = 286;
const BASELINE_FINGERPRINT = "2f242d5544a3d";
const W60 = "W".repeat(60);

describe("F5 · B-L2-05: el PDF recorta con «…» lo que no cabe", () => {
  it("con el nombre del plan y 3 períodos de 60 «W», con fecha, ninguna cadena pasa de W − M + 0,2 mm", () => {
    const draws = draw(fixture(names(W60), 3, "2026-12-04", W60));
    expect(draws.length).toBeGreaterThan(150);
    for (const d of draws) expect(d.right, rightEdge(d)).toBeLessThanOrEqual(W - M + TOLERANCE);
    for (const d of draws) expect(d.left, rightEdge(d)).toBeGreaterThanOrEqual(M - TOLERANCE);
    // La portada se recorta (a 14 pt no cabe) y lo que se conserva sigue siendo el principio del nombre.
    const cover = draws.find((d) => d.page === 1 && d.s.startsWith("WWW"))!;
    expect(cover.size).toBe(COVER_TITLE_MIN);
    expect(cover.s.endsWith("…")).toBe(true);
    expect(cover.s.length).toBeLessThan(W60.length);
    expect(cover.s.slice(0, -1)).toBe("W".repeat(cover.s.length - 1));
  });
  it("con emoji, CJK y flechas en los nombres tampoco se pasa del margen, y lo dibujado cabe en WinAnsi", () => {
    const hostile = ["🚀".repeat(60), "矿".repeat(60), "→".repeat(60)];
    const draws = draw(fixture(hostile, 3, "2026-12-04", "🚀".repeat(60)));
    for (const d of draws) {
      expect(d.right, rightEdge(d)).toBeLessThanOrEqual(W - M + TOLERANCE);
      expect(winAnsiText(d.s), d.s).toBe(d.s);
    }
  });
  it("el recorte no parte por la mitad un símbolo que se dibuja con dos caracteres («≥» sale «>=»)", () => {
    const draws = draw(fixture(["Actual", "+6 meses", "+12 meses"], 3, null, "≥".repeat(60)));
    const cover = draws.find((d) => d.page === 1 && d.y === 137)!;
    expect(cover.size).toBe(COVER_TITLE_MIN);
    expect(cover.right).toBeLessThanOrEqual(W - M + TOLERANCE);
    expect(cover.s).toMatch(/^(>=)+…$/);
  });
  it("M6: un encabezado más ancho que el margen a 11 pt se recorta con «…» y no baja de 11 pt", () => {
    // Cada «—» mide 1 em: con la fecha, 60 de ellas no caben a 11 pt pero sí a 10 pt.
    const dashes = "—".repeat(60);
    const input = fixture(names(dashes), 3, "2026-09-30", "Plan sintético");
    const heading = buildPlanReportModel(input).periods[0]!.heading;
    const probe = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
    probe.setFont("helvetica", "bold");
    for (const [size, fits] of [[HEADING_MIN, false], [HEADING_MIN - 1, true]] as const) {
      probe.setFontSize(size);
      expect(probe.getTextWidth(heading) <= W - 2 * M, `${size} pt`).toBe(fits);
    }
    const draws = draw(input);
    const headings = draws.filter((d) => d.page >= 4 && d.page <= 6 && d.y === 19 && d.left === M && d.s.startsWith("—"));
    expect(headings).toHaveLength(3);
    for (const d of headings) {
      expect(d.size, `encabezado «${d.s.slice(0, 20)}»`).toBe(HEADING_MIN);
      expect(d.s.endsWith("…")).toBe(true);
      expect(d.right, rightEdge(d)).toBeLessThanOrEqual(W - M + TOLERANCE);
    }
    // Ningún encabezado de página (los fijos y los de período) baja de 11 pt.
    for (const d of draws.filter((x) => x.y === 19 && x.left === M)) expect(d.size, d.s).toBeGreaterThanOrEqual(HEADING_MIN);
  });
  it("control: con nombres normales las cadenas dibujadas son idénticas a las de antes y no hay «…»", () => {
    const draws = draw(fixture(["Actual", "+6 meses", "+12 meses"], 3, null, "Plan sintético"));
    expect(draws.some((d) => d.s.includes("…"))).toBe(false);
    // Huella de las 286 cadenas (texto y tamaño): las que dibujaba `1d85f6f` con este mismo plan, más la carta Gantt
    // (con las coordenadas de la reubicación de la última foto), el pie renumerado y el párrafo del anexo; ver
    // `evidence/w/control-diff.txt` del plan `plan-gantt` y `control-diff-c6.txt` del plan `gantt-legible`.
    expect(draws).toHaveLength(BASELINE_COUNT);
    expect(fingerprint(JSON.stringify(draws.map((d) => [d.s, d.size])))).toBe(BASELINE_FINGERPRINT);
  });
});

describe("F5 · M7: la celda «Estado» recorta el aviso largo a 60 caracteres", () => {
  const stateCells = (): string[] => captured.tables.filter((t) => String(t.head[0]?.[1]) === "Estado")
    .flatMap((t) => t.body.map((row) => String(row[1])));

  it("un aviso con un nombre de período de 60 caracteres sale en 60 caracteres, con el principio y un punto", () => {
    draw(fixture(names("V".repeat(60)), 3, null, "Plan sintético"));
    const warnings = stateCells().filter((cell) => cell.includes("\n")).map((cell) => cell.split("\n")[1]!);
    expect(warnings.length).toBeGreaterThanOrEqual(2);
    for (const w of warnings) {
      expect(w.length).toBeLessThanOrEqual(60);
      expect(w).toBe(`Se mina en «${"V".repeat(47)}.`);
    }
  });
  it("control: un aviso corto pasa completo", () => {
    draw(fixture(["Actual", "+6 meses", "+12 meses"], 3, null, "Plan sintético"));
    const warnings = stateCells().filter((cell) => cell.includes("\n")).map((cell) => cell.split("\n")[1]!);
    expect(warnings).toContain("Se mina en «+12 meses»");
  });
});
