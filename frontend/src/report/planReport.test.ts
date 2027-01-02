import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLAN_STATUS_TEXT, buildPlanReportModel, formatPlanCoord, formatPlanHa, formatPlanPct, formatPlanPoints,
  planExportBlocker, planExportFilename, planReportSignature,
} from "./planReport";
import type { PlanReportInput } from "./planReport";
import { PlanExportError, preparePlanReport } from "./planReportAction";
import { preparePlanCsv } from "../services/planCsvAction";
import { LOSCellState } from "../types/api";
import type { LOSResponse } from "../types/api";
import type {
  Plan, PlanCoverage, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanPlacement, PlanRadar, PlanRadarId,
} from "../types/plan";
import { createPlanPeriodTerrain, planEvaluationKey as pureKey, planPeriodResult, planRadarViews } from "../utils/planCalc";
import { DEFAULT_QUALITY_POLICY } from "../utils/qualityMetrics";
import { usePlanStore, planPeriodUnion, planPeriodViews } from "../store/planStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { retainedPlanLos } from "../services/planEvaluation";
import { runPlanWorkerJob } from "../workers/planWorker";
import type { PlanWorkerRequest } from "../workers/planWorker";

const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const PARAMS: PlanRadar["params"] = { modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES,
  scan: null, effective: { min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60,
    h_beam_width_deg: 150, scan_pattern: "RAR", azimuth_range_deg: [-75, 75] } };
const ROWS = 30, COLS = 40, RES = 10;
const FORBIDDEN = /dtm-|los-job-|import-|stl-|sample-pit|plan-|\.stl|\.dxf|\bR\d\b/i;
const BAD_VALUES = /NaN|Infinity|undefined|\[object/;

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

/** Todas las cadenas del modelo (no recorre los arreglos tipados de los mapas). */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === "object" && !ArrayBuffer.isView(value)) {
    for (const [key, item] of Object.entries(value)) if (key !== "map") strings(item, out);
  }
  return out;
}

describe("formatos del plan", () => {
  it("usa coma decimal, un decimal en %, dos en ha, signo en puntos y «Sin datos» ante no finitos", () => {
    expect(formatPlanPct(21.466)).toBe("21,5 %");
    expect(formatPlanPct(null)).toBe("Sin datos");
    expect(formatPlanPct(Number.NaN)).toBe("Sin datos");
    expect(formatPlanPct(Infinity)).toBe("Sin datos");
    expect(formatPlanHa(246964)).toBe("24,70 ha");
    expect(formatPlanHa(null)).toBe("Sin datos");
    expect(formatPlanPoints(-2.04)).toBe("-2,0 pp");
    expect(formatPlanPoints(0.5)).toBe("+0,5 pp");
    expect(formatPlanPoints(0)).toBe("0,0 pp");
    expect(formatPlanPoints(null)).toBe("Sin datos");
    expect(formatPlanCoord(1591.3)).toBe("1\u00a0591,3");
    expect(formatPlanCoord(-1820)).toBe("-1\u00a0820,0");
    expect(formatPlanCoord(Number.NaN)).toBe("Sin datos");
  });
  it("los textos de estado son los de §8.3", () => {
    expect(PLAN_STATUS_TEXT).toEqual({
      OPERATIONAL: "Operativa", MINED: "Minada: reubicar", FILLED: "Cubierta por relleno: reubicar",
      NO_DATA: "Sin datos: reubicar", OUTSIDE: "Fuera del terreno: reubicar", NOT_INSTALLED: "Sin instalar" });
  });
  it("el nombre del archivo lleva fecha y hora locales", () => {
    expect(planExportFilename(new Date(2026, 0, 5, 7, 3), "pdf")).toBe("plan-monitoreo-2026-01-05-0703.pdf");
    expect(planExportFilename(new Date(2026, 11, 31, 23, 59), "csv")).toBe("plan-monitoreo-2026-12-31-2359.csv");
  });
});

