/**
 * F4 (ARBITRAJE-R-B): B-L1-01 (mismo redondeo de puntos en panel y PDF) y B-L2-01 (texto fuera de WinAnsi en el PDF).
 * Archivo nuevo: ningún test anterior cambia. Solo datos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { buildPlanReportModel, formatPlanPoints, roundTenths } from "./planReport";
import type { PlanReportInput, PlanReportModel } from "./planReport";
import { generatePlanReportPdf, winAnsiText } from "./planPdf";
import { LOSCellState } from "../types/api";
import type { LOSResponse } from "../types/api";
import type {
  Plan, PlanCoverage, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanPlacement, PlanRadar, PlanRadarId,
} from "../types/plan";
import { createPlanPeriodTerrain, planEvaluationKey as pureKey, planPeriodResult, planRadarViews } from "../utils/planCalc";
import { DEFAULT_QUALITY_POLICY } from "../utils/qualityMetrics";
import type { ReportRaster } from "./types";
import { PlanningPanel } from "../components/PlanningPanel";
import { planPeriodUnion, planPeriodViews, usePlanStore } from "../store/planStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useVectorStore } from "../store/vectorStore";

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
function fixture(names: readonly string[] = ["Actual", "+6 meses", "+12 meses"]): PlanReportInput & { results: Map<PlanPeriodId, PlanPeriodResult>; los: Map<PlanPeriodId, ReadonlyMap<PlanRadarId, LOSResponse>> } {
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
    periods: ids.map((id, i) => ({ id, name: names[i]!, date: i === 0 ? "2026-12-04" : null,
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


const raster = (): ReportRaster => ({ width: 4, height: 3, rgba: new Uint8ClampedArray(48).fill(190),
  worldToPx: (x, y) => ({ px: x / 100, py: 2 - y / 145 }), metersPerPx: 100,
  legend: [{ label: "Visto por 1 radar", color: "#9ecae1" }] });
const pdfBytes = async (blob: Blob): Promise<string> => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let result = "";
  for (let i = 0; i < bytes.length; i += 32768) result += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return result;
};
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
/** Bytes que WinAnsi (CP1252) codifica: ASCII imprimible, Latin-1 desde 0xA0 y los 27 de 0x80 a 0x9F. */
const WINANSI_HIGH = new Set([0x80, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x8b, 0x8c, 0x8e, 0x91, 0x92, 0x93,
  0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0x9b, 0x9c, 0x9e, 0x9f]);
