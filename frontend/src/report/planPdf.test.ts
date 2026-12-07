import { describe, expect, it, vi, beforeAll, afterAll } from "vitest";
import { buildPlanReportModel, formatPlanCoord, formatPlanHa, formatPlanPct } from "./planReport";
import type { PlanReportInput, PlanReportModel } from "./planReport";
import { generatePlanReportPdf } from "./planPdf";
import { LOSCellState } from "../types/api";
import type { LOSResponse } from "../types/api";
import type {
  Plan, PlanCoverage, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanPlacement, PlanRadar, PlanRadarId,
} from "../types/plan";
import { createPlanPeriodTerrain, planEvaluationKey as pureKey, planPeriodResult, planRadarViews } from "../utils/planCalc";
import { DEFAULT_QUALITY_POLICY } from "../utils/qualityMetrics";
import type { ReportMapTarget, ReportModel, ReportRaster } from "./types";
import { preparePlanReport } from "./planReportAction";
import { planPeriodUnion, planPeriodViews, usePlanStore } from "../store/planStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { runPlanWorkerJob } from "../workers/planWorker";
import type { PlanWorkerRequest } from "../workers/planWorker";

const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const PARAMS: PlanRadar["params"] = { modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES,
  scan: null, effective: { min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60,
    h_beam_width_deg: 150, scan_pattern: "RAR", azimuth_range_deg: [-75, 75] } };
const ROWS = 30, COLS = 40, RES = 10;
const FORBIDDEN = /dtm-|los-job-|import-|stl-|sample-pit|plan-|\.stl|\.dxf|\bR\d\b/i;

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
/** Cadenas que recibe `text` de jsPDF (también las del contenido de las tablas), capturadas en cada llamada. */
const captured = vi.hoisted(() => ({ strings: [] as string[] }));
vi.mock("jspdf", async (importOriginal) => {
  const real = await importOriginal<typeof import("jspdf")>();
  const Capturing = function (this: unknown, ...args: ConstructorParameters<typeof real.jsPDF>) {
    const doc = new real.jsPDF(...args);
    const original = doc.text.bind(doc) as (...a: unknown[]) => unknown;
    (doc as unknown as { text: (...a: unknown[]) => unknown }).text = (...a: unknown[]) => {
      const first = a[0];
      for (const piece of Array.isArray(first) ? first : [first]) if (typeof piece === "string") captured.strings.push(piece);
      return original(...a);
    };
    return doc;
  } as unknown as typeof real.jsPDF;
  return { ...real, jsPDF: Capturing, default: Capturing };
});
function captureText(run: () => void): string[] {
  captured.strings.length = 0;
  run();
  return [...captured.strings];
}
/** jsPDF escapa los paréntesis dentro del contenido de la página. */
const esc = (value: string): string => value.replace(/[()\\]/g, "\\$&");
const fontSizes = (text: string): number[] => [...text.matchAll(/\/(?:F\d+)\s+([\d.]+)\s+Tf/g)].map((m) => Number(m[1]));

