import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildPlanCsv, PLAN_CSV_COLUMNS } from "./planCsv";
import { csvText } from "./exportEngine";
import { PlanExportError, preparePlanCsv } from "./planCsvAction";
import { planExportFilename } from "../report/planReport";
import type { PlanReportInput } from "../report/planReport";
import { LOSCellState } from "../types/api";
import type { LOSResponse } from "../types/api";
import type {
  Plan, PlanCoverage, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanPlacement, PlanRadar, PlanRadarId,
} from "../types/plan";
import { createPlanPeriodTerrain, planEvaluationKey as pureKey, planPeriodResult, planRadarViews } from "../utils/planCalc";
import { DEFAULT_QUALITY_POLICY } from "../utils/qualityMetrics";
import { planPeriodUnion, planPeriodViews, usePlanStore } from "../store/planStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { retainedPlanLos } from "./planEvaluation";
import { runPlanWorkerJob } from "../workers/planWorker";
import type { PlanWorkerRequest } from "../workers/planWorker";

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
function fixture(): PlanReportInput & { results: Map<PlanPeriodId, PlanPeriodResult> } {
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


const header = [
  "periodo_orden", "periodo", "fecha", "equipo", "modelo", "estado", "este_m", "norte_m", "cota_instalacion_m",
  "cota_terreno_m", "cambio_cota_m", "altura_antena_m", "instalado_en", "se_inutiliza_en", "visibilidad_pct",
  "cobertura_util_pct", "area_util_ha", "cobertura_area_pct", "cambio_desde_instalacion_pp", "tiempo_escaneo_min"];
const n2 = (n: number | null): string => (n === null ? "" : n.toFixed(2));
/** Lo que csvText hace con un nombre que empieza como una fórmula («+12 meses» sale «'+12 meses»). */
const neutral = (text: string): string => (/^[=+@\-\t\r]/.test(text) ? `'${text}` : text);
const parse = (csv: string): { comments: string[]; head: string; rows: string[][] } => {
  const lines = csv.split("\n");
  const comments = lines.filter((l) => l.startsWith("#"));
  const rest = lines.filter((l) => !l.startsWith("#") && l !== "");
  const cells = (line: string): string[] => {
    const out: string[] = [];
    let cur = "", quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (quoted) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch; }
      else if (ch === '"') quoted = true;
      else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch;
    }
    out.push(cur);
    return out;
  };
  return { comments, head: rest[0]!, rows: rest.slice(1).map(cells) };
};
const input = (): PlanReportInput => fixture();

