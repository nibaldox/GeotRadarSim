/**
 * Modelo de la carta Gantt del PDF del plan (DESIGN §3, §4 y §8.1): escala, fotos, barras, hitos y su coincidencia con
 * «Qué pasa y cuándo». Datos sintéticos.
 */
import { describe, expect, it } from "vitest";
import { buildPlanGantt } from "./planGantt";
import type {
  PlanGanttInput, PlanGanttMilestoneKind, PlanGanttStep, PlanReportGanttBar, PlanReportGanttMilestone,
} from "./planGantt";
import { buildPlanReportModel, formatPlanCoord } from "./planReport";
import type { PlanReportInput } from "./planReport";
import { LOSCellState } from "../types/api";
import type { LOSResponse } from "../types/api";
import type {
  Plan, PlanCoverage, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanPlacement, PlanRadar, PlanRadarId,
} from "../types/plan";
import {
  createPlanPeriodTerrain, planEvaluationKey as pureKey, planPeriodResult, planRadarViews,
} from "../utils/planCalc";
import { DEFAULT_QUALITY_POLICY } from "../utils/qualityMetrics";

// ---- Pasos a mano ----

type Spec = readonly [installed: boolean, operational: boolean, milestone: PlanGanttMilestoneKind | null];
const step = ([installed, operational, milestone]: Spec): PlanGanttStep => ({ installed, operational, milestone });
const INSTALL: Spec = [true, true, "install"];
const KEEP: Spec = [true, true, null];
const RELOCATE: Spec = [true, true, "relocate"];
const RETIRE: Spec = [false, false, "retire"];
const OUT: Spec = [false, false, null];
const PENDING: Spec = [true, false, "pending"];
const STILL_BAD: Spec = [true, false, null];

function input(dates: readonly (string | null)[], ...radars: readonly (readonly Spec[])[]): PlanGanttInput {
  return {
    periods: dates.map((date, i) => ({ name: `P${i + 1}`, date })),
    radars: radars.map((specs, k) => ({ label: `Equipo ${k + 1}`, color: `#00000${k}`, steps: specs.map(step) })),
  };
}
/** Las columnas de siempre de barras e hitos, sin `where`, `statusText` ni `reason` (tienen sus propias pruebas). */
const plainBars = (bars: readonly PlanReportGanttBar[]) =>
  bars.map(({ from, to, position, muted }) => ({ from, to, position, muted }));
const plainMarks = (marks: readonly PlanReportGanttMilestone[]) => marks.map(({ photo, kind }) => ({ photo, kind }));
const undated = (n: number): (string | null)[] => Array.from({ length: n }, () => null);