describe("PDF «Plan de monitoreo»", () => {
  it("genera portada, carta Gantt, línea de tiempo, una página por período, cifras y anexo, con pie en cada página", async () => {
    const text = await pdfText(generatePlanReportPdf(model(), { render: raster }));
    expect(text).toContain("/Count 8");
    for (let i = 1; i <= 8; i++) expect(text).toContain(`Página ${i} de 8`);
    expect(text.match(/Uso interno: contiene coordenadas de ubicación/g)).toHaveLength(8);
    for (const s of ["Plan sintético", "3 períodos · 3 equipos · 4 de diciembre de 2026", "Reubicaciones planificadas",
      "Cobertura útil de la red", "Línea de tiempo de instalaciones y reubicaciones", "Actual · 4 de diciembre de 2026",
      "+6 meses", "+12 meses", "Cifras por período", "Anexo · Cómo leer el plan", "Cómo leer", "Definiciones",
      "Limitaciones", "Procedencia", "Instalar", "Operativa", "Reubicar", "Cubierta",
      "Equipo 1: reubicar antes de «+12 meses» (la posición se mina)", "Se mina en «+12 meses»", "Se cubre en «+12 meses»"]) {
      expect(text, s).toContain(esc(s));
    }
    expect(text).toContain(`Este ${formatPlanCoord(300)}, Norte ${formatPlanCoord(200)}`);
    expect(text).not.toMatch(/≥|NaN|Infinity|undefined/);
  });
  it("ninguna fuente queda por debajo de 8 pt (regla de reportPdf.test.ts:16)", async () => {
    const sizes = fontSizes(await pdfText(generatePlanReportPdf(model(), { render: raster })));
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(8);
  });
  it("R12: ninguna cadena enviada a jsPDF ni el PDF contienen nombres, ids ni «R#»; todo cabe en WinAnsi", async () => {
    let blob!: Blob;
    const sent = captureText(() => { blob = generatePlanReportPdf(model(), { render: raster }); });
    expect(sent.length).toBeGreaterThan(80);
    for (const s of sent) {
      expect(s, s).not.toMatch(FORBIDDEN);
      expect(s, s).not.toMatch(/NaN|Infinity|undefined|\[object/);
      for (const ch of s) expect(ch.charCodeAt(0), `${s} → ${ch}`).toBeLessThanOrEqual(0xff);
    }
    const text = await pdfText(blob);
    for (const forbidden of ["dtm-", "los-job-", "import-", "stl-", "sample-pit", "plan-", ".stl", ".dxf"]) expect(text).not.toContain(forbidden);
    expect(text).not.toMatch(/\(R\d\)/);
  });
  it("pide un mapa de unión por período y proyecta pines, cruces y contorno del área", () => {
    const m = model();
    const targets: string[] = [], seen: ReportModel[] = [], projected: string[] = [];
    const render = (mm: ReportModel, target: ReportMapTarget): ReportRaster => {
      targets.push(target.kind); seen.push(mm);
      return { ...raster(), worldToPx: (x, y) => { projected.push(`${x},${y}`); return { px: x / 100, py: 2 - y / 145 }; } };
    };
    generatePlanReportPdf(m, { render });
    expect(targets).toEqual(["union", "union", "union"]);
    expect(seen).toEqual(m.periods.map((p) => p.map));
    for (const p of m.periods) {
      for (const pin of p.pins) expect(projected).toContain(`${pin.x},${pin.y}`);
      for (const c of p.crosses) expect(projected).toContain(`${c.x},${c.y}`);
      for (const v of p.area ?? []) expect(projected).toContain(`${v.x},${v.y}`);
    }
  });
  it("dibuja los mapas como imágenes (portada y períodos)", async () => {
    const text = await pdfText(generatePlanReportPdf(model(), { render: raster }));
    expect(text.match(/\/I\d+ Do/g)?.length).toBeGreaterThanOrEqual(3);
  });
  it("con mapas reales del modelo, dibuja el PDF sin lanzar (renderReportRaster por defecto)", async () => {
    const blob = generatePlanReportPdf(model());
    expect(blob.size).toBeGreaterThan(5000);
    expect(await pdfText(blob)).toContain("/Count 8");
  });
  it("R6: con cifras no finitas el PDF dice «Sin datos» y nunca NaN ni Infinity", async () => {
    const f = fixture();
    const views = new Map(f.views);
    views.set("P1", f.views.get("P1")!.map((v, i) => (i === 0 ? { ...v, groundZ: Number.NaN, usefulLossPts: Infinity,
      coverage: { visiblePct: Number.NaN, usefulPct: Infinity, usefulAreaM2: -Infinity, areaUsefulPct: Number.NaN } } : v)));
    const unions = new Map(f.unions);
    unions.set("P1", { visiblePct: Number.NaN, usefulPct: Infinity, usefulAreaM2: Number.NaN, areaUsefulPct: Number.NaN });
    const sent = captureText(() => { generatePlanReportPdf(buildPlanReportModel({ ...f, views, unions }), { render: raster }); });
    expect(sent).toContain("Sin datos");
    for (const s of sent) expect(s).not.toMatch(/NaN|Infinity/);
  });
  it("la flecha de «→» se dibuja con líneas, no como un carácter que la tipografía no tiene", async () => {
    const sent = captureText(() => { generatePlanReportPdf(model(), { render: raster }); });
    expect(sent.some((s) => s.includes("→"))).toBe(false);
    expect(sent.some((s) => s.startsWith("Equipo 1: reubicar antes de «+12 meses» (la posición se mina)"))).toBe(true);
  });
  it("con 6 períodos y 8 equipos son 11 páginas, y los eventos de más se resumen", async () => {
    const m = model();
    const period = m.periods[2]!;
    const rows = Array.from({ length: 8 }, (_, i) => ({ ...period.rows[i % 3]!, number: i + 1, label: `Equipo ${i + 1}` }));
    const periods = Array.from({ length: 6 }, (_, i) => ({ ...period, index: i, name: `Período ${i + 1} ${"muy largo ".repeat(5)}`.slice(0, 60),
      heading: `Período ${i + 1}`, rows, pins: rows.map((r, k) => ({ label: r.label, color: "#4488ff", x: 40 + k * 40, y: 100, muted: k % 2 === 0 })) }));
    const events = Array.from({ length: 60 }, (_, i) => `Equipo ${(i % 8) + 1}: instalar en «Período ${(i % 6) + 1}» → Este 100,0, Norte 200,0`);
    const big: PlanReportModel = { ...m, periods, pageCount: 11, timeline: { head: ["Equipo", ...periods.map((p) => p.name)],
      rows: rows.map((r) => ({ label: r.label, color: "#4488ff", cells: [r.label, ...periods.map(() => "Operativa")] })), events },
    figures: { ...m.figures, rows: periods.map((p) => [p.name, "8", "0", "10,0 %", "1,00 ha", "Sin área", "20,0 %"]) } };
    const text = await pdfText(generatePlanReportPdf(big, { render: raster }));
    expect(text).toContain("/Count 11");
    expect(text).toMatch(/Hay \d+ líneas de eventos más/);
    expect(Math.min(...fontSizes(text))).toBeGreaterThanOrEqual(8);
  });
});

// ---- El ejemplo con los assets y el WASM reales ----
async function readSample(name: string): Promise<Uint8Array> {
  const fsName = "node:fs";
  const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string): Uint8Array };
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  return new Uint8Array(fs.readFileSync(`${cwd}/public/samples/${name}`));
}
class RealWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  postMessage(request: PlanWorkerRequest): void {
    void runPlanWorkerJob(request, (message) => { if (!this.terminated) this.onmessage?.({ data: message } as MessageEvent); });
  }
  terminate(): void { this.terminated = true; }
}