describe("CSV del plan (puro)", () => {
  it("lleva la cabecera de comentarios de §9.2, sin ids ni épocas", () => {
    const { comments } = parse(buildPlanCsv(input()));
    expect(comments).toEqual([
      "# GeotRadarSim — Plan de monitoreo", "# Generado,2026-12-04 09:30", "# Plan,Plan sintético", "# Umbral de minado m,2",
      "# Métrica del índice,Incidencia superficial",
      "# Umbrales de clasificación,media >= 0.3; alta >= 0.7 (provisional; no certificado)"]);
  });
  it("las columnas y su orden son los de §9.2", () => {
    expect(PLAN_CSV_COLUMNS).toEqual(header);
    expect(parse(buildPlanCsv(input())).head).toBe(header.join(","));
  });
  it("una fila por período y equipo más «Red (unión)» por período, en orden", () => {
    const { rows } = parse(buildPlanCsv(input()));
    expect(rows).toHaveLength(3 * (3 + 1));
    expect(rows.map((r) => [r[0], r[3]])).toEqual([
      ["1", "Equipo 1"], ["1", "Equipo 2"], ["1", "Equipo 3"], ["1", "Red (unión)"],
      ["2", "Equipo 1"], ["2", "Equipo 2"], ["2", "Equipo 3"], ["2", "Red (unión)"],
      ["3", "Equipo 1"], ["3", "Equipo 2"], ["3", "Equipo 3"], ["3", "Red (unión)"]]);
    for (const row of rows) expect(row).toHaveLength(header.length);
  });
  it("cada fila de equipo trae las cifras de planPeriodViews con 2 decimales y punto decimal", () => {
    const f = fixture();
    const { rows } = parse(buildPlanCsv(f));
    f.plan.periods.forEach((period, pi) => {
      f.views.get(period.id)!.forEach((view, k) => {
        const row = rows[pi * 4 + k]!;
        const placement = period.placements[k]!.placement;
        expect(row[1]).toBe(neutral(period.name));
        expect(row[2]).toBe(period.date ?? "");
        expect(row[4]).toBe("GroundProbe SSR-FX");
        expect(row[5]).toBe({ OPERATIONAL: "Operativa", MINED: "Minada: reubicar", FILLED: "Cubierta por relleno: reubicar",
          NO_DATA: "Sin datos: reubicar", OUTSIDE: "Fuera del terreno: reubicar", NOT_INSTALLED: "Sin instalar" }[view.status]);
        if (placement.kind === "installed") {
          expect(row.slice(6, 12)).toEqual([n2(placement.x), n2(placement.y), n2(placement.installGroundZ), n2(view.groundZ),
            n2(view.deltaZ), String(placement.heightAboveGroundM)]);
          expect(row[12]).toBe(neutral(f.plan.periods.find((p) => p.id === placement.installedInPeriodId)!.name));
        }
        expect(row[13]).toBe(view.unusable.kind === "from" ? neutral(f.plan.periods.find((p) => p.id === (view.unusable as { periodId: string }).periodId)!.name) : "");
        expect(row.slice(14, 19)).toEqual([n2(view.coverage?.visiblePct ?? null), n2(view.coverage?.usefulPct ?? null),
          n2(view.coverage?.usefulAreaM2 == null ? null : view.coverage.usefulAreaM2 / 10000), n2(view.coverage?.areaUsefulPct ?? null),
          n2(view.usefulLossPts)]);
      });
    });
  });
  it("la reubicación del Equipo 1 y el relleno del Equipo 3 salen con sus nombres de período", () => {
    const { rows } = parse(buildPlanCsv(input()));
    const get = (period: number, radar: number) => rows[(period - 1) * 4 + radar - 1]!;
    expect(get(1, 1)[13]).toBe("'+12 meses");
    expect(get(3, 1).slice(5, 8)).toEqual(["Operativa", "300.00", "200.00"]);
    expect(get(3, 1)[12]).toBe("'+12 meses");
    expect(get(3, 3)[5]).toBe("Cubierta por relleno: reubicar");
    expect(get(3, 3)[9]).toBe("106.00");
    expect(get(3, 3)[10]).toBe("6.00");
    expect(get(3, 3)[14]).toBe("");
  });
  it("la fila «Red (unión)» trae las cifras de planPeriodUnion y deja vacío lo propio del equipo", () => {
    const f = fixture();
    const { rows } = parse(buildPlanCsv(f));
    f.plan.periods.forEach((period, pi) => {
      const u = f.unions.get(period.id)!;
      const row = rows[pi * 4 + 3]!;
      expect(row.slice(4, 14)).toEqual(Array(10).fill(""));
      expect(row.slice(14, 19)).toEqual([n2(u.visiblePct), n2(u.usefulPct), n2(u.usefulAreaM2! / 10000), n2(u.areaUsefulPct), ""]);
      expect(row[19]).toBe("");
    });
  });
  it("un equipo sin instalar sale con su estado y sin coordenadas ni cifras", () => {
    const f = fixture();
    const plan: Plan = { ...f.plan, periods: f.plan.periods.map((p, i) => (i === 0 ? { ...p, placements: p.placements.map((e, k) => (k === 1 ? { radarId: e.radarId, placement: { kind: "not_installed" as const } } : e)) } : p)) };
    const views = new Map(f.views);
    views.set("P1", f.views.get("P1")!.map((v, k) => (k === 1 ? { ...v, status: "NOT_INSTALLED" as const, groundZ: null, deltaZ: null, coverage: null, usefulLossPts: null, unusable: { kind: "never" as const } } : v)));
    const { rows } = parse(buildPlanCsv({ ...f, plan, views }));
    expect(rows[1]!.slice(3)).toEqual(["Equipo 2", "GroundProbe SSR-FX", "Sin instalar", "", "", "", "", "", "", "", "", "", "", "", "", "", ""]);
  });
  it("el tiempo de escaneo sale de params.scan cuando existe", () => {
    const f = fixture();
    const scan = { timeMin: 4.5, factorySweepDeg: 360, overridden: false } as unknown as PlanRadar["params"]["scan"];
    const plan: Plan = { ...f.plan, radars: f.plan.radars.map((r, i) => (i === 0 ? { ...r, params: { ...r.params, scan } } : r)) };
    const { rows } = parse(buildPlanCsv({ ...f, plan }));
    expect(rows[0]![19]).toBe("4.5");
    expect(rows[1]![19]).toBe("");
  });
  it("neutraliza fórmulas y comillas con csvText en el nombre del plan, de los períodos y del modelo", () => {
    const f = fixture();
    const plan: Plan = { ...f.plan, name: "=1+1,\"x\"", periods: f.plan.periods.map((p, i) => (i === 0 ? { ...p, name: "-Fase; @1" } : p)),
      radars: f.plan.radars.map((r, i) => (i === 0 ? { ...r, params: { ...r.params, modelName: "+Modelo, A" } } : r)) };
    const csv = buildPlanCsv({ ...f, plan });
    expect(csv).toContain(`# Plan,${csvText("=1+1,\"x\"")}`);
    expect(csv).toContain(csvText("-Fase; @1"));
    expect(csv).toContain(csvText("+Modelo, A"));
    expect(csvText("=1+1")).toBe("\"'=1+1\"");
    expect(parse(csv).rows[0]![1]).toBe("'-Fase; @1");
  });
  it("R6: las cifras no finitas salen como celdas vacías, nunca NaN ni Infinity", () => {
    const f = fixture();
    const views = new Map(f.views);
    views.set("P1", f.views.get("P1")!.map((v, i) => (i === 0 ? { ...v, groundZ: Number.NaN, deltaZ: Infinity, usefulLossPts: -Infinity,
      coverage: { visiblePct: Number.NaN, usefulPct: Infinity, usefulAreaM2: -Infinity, areaUsefulPct: Number.NaN } } : v)));
    const unions = new Map(f.unions);
    unions.set("P1", { visiblePct: Number.NaN, usefulPct: Infinity, usefulAreaM2: Number.NaN, areaUsefulPct: Number.NaN });
    const csv = buildPlanCsv({ ...f, views, unions });
    expect(csv).not.toMatch(/NaN|Infinity|undefined|null/);
    const { rows } = parse(csv);
    expect(rows[0]!.slice(9, 11)).toEqual(["", ""]);
    expect(rows[0]!.slice(14, 19)).toEqual(Array(5).fill(""));
    expect(rows[3]!.slice(14, 19)).toEqual(Array(5).fill(""));
  });
  it("R12: ninguna celda ni comentario contiene nombres, ids ni «R#»", () => {
    const csv = buildPlanCsv(input());
    expect(csv).not.toMatch(/dtm-|los-job-|import-|stl-|sample-pit|plan-|\.stl|\.dxf|\bR\d\b|plan-test/i);
    expect(csv).not.toMatch(/terrain_id|epoch|época/i);
  });
  it("el nombre de archivo es plan-monitoreo-AAAA-MM-DD-HHMM.csv", () => {
    expect(planExportFilename(new Date(2026, 11, 4, 9, 30), "csv")).toBe("plan-monitoreo-2026-12-04-0930.csv");
  });
});