const isWinAnsiByte = (code: number): boolean => (code >= 0x20 && code <= 0x7e) || code >= 0xa0 && code <= 0xff || WINANSI_HIGH.has(code);
/** Operadores de texto `(…) Tj` del PDF sin comprimir, con sus bytes tal como están en el archivo. */
const textOperators = (bytes: string): string[] => [...bytes.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map((m) => m[1]!);

beforeEach(() => {
  usePlanStore.getState().clearPlan();
  useQualityPolicyStore.getState().resetPolicy();
  useVectorStore.getState().setVisualizationMode("QUALITY");
});
afterEach(() => {
  cleanup();
  usePlanStore.getState().clearPlan();
});

describe("F4 B-L1-01: una sola función de redondeo a décimas", () => {
  it("redondea la mitad hacia afuera y es simétrica respecto del cero", () => {
    expect(roundTenths(-1.25)).toBe(-1.3);
    expect(roundTenths(1.25)).toBe(1.3);
    expect(roundTenths(-0.05)).toBe(-0.1);
    expect(roundTenths(0.05)).toBe(0.1);
    expect(roundTenths(0.04)).toBe(0);
    expect(Object.is(roundTenths(-0.04), 0)).toBe(true); // nunca -0
    expect(roundTenths(-2.04)).toBe(-2);
    for (const v of [0.05, 0.15, 0.25, 0.35, 1.25, 7.75, 12.5, 49.95]) expect(roundTenths(-v)).toBe(-roundTenths(v));
  });

  it("el PDF usa el mismo redondeo («pp» y «-» no cambian)", () => {
    expect(formatPlanPoints(-1.25)).toBe("-1,3 pp");
    expect(formatPlanPoints(1.25)).toBe("+1,3 pp");
    expect(formatPlanPoints(-0.05)).toBe("-0,1 pp");
    expect(formatPlanPoints(0.05)).toBe("+0,1 pp");
    expect(formatPlanPoints(-0.04)).toBe("0,0 pp");
  });

  /** Equipo 2: la cobertura útil de «Actual» y de «+6 meses» da exactamente el cambio pedido (`b - a`). */
  function seed(a: number, b: number) {
    const f = fixture();
    const results = new Map(f.results);
    for (const [id, value] of [["P1", a], ["P2", b]] as const) {
      const prev = results.get(id)!;
      results.set(id, { ...prev, radars: prev.radars.map((r, k) => (k === 1 ? { ...r, coverage: { ...r.coverage!, usefulPct: value } } : r)) });
    }
    usePlanStore.setState({ plan: f.plan, terrains: f.terrains, results, selectedPeriodId: "P2", viewed: null });
    const views = new Map(f.plan.periods.map((p) => [p.id, planPeriodViews(p.id)] as const));
    const unions = new Map(f.plan.periods.map((p) => [p.id, planPeriodUnion(p.id)] as const));
    return { f, views, unions };
  }

  it.each([
    [50, 48.75, -1.25, "−1,3 pts", "-1,3 pp"],
    [48.75, 50, 1.25, "+1,3 pts", "+1,3 pp"],
    [0.05, 0, -0.05, "−0,1 pts", "-0,1 pp"],
    [0, 0.05, 0.05, "+0,1 pts", "+0,1 pp"],
  ])("el mismo cambio %s → %s (%s) sale igual en el panel y en el PDF", (a, b, loss, panelText, pdfText) => {
    const { f, views, unions } = seed(a, b);
    expect(views.get("P2")![1]!.usefulLossPts).toBe(loss);
    render(<PlanningPanel />);
    const section = document.querySelector('[data-section="planning"]')!;
    const toggle = section.querySelector(".cs-section-toggle")!;
    if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
    fireEvent.click(section.querySelectorAll(".plan-radar-row")[1]!);
    const figure = Array.from(section.querySelectorAll(".plan-fig")).find((e) => e.textContent?.includes("Cambio desde la instalación"))!;
    expect(figure.textContent).toContain(panelText);
    const sent = captureText(() => { generatePlanReportPdf(buildPlanReportModel({ ...f, views, unions }), { render: raster }); });
    expect(sent).toContain(pdfText);
  });
});

const NAMES = ["FASE 🚀", "矿区 ≥ 2", "尾矿 → fin"] as const;
const TITLE = "TITULO 🚀 矿区 ≥ 10";
const hostile = (): PlanReportModel => buildPlanReportModel({ ...fixture(NAMES), title: TITLE });
const neutral = (): PlanReportModel => buildPlanReportModel(fixture());

describe("F4 B-L2-01: texto fuera de WinAnsi en el PDF", () => {
  it("winAnsiText: NFC, WinAnsi intacto, reemplazos, diacríticos y un «?» por punto de código", () => {
    expect(winAnsiText("Período Ñandú — 1,5 %")).toBe("Período Ñandú — 1,5 %");
    expect(winAnsiText("€ ‚ ƒ „ … † ‡ ˆ ‰ Š ‹ Œ Ž ‘ ’ “ ” • – — ˜ ™ š › œ ž Ÿ »")).toBe("€ ‚ ƒ „ … † ‡ ˆ ‰ Š ‹ Œ Ž ‘ ’ “ ” • – — ˜ ™ š › œ ž Ÿ »");
    expect(winAnsiText("a × b · c\u00a0d «e»")).toBe("a × b · c\u00a0d «e»");
    expect(winAnsiText("e\u0301")).toBe("é"); // NFC
    expect(winAnsiText("a → b ← c ≥ d ≤ e ≠ f − g")).toBe("a -> b <- c >= d <= e != f - g");
    expect(winAnsiText("a\u2009b\u202fc\u3000d\u2003e")).toBe("a b c d e");
    expect(winAnsiText("Ā ā ǆ ﬁ Ａ")).toBe("A a dz fi A"); expect(winAnsiText("Ł")).toBe("?"); // NFKD sin diacríticos, solo si cae en WinAnsi
    expect(winAnsiText("🚀")).toBe("?");
    expect(winAnsiText("🚀🚀")).toBe("??");
    expect(winAnsiText("矿区")).toBe("??");
    expect(winAnsiText("TITULO 🚀 矿区 ≥ 10")).toBe("TITULO ? ?? >= 10");
    expect(winAnsiText("x\u0301")).toBe("x?"); // una marca suelta sin base no se descarta en silencio
    expect(winAnsiText("\ud800")).toBe("?"); // sustituto suelto
    expect(winAnsiText("a\u0001b\u0085c")).toBe("a?b?c");
    expect(winAnsiText("l1\nl2")).toBe("l1\nl2"); // el salto de línea de las celdas se conserva
    expect(winAnsiText(winAnsiText("矿区 → 🚀 ≥"))).toBe(winAnsiText("矿区 → 🚀 ≥")); // idempotente
  });

  it("ninguna cadena enviada a jsPDF queda fuera de WinAnsi y salen las cadenas esperadas, literales", () => {
    const sent = captureText(() => { generatePlanReportPdf(hostile(), { render: raster }); });
    for (const s of sent) for (const ch of s) expect(isWinAnsiByte(ch.charCodeAt(0)) || ch === "\n", `${s} → ${ch}`).toBe(true);
    expect(sent).toContain("TITULO ? ?? >= 10");
    expect(sent).toContain("FASE ? · 4 de diciembre de 2026");
    expect(sent).toContain("?? >= 2");
    expect(sent).toContain("?? -> fin");
    expect(sent).toContain("Equipo 1: reubicar antes de «?? -> fin» (la posición se mina)");
    expect(sent).toContain("Equipo 1: instalar en «FASE ?»");
    expect(sent.some((s) => s.startsWith("FASE ?: malla 40 × 30"))).toBe(true);
    expect(sent.join("\n")).not.toMatch(/🚀|矿|尾|≥|\u2192/u);
  });

  it("0 operadores de texto con bytes fuera de WinAnsi en el PDF (sonda K invertida)", async () => {
    const bytes = await pdfBytes(generatePlanReportPdf(hostile(), { render: raster }));
    const operators = textOperators(bytes);
    expect(operators.length).toBeGreaterThan(150);
    const bad = operators.filter((op) => [...op].some((ch) => !isWinAnsiByte(ch.charCodeAt(0)) && ch !== "\\"));
    expect(bad).toEqual([]);
    for (const s of ["TITULO ? ?? >= 10", "FASE ?", "?? >= 2", "?? -> fin"]) expect(bytes, s).toContain(`(${s}`);
  });

  it("el título largo se mide y se recorta con el texto ya convertido", () => {
    const long = "🚀".repeat(60);
    const sent = captureText(() => { generatePlanReportPdf({ ...neutral(), title: long }, { render: raster }); });
    expect(sent).toContain("?".repeat(60));
  });

  it("control: el fixture normal no cambia sus cadenas; «Período Ñandú — 1,5 %» sale intacto", async () => {
    const plain = neutral();
    const before = captureText(() => { generatePlanReportPdf(plain, { render: raster }); });
    expect(before.some((s) => s.includes("Equipo 1: reubicar antes de «+12 meses» (la posición se mina)"))).toBe(true);
    for (const s of before) expect(winAnsiText(s), s).toBe(s);
    const control = { ...plain, title: "Período Ñandú — 1,5 %" };
    const blob = generatePlanReportPdf(control, { render: raster });
    const bytes = await pdfBytes(blob);
    expect(bytes).toContain("(Per\u00edodo \u00d1and\u00fa \u0097 1,5 %");
  });

  it("el recorte de la advertencia de la tabla cuenta puntos de código, no unidades UTF-16", () => {
    const f = fixture(["Actual", "+6 meses", "🚀".repeat(70)]);
    const sent = captureText(() => { generatePlanReportPdf(buildPlanReportModel(f), { render: raster }); });
    expect(sent.some((s) => /Se mina en «\?+/u.test(s))).toBe(true);
    expect(sent.join("")).not.toMatch(/[\ud800-\udfff]/u);
  });
});