describe("PDF del plan de ejemplo (assets y WASM reales)", () => {
  let text = "";
  let pages = 0;
  beforeAll(async () => {
    vi.stubGlobal("Worker", RealWorker);
    vi.stubGlobal("fetch", async (url: string) => {
      const bytes = await readSample(url.split("/").pop()!);
      return { ok: true, json: async () => JSON.parse(new TextDecoder().decode(bytes)), arrayBuffer: async () => bytes.buffer };
    });
    URL.createObjectURL = () => "blob:plan-test";
    URL.revokeObjectURL = () => undefined;
    useQualityPolicyStore.getState().resetPolicy();
    usePlanStore.getState().clearPlan();
    await usePlanStore.getState().loadExamplePlan();
    expect(usePlanStore.getState().error).toBeNull();
    const { blob } = await preparePlanReport();
    text = await pdfText(blob);
    pages = Number(/\/Count (\d+)/.exec(text)?.[1]);
  }, 600_000);
  afterAll(() => { vi.unstubAllGlobals(); usePlanStore.getState().clearPlan(); });

  it("tiene 14 páginas: portada, carta Gantt, línea de tiempo, 9 períodos, cifras y anexo", () => {
    expect(pages).toBe(14);
    for (let i = 1; i <= 14; i++) expect(text).toContain(`Página ${i} de 14`);
    expect(usePlanStore.getState().plan!.periods).toHaveLength(9);
  });
  it("ninguna fuente queda por debajo de 8 pt", () => {
    expect(Math.min(...fontSizes(text))).toBeGreaterThanOrEqual(8);
  });
  it("hay un mapa por período con los equipos y una tabla con estado y cobertura útil", () => {
    expect(text.match(/\/I\d+ Do/g)?.length).toBe(usePlanStore.getState().plan!.periods.length + 1);
    for (const name of ["Actual", "T1", "T2", "T3", "Año 1", "Año 2", "Año 3", "Año 4", "Año 5"]) expect(text).toContain(name);
    expect(text).toContain("Equipo 1");
    expect(text).toContain("Equipo 2");
    expect(text).toContain("Operativa");
    expect(text).toContain("Se mina en «Año 1»");
  });
  it("la reubicación del Equipo 1 aparece en «Año 1»", () => {
    expect(text).toContain(esc("Equipo 1: reubicar antes de «Año 1» (la posición se mina)"));
    expect(text).toContain(`Este ${formatPlanCoord(1591.3)}, Norte ${formatPlanCoord(1200)}`);
    expect(text).toMatch(/\(Reubicar\)/);
  });
  it("las cifras son las de planPeriodViews y planPeriodUnion, con el redondeo de la pantalla", () => {
    for (const period of usePlanStore.getState().plan!.periods) {
      const union = planPeriodUnion(period.id)!;
      expect(text).toContain(formatPlanPct(union.usefulPct));
      expect(text).toContain(formatPlanHa(union.usefulAreaM2));
      expect(text).toContain(formatPlanPct(union.visiblePct));
      for (const view of planPeriodViews(period.id)) {
        expect(text).toContain(formatPlanPct(view.coverage!.usefulPct));
      }
    }
  });
  it("R12: sin nombres de archivo ni ids internos", () => {
    for (const forbidden of ["dtm-", "los-job-", "import-", "stl-", "sample-pit", "plan-", ".stl", ".dxf", "rajo-sintetico"]) {
      expect(text, forbidden).not.toContain(forbidden);
    }
    expect(text).not.toMatch(/NaN|Infinity/);
  });
});