describe("escala del eje", () => {
  it("con todas las fechas válidas y crecientes es a escala de tiempo, con `at` exactos por días", () => {
    // 2026-12-01 → 2027-03-01 son 90 días; → 2027-06-01 son 182.
    const gantt = buildPlanGantt(input(["2026-12-01", "2027-03-01", "2027-06-01"], [INSTALL, KEEP, KEEP]));
    expect(gantt.scale).toBe("dates");
    expect(gantt.photos.map((p) => p.at)).toEqual([0, 90 / 182, 1]);
    expect(gantt.photos.map((p) => p.name)).toEqual(["P1", "P2", "P3"]);
    expect(gantt.note).toBe(
      "Escala de tiempo según las fechas de los períodos, del 1 de diciembre de 2026 al 1 de junio de 2027.",
    );
  });

  it("el mes de 28, 30 y 31 días cuenta por días, no por meses", () => {
    const gantt = buildPlanGantt(input(["2027-02-01", "2027-03-01", "2027-04-01"], [INSTALL, KEEP, KEEP]));
    expect(gantt.photos.map((p) => p.at)).toEqual([0, 28 / 59, 1]);
  });

  const NOTE_UNIFORM =
    "Faltan fechas o no van en orden: los períodos se dibujan a igual distancia, no a escala de tiempo.";
  const specs: readonly Spec[] = [INSTALL, KEEP, KEEP];

  it("una fecha faltante pasa a igual distancia, con su nota, y conserva las fechas que sí hay", () => {
    const gantt = buildPlanGantt(input(["2026-12-01", null, "2027-06-01"], specs));
    expect(gantt.scale).toBe("uniform");
    expect(gantt.photos.map((p) => p.at)).toEqual([0, 0.5, 1]);
    expect(gantt.photos.map((p) => p.dateText)).toEqual(["1 dic 2026", null, "1 jun 2027"]);
    expect(gantt.note).toBe(NOTE_UNIFORM);
    expect(gantt.years).toEqual([]);
  });

  it("una fecha repetida pasa a igual distancia (sin dividir entre cero)", () => {
    const gantt = buildPlanGantt(input(["2026-12-01", "2026-12-01", "2026-12-01"], specs));
    expect(gantt.scale).toBe("uniform");
    expect(gantt.photos.map((p) => p.at)).toEqual([0, 0.5, 1]);
    expect(gantt.note).toBe(NOTE_UNIFORM);
    for (const photo of gantt.photos) expect(Number.isFinite(photo.at)).toBe(true);
  });

  it("una fecha repetida solo entre dos períodos vecinos también", () => {
    const gantt = buildPlanGantt(input(["2026-12-01", "2027-03-01", "2027-03-01"], specs));
    expect(gantt.scale).toBe("uniform");
  });

  it("una fecha desordenada pasa a igual distancia", () => {
    const gantt = buildPlanGantt(input(["2027-06-01", "2026-12-01", "2027-09-01"], specs));
    expect(gantt.scale).toBe("uniform");
    expect(gantt.note).toBe(NOTE_UNIFORM);
    expect(gantt.photos.map((p) => p.dateText)).toEqual(["1 jun 2027", "1 dic 2026", "1 sep 2027"]);
  });

  it("una fecha con formato válido pero inexistente cuenta como ausente", () => {
    for (const bad of ["2027-02-31", "2027-13-01", "2027-00-10", "27-03-01", "2027-3-1", "no es fecha"]) {
      const gantt = buildPlanGantt(input(["2026-12-01", bad, "2028-01-01"], specs));
      expect(gantt.scale, bad).toBe("uniform");
      expect(gantt.photos[1]!.dateText, bad).toBeNull();
    }
  });

  it("con un solo período: nota propia, `at` 0 y sin años", () => {
    const gantt = buildPlanGantt(input(["2026-12-01"], [INSTALL]));
    expect(gantt.scale).toBe("uniform");
    expect(gantt.photos).toEqual([{ name: "P1", dateText: "1 dic 2026", at: 0 }]);
    expect(gantt.note).toBe(
      "El plan tiene un solo período: la carta Gantt necesita al menos dos para dibujar tramos.",
    );
    expect(gantt.years).toEqual([]);
    expect(gantt.rows[0]!.bars).toEqual([]);
    expect(plainMarks(gantt.rows[0]!.milestones)).toEqual([{ photo: 0, kind: "install" }]);
  });

  it("sin fechas, los períodos van a igual distancia: i / (n − 1)", () => {
    const gantt = buildPlanGantt(input(undated(5), [INSTALL, KEEP, KEEP, KEEP, KEEP]));
    expect(gantt.photos.map((p) => p.at)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(gantt.photos.map((p) => p.dateText)).toEqual([null, null, null, null, null]);
  });
});

describe("años del eje", () => {
  const specs: readonly Spec[] = [INSTALL, KEEP, KEEP];

  it("solo los 1 de enero que caen estrictamente dentro del intervalo", () => {
    // Los extremos 2027-01-01 y 2029-06-01: el 1 de enero de 2027 es el primer día y no cuenta.
    const gantt = buildPlanGantt(input(["2027-01-01", "2028-03-01", "2029-06-01"], specs));
    // 2027-01-01 → 2028-01-01 son 365 días; → 2029-01-01 son 731; → 2029-06-01 son 882.
    expect(gantt.years).toEqual([
      { at: 365 / 882, label: "2028" },
      { at: 731 / 882, label: "2029" },
    ]);
  });

  it("un 1 de enero que coincide con el último día tampoco cuenta", () => {
    const gantt = buildPlanGantt(input(["2027-06-01", "2028-03-01", "2029-01-01"], specs));
    // 2027-06-01 → 2028-01-01 son 214 días; → 2029-01-01 son 580.
    expect(gantt.years).toEqual([{ at: 214 / 580, label: "2028" }]);
  });

  it("dentro de un mismo año no hay etiquetas", () => {
    expect(buildPlanGantt(input(["2027-02-01", "2027-05-01", "2027-11-01"], specs)).years).toEqual([]);
  });

  it("el quinquenio de ejemplo marca 2027 a 2031", () => {
    const dates = ["2026-12-01", "2027-03-01", "2027-06-01", "2027-09-01", "2027-12-01", "2028-12-01", "2029-12-01",
      "2030-12-01", "2031-12-01"];
    const gantt = buildPlanGantt(input(dates, [INSTALL, KEEP, KEEP, KEEP, KEEP, KEEP, KEEP, KEEP, KEEP]));
    expect(gantt.years.map((y) => y.label)).toEqual(["2027", "2028", "2029", "2030", "2031"]);
    for (const year of gantt.years) expect(year.at).toBeGreaterThan(0);
    for (const year of gantt.years) expect(year.at).toBeLessThan(1);
  });
});

describe("barras", () => {
  it("los tramos contiguos con la misma posición y estado se funden en una barra", () => {
    const row = buildPlanGantt(input(undated(5), [INSTALL, KEEP, KEEP, KEEP, KEEP])).rows[0]!;
    expect(plainBars(row.bars)).toEqual([{ from: 0, to: 4, position: 1, muted: false }]);
  });

  it("el tramo que empieza en una foto no operativa se dibuja tenue, desde esa foto", () => {
    const row = buildPlanGantt(input(undated(5), [INSTALL, KEEP, PENDING, STILL_BAD, STILL_BAD])).rows[0]!;
    expect(plainBars(row.bars)).toEqual([
      { from: 0, to: 2, position: 1, muted: false },
      { from: 2, to: 4, position: 1, muted: true },
    ]);
    expect(plainMarks(row.milestones)).toEqual([{ photo: 0, kind: "install" }, { photo: 2, kind: "pending" }]);
  });

  it("la barra que parte de una foto operativa hacia una no operativa sigue normal", () => {
    const row = buildPlanGantt(input(undated(3), [INSTALL, PENDING, STILL_BAD])).rows[0]!;
    expect(plainBars(row.bars)).toEqual([
      { from: 0, to: 1, position: 1, muted: false },
      { from: 1, to: 2, position: 1, muted: true },
    ]);
  });

  it("la posición sube con cada reubicación y con una reinstalación tras un retiro", () => {
    const row = buildPlanGantt(input(undated(6), [INSTALL, KEEP, RELOCATE, RETIRE, INSTALL, KEEP])).rows[0]!;
    expect(plainBars(row.bars)).toEqual([
      { from: 0, to: 2, position: 1, muted: false },
      { from: 2, to: 3, position: 2, muted: false },
      { from: 4, to: 5, position: 3, muted: false },
    ]);
    expect(plainMarks(row.milestones)).toEqual([
      { photo: 0, kind: "install" }, { photo: 2, kind: "relocate" }, { photo: 3, kind: "retire" },
      { photo: 4, kind: "install" },
    ]);
  });

  it("dos posiciones distintas no se funden aunque se toquen en una foto", () => {
    const row = buildPlanGantt(input(undated(4), [INSTALL, RELOCATE, KEEP, KEEP])).rows[0]!;
    expect(row.bars.map((b) => [b.from, b.to, b.position])).toEqual([[0, 1, 1], [1, 3, 2]]);
  });

  it("un equipo sin instalar no tiene barras ni hitos", () => {
    const row = buildPlanGantt(input(undated(3), [OUT, OUT, OUT])).rows[0]!;
    expect(row.bars).toEqual([]);
    expect(row.milestones).toEqual([]);
  });

  it("un paso instalado sin `install` ni `relocate` previos abre la «Posición 1»", () => {
    const row = buildPlanGantt(input(undated(3), [KEEP, KEEP, KEEP])).rows[0]!;
    expect(plainBars(row.bars)).toEqual([{ from: 0, to: 2, position: 1, muted: false }]);
    expect(row.milestones).toEqual([]);
  });

  it("la posición sin hito previo, tras un retiro, sigue la cuenta vigente", () => {
    const row = buildPlanGantt(input(undated(5), [INSTALL, RETIRE, KEEP, KEEP, KEEP])).rows[0]!;
    expect(row.bars.map((b) => [b.from, b.to, b.position])).toEqual([[0, 1, 1], [2, 4, 1]]);
  });

  it("cada equipo lleva su etiqueta y su color, en el orden del plan", () => {
    const gantt = buildPlanGantt(input(undated(2), [INSTALL, KEEP], [OUT, INSTALL]));
    expect(gantt.rows.map((r) => [r.label, r.color])).toEqual([["Equipo 1", "#000000"], ["Equipo 2", "#000001"]]);
  });

  it("rechaza un equipo cuyos pasos no son uno por período", () => {
    expect(() => buildPlanGantt(input(undated(3), [INSTALL, KEEP]))).toThrow(RangeError);
  });
});

describe("fecha corta", () => {
  it("usa las 12 abreviaturas de la tabla propia", () => {
    const dates = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}-${i + 10}`);
    const gantt = buildPlanGantt(input(dates, Array.from({ length: 12 }, () => KEEP)));
    expect(gantt.photos.map((p) => p.dateText)).toEqual([
      "10 ene 2026", "11 feb 2026", "12 mar 2026", "13 abr 2026", "14 may 2026", "15 jun 2026",
      "16 jul 2026", "17 ago 2026", "18 sep 2026", "19 oct 2026", "20 nov 2026", "21 dic 2026",
    ]);
  });

  it("el día va sin cero a la izquierda", () => {
    const gantt = buildPlanGantt(input(["2026-12-01", "2026-12-09"], [INSTALL, KEEP]));
    expect(gantt.photos.map((p) => p.dateText)).toEqual(["1 dic 2026", "9 dic 2026"]);
  });
});

// ---- Los hitos son los eventos de «Qué pasa y cuándo» ----

const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const PARAMS: PlanRadar["params"] = {
  modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES, scan: null,
  effective: { min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60,
    h_beam_width_deg: 150, scan_pattern: "RAR", azimuth_range_deg: [-75, 75] },
};
const ROWS = 30;
const COLS = 40;
const RES = 10;
const MINED_UP_TO = 120;

function terrain(id: PlanPeriodId, epoch: number, mined: boolean): PlanPeriodTerrain {
  const grid = Array.from({ length: ROWS }, (_, r) => Array.from({ length: COLS }, (_, c) => {
    const inside = c * RES <= MINED_UP_TO && r * RES <= MINED_UP_TO;
    return 100 + (mined && inside ? -6 : 0);
  }));
  const ref = {
    format: "SAMPLE" as const, sampleAsset: "base" as const, fileSha256: "a".repeat(64), fileBytes: 8, resolution: RES,
    rows: ROWS, cols: COLS, gridSha256: `${epoch}`.repeat(64).slice(0, 64),
    bounds: { min_x: 0, min_y: 0, max_x: (COLS - 1) * RES, max_y: (ROWS - 1) * RES, min_z: 90, max_z: 110 },
  };
  return createPlanPeriodTerrain(grid, ref, { terrain_id: `plan-test-${id}`, epoch });
}

function placeAt(x: number, y: number, period: PlanPeriodId, source: "manual" | "copied" = "manual"): PlanPlacement {
  return {
    kind: "installed", x, y, heightAboveGroundM: 2, installGroundZ: 100, installedInPeriodId: period, azCenterDeg: null,
    source,
  };
}

function visibleLos(): LOSResponse {
  const n = ROWS * COLS;
  const states = new Uint8Array(n).fill(LOSCellState.VISIBLE);
  return { shadow_grid: [], cell_states: states, grid_rows: ROWS, grid_cols: COLS, resolution: RES,
    coverage_polygon: [], coverage_pct: 100, completeness_pct: 100, visible_area_m2: n * RES * RES, shadow_zones: [],
    flat_quality_grid: new Float32Array(n).fill(0.5), flat_projection_grid: new Float32Array(n).fill(0.5),
    quality_model: "geometric-v2" };
}

const DATES = ["2026-12-01", "2027-03-01", "2027-06-01", "2027-09-01"];

/**
 * Cuatro períodos y cuatro equipos. En el último período el terreno se mina en la esquina (0–120 m):
 * el equipo 1 (50, 50) se reubica; el equipo 2 (80, 80) se queda y queda minado (pendiente); el equipo 3 se retira.
 * El equipo 4 se instala recién en el período 2.
 */
function fixture(): PlanReportInput {
  const ids: PlanPeriodId[] = ["P1", "P2", "P3", "P4"];
  const terrains = new Map(ids.map((id, i) => [id, terrain(id, i + 1, i === 3)] as const));
  const radars: PlanRadar[] = [1, 2, 3, 4].map((number) => ({
    id: `R${number}` as PlanRadarId, number, color: ["#ff4444", "#4488ff", "#33aa55", "#aa33aa"][number - 1]!,
    params: PARAMS,
  }));
  const layout: readonly (readonly PlanPlacement[])[] = [
    [placeAt(50, 50, "P1"), placeAt(50, 50, "P1", "copied"), placeAt(50, 50, "P1", "copied"), placeAt(300, 200, "P4")],
    [placeAt(80, 80, "P1"), placeAt(80, 80, "P1", "copied"), placeAt(80, 80, "P1", "copied"),
      placeAt(80, 80, "P1", "copied")],
    [placeAt(250, 150, "P1"), placeAt(250, 150, "P1", "copied"), placeAt(250, 150, "P1", "copied"),
      { kind: "not_installed" }],
    [{ kind: "not_installed" }, placeAt(200, 200, "P2"), placeAt(200, 200, "P2", "copied"),
      placeAt(200, 200, "P2", "copied")],
  ];
  const plan: Plan = {
    name: "Plan sintético", minedThresholdM: 2, radars, nextPeriodNumber: 5, nextRadarNumber: 5,
    periods: ids.map((id, i) => ({
      id, name: ["Actual", "T1", "T2", "T3"][i]!, date: DATES[i]!, terrainRef: terrains.get(id)!.ref, areas: [],
      placements: radars.map((radar, k) => ({ radarId: radar.id, placement: layout[k]![i]! })),
    })),
  };
  const policy = { ...DEFAULT_QUALITY_POLICY };
  const keys = new Map(ids.map((id) => [id, pureKey(plan, id, terrains.get(id)!, policy, "INCIDENCE")] as const));
  const los = new Map<PlanPeriodId, Map<PlanRadarId, LOSResponse>>();
  const results = new Map<PlanPeriodId, PlanPeriodResult>();
  for (const [i, id] of ids.entries()) {
    const perRadar = new Map<PlanRadarId, LOSResponse>();
    const views = planRadarViews(plan, id, terrains, new Map(), keys);
    for (const [k, radar] of radars.entries()) {
      const operational = layout[k]![i]!.kind === "installed" && views[k]!.status === "OPERATIONAL";
      if (operational) perRadar.set(radar.id, visibleLos());
    }
    los.set(id, perRadar);
    results.set(id, planPeriodResult(plan, id, terrains, perRadar, new Map(), policy, "INCIDENCE"));
  }
  const views = new Map(ids.map((id) => [id, planRadarViews(plan, id, terrains, results, keys)] as const));
  const unions = new Map<PlanPeriodId, PlanCoverage | null>(ids.map((id) => [id, results.get(id)!.union] as const));
  const now = new Date(2026, 11, 4);
  return { plan, terrains, views, unions, los, policy, metric: "INCIDENCE", title: plan.name, now };
}

const EVENT_KINDS: readonly (readonly [PlanGanttMilestoneKind, RegExp])[] = [
  ["install", /^(Equipo \d+): instalar en «(.+?)» →/],
  ["relocate", /^(Equipo \d+): reubicar antes de «(.+?)» \(/],
  ["retire", /^(Equipo \d+): retirar en «(.+?)»$/],
  ["pending", /^(Equipo \d+): .+ en «(.+?)»; falta planificar su reubicación$/],
];

/** `Equipo n|período|tipo` de cada evento de «Qué pasa y cuándo». */
function eventKeys(events: readonly string[]): string[] {
  return events.map((event) => {
    for (const [kind, pattern] of EVENT_KINDS) {
      const match = pattern.exec(event);
      if (match) return `${match[1]}|${match[2]}|${kind}`;
    }
    throw new Error(`Evento sin clasificar: ${event}`);
  });
}

describe("coincidencia con «Qué pasa y cuándo»", () => {
  const model = buildPlanReportModel(fixture());

  it("el plan de la prueba tiene un evento de cada tipo", () => {
    const kinds = new Set(eventKeys(model.timeline.events).map((key) => key.split("|")[2]));
    expect([...kinds].sort()).toEqual(["install", "pending", "relocate", "retire"]);
  });

  it("los hitos son los eventos: mismo equipo, mismo período y mismo tipo", () => {
    const names = model.gantt.photos.map((p) => p.name);
    const milestones = model.gantt.rows.flatMap((row) =>
      row.milestones.map((m) => `${row.label}|${names[m.photo]}|${m.kind}`));
    expect(milestones.sort()).toEqual(eventKeys(model.timeline.events).sort());
  });

  it("el conteo por tipo es el de los eventos", () => {
    const count = (kinds: readonly string[], kind: string): number => kinds.filter((k) => k === kind).length;
    const fromEvents = eventKeys(model.timeline.events).map((key) => key.split("|")[2]!);
    const fromGantt = model.gantt.rows.flatMap((row) => row.milestones.map((m) => m.kind));
    for (const kind of ["install", "relocate", "retire", "pending"]) {
      expect(count(fromGantt, kind), kind).toBe(count(fromEvents, kind));
    }
    expect(count(fromGantt, "pending")).toBe(1);
  });

  it("el modelo trae la Gantt con las etiquetas «Equipo n», los colores del plan y 5 páginas fijas", () => {
    expect(model.gantt.rows.map((r) => [r.label, r.color])).toEqual([
      ["Equipo 1", "#ff4444"], ["Equipo 2", "#4488ff"], ["Equipo 3", "#33aa55"], ["Equipo 4", "#aa33aa"],
    ]);
    expect(model.gantt.photos.map((p) => p.name)).toEqual(["Actual", "T1", "T2", "T3"]);
    expect(model.pageCount).toBe(model.periods.length + 5);
  });

  it("el pendiente de la última foto no abre un tramo: no hay foto siguiente", () => {
    const row = model.gantt.rows[1]!;
    expect(plainBars(row.bars)).toEqual([{ from: 0, to: 3, position: 1, muted: false }]);
    expect(row.milestones.map((m) => [m.photo, m.kind])).toEqual([[0, "install"], [3, "pending"]]);
  });

  it("la reubicación de la última foto es un hito y el tramo anterior sigue en la posición 1", () => {
    const row = model.gantt.rows[0]!;
    expect(row.bars.map((b) => [b.from, b.to, b.position, b.muted])).toEqual([[0, 3, 1, false]]);
    expect(row.milestones.map((m) => [m.photo, m.kind])).toEqual([[0, "install"], [3, "relocate"]]);
  });
});

// ---- Plan real con un terreno distinto por período: dos períodos sin servir, tramo tenue, equipo sin instalar ----

interface Zone {
  readonly kind: "mined" | "filled" | "nodata";
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}
interface Ground {
  readonly rows: number;
  readonly cols: number;
  readonly zones: readonly Zone[];
}
const BASE_Z = 100;
const WHOLE: Ground = { rows: 30, cols: 40, zones: [] };
/** Chico: minada en 0–100 × 0–100, rellenada en 200–290 × 0–100 y sin datos en 150–170 × 150–170. */
const SMALL_BAD: Ground = {
  rows: 20, cols: 30,
  zones: [
    { kind: "mined", x0: 0, y0: 0, x1: 100, y1: 100 },
    { kind: "filled", x0: 200, y0: 0, x1: 290, y1: 100 },
    { kind: "nodata", x0: 150, y0: 150, x1: 170, y1: 170 },
  ],
};
const SMALL_MINED: Ground = { rows: 20, cols: 30, zones: [{ kind: "mined", x0: 0, y0: 0, x1: 100, y1: 100 }] };
const WHOLE_MINED_EAST: Ground = { rows: 30, cols: 40, zones: [{ kind: "mined", x0: 200, y0: 100, x1: 290, y1: 190 }] };
const REAL_NAMES = ["Actual", "T1", "T2", "T3", "Año 1", "Año 2"];
const REAL_DATES = ["2026-12-01", "2027-03-01", "2027-06-01", "2027-09-01", "2027-12-01", "2028-12-01"];
const REAL_GROUNDS = [WHOLE, WHOLE, WHOLE, SMALL_BAD, SMALL_MINED, WHOLE_MINED_EAST];
const NOT_INSTALLED: PlanPlacement = { kind: "not_installed" };

function groundTerrain(id: PlanPeriodId, epoch: number, ground: Ground): PlanPeriodTerrain {
  const grid = Array.from({ length: ground.rows }, (_, r) => Array.from({ length: ground.cols }, (_, c) => {
    let z = BASE_Z;
    for (const zone of ground.zones) {
      const x = c * RES;
      const y = r * RES;
      if (x < zone.x0 || x > zone.x1 || y < zone.y0 || y > zone.y1) continue;
      if (zone.kind === "nodata") z = Number.NaN;
      else z += zone.kind === "mined" ? -6 : 6;
    }
    return z;
  }));
  const ref = {
    format: "SAMPLE" as const, sampleAsset: "base" as const, fileSha256: "a".repeat(64), fileBytes: 8, resolution: RES,
    rows: ground.rows, cols: ground.cols, gridSha256: `${epoch}`.repeat(64).slice(0, 64),
    bounds: {
      min_x: 0, min_y: 0, max_x: (ground.cols - 1) * RES, max_y: (ground.rows - 1) * RES, min_z: 90, max_z: 110,
    },
  };
  return createPlanPeriodTerrain(grid, ref, { terrain_id: `plan-real-${id}`, epoch });
}

function visibleFor(ground: Ground): LOSResponse {
  const n = ground.rows * ground.cols;
  const states = new Uint8Array(n).fill(LOSCellState.VISIBLE);
  return { shadow_grid: [], cell_states: states, grid_rows: ground.rows, grid_cols: ground.cols, resolution: RES,
    coverage_polygon: [], coverage_pct: 100, completeness_pct: 100, visible_area_m2: n * RES * RES, shadow_zones: [],
    flat_quality_grid: new Float32Array(n).fill(0.5), flat_projection_grid: new Float32Array(n).fill(0.5),
    quality_model: "geometric-v2" };
}

/** Un plan completo (terrenos, vistas, uniones y LOS falsos) por `buildPlanReportModel`; `placements[k][i]`. */
function realInput(placements: readonly (readonly PlanPlacement[])[]): PlanReportInput {
  const ids: PlanPeriodId[] = REAL_NAMES.map((_, i) => `P${i + 1}` as PlanPeriodId);
  const terrains = new Map(ids.map((id, i) => [id, groundTerrain(id, i + 1, REAL_GROUNDS[i]!)] as const));
  const radars: PlanRadar[] = placements.map((_, k) => ({
    id: `R${k + 1}` as PlanRadarId, number: k + 1, color: ["#ff4444", "#44aaff", "#44ff88"][k % 3]!, params: PARAMS,
  }));
  const plan: Plan = {
    name: "Plan sintético", minedThresholdM: 2, radars, nextPeriodNumber: 7, nextRadarNumber: placements.length + 1,
    periods: ids.map((id, i) => ({
      id, name: REAL_NAMES[i]!, date: REAL_DATES[i]!, terrainRef: terrains.get(id)!.ref, areas: [],
      placements: radars.map((radar, k) => ({ radarId: radar.id, placement: placements[k]![i]! })),
    })),
  };
  const policy = { ...DEFAULT_QUALITY_POLICY };
  const keys = new Map(ids.map((id) => [id, pureKey(plan, id, terrains.get(id)!, policy, "INCIDENCE")] as const));
  const los = new Map<PlanPeriodId, Map<PlanRadarId, LOSResponse>>();
  const results = new Map<PlanPeriodId, PlanPeriodResult>();
  for (const [i, id] of ids.entries()) {
    const perRadar = new Map<PlanRadarId, LOSResponse>();
    const views = planRadarViews(plan, id, terrains, new Map(), keys);
    for (const [k, radar] of radars.entries()) {
      if (views[k]!.status === "OPERATIONAL") perRadar.set(radar.id, visibleFor(REAL_GROUNDS[i]!));
    }
    los.set(id, perRadar);
    results.set(id, planPeriodResult(plan, id, terrains, perRadar, new Map(), policy, "INCIDENCE"));
  }
  const views = new Map(ids.map((id) => [id, planRadarViews(plan, id, terrains, results, keys)] as const));
  const unions = new Map<PlanPeriodId, PlanCoverage | null>(ids.map((id) => [id, results.get(id)!.union] as const));
  const now = new Date(2026, 11, 4);
  return { plan, terrains, views, unions, los, policy, metric: "INCIDENCE", title: plan.name, now };
}

const pid = (i: number): PlanPeriodId => `P${i + 1}` as PlanPeriodId;
const first = (i: number, x: number, y: number): PlanPlacement => placeAt(x, y, pid(i));
const copy = (i: number, x: number, y: number): PlanPlacement => placeAt(x, y, pid(i), "copied");
/** Instala en el período `p0` y copia esa colocación hasta el final. */
const stay = (p0: number, x: number, y: number): PlanPlacement[] =>
  REAL_NAMES.map((_, i) => (i === p0 ? first(p0, x, y) : i > p0 ? copy(p0, x, y) : NOT_INSTALLED));

interface RealCase {
  readonly name: string;
  readonly placements: readonly PlanPlacement[];
  readonly cells: readonly string[];
  readonly bars: readonly (readonly [number, number, number, boolean])[];
  readonly marks: readonly (readonly [number, PlanGanttMilestoneKind])[];
}

const REAL_CASES: readonly RealCase[] = [
  { name: "pendiente minada, dos períodos seguidos sin servir (C06) y tramo tenue desde el estado (C07)",
    placements: stay(0, 80, 80),
    cells: ["Instalar", "Operativa", "Operativa", "Minada", "Minada", "Operativa"],
    bars: [[0, 3, 1, false], [3, 5, 1, true]], marks: [[0, "install"], [3, "pending"]] },
  { name: "pendiente cubierta por relleno que vuelve a servir al período siguiente",
    placements: stay(0, 240, 60),
    cells: ["Instalar", "Operativa", "Operativa", "Cubierta", "Operativa", "Operativa"],
    bars: [[0, 3, 1, false], [3, 4, 1, true], [4, 5, 1, false]], marks: [[0, "install"], [3, "pending"]] },
  { name: "pendiente y reubicación al período siguiente",
    placements: [first(0, 70, 70), copy(0, 70, 70), copy(0, 70, 70), copy(0, 70, 70), first(4, 130, 130),
      copy(4, 130, 130)],
    cells: ["Instalar", "Operativa", "Operativa", "Minada", "Reubicar", "Operativa"],
    bars: [[0, 3, 1, false], [3, 4, 1, true], [4, 5, 2, false]],
    marks: [[0, "install"], [3, "pending"], [4, "relocate"]] },
  { name: "instalar en una posición minada: tramo tenue desde esa foto y ningún aviso (C07)",
    placements: [NOT_INSTALLED, NOT_INSTALLED, NOT_INSTALLED, first(3, 60, 60), copy(3, 60, 60), copy(3, 60, 60)],
    cells: ["Sin instalar", "Sin instalar", "Sin instalar", "Instalar", "Minada", "Operativa"],
    bars: [[3, 5, 1, true]], marks: [[3, "install"]] },
  { name: "equipo instalado tarde: la barra empieza en su foto (C08)",
    placements: [NOT_INSTALLED, NOT_INSTALLED, first(2, 190, 180), copy(2, 190, 180), copy(2, 190, 180),
      copy(2, 190, 180)],
    cells: ["Sin instalar", "Sin instalar", "Instalar", "Operativa", "Operativa", "Operativa"],
    bars: [[2, 5, 1, false]], marks: [[2, "install"]] },
  { name: "equipo nunca instalado: ninguna barra ni hito (C08)",
    placements: REAL_NAMES.map(() => NOT_INSTALLED),
    cells: ["Sin instalar", "Sin instalar", "Sin instalar", "Sin instalar", "Sin instalar", "Sin instalar"],
    bars: [], marks: [] },
];

describe("plan real con terrenos distintos por período", () => {
  const model = buildPlanReportModel(realInput(REAL_CASES.map((c) => c.placements)));

  it("el plan arma lo que dice: las celdas de la línea de tiempo son las esperadas", () => {
    REAL_CASES.forEach((c, k) => {
      expect(model.timeline.rows[k]!.cells, c.name).toEqual([`Equipo ${k + 1}`, ...c.cells]);
    });
  });

  it("barras e hitos de cada caso, escritos a mano", () => {
    REAL_CASES.forEach((c, k) => {
      const row = model.gantt.rows[k]!;
      expect(row.bars.map((b) => [b.from, b.to, b.position, b.muted]), c.name).toEqual(c.bars);
      expect(row.milestones.map((m) => [m.photo, m.kind]), c.name).toEqual(c.marks);
    });
  });

  it("los hitos siguen siendo los eventos de «Qué pasa y cuándo»: dos minadas seguidas dan un solo aviso", () => {
    const names = model.gantt.photos.map((p) => p.name);
    const milestones = model.gantt.rows.flatMap((row) =>
      row.milestones.map((m) => `${row.label}|${names[m.photo]}|${m.kind}`));
    expect(milestones.sort()).toEqual(eventKeys(model.timeline.events).sort());
    expect(model.timeline.events.filter((e) => e.includes("falta planificar"))).toHaveLength(3);
  });
});

// ---- Coordenadas, estado y motivo (paquete L) ----

describe("coordenadas, estado y motivo en las barras y los hitos (pasos escritos a mano)", () => {
  const A = "E 1 591,3 · N 1 200,0";
  const B = "E 50,0 · N 80,0";
  type Extra = { where?: string | null; statusText?: string | null; reason?: string | null };
  const make = (spec: Spec, extra: Extra = {}): PlanGanttStep => ({ ...step(spec), ...extra });
  const gantt = (...steps: PlanGanttStep[]) => buildPlanGantt({
    periods: steps.map((_, i) => ({ name: `P${i + 1}`, date: null })),
    radars: [{ label: "Equipo 1", color: "#000000", steps }],
  });
  const detail = (bars: readonly PlanReportGanttBar[]) =>
    bars.map((b) => [b.from, b.to, b.position, b.muted, b.where, b.statusText]);

  it("la barra normal lleva el `where` de su primer paso y no lleva estado", () => {
    const row = gantt(make(INSTALL, { where: A }), make(KEEP, { where: A }), make(KEEP, { where: A })).rows[0]!;
    expect(detail(row.bars)).toEqual([[0, 2, 1, false, A, null]]);
  });

  it("el tramo tenue lleva el estado del primer paso de cada tramo y no el del último", () => {
    const row = gantt(
      make(INSTALL, { where: A }), make(PENDING, { where: A, statusText: "Minada" }),
      make(STILL_BAD, { where: A, statusText: "Cubierta" }),
    ).rows[0]!;
    expect(detail(row.bars)).toEqual([[0, 1, 1, false, A, null], [1, 2, 1, true, A, "Minada"]]);
  });

  it("un paso operativo no pone estado en su barra, aunque el dato venga escrito", () => {
    const row = gantt(make(INSTALL, { where: A, statusText: "Minada" }), make(KEEP, { where: A })).rows[0]!;
    expect(row.bars[0]!.statusText).toBeNull();
  });

  it("la fusión se corta cuando cambia el estado, aunque sea la misma posición", () => {
    const row = gantt(
      make(INSTALL, { where: A }), make(PENDING, { where: A, statusText: "Minada" }),
      make(STILL_BAD, { where: A, statusText: "Minada" }), make(STILL_BAD, { where: A, statusText: "Cubierta" }),
      make(STILL_BAD, { where: A, statusText: "Cubierta" }),
    ).rows[0]!;
    expect(detail(row.bars)).toEqual([
      [0, 1, 1, false, A, null], [1, 3, 1, true, A, "Minada"], [3, 4, 1, true, A, "Cubierta"],
    ]);
  });

  it("con el mismo estado la fusión sigue: dos pasos tenues iguales son una barra", () => {
    const bad = { where: A, statusText: "Minada" };
    const row = gantt(make(INSTALL, { where: A }), make(PENDING, bad), make(STILL_BAD, bad), make(STILL_BAD, bad))
      .rows[0]!;
    expect(detail(row.bars)).toEqual([[0, 1, 1, false, A, null], [1, 3, 1, true, A, "Minada"]]);
  });

  it("la fusión se corta cuando cambian las coordenadas, aunque la posición y el estado sean los mismos", () => {
    const row = gantt(make(INSTALL, { where: A }), make(KEEP, { where: B }), make(KEEP, { where: B })).rows[0]!;
    expect(detail(row.bars)).toEqual([[0, 1, 1, false, A, null], [1, 2, 1, false, B, null]]);
  });

  it("sin `where` ni estado escritos, las barras los dejan en null", () => {
    const row = gantt(step(INSTALL), step(PENDING), step(STILL_BAD)).rows[0]!;
    expect(detail(row.bars)).toEqual([[0, 1, 1, false, null, null], [1, 2, 1, true, null, null]]);
  });

  it("el hito copia el `reason` de su paso; sin motivo queda en null", () => {
    const row = gantt(
      make(INSTALL, { where: A }), make(RELOCATE, { where: B, reason: "Se mina" }), make(RETIRE),
      make(INSTALL, { where: A }), make(PENDING, { where: A, statusText: "Minada" }),
    ).rows[0]!;
    expect(row.milestones.map((m) => [m.photo, m.kind, m.reason])).toEqual([
      [0, "install", null], [1, "relocate", "Se mina"], [2, "retire", null], [3, "install", null],
      [4, "pending", null],
    ]);
  });

  it("un hito sin `reason` escrito lo deja en null", () => {
    expect(gantt(step(INSTALL), step(RELOCATE)).rows[0]!.milestones.map((m) => m.reason)).toEqual([null, null]);
  });

  it("instalar y reubicar copian el `where` de su paso (F3); los demás hitos lo dejan en null", () => {
    const row = gantt(
      make(INSTALL, { where: A }), make(RELOCATE, { where: B, reason: "Se mina" }), make(RETIRE, { where: A }),
      make(INSTALL, { where: A }), make(PENDING, { where: A, statusText: "Minada" }),
    ).rows[0]!;
    expect(row.milestones.map((m) => [m.photo, m.kind, m.where])).toEqual([
      [0, "install", A], [1, "relocate", B], [2, "retire", null], [3, "install", A], [4, "pending", null],
    ]);
  });

  it("un hito de instalar o reubicar sin `where` escrito lo deja en null", () => {
    const row = gantt(step(INSTALL), step(RELOCATE)).rows[0]!;
    expect(row.milestones.map((m) => m.where)).toEqual([null, null]);
  });
});

// ---- Los mismos datos, con un plan real armado por `buildPlanReportModel` ----

/** Cinco reubicaciones (una por motivo) en el período 3, cuyo terreno es `SMALL_BAD`, y cuatro tramos tenues. */
const LEGIBLE_RELOCATIONS: readonly (readonly [name: string, from: readonly [number, number],
  to: readonly [number, number], gantt: string, event: string])[] = [
  ["se mina", [50, 50], [120, 120], "Se mina", "la posición se mina"],
  ["cubierta por relleno", [250, 50], [120, 140], "Cubierta por relleno", "la posición queda cubierta por relleno"],
  ["sin datos", [160, 150], [120, 160], "Sin datos del terreno", "la posición queda sin datos"],
  ["fuera del terreno", [350, 250], [120, 180], "Fuera del terreno", "la posición queda fuera del terreno"],
  ["cambio planificado", [60, 150], [70, 160], "Cambio planificado", "cambio planificado"],
];
const LEGIBLE_MUTED: readonly (readonly [name: string, at: readonly [number, number], bar: readonly [number, number],
  text: string])[] = [
  ["minada", [80, 80], [3, 5], "Minada"],
  ["cubierta", [240, 60], [3, 4], "Cubierta"],
  ["sin datos", [160, 160], [3, 4], "Sin datos"],
  ["fuera", [350, 250], [3, 5], "Fuera"],
];

describe("coordenadas, estado y motivo con un plan real (terrenos distintos por período)", () => {
  const relocations = LEGIBLE_RELOCATIONS.map(([, from, to]) => [
    first(0, ...from), copy(0, ...from), copy(0, ...from), first(3, ...to), copy(3, ...to), copy(3, ...to),
  ]);
  const muted = LEGIBLE_MUTED.map(([, at]) => stay(0, ...at));
  const FAR = [first(0, 2093.34, 1732), ...[1, 2, 3, 4, 5].map(() => copy(0, 2093.34, 1732))];
  const retire = [first(0, 100, 150), copy(0, 100, 150), NOT_INSTALLED, NOT_INSTALLED, NOT_INSTALLED, NOT_INSTALLED];
  const model = buildPlanReportModel(realInput([...relocations, ...muted, FAR, retire]));
  const rowOf = (k: number) => model.gantt.rows[k]!;

  it("el plan arma lo que dice: cada reubicación es una celda «Reubicar» en T3", () => {
    LEGIBLE_RELOCATIONS.forEach(([name], k) => {
      expect(model.timeline.rows[k]!.cells, name).toEqual([`Equipo ${k + 1}`, "Instalar", "Operativa", "Operativa",
        "Reubicar", "Operativa", "Operativa"]);
    });
  });

  it.each(LEGIBLE_RELOCATIONS.map((c, k) => [...c, k] as const))(
    "reubicar por %s: el hito trae el motivo corto y el evento trae el motivo largo del mismo estado",
    (_name, _from, _to, short, long, k) => {
      const marks = rowOf(k).milestones.filter((m) => m.kind === "relocate");
      expect(marks.map((m) => [m.photo, m.reason])).toEqual([[3, short]]);
      const event = model.timeline.events.find((e) => e.startsWith(`Equipo ${k + 1}: reubicar`))!;
      expect(event).toContain(`(${long})`);
    },
  );

  it("solo la reubicación lleva motivo: instalar, retirar y pendiente lo dejan en null", () => {
    const all = model.gantt.rows.flatMap((row) => row.milestones);
    for (const m of all) expect(m.reason === null, `${m.kind}`).toBe(m.kind !== "relocate");
    expect(all.filter((m) => m.kind === "relocate")).toHaveLength(5);
    expect(all.filter((m) => m.kind === "retire")).toHaveLength(1);
    expect(all.filter((m) => m.kind === "pending")).toHaveLength(4);
  });

  it("el motivo sale del estado de la posición que se deja, no del de la nueva", () => {
    // La nueva posición de cada equipo sirve: un motivo sacado de ella sería siempre «Cambio planificado».
    for (let k = 0; k < LEGIBLE_RELOCATIONS.length - 1; k++) {
      expect(rowOf(k).milestones.find((m) => m.kind === "relocate")!.reason).not.toBe("Cambio planificado");
    }
  });

  it.each(LEGIBLE_MUTED.map((c, k) => [...c, k] as const))(
    "tramo tenue de la posición %s: dice su estado y sus coordenadas",
    (_name, at, [from, to], text, i) => {
      const k = LEGIBLE_RELOCATIONS.length + i;
      const bars = rowOf(k).bars;
      const tail = to < 5 ? [[to, 5, false, null]] : [];
      expect(bars.map((b) => [b.from, b.to, b.muted, b.statusText])).toEqual([
        [0, from, false, null], [from, to, true, text], ...tail,
      ]);
      expect(bars.every((b) => b.where === `E ${formatPlanCoord(at[0])} · N ${formatPlanCoord(at[1])}`)).toBe(true);
    },
  );

  it("la barra de un equipo reubicado trae las coordenadas de cada posición", () => {
    const [, , to] = LEGIBLE_RELOCATIONS[0]!;
    expect(rowOf(0).bars.map((b) => [b.from, b.to, b.where])).toEqual([
      [0, 3, "E 50,0 · N 50,0"], [3, 5, `E ${formatPlanCoord(to[0])} · N ${formatPlanCoord(to[1])}`],
    ]);
    expect(rowOf(0).bars[1]!.where).toBe("E 120,0 · N 120,0");
  });

  it("el separador de miles es el espacio duro de `formatPlanCoord`, y se redondea a un decimal", () => {
    const far = rowOf(LEGIBLE_RELOCATIONS.length + LEGIBLE_MUTED.length);
    expect(far.bars[0]!.where).toBe("E 2\u00a0093,3 · N 1\u00a0732,0");
  });

  it("`where` de cada barra es lo que imprime la fila de ese equipo en la página de su período", () => {
    let checked = 0;
    model.gantt.rows.forEach((row, k) => {
      for (const bar of row.bars) {
        const at = model.periods[bar.from]!.rows[k]!.position!;
        expect(bar.where, `${row.label} ${bar.from}→${bar.to}`).toBe(
          `E ${formatPlanCoord(at.x)} · N ${formatPlanCoord(at.y)}`);
        checked++;
      }
    });
    expect(checked).toBeGreaterThan(20);
  });

  it("el equipo retirado deja de tener barras tras el retiro, y su hito no trae motivo", () => {
    const row = rowOf(LEGIBLE_RELOCATIONS.length + LEGIBLE_MUTED.length + 1);
    expect(row.bars.map((b) => [b.from, b.to, b.where])).toEqual([[0, 2, "E 100,0 · N 150,0"]]);
    expect(row.milestones.map((m) => [m.photo, m.kind, m.reason])).toEqual([[0, "install", null], [2, "retire", null]]);
  });
});

describe("coordenadas del límite: el cero negativo y las posiciones no finitas (B6 y B7 de la revisión)", () => {
  /** Un equipo instalado en el período 0 y copiado hasta el final; las coordenadas las fija la prueba. */
  const model = (x: number, y: number) => buildPlanReportModel(realInput([stay(0, x, y)]));

  it("B6: una coordenada entre −0,05 y 0 dice «0,0», sin signo, en la Gantt, la página 3 y la del período", () => {
    const built = model(-0.04, 120.04);
    const bar = built.gantt.rows[0]!.bars[0]!;
    expect(bar.where).toBe("E 0,0 · N 120,0");
    expect(built.timeline.events[0]).toBe("Equipo 1: instalar en «Actual» → Este 0,0, Norte 120,0");
    expect(built.periods[0]!.rows[0]!.position).toEqual({ x: -0.04, y: 120.04 });
    expect(formatPlanCoord(-0.04)).toBe("0,0");
    expect(bar.where).not.toContain("-0,0");
  });

  it("B6: −0,06 sí lleva signo y se redondea a un decimal igual en las tres superficies", () => {
    const built = model(-0.06, 1234700.449);
    expect(built.gantt.rows[0]!.bars[0]!.where).toBe("E -0,1 · N 1\u00a0234\u00a0700,4");
    expect(built.timeline.events[0]).toContain("Este -0,1, Norte 1\u00a0234\u00a0700,4");
  });

  it("B7: una coordenada no finita deja la barra sin `where`, y ninguna página escribe NaN ni Infinity", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const built = model(bad, 150);
      const row = built.gantt.rows[0]!;
      expect(row.bars.length).toBeGreaterThan(0);
      for (const bar of row.bars) expect(bar.where).toBeNull();
      const all = JSON.stringify([built.gantt, built.timeline, built.periods.map((p) => p.rows)]);
      expect(all).not.toMatch(/NaN|Infinity|undefined/);
      expect(all).not.toContain("E Sin datos");
    }
  });
});

describe("F6 y F12: el anexo y el motivo «Sin datos del terreno»", () => {
  const model = buildPlanReportModel(realInput([stay(0, 80, 80)]));

  it("el anexo dice que la reubicación debe hacerse antes de esa fecha, con su motivo debajo", () => {
    const text = model.annex.flatMap((section) => section.paragraphs).join(" ");
    const phrase = "un rombo oscuro una reubicación, que debe hacerse antes de esa fecha, con su motivo debajo";
    expect(text).toContain(phrase);
    expect(text).not.toContain("un rombo oscuro una reubicación, con su motivo debajo");
  });

  it("la celda y el estado siguen diciendo «Sin datos»; solo el motivo corto de la Gantt cambia", () => {
    const sinDatos = buildPlanReportModel(realInput([
      [first(0, 160, 150), copy(0, 160, 150), copy(0, 160, 150), first(3, 120, 160), copy(3, 120, 160),
        copy(3, 120, 160)],
    ]));
    expect(sinDatos.gantt.rows[0]!.milestones.find((m) => m.kind === "relocate")!.reason).toBe("Sin datos del terreno");
    expect(sinDatos.timeline.events.find((e) => e.includes("reubicar"))).toContain("(la posición queda sin datos)");
  });
});