describe("disponibilidad (R6)", () => {
  it("un plan completo no tiene bloqueo", () => {
    const f = fixture();
    expect(planExportBlocker(f.plan, f.terrains, f.views, f.unions)).toBeNull();
  });
  it("sin plan, sin equipos o con un período sin terreno bloquea con un texto", () => {
    const f = fixture();
    expect(planExportBlocker(null, f.terrains, f.views, f.unions)).toMatch(/plan/i);
    expect(planExportBlocker({ ...f.plan, radars: [], periods: f.plan.periods.map((p) => ({ ...p, placements: [] })) },
      f.terrains, f.views, f.unions)).toMatch(/equipo/i);
    const terrains = new Map(f.terrains);
    terrains.delete("P2");
    expect(planExportBlocker(f.plan, terrains, f.views, f.unions)).toBe("Falta el terreno de «+6 meses».");
  });
  it("un período sin calcular (cifras de un equipo operativo o unión ausentes) bloquea", () => {
    const f = fixture();
    const noCoverage = new Map(f.views);
    noCoverage.set("P1", f.views.get("P1")!.map((v, i) => (i === 1 ? { ...v, coverage: null } : v)));
    expect(planExportBlocker(f.plan, f.terrains, noCoverage, f.unions)).toBe("Falta calcular «Actual».");
    const noUnion = new Map(f.unions);
    noUnion.set("P2", null);
    expect(planExportBlocker(f.plan, f.terrains, f.views, noUnion)).toBe("Falta calcular «+6 meses».");
  });
  it("un período sin equipos operativos no exige unión", () => {
    const f = fixture();
    const unions = new Map(f.unions);
    const views = new Map(f.views);
    views.set("P3", f.views.get("P3")!.map((v) => ({ ...v, status: "MINED" as const, coverage: null })));
    unions.set("P3", null);
    expect(planExportBlocker(f.plan, f.terrains, views, unions)).toBeNull();
  });
});