// ---- Acción sobre el store real ----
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
function seedStore(): void {
  const f = fixture();
  usePlanStore.getState().clearPlan();
  usePlanStore.setState({ plan: f.plan, terrains: f.terrains, results: new Map(), selectedPeriodId: "P1", viewed: null,
    evaluation: { status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null }, terrainLoading: null,
    pendingTerrains: [], error: null, notice: null });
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

describe("preparePlanCsv", () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    FakeWorker.auto = true;
    vi.stubGlobal("Worker", FakeWorker);
    useQualityPolicyStore.getState().resetPolicy();
    retainedPlanLos.clear();
  });
  afterEach(() => { vi.unstubAllGlobals(); usePlanStore.getState().clearPlan(); useQualityPolicyStore.getState().resetPolicy(); });

  it("sin plan o con un período sin terreno rechaza con NOT_READY (R6) y no calcula", async () => {
    usePlanStore.getState().clearPlan();
    expect(await code(preparePlanCsv())).toBe("NOT_READY");
    seedStore();
    const terrains = new Map(usePlanStore.getState().terrains);
    terrains.delete("P3");
    usePlanStore.setState({ terrains });
    const error = await preparePlanCsv().catch((e: unknown) => e) as PlanExportError;
    expect(error.code).toBe("NOT_READY");
    expect(error.message).toBe("Falta el terreno de «+12 meses».");
    expect(FakeWorker.instances).toHaveLength(0);
  });
  it("calcula lo que falta y entrega un CSV cuyas cifras son las de planPeriodViews y planPeriodUnion", async () => {
    seedStore();
    const { blob, filename } = await preparePlanCsv();
    expect(filename).toMatch(/^plan-monitoreo-\d{4}-\d{2}-\d{2}-\d{4}\.csv$/);
    expect(blob.type).toBe("text/csv;charset=utf-8;");
    const csv = await blob.text();
    const { rows, comments } = parse(csv);
    expect(comments[2]).toBe("# Plan,Plan sintético");
    expect(rows).toHaveLength(12);
    const plan = usePlanStore.getState().plan!;
    plan.periods.forEach((period, pi) => {
      planPeriodViews(period.id).forEach((view, k) => {
        const row = rows[pi * 4 + k]!;
        expect(row[16]).toBe(n2(view.coverage?.usefulPct ?? null));
        expect(row[14]).toBe(n2(view.coverage?.visiblePct ?? null));
        expect(row[18]).toBe(n2(view.usefulLossPts));
      });
      const union = planPeriodUnion(period.id)!;
      expect(rows[pi * 4 + 3]!.slice(14, 18)).toEqual([n2(union.visiblePct), n2(union.usefulPct), n2(union.usefulAreaM2! / 10000), n2(union.areaUsefulPct)]);
    });
    expect(usePlanStore.getState().results.size).toBe(3);
  }, 60_000);
  it("no vuelve a calcular si todo está vigente", async () => {
    seedStore();
    await usePlanStore.getState().evaluateAll();
    const workers = FakeWorker.instances.length;
    await preparePlanCsv();
    expect(FakeWorker.instances).toHaveLength(workers);
  }, 60_000);

  // ---- R5: una prueba por vía ----
  it("R5: cambiar la política durante «Generando…» lanza STALE", async () => {
    seedStore();
    FakeWorker.auto = false;
    const pending = code(preparePlanCsv());
    await untilWorkers(1);
    useQualityPolicyStore.getState().setPolicy({ mediumMin: 0.35, highMin: 0.75 });
    FakeWorker.instances[0]!.finish();
    expect(await pending).toBe("STALE");
  });
  it("R5: editar una posición durante «Generando…» lanza STALE", async () => {
    seedStore();
    FakeWorker.auto = false;
    const pending = code(preparePlanCsv());
    await untilWorkers(1);
    usePlanStore.getState().placeRadar("P1", "R2", { x: 200, y: 100 }, "manual");
    FakeWorker.instances[0]!.finish();
    expect(await pending).toBe("STALE");
  });
  it("R5: recalcular durante «Generando…» lanza STALE", async () => {
    seedStore();
    FakeWorker.auto = false;
    const pending = code(preparePlanCsv());
    await untilWorkers(1);
    usePlanStore.getState().cancelEvaluation();
    expect(await pending).toBe("STALE");
  });
  it("R5: un cambio de nombre del plan o de un período durante «Generando…» lanza STALE", async () => {
    seedStore();
    FakeWorker.auto = false;
    const pending = code(preparePlanCsv());
    await untilWorkers(1);
    usePlanStore.getState().renamePeriod("P2", "Otro");
    // El nombre no cambia la clave de evaluación: el cálculo sigue y, al terminar, la firma ya no coincide.
    for (let i = 0; i < 3; i++) { await untilWorkers(i + 1); FakeWorker.instances[i]!.finish(); }
    expect(await pending).toBe("STALE");
  });
});