describe("modelo del PDF", () => {
  it("tiene una portada, la carta Gantt, la línea de tiempo, una página por período, las cifras y el anexo", () => {
    const m = buildPlanReportModel(fixture());
    expect(m.periods).toHaveLength(3);
    expect(m.pageCount).toBe(3 + 5);
    expect(m.title).toBe("Plan sintético");
    expect(m.subtitle).toBe("3 períodos · 3 equipos · 4 de diciembre de 2026");
  });
  it("las cifras del PDF son las de planPeriodViews/planPeriodUnion, sin redondear antes de tiempo", () => {
    const f = fixture();
    const m = buildPlanReportModel(f);
    for (const [i, period] of m.periods.entries()) {
      const id = f.plan.periods[i]!.id;
      const views = f.views.get(id)!;
      expect(period.rows).toHaveLength(views.length);
      period.rows.forEach((row, k) => {
        const view = views[k]!;
        expect(row.status).toBe(view.status);
        expect(row.usefulPct).toBe(view.coverage?.usefulPct ?? null);
        expect(row.visiblePct).toBe(view.coverage?.visiblePct ?? null);
        expect(row.usefulAreaM2).toBe(view.coverage?.usefulAreaM2 ?? null);
        expect(row.lossPts).toBe(view.usefulLossPts);
      });
      expect(period.union).toEqual(f.unions.get(id));
    }
    // Formato de la tabla de cifras (página 4): mismo redondeo que la pantalla (1 decimal, ha con 2).
    const first = m.figures.rows[0]!;
    const u = f.unions.get("P1")!;
    expect(first).toEqual(["Actual", "3", "0", formatPlanPct(u.usefulPct), formatPlanHa(u.usefulAreaM2), "Sin área",
      formatPlanPct(u.visiblePct)]);
    expect(m.figures.head).toEqual(["Período", "Equipos operativos", "Por reubicar", "Cobertura útil de la red", "Área útil",
      "Cobertura del área", "Visibilidad"]);
    expect(m.figures.rows[1]![5]).toBe(formatPlanPct(f.unions.get("P2")!.areaUsefulPct));
  });
  it("cuenta operativos y por reubicar por período y muestra el estado de §8.3", () => {
    const m = buildPlanReportModel(fixture());
    expect(m.periods.map((p) => [p.operationalCount, p.relocateCount])).toEqual([[3, 0], [3, 0], [2, 1]]);
    const p3 = m.periods[2]!.rows;
    expect(p3.map((r) => r.statusText)).toEqual(["Operativa", "Operativa", "Cubierta por relleno: reubicar"]);
    expect(p3.map((r) => r.label)).toEqual(["Equipo 1", "Equipo 2", "Equipo 3"]);
    expect(p3[2]!.usefulPct).toBeNull();
  });
  it("avisa en qué período se mina o se cubre la posición (solo si hoy está operativa)", () => {
    const m = buildPlanReportModel(fixture());
    expect(m.periods[0]!.rows.map((r) => r.warning)).toEqual(["Se mina en «+12 meses»", null, "Se cubre en «+12 meses»"]);
    expect(m.periods[1]!.rows.map((r) => r.warning)).toEqual(["Se mina en «+12 meses»", null, "Se cubre en «+12 meses»"]);
    expect(m.periods[2]!.rows.map((r) => r.warning)).toEqual([null, null, null]);
  });
  it("la línea de tiempo marca instalar, operativa, reubicar y cubierta, y narra la reubicación del Equipo 1", () => {
    const m = buildPlanReportModel(fixture());
    expect(m.timeline.head).toEqual(["Equipo", "Actual", "+6 meses", "+12 meses"]);
    expect(m.timeline.rows.map((r) => r.cells)).toEqual([
      ["Equipo 1", "Instalar", "Operativa", "Reubicar"],
      ["Equipo 2", "Instalar", "Operativa", "Operativa"],
      ["Equipo 3", "Instalar", "Operativa", "Cubierta"]]);
    expect(m.timeline.events).toContain(
      "Equipo 1: reubicar antes de «+12 meses» (la posición se mina) → Este 300,0, Norte 200,0");
    expect(m.timeline.events).toContain("Equipo 1: instalar en «Actual» → Este 50,0, Norte 50,0");
    expect(m.timeline.events).toContain(
      "Equipo 3: la posición queda cubierta por relleno en «+12 meses»; falta planificar su reubicación");
    expect(m.relocations).toBe(1);
  });
  it("la portada trae las cuatro cifras y la cobertura útil de la red del primer al último período", () => {
    const f = fixture();
    const m = buildPlanReportModel(f);
    expect(m.cover.figures).toEqual([
      ["3", "Períodos"], ["3", "Equipos"], ["1", "Reubicaciones planificadas"],
      [`${formatPlanPct(f.unions.get("P1")!.usefulPct)} → ${formatPlanPct(f.unions.get("P3")!.usefulPct)}`, "Cobertura útil de la red"]]);
  });
  it("coloca pines por equipo instalado y una × en la posición anterior que dejó de servir", () => {
    const m = buildPlanReportModel(fixture());
    const p3 = m.periods[2]!;
    expect(p3.pins).toEqual([
      { label: "Equipo 1", color: "#ff4444", x: 300, y: 200, muted: false },
      { label: "Equipo 2", color: "#4488ff", x: 250, y: 150, muted: false },
      { label: "Equipo 3", color: "#33aa55", x: 350, y: 40, muted: true }]);
    expect(p3.crosses).toEqual([{ x: 50, y: 50 }]);
    expect(m.periods[1]!.crosses).toEqual([]);
    expect(m.periods[1]!.area).toEqual([{ x: 100, y: 60 }, { x: 300, y: 60 }, { x: 300, y: 240 }, { x: 100, y: 240 }]);
    expect(m.periods[0]!.area).toBeNull();
  });
  it("adapta el período al mapa: grilla con NaN, unión de los equipos operativos y cuenta por celda", () => {
    const f = fixture();
    const m = buildPlanReportModel(f);
    const map = m.periods[2]!.map;
    expect(map.terrain.rows).toBe(ROWS);
    expect(map.terrain.cols).toBe(COLS);
    expect(Number.isNaN(map.terrain.elevations[25 * COLS + 10])).toBe(true);
    expect(map.terrain.elevations[0]).toBe(94);
    const counts = map.union!.visibleCount;
    const seen = f.los.get("P3")!;
    expect(seen.size).toBe(2);
    const expected = new Uint8Array(ROWS * COLS);
    for (const los of seen.values()) los.cell_states.forEach((s, i) => { if (s === LOSCellState.VISIBLE) expected[i]!++; });
    expect(Array.from(counts)).toEqual(Array.from(expected));
    expect(map.union!.cellStates[25 * COLS + 10]).toBe(LOSCellState.NODATA);
    expect(Math.max(...counts)).toBe(2);
  });
  it("si falta el LOS de un equipo operativo no inventa un mapa: lanza", () => {
    const f = fixture();
    f.los.set("P3", new Map());
    expect(() => buildPlanReportModel(f)).toThrow(/Falta el cálculo de «\+12 meses»/);
  });
  it("un período sin operativos genera un mapa solo con el terreno", () => {
    const f = fixture();
    const views = new Map(f.views);
    views.set("P3", f.views.get("P3")!.map((v) => ({ ...v, status: "MINED" as const, coverage: null })));
    const unions = new Map(f.unions);
    unions.set("P3", null);
    f.los.set("P3", new Map());
    const m = buildPlanReportModel({ ...f, views, unions });
    const union = m.periods[2]!.map.union!;
    expect(Math.max(...union.visibleCount)).toBe(0);
    expect(Array.from(union.cellStates).filter((s) => s === LOSCellState.VISIBLE)).toHaveLength(0);
  });
  it("R6: ninguna cifra no finita llega al modelo; sale «Sin datos»", () => {
    const f = fixture();
    const views = new Map(f.views);
    views.set("P1", f.views.get("P1")!.map((v, i) => (i === 0 ? { ...v, groundZ: Number.NaN, usefulLossPts: Infinity,
      coverage: { visiblePct: Number.NaN, usefulPct: Infinity, usefulAreaM2: -Infinity, areaUsefulPct: Number.NaN } } : v)));
    const unions = new Map(f.unions);
    unions.set("P1", { visiblePct: Number.NaN, usefulPct: Infinity, usefulAreaM2: Number.NaN, areaUsefulPct: Number.NaN });
    const m = buildPlanReportModel({ ...f, views, unions });
    const all = strings(m).join("\n");
    expect(all).not.toMatch(/NaN|Infinity/);
    expect(all).toContain("Sin datos");
    expect(m.periods[0]!.rows[0]!.usefulPct).toBeNull();
    expect(m.cover.figures[3]![0]).toContain("Sin datos →");
  });
  it("R12: ninguna cadena del modelo contiene nombres, ids ni «R#»", () => {
    const f = fixture();
    const m = buildPlanReportModel(f);
    for (const s of strings(m)) { expect(s, s).not.toMatch(FORBIDDEN); expect(s, s).not.toMatch(BAD_VALUES); }
    // El nombre del terreno y los ids internos no se filtran aunque existan en la entrada.
    expect(JSON.stringify(strings(m))).not.toContain("plan-test");
  });
  it("el anexo describe procedencia, umbral, política y métrica, sin nombres de archivo", () => {
    const m = buildPlanReportModel(fixture());
    const text = strings(m.annex).join("\n");
    expect(text).toContain("Actual: malla 40 × 30 celdas de 10 m (terreno de ejemplo sintético)");
    expect(text).toContain("Umbral de minado: 2 m");
    expect(text).toContain("Incidencia superficial");
    expect(text).toMatch(/coordenadas en el marco del archivo, sin datum/i);
    expect(text).toContain("no garantiza la mejor posición");
    expect(text).not.toMatch(/≥/);
  });
  it("un terreno STL/DXF se describe solo como «archivo del usuario», sin su nombre", () => {
    const f = fixture();
    const plan: Plan = { ...f.plan, periods: f.plan.periods.map((p, i) => (i === 0
      ? { ...p, terrainRef: { ...p.terrainRef!, format: "STL" as const, sampleAsset: null } } : p)) };
    const m = buildPlanReportModel({ ...f, plan });
    expect(strings(m.annex).join("\n")).toContain("Actual: malla 40 × 30 celdas de 10 m (archivo del usuario)");
  });
});

describe("firma de vigencia (§9.1)", () => {
  const base = (): Parameters<typeof planReportSignature>[0] => {
    const f = fixture();
    return { plan: f.plan, keys: new Map([...f.plan.periods.map((p) => [p.id, pureKey(f.plan, p.id, f.terrains.get(p.id)!, f.policy, "INCIDENCE")] as const)]),
      policy: f.policy, metric: "INCIDENCE", title: "T" };
  };
  it("es estable y cambia con el plan, las claves, la política, la métrica y el título", () => {
    const a = planReportSignature(base());
    expect(planReportSignature(base())).toBe(a);
    const b = base();
    expect(planReportSignature({ ...b, title: "Otro" })).not.toBe(a);
    expect(planReportSignature({ ...b, title: null })).not.toBe(a);
    expect(planReportSignature({ ...b, metric: "PROJECTION" })).not.toBe(a);
    expect(planReportSignature({ ...b, policy: { mediumMin: 0.31, highMin: 0.7 } })).not.toBe(a);
    expect(planReportSignature({ ...b, plan: { ...b.plan, minedThresholdM: 3 } })).not.toBe(a);
    expect(planReportSignature({ ...b, keys: new Map([...b.keys, ["P1", "otra"]]) })).not.toBe(a);
  });
});

// ---- Acción: store real, Worker simulado con el WASM real sobre terrenos pequeños ----
class FakeWorker {
  static instances: FakeWorker[] = [];
  static auto = true;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  requests: PlanWorkerRequest[] = [];
  terminated = false;
  constructor() { FakeWorker.instances.push(this); }
  postMessage(request: PlanWorkerRequest): void {
    this.requests.push(request);
    if (FakeWorker.auto) void runPlanWorkerJob(request, (message) => { if (!this.terminated) this.onmessage?.({ data: message } as MessageEvent); });
  }
  terminate(): void { this.terminated = true; }
  send(message: unknown): void { this.onmessage?.({ data: message } as MessageEvent); }
  finish(): void {
    const request = this.requests[0]!, n = request.rows * request.cols;
    for (const job of request.jobs) {
      this.send({ type: "los", runId: request.runId, radarId: job.radarId, cell_states: new Uint8Array(n).fill(5),
        quality: new Float32Array(n).fill(0.8), projection: new Float32Array(n).fill(0.8), visible_count: n, shadow_count: 0, unknown_ray_count: 0 });
    }
    this.send({ type: "done", runId: request.runId });
  }
}
function seedStore(): Plan {
  const f = fixture();
  usePlanStore.getState().clearPlan();
  usePlanStore.setState({ plan: f.plan, terrains: f.terrains, results: new Map(), selectedPeriodId: "P1", viewed: null,
    evaluation: { status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null }, terrainLoading: null,
    pendingTerrains: [], error: null, notice: null });
  return f.plan;
}
const code = async (promise: Promise<unknown>): Promise<string> => {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(PlanExportError);
  return (error as PlanExportError).code;
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function untilWorkers(n: number): Promise<void> {
  for (let i = 0; i < 400 && FakeWorker.instances.length < n; i++) await tick();
  expect(FakeWorker.instances.length).toBeGreaterThanOrEqual(n);
}

describe("preparePlanReport", () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    FakeWorker.auto = true;
    vi.stubGlobal("Worker", FakeWorker);
    useQualityPolicyStore.getState().resetPolicy();
    retainedPlanLos.clear();
  });
  afterEach(() => { vi.unstubAllGlobals(); usePlanStore.getState().clearPlan(); useQualityPolicyStore.getState().resetPolicy(); });

  it("sin plan, o con un período sin terreno, rechaza con NOT_READY y no calcula", async () => {
    usePlanStore.getState().clearPlan();
    expect(await code(preparePlanReport())).toBe("NOT_READY");
    const plan = seedStore();
    const terrains = new Map(usePlanStore.getState().terrains);
    terrains.delete("P2");
    usePlanStore.setState({ plan, terrains });
    const error = await preparePlanReport().catch((e: unknown) => e) as PlanExportError;
    expect(error.code).toBe("NOT_READY");
    expect(error.message).toBe("Falta el terreno de «+6 meses».");
    expect(FakeWorker.instances).toHaveLength(0);
  });
  it("un plan sin equipos rechaza con NOT_READY", async () => {
    seedStore();
    usePlanStore.getState().removeRadar("R1");
    usePlanStore.getState().removeRadar("R2");
    usePlanStore.getState().removeRadar("R3");
    expect(await code(preparePlanReport())).toBe("NOT_READY");
  });
  it("con un cálculo en curso rechaza con NOT_READY sin cancelarlo", async () => {
    seedStore();
    FakeWorker.auto = false;
    const running = usePlanStore.getState().evaluatePeriod("P1");
    await untilWorkers(1);
    expect(await code(preparePlanReport())).toBe("NOT_READY");
    expect(FakeWorker.instances[0]!.terminated).toBe(false);
    usePlanStore.getState().cancelEvaluation();
    await running;
  });
  it("si el cálculo no produce cifras (Worker con error) rechaza con NOT_READY", async () => {
    seedStore();
    FakeWorker.auto = false;
    const pending = preparePlanReport().catch((e: unknown) => e);
    await untilWorkers(1);
    FakeWorker.instances[0]!.send({ type: "error", runId: FakeWorker.instances[0]!.requests[0]!.runId, message: "No se pudo calcular el plan." });
    const error = await pending as PlanExportError;
    expect(error).toBeInstanceOf(PlanExportError);
    expect(error.code).toBe("NOT_READY");
    expect(error.message).toBe("No se pudo calcular el plan.");
  });
  it("calcula los períodos faltantes y genera un PDF con 3 + 5 páginas y el nombre de archivo del plan", async () => {
    seedStore();
    const { blob, filename } = await preparePlanReport({ title: "  Plan para la reunión  " });
    expect(filename).toMatch(/^plan-monitoreo-\d{4}-\d{2}-\d{2}-\d{4}\.pdf$/);
    expect(blob.type).toBe("application/pdf");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    expect(text).toContain("/Count 8");
    expect(text).toContain("Plan para la reunión");
    // Las cifras salieron de los resultados vigentes del store.
    const u = planPeriodUnion("P1")!;
    expect(text).toContain(formatPlanPct(u.usefulPct));
    expect(usePlanStore.getState().results.size).toBe(3);
    for (const id of ["P1", "P2", "P3"] as const) expect(planPeriodViews(id).length).toBe(3);
  }, 60_000);
  it("reutiliza el LOS retenido y no vuelve a lanzar Workers si todo está calculado", async () => {
    seedStore();
    await usePlanStore.getState().evaluateAll();
    const workers = FakeWorker.instances.length;
    expect(workers).toBe(3);
    await preparePlanReport();
    expect(FakeWorker.instances).toHaveLength(workers);
  }, 60_000);
  it("exporta PDF y CSV con las cifras reclasificadas usando el LOS de la evaluación anterior", async () => {
    seedStore();
    await usePlanStore.getState().evaluateAll();
    const previousKey = usePlanStore.getState().results.get("P1")!.evaluationKey;
    const previousCoverage = planPeriodUnion("P1")!.usefulPct!;
    const workers = FakeWorker.instances.length;
    expect(workers).toBe(3);

    useQualityPolicyStore.getState().setPolicy({ mediumMin: 0, highMin: 0.7 });
    const pdf = await preparePlanReport();
    const csv = await preparePlanCsv();

    expect(FakeWorker.instances).toHaveLength(workers);
    expect(usePlanStore.getState().results.get("P1")!.evaluationKey).not.toBe(previousKey);
    expect(planPeriodUnion("P1")!.usefulPct).toBeGreaterThan(previousCoverage);
    expect(pdf.blob.type).toBe("application/pdf");
    expect(pdf.blob.size).toBeGreaterThan(1000);
    expect(await csv.blob.text()).toContain("# Umbrales de clasificación,media >= 0; alta >= 0.7");
  }, 60_000);
  it("sin LOS retenido lo recalcula para los mapas y no cambia las cifras publicadas", async () => {
    seedStore();
    await usePlanStore.getState().evaluateAll();
    const before = new Map(usePlanStore.getState().results);
    retainedPlanLos.clear();
    const { blob } = await preparePlanReport();
    expect(blob.size).toBeGreaterThan(1000);
    expect(FakeWorker.instances).toHaveLength(6);
    expect(usePlanStore.getState().results).toEqual(before);
  }, 60_000);

  // ---- R5: una prueba por vía ----
  it("R5: cambiar la política durante «Generando…» lanza STALE", async () => {
    seedStore();
    FakeWorker.auto = false;
    const pending = code(preparePlanReport());
    await untilWorkers(1);
    useQualityPolicyStore.getState().setPolicy({ mediumMin: 0.35, highMin: 0.75 });
    FakeWorker.instances[0]!.finish();
    expect(await pending).toBe("STALE");
  });
  it("R5: editar una posición durante «Generando…» lanza STALE", async () => {
    seedStore();
    FakeWorker.auto = false;
    const pending = code(preparePlanReport());
    await untilWorkers(1);
    usePlanStore.getState().placeRadar("P1", "R2", { x: 200, y: 100 }, "manual");
    FakeWorker.instances[0]!.finish();
    expect(await pending).toBe("STALE");
  });
  it("R5: recalcular (cancelar o relanzar el cálculo) durante «Generando…» lanza STALE", async () => {
    seedStore();
    FakeWorker.auto = false;
    const pending = code(preparePlanReport());
    await untilWorkers(1);
    usePlanStore.getState().cancelEvaluation();
    expect(await pending).toBe("STALE");
  });
  it("R5: editar el umbral o el nombre del plan durante «Generando…» también lanza STALE", async () => {
    seedStore();
    FakeWorker.auto = false;
    const pending = code(preparePlanReport());
    await untilWorkers(1);
    usePlanStore.getState().setMinedThreshold(3);
    FakeWorker.instances[0]!.finish();
    expect(await pending).toBe("STALE");
  });
  it("R5: cambiar la política mientras se construyen los mapas (LOS recalculado) lanza STALE", async () => {
    seedStore();
    await usePlanStore.getState().evaluateAll();
    retainedPlanLos.clear();
    const before = FakeWorker.instances.length;
    FakeWorker.auto = false;
    const pending = code(preparePlanReport());
    await untilWorkers(before + 1);
    useQualityPolicyStore.getState().setPolicy({ mediumMin: 0.35, highMin: 0.75 });
    FakeWorker.instances[before]!.finish();
    expect(await pending).toBe("STALE");
  }, 60_000);
});
