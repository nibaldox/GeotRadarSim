/**
 * Modelo de la carta Gantt del PDF del plan (DESIGN §3, §4 y §8.1): escala, fotos, barras, hitos y su coincidencia con
 * «Qué pasa y cuándo». Datos sintéticos.
 */
import { describe, expect, it } from "vitest";
import { GANTT_ROWS_PER_PAGE, buildPlanGantt, ganttPageSlices, ganttPagesFor } from "./planGantt";
import type { PlanGanttInput, PlanGanttMilestoneKind, PlanGanttStep, PlanReportGantt } from "./planGantt";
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
/** Las estadías (barras) de un equipo, de todas las filas, en orden de tiempo: `[equipo, desde, hasta, tenue]`. */
const staysOf = (gantt: PlanReportGantt, team?: number) => gantt.locations.flatMap((loc) => loc.stays)
  .filter((stay) => team === undefined || stay.team === team).sort((a, b) => a.from - b.from)
  .map((stay) => [stay.team, stay.from, stay.to, stay.muted]);
/** Los hitos de un equipo, de todas las filas, en orden de foto: `[foto, tipo]`. */
const marksOf = (gantt: PlanReportGantt, team: number) => gantt.locations.flatMap((loc) => loc.marks)
  .filter((mark) => mark.team === team).sort((a, b) => a.photo - b.photo).map((mark) => [mark.photo, mark.kind]);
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
    expect(staysOf(gantt)).toEqual([]);
    expect(marksOf(gantt, 0)).toEqual([[0, "install"]]);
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

describe("barras (estadías)", () => {
  it("los tramos contiguos del mismo estado se funden en una barra", () => {
    const gantt = buildPlanGantt(input(undated(5), [INSTALL, KEEP, KEEP, KEEP, KEEP]));
    expect(staysOf(gantt)).toEqual([[0, 0, 4, false]]);
  });

  it("el tramo que empieza en una foto no operativa se dibuja tenue, desde esa foto", () => {
    const gantt = buildPlanGantt(input(undated(5), [INSTALL, KEEP, PENDING, STILL_BAD, STILL_BAD]));
    expect(staysOf(gantt)).toEqual([[0, 0, 2, false], [0, 2, 4, true]]);
    expect(marksOf(gantt, 0)).toEqual([[0, "install"], [2, "pending"]]);
  });

  it("la barra que parte de una foto operativa hacia una no operativa sigue normal", () => {
    const gantt = buildPlanGantt(input(undated(3), [INSTALL, PENDING, STILL_BAD]));
    expect(staysOf(gantt)).toEqual([[0, 0, 1, false], [0, 1, 2, true]]);
  });

  it("cada reubicación y cada reinstalación tras un retiro abre una estadía en su propia fila", () => {
    const gantt = buildPlanGantt(input(undated(6), [INSTALL, KEEP, RELOCATE, RETIRE, INSTALL, KEEP]));
    expect(gantt.locations.map((l) => l.stays.map((s) => [s.from, s.to]))).toEqual([[[0, 2]], [[2, 3]], [[4, 5]]]);
    expect(marksOf(gantt, 0)).toEqual([[0, "install"], [2, "relocate"], [3, "retire"], [4, "install"]]);
    expect(gantt.locations.map((l) => l.marks.map((m) => m.kind))).toEqual([
      ["install"], ["relocate", "retire"], ["install"],
    ]);
  });

  it("dos posiciones distintas no se funden aunque se toquen en una foto", () => {
    const gantt = buildPlanGantt(input(undated(4), [INSTALL, RELOCATE, KEEP, KEEP]));
    expect(staysOf(gantt)).toEqual([[0, 0, 1, false], [0, 1, 3, false]]);
  });

  it("un equipo sin instalar no tiene barras ni hitos ni filas", () => {
    const gantt = buildPlanGantt(input(undated(3), [OUT, OUT, OUT]));
    expect(gantt.locations).toEqual([]);
    expect(gantt.moves).toEqual([]);
  });

  it("un paso instalado sin `install` ni `relocate` previos abre la estadía, sin hito", () => {
    const gantt = buildPlanGantt(input(undated(3), [KEEP, KEEP, KEEP]));
    expect(staysOf(gantt)).toEqual([[0, 0, 2, false]]);
    expect(marksOf(gantt, 0)).toEqual([]);
  });

  it("tras un retiro, un paso instalado sin hito abre otra estadía", () => {
    const gantt = buildPlanGantt(input(undated(5), [INSTALL, RETIRE, KEEP, KEEP, KEEP]));
    expect(staysOf(gantt)).toEqual([[0, 0, 1, false], [0, 2, 4, false]]);
  });

  it("cada equipo lleva su etiqueta y su color en `teams`, en el orden del plan, aunque no tenga filas", () => {
    const gantt = buildPlanGantt(input(undated(2), [INSTALL, KEEP], [OUT, OUT]));
    expect(gantt.teams.map((t) => [t.label, t.color])).toEqual([["Equipo 1", "#000000"], ["Equipo 2", "#000001"]]);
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
    const milestones = model.gantt.locations.flatMap((loc) =>
      loc.marks.map((m) => `${model.gantt.teams[m.team]!.label}|${names[m.photo]}|${m.kind}`));
    expect(milestones.sort()).toEqual(eventKeys(model.timeline.events).sort());
  });

  it("el conteo por tipo es el de los eventos", () => {
    const count = (kinds: readonly string[], kind: string): number => kinds.filter((k) => k === kind).length;
    const fromEvents = eventKeys(model.timeline.events).map((key) => key.split("|")[2]!);
    const fromGantt = model.gantt.locations.flatMap((loc) => loc.marks.map((m) => m.kind));
    for (const kind of ["install", "relocate", "retire", "pending"]) {
      expect(count(fromGantt, kind), kind).toBe(count(fromEvents, kind));
    }
    expect(count(fromGantt, "pending")).toBe(1);
  });

  it("el modelo trae la Gantt con las etiquetas «Equipo n», los colores del plan y una fila por ubicación", () => {
    expect(model.gantt.teams.map((t) => [t.label, t.color])).toEqual([
      ["Equipo 1", "#ff4444"], ["Equipo 2", "#4488ff"], ["Equipo 3", "#33aa55"], ["Equipo 4", "#aa33aa"],
    ]);
    expect(model.gantt.photos.map((p) => p.name)).toEqual(["Actual", "T1", "T2", "T3"]);
    expect(model.gantt.locations.map((l) => l.stays.map((s) => s.team))).toEqual([[0], [], [1], [2], [3]]);
    expect(model.pageCount).toBe(model.periods.length + 4 + model.gantt.pages);
    expect(model.gantt.pages).toBe(1);
  });

  it("el pendiente de la última foto no abre un tramo: no hay foto siguiente", () => {
    expect(staysOf(model.gantt, 1)).toEqual([[1, 0, 3, false]]);
    expect(marksOf(model.gantt, 1)).toEqual([[0, "install"], [3, "pending"]]);
  });

  it("la reubicación de la última foto es un hito y un traslado, sin barra en la nueva ubicación", () => {
    expect(staysOf(model.gantt, 0)).toEqual([[0, 0, 3, false]]);
    expect(marksOf(model.gantt, 0)).toEqual([[0, "install"], [3, "relocate"]]);
    expect(model.gantt.moves).toEqual([{ team: 0, photo: 3, from: 0, to: 1, reason: "Se mina" }]);
    expect(model.gantt.locations[1]!.stays).toEqual([]);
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
function realInput(
  placements: readonly (readonly PlanPlacement[])[], numbers: readonly number[] = [],
): PlanReportInput {
  const ids: PlanPeriodId[] = REAL_NAMES.map((_, i) => `P${i + 1}` as PlanPeriodId);
  const terrains = new Map(ids.map((id, i) => [id, groundTerrain(id, i + 1, REAL_GROUNDS[i]!)] as const));
  const radars: PlanRadar[] = placements.map((_, k) => ({
    id: `R${k + 1}` as PlanRadarId, number: numbers[k] ?? k + 1, color: ["#ff4444", "#44aaff", "#44ff88"][k % 3]!,
    params: PARAMS,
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
    bars: [[0, 3, 0, false], [3, 5, 0, true]], marks: [[0, "install"], [3, "pending"]] },
  { name: "pendiente cubierta por relleno que vuelve a servir al período siguiente",
    placements: stay(0, 240, 60),
    cells: ["Instalar", "Operativa", "Operativa", "Cubierta", "Operativa", "Operativa"],
    bars: [[0, 3, 0, false], [3, 4, 0, true], [4, 5, 0, false]], marks: [[0, "install"], [3, "pending"]] },
  { name: "pendiente y reubicación al período siguiente",
    placements: [first(0, 70, 70), copy(0, 70, 70), copy(0, 70, 70), copy(0, 70, 70), first(4, 130, 130),
      copy(4, 130, 130)],
    cells: ["Instalar", "Operativa", "Operativa", "Minada", "Reubicar", "Operativa"],
    bars: [[0, 3, 0, false], [3, 4, 0, true], [4, 5, 0, false]],
    marks: [[0, "install"], [3, "pending"], [4, "relocate"]] },
  { name: "instalar en una posición minada: tramo tenue desde esa foto y ningún aviso (C07)",
    placements: [NOT_INSTALLED, NOT_INSTALLED, NOT_INSTALLED, first(3, 60, 60), copy(3, 60, 60), copy(3, 60, 60)],
    cells: ["Sin instalar", "Sin instalar", "Sin instalar", "Instalar", "Minada", "Operativa"],
    bars: [[3, 5, 0, true]], marks: [[3, "install"]] },
  { name: "equipo instalado tarde: la barra empieza en su foto (C08)",
    placements: [NOT_INSTALLED, NOT_INSTALLED, first(2, 190, 180), copy(2, 190, 180), copy(2, 190, 180),
      copy(2, 190, 180)],
    cells: ["Sin instalar", "Sin instalar", "Instalar", "Operativa", "Operativa", "Operativa"],
    bars: [[2, 5, 0, false]], marks: [[2, "install"]] },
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
      expect(staysOf(model.gantt, k).map(([, from, to, muted]) => [from, to, 0, muted]), c.name).toEqual(c.bars);
      expect(marksOf(model.gantt, k), c.name).toEqual(c.marks);
    });
  });

  it("los hitos siguen siendo los eventos de «Qué pasa y cuándo»: dos minadas seguidas dan un solo aviso", () => {
    const names = model.gantt.photos.map((p) => p.name);
    const milestones = model.gantt.locations.flatMap((loc) =>
      loc.marks.map((m) => `${model.gantt.teams[m.team]!.label}|${names[m.photo]}|${m.kind}`));
    expect(milestones.sort()).toEqual(eventKeys(model.timeline.events).sort());
    expect(model.timeline.events.filter((e) => e.includes("falta planificar"))).toHaveLength(3);
  });
});

// ---- Coordenadas, estado y motivo: ahora en la ubicación, la barra y el traslado ----

describe("coordenadas, estado y motivo en las filas, las barras y los traslados (pasos escritos a mano)", () => {
  const A = "E 1 591,3 · N 1 200,0";
  const B = "E 50,0 · N 80,0";
  type Extra = { where?: string | null; statusText?: string | null; reason?: string | null; cota?: number | null };
  const make = (spec: Spec, extra: Extra = {}): PlanGanttStep => ({ ...step(spec), ...extra });
  const gantt = (...steps: PlanGanttStep[]) => buildPlanGantt({
    periods: steps.map((_, i) => ({ name: `P${i + 1}`, date: null })),
    radars: [{ label: "Equipo 1", color: "#000000", steps }],
  });
  const detail = (g: PlanReportGantt) => g.locations.flatMap((l) => l.stays)
    .map((b) => [b.from, b.to, b.muted, b.statusText]);

  it("la fila lleva el `where` de su estadía y la barra normal no lleva estado", () => {
    const g = gantt(make(INSTALL, { where: A }), make(KEEP, { where: A }), make(KEEP, { where: A }));
    expect(g.locations.map((l) => l.where)).toEqual([A]);
    expect(detail(g)).toEqual([[0, 2, false, null]]);
  });

  it("el tramo tenue lleva el estado del primer paso de cada tramo y no el del último", () => {
    const g = gantt(
      make(INSTALL, { where: A }), make(PENDING, { where: A, statusText: "Minada" }),
      make(STILL_BAD, { where: A, statusText: "Cubierta" }),
    );
    expect(detail(g)).toEqual([[0, 1, false, null], [1, 2, true, "Minada"]]);
  });

  it("un paso operativo no pone estado en su barra, aunque el dato venga escrito", () => {
    const g = gantt(make(INSTALL, { where: A, statusText: "Minada" }), make(KEEP, { where: A }));
    expect(g.locations[0]!.stays[0]!.statusText).toBeNull();
  });

  it("la fusión se corta cuando cambia el estado, aunque sea la misma ubicación", () => {
    const g = gantt(
      make(INSTALL, { where: A }), make(PENDING, { where: A, statusText: "Minada" }),
      make(STILL_BAD, { where: A, statusText: "Minada" }), make(STILL_BAD, { where: A, statusText: "Cubierta" }),
      make(STILL_BAD, { where: A, statusText: "Cubierta" }),
    );
    expect(detail(g)).toEqual([[0, 1, false, null], [1, 3, true, "Minada"], [3, 4, true, "Cubierta"]]);
  });

  it("con el mismo estado la fusión sigue: dos pasos tenues iguales son una barra", () => {
    const bad = { where: A, statusText: "Minada" };
    const g = gantt(make(INSTALL, { where: A }), make(PENDING, bad), make(STILL_BAD, bad), make(STILL_BAD, bad));
    expect(detail(g)).toEqual([[0, 1, false, null], [1, 3, true, "Minada"]]);
  });

  it("las coordenadas que cambian sin reubicar no abren otra fila: la fila es de la estadía", () => {
    const g = gantt(make(INSTALL, { where: A }), make(KEEP, { where: B }), make(KEEP, { where: B }));
    expect(g.locations.map((l) => l.where)).toEqual([A]);
    expect(g.locations[0]!.stays.map((s) => [s.from, s.to])).toEqual([[0, 2]]);
  });

  it("sin `where` ni estado escritos, la fila y las barras los dejan en null", () => {
    const g = gantt(step(INSTALL), step(PENDING), step(STILL_BAD));
    expect(g.locations.map((l) => [l.where, l.name])).toEqual([[null, null]]);
    expect(detail(g)).toEqual([[0, 1, false, null], [1, 2, true, null]]);
  });

  it("el traslado copia el `reason` de su paso; sin motivo queda en null", () => {
    const withReason = gantt(make(INSTALL, { where: A }), make(RELOCATE, { where: B, reason: "Se mina" }));
    expect(withReason.moves.map((m) => m.reason)).toEqual(["Se mina"]);
    expect(gantt(step(INSTALL), step(RELOCATE)).moves.map((m) => m.reason)).toEqual([null]);
  });

  it("solo la reubicación con estadía anterior es un traslado: instalar, retirar y pendiente no lo son", () => {
    const g = gantt(
      make(INSTALL, { where: A }), make(RELOCATE, { where: B, reason: "Se mina" }), make(RETIRE),
      make(INSTALL, { where: A }), make(PENDING, { where: A, statusText: "Minada" }),
    );
    expect(g.moves.map((m) => [m.photo, m.from, m.to])).toEqual([[1, 0, 1]]);
    expect(g.locations.map((l) => l.marks.map((m) => [m.photo, m.kind]))).toEqual([
      [[0, "install"], [3, "install"], [4, "pending"]], [[1, "relocate"], [2, "retire"]],
    ]);
  });

  it("una reubicación sin estadía anterior (tras un retiro) es un hito, pero no un traslado", () => {
    const g = gantt(make(INSTALL, { where: A }), make(RETIRE), make(RELOCATE, { where: B, reason: "Se mina" }));
    expect(g.moves).toEqual([]);
    expect(g.locations.map((l) => l.marks.map((m) => m.kind))).toEqual([["install", "retire"], ["relocate"]]);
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
  const staysOfTeam = (k: number) => model.gantt.locations.flatMap((l) => l.stays.filter((s) => s.team === k))
    .sort((a, b) => a.from - b.from);

  it("el plan arma lo que dice: cada reubicación es una celda «Reubicar» en T3", () => {
    LEGIBLE_RELOCATIONS.forEach(([name], k) => {
      expect(model.timeline.rows[k]!.cells, name).toEqual([`Equipo ${k + 1}`, "Instalar", "Operativa", "Operativa",
        "Reubicar", "Operativa", "Operativa"]);
    });
  });

  it.each(LEGIBLE_RELOCATIONS.map((c, k) => [...c, k] as const))(
    "reubicar por %s: el traslado trae el motivo corto y el evento trae el motivo largo del mismo estado",
    (_name, _from, _to, short, long, k) => {
      const moves = model.gantt.moves.filter((m) => m.team === k);
      expect(moves.map((m) => [m.photo, m.reason])).toEqual([[3, short]]);
      const event = model.timeline.events.find((e) => e.startsWith(`Equipo ${k + 1}: reubicar`))!;
      expect(event).toContain(`(${long})`);
    },
  );

  it("solo la reubicación lleva motivo: no hay otro traslado, y hay 5 reubicaciones, 1 retiro y 4 pendientes", () => {
    const marks = model.gantt.locations.flatMap((l) => l.marks);
    expect(model.gantt.moves).toHaveLength(5);
    expect(marks.filter((m) => m.kind === "relocate")).toHaveLength(5);
    expect(marks.filter((m) => m.kind === "retire")).toHaveLength(1);
    expect(marks.filter((m) => m.kind === "pending")).toHaveLength(4);
  });

  it("el motivo sale del estado de la posición que se deja, no del de la nueva", () => {
    // La nueva posición de cada equipo sirve: un motivo sacado de ella sería siempre «Cambio planificado».
    for (let k = 0; k < LEGIBLE_RELOCATIONS.length - 1; k++) {
      expect(model.gantt.moves.find((m) => m.team === k)!.reason).not.toBe("Cambio planificado");
    }
    expect(model.gantt.moves.find((m) => m.team === LEGIBLE_RELOCATIONS.length - 1)!.reason).toBe("Cambio planificado");
  });

  it.each(LEGIBLE_MUTED.map((c, k) => [...c, k] as const))(
    "tramo tenue de la posición %s: dice su estado, y la fila trae sus coordenadas",
    (_name, at, [from, to], text, i) => {
      const k = LEGIBLE_RELOCATIONS.length + i;
      const tail = to < 5 ? [[to, 5, false, null]] : [];
      expect(staysOfTeam(k).map((b) => [b.from, b.to, b.muted, b.statusText])).toEqual([
        [0, from, false, null], [from, to, true, text], ...tail,
      ]);
      const where = `E ${formatPlanCoord(at[0])} · N ${formatPlanCoord(at[1])}`;
      const rows = model.gantt.locations.filter((l) => l.stays.some((s) => s.team === k));
      expect(rows.map((l) => l.where)).toEqual([where]);
    },
  );

  it("el equipo reubicado tiene una fila por posición, con las coordenadas de cada una", () => {
    const [, , to] = LEGIBLE_RELOCATIONS[0]!;
    const rows = model.gantt.locations.filter((l) => l.stays.some((s) => s.team === 0));
    expect(rows.map((l) => l.where)).toEqual([
      "E 50,0 · N 50,0", `E ${formatPlanCoord(to[0])} · N ${formatPlanCoord(to[1])}`,
    ]);
    expect(rows.map((l) => l.stays.map((s) => [s.from, s.to]))).toEqual([[[0, 3]], [[3, 5]]]);
    expect(rows[1]!.where).toBe("E 120,0 · N 120,0");
  });

  it("el separador de miles es el espacio duro de `formatPlanCoord`, y se redondea a un decimal", () => {
    const far = model.gantt.locations.find((l) => l.stays.some((s) => s.team === LEGIBLE_RELOCATIONS.length
      + LEGIBLE_MUTED.length))!;
    expect(far.where).toBe("E 2\u00a0093,3 · N 1\u00a0732,0");
  });

  it("el `where` de cada fila es lo que imprime la fila de ese equipo en la página de su período", () => {
    let checked = 0;
    for (const loc of model.gantt.locations) {
      for (const bar of loc.stays) {
        const at = model.periods[bar.from]!.rows[bar.team]!.position!;
        expect(loc.where, `Equipo ${bar.team + 1} ${bar.from}→${bar.to}`).toBe(
          `E ${formatPlanCoord(at.x)} · N ${formatPlanCoord(at.y)}`);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it("el equipo retirado deja de tener barras tras el retiro, y su hito de retiro cae en su ubicación", () => {
    const k = LEGIBLE_RELOCATIONS.length + LEGIBLE_MUTED.length + 1;
    expect(staysOfTeam(k).map((b) => [b.from, b.to])).toEqual([[0, 2]]);
    const row = model.gantt.locations.find((l) => l.stays.some((s) => s.team === k))!;
    expect(row.marks.map((m) => [m.photo, m.kind])).toEqual([[0, "install"], [2, "retire"]]);
    expect(row.where).toBe("E 100,0 · N 150,0");
  });
});

describe("coordenadas del límite: el cero negativo y las posiciones no finitas (B6 y B7 de la revisión)", () => {
  /** Un equipo instalado en el período 0 y copiado hasta el final; las coordenadas las fija la prueba. */
  const model = (x: number, y: number) => buildPlanReportModel(realInput([stay(0, x, y)]));

  it("B6: una coordenada entre −0,05 y 0 dice «0,0», sin signo, en la Gantt, la página 3 y la del período", () => {
    const built = model(-0.04, 120.04);
    const where = built.gantt.locations[0]!.where;
    expect(where).toBe("E 0,0 · N 120,0");
    expect(built.timeline.events[0]).toBe("Equipo 1: instalar en «Actual» → Este 0,0, Norte 120,0");
    expect(built.periods[0]!.rows[0]!.position).toEqual({ x: -0.04, y: 120.04 });
    expect(formatPlanCoord(-0.04)).toBe("0,0");
    expect(where).not.toContain("-0,0");
  });

  it("B6: −0,06 sí lleva signo y se redondea a un decimal igual en las tres superficies", () => {
    const built = model(-0.06, 1234700.449);
    expect(built.gantt.locations[0]!.where).toBe("E -0,1 · N 1\u00a0234\u00a0700,4");
    expect(built.timeline.events[0]).toContain("Este -0,1, Norte 1\u00a0234\u00a0700,4");
  });

  it("B7: una coordenada no finita deja la fila sin `where`, y ninguna página escribe NaN ni Infinity", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const built = model(bad, 150);
      const loc = built.gantt.locations[0]!;
      expect(loc.stays.length).toBeGreaterThan(0);
      expect(loc.where).toBeNull();
      const all = JSON.stringify([built.gantt, built.timeline, built.periods.map((p) => p.rows)]);
      expect(all).not.toMatch(/NaN|Infinity|undefined/);
      expect(all).not.toContain("E Sin datos");
    }
  });
});

describe("F6 y F12: el anexo y el motivo «Sin datos del terreno»", () => {
  const model = buildPlanReportModel(realInput([stay(0, 80, 80)]));

  it("el anexo describe la carta por ubicación, con «Libre» entre guillemets", () => {
    const text = model.annex.flatMap((section) => section.paragraphs).join(" ");
    const phrase = "En la carta Gantt, cada fila es una ubicación, con su cota y sus coordenadas. La barra muestra qué "
      + "equipo la ocupa y por cuánto tiempo; la flecha marca cada traslado, con su motivo. El rayado marca una "
      + "ubicación que se dejó porque ya no servía, con la foto en que dejó de servir; el plan no la vuelve a evaluar "
      + "después. «Libre» indica que la ubicación queda desocupada hasta que llega otro equipo. Un rombo "
      + "de color marca una instalación, un rombo oscuro una reubicación, que debe hacerse antes de esa fecha, la × un "
      + "retiro y el triángulo una reubicación que falta planificar.";
    expect(text).toContain(phrase);
    expect(text).not.toContain("con su motivo debajo");
    expect(text).not.toContain("cada barra es el tiempo que un equipo pasa en una posición");
  });

  it("la celda y el estado siguen diciendo «Sin datos»; solo el motivo corto de la Gantt cambia", () => {
    const sinDatos = buildPlanReportModel(realInput([
      [first(0, 160, 150), copy(0, 160, 150), copy(0, 160, 150), first(3, 120, 160), copy(3, 120, 160),
        copy(3, 120, 160)],
    ]));
    expect(sinDatos.gantt.moves.map((m) => m.reason)).toEqual(["Sin datos del terreno"]);
    expect(sinDatos.timeline.events.find((e) => e.includes("reubicar"))).toContain("(la posición queda sin datos)");
  });
});

// ---- Modelo por ubicación (paquete U, DESIGN §2 y §3) ----

describe("modelo por ubicación: el plan de la maqueta (5 equipos, 6 ubicaciones)", () => {
  const NB_ = "\u00a0";
  const where = (e: string, n: string): string => `E ${e} · N ${n}`;
  const U1 = where(`2${NB_}093,3`, `1${NB_}732,0`);
  const U2 = where(`1${NB_}591,3`, `1${NB_}200,0`);
  const U3 = where(`1${NB_}321,3`, `1${NB_}250,0`);
  const U4 = where(`1${NB_}812,0`, `1${NB_}455,7`);
  const U5 = where(`1${NB_}402,6`, `1${NB_}318,4`);
  const U6 = where(`2${NB_}210,5`, `1${NB_}160,2`);
  const COTAS: Readonly<Record<string, number>> = { [U1]: 964, [U2]: 989, [U3]: 955, [U4]: 940, [U5]: 970, [U6]: 1010 };
  const NAMES = ["Actual", "T1", "T2", "T3", "Año 1", "Año 2", "Año 3", "Año 4", "Año 5"];
  const DATES_9 = ["2026-12-01", "2027-03-01", "2027-06-01", "2027-09-01", "2027-12-01", "2028-12-01", "2029-12-01",
    "2030-12-01", "2031-12-01"];
  const NONE: PlanGanttStep = { installed: false, operational: false, milestone: null, where: null, cota: null };
  const at = (w: string, milestone: PlanGanttMilestoneKind | null, extra: Partial<PlanGanttStep> = {}): PlanGanttStep =>
    ({ installed: true, operational: true, milestone, where: w, cota: COTAS[w]!, ...extra });
  /** Un equipo en una ubicación desde `from` hasta `to` (índices de foto), con el hito de entrada si lo hay. */
  const stayIn = (steps: PlanGanttStep[], w: string, from: number, to: number, entry: PlanGanttMilestoneKind | null,
    extra: Partial<PlanGanttStep> = {}): void => {
    for (let i = from; i <= to; i++) steps[i] = at(w, i === from ? entry : null, i === from ? extra : {});
  };
  const blank = (): PlanGanttStep[] => Array.from({ length: 9 }, () => NONE);
  /** El equipo se retira en la foto `photo`. */
  const stepsRetire = (steps: PlanGanttStep[], photo: number): void => {
    steps[photo] = { ...NONE, milestone: "retire" };
  };

  function team1(): PlanGanttStep[] {
    const steps = blank();
    stayIn(steps, U1, 0, 3, "install");
    stayIn(steps, U2, 4, 8, "relocate", { reason: "Se mina", leftStatus: "Minada" });
    return steps;
  }
  function team2(): PlanGanttStep[] {
    const steps = blank();
    stayIn(steps, U3, 0, 5, "install");
    stayIn(steps, U5, 6, 8, "relocate", { reason: "Cubierta por relleno", leftStatus: "Cubierta" });
    return steps;
  }
  function team3(): PlanGanttStep[] {
    const steps = blank();
    stayIn(steps, U4, 0, 8, "install");
    return steps;
  }
  function team4(): PlanGanttStep[] {
    const steps = blank();
    stayIn(steps, U5, 0, 4, "install");
    steps[5] = { ...NONE, milestone: "retire" };
    return steps;
  }
  function team5(): PlanGanttStep[] {
    const steps = blank();
    stayIn(steps, U6, 4, 8, "install");
    return steps;
  }
  const build = (...teams: PlanGanttStep[][]) => buildPlanGantt({
    periods: NAMES.map((name, i) => ({ name, date: DATES_9[i]! })),
    radars: teams.map((steps, k) => ({ label: `Equipo ${k + 1}`, color: `#00000${k}`, steps })),
  });
  const gantt = build(team1(), team2(), team3(), team4(), team5());

  it("una fila por ubicación y en el orden del plan: U1, U2, U3, U5, U4, U6", () => {
    expect(gantt.locations.map((l) => l.where)).toEqual([U1, U2, U3, U5, U4, U6]);
    expect(gantt.locations.map((l) => l.name)).toEqual(["Cota 964 m", "Cota 989 m", "Cota 955 m", "Cota 970 m",
      "Cota 940 m", `Cota 1${NB_}010 m`]);
    expect(gantt.teams).toEqual([0, 1, 2, 3, 4].map((k) => ({ label: `Equipo ${k + 1}`, color: `#00000${k}` })));
  });

  it("los traslados salen del paso `relocate`: 0→1 y 2→3, con su foto y su motivo", () => {
    expect(gantt.moves).toEqual([
      { team: 0, photo: 4, from: 0, to: 1, reason: "Se mina" },
      { team: 1, photo: 6, from: 2, to: 3, reason: "Cubierta por relleno" },
    ]);
  });

  it("X2: la ubicación que se dejó: «Minada en Año 1» y «Cubierta en Año 3», hasta la última foto", () => {
    expect(gantt.locations.map((l) => l.fates)).toEqual([
      [{ from: 4, to: 8, since: 4, text: "Minada en Año 1", short: "Minada" }], [],
      [{ from: 6, to: 8, since: 6, text: "Cubierta en Año 3", short: "Cubierta" }], [], [], [],
    ]);
  });

  it("«Libre» es el hueco de Año 2 a Año 3 en U5, y solo ese", () => {
    expect(gantt.locations.map((l) => l.free)).toEqual([[], [], [], [{ from: 5, to: 6 }], [], []]);
  });

  it("las barras dicen el equipo y la duración: 12 meses, 48 meses, 36 meses, 24 meses, 60 meses", () => {
    const bars = gantt.locations.map((l) => l.stays.map((s) => [s.team, s.from, s.to, s.duration]));
    expect(bars).toEqual([
      [[0, 0, 4, "12 meses"]], [[0, 4, 8, "48 meses"]], [[1, 0, 6, "36 meses"]],
      [[3, 0, 5, "24 meses"], [1, 6, 8, "24 meses"]], [[2, 0, 8, "60 meses"]], [[4, 4, 8, "48 meses"]],
    ]);
    const all = gantt.locations.flatMap((l) => l.stays);
    for (const s of all) expect([s.muted, s.statusText]).toEqual([false, null]);
  });

  it("el Equipo 5 se instala en «Año 1»: su hito y su barra empiezan en la foto 4", () => {
    const loc = gantt.locations[5]!;
    expect(loc.marks).toEqual([{ team: 4, photo: 4, kind: "install" }]);
    expect(loc.stays[0]!.from).toBe(4);
  });

  it("los hitos van en la fila de su ubicación: la reubicación en la nueva y el retiro en la que se deja", () => {
    const marks = gantt.locations.map((l) => l.marks.map((m) => [m.team, m.photo, m.kind]));
    expect(marks).toEqual([
      [[0, 0, "install"]], [[0, 4, "relocate"]], [[1, 0, "install"]],
      [[3, 0, "install"], [3, 5, "retire"], [1, 6, "relocate"]], [[2, 0, "install"]], [[4, 4, "install"]],
    ]);
  });

  it("los años y las fotos no cambian", () => {
    expect(gantt.photos.map((p) => p.name)).toEqual(NAMES);
    expect(gantt.years.map((y) => y.label)).toEqual(["2027", "2028", "2029", "2030", "2031"]);
    expect(gantt.pages).toBe(1);
  });

  it("dos equipos en la misma ubicación y a la misma cota, uno tras otro, comparten fila", () => {
    const a = blank();
    stayIn(a, U1, 0, 3, "install");
    const b = blank();
    for (let i = 4; i <= 8; i++) b[i] = { ...at(U1, i === 4 ? "install" : null), cota: 964.4 };
    const shared = build(a, b);
    expect(shared.locations).toHaveLength(1);
    expect(shared.locations[0]!.name).toBe("Cota 964 m");
    expect(shared.locations[0]!.stays.map((s) => s.team)).toEqual([0, 1]);
    expect(shared.locations[0]!.marks.map((m) => [m.team, m.photo])).toEqual([[0, 0], [1, 4]]);
  });

  it("V7: dos estadías que se cruzan van en filas propias, justo debajo, con el mismo nombre y coordenadas", () => {
    const a = blank();
    stayIn(a, U1, 0, 8, "install");
    const b = blank();
    stayIn(b, U1, 2, 8, "install");
    const c = blank();
    stayIn(c, U2, 0, 8, "install");
    const crossed = build(a, c, b);
    expect(crossed.locations.map((l) => [l.name, l.where])).toEqual([
      ["Cota 964 m", U1], ["Cota 964 m", U1], ["Cota 989 m", U2],
    ]);
    expect(crossed.locations.map((l) => l.stays.map((s) => [s.team, s.from, s.to]))).toEqual([
      [[0, 0, 8]], [[2, 2, 8]], [[1, 0, 8]],
    ]);
    // Dentro de una fila las barras nunca se superponen.
    for (const loc of crossed.locations) {
      loc.stays.forEach((s, i) => {
        expect(loc.stays.slice(i + 1).every((o) => o.from >= s.to || o.to <= s.from)).toBe(true);
      });
    }
  });

  it("V7: tres estadías que se cruzan usan tres filas, y una que ya no se cruza vuelve a la primera", () => {
    const mk = (from: number, to: number): PlanGanttStep[] => {
      const steps = blank();
      stayIn(steps, U1, from, to, "install");
      return steps;
    };
    const three = build(mk(0, 4), mk(1, 6), mk(2, 3), mk(5, 8));
    expect(three.locations.map((l) => l.stays.map((s) => [s.team, s.from, s.to]))).toEqual([
      [[0, 0, 5], [3, 5, 8]], [[1, 1, 7]], [[2, 2, 4]],
    ]);
  });

  it("V7: el «Libre» de una ubicación con dos filas cuenta los huecos de todo el lugar y va en la primera fila", () => {
    const a = blank();
    stayIn(a, U1, 0, 2, "install");
    const b = blank();
    stayIn(b, U1, 1, 3, "install");
    const c = blank();
    stayIn(c, U1, 6, 8, "install");
    const g = build(a, b, c);
    expect(g.locations).toHaveLength(2);
    expect(g.locations.map((l) => l.free)).toEqual([[{ from: 4, to: 6 }], []]);
  });

  it("la misma ubicación vuelve a usarse por el mismo equipo: una sola fila", () => {
    const steps = blank();
    stayIn(steps, U1, 0, 1, "install");
    stayIn(steps, U2, 2, 3, "relocate", { reason: "Cambio planificado" });
    stayIn(steps, U1, 4, 8, "relocate", { reason: "Cambio planificado" });
    const back = build(steps);
    expect(back.locations.map((l) => l.where)).toEqual([U1, U2]);
    expect(back.moves.map((m) => [m.from, m.to, m.photo])).toEqual([[0, 1, 2], [1, 0, 4]]);
    expect(back.locations[0]!.stays.map((s) => [s.from, s.to])).toEqual([[0, 2], [4, 8]]);
  });

  it("una reubicación en la última foto es un hito y un traslado, sin barra", () => {
    const steps = blank();
    stayIn(steps, U1, 0, 7, "install");
    steps[8] = at(U2, "relocate", { reason: "Se mina", leftStatus: "Minada" });
    const last = build(steps);
    expect(last.locations.map((l) => l.where)).toEqual([U1, U2]);
    expect(last.locations[1]!.stays).toEqual([]);
    expect(last.locations[1]!.marks).toEqual([{ team: 0, photo: 8, kind: "relocate" }]);
    expect(last.moves).toEqual([{ team: 0, photo: 8, from: 0, to: 1, reason: "Se mina" }]);
    expect(last.locations[0]!.fates).toEqual([]);
    expect(last.locations[0]!.stays.map((s) => [s.from, s.to])).toEqual([[0, 8]]);
  });

  it("sin `where` cada estadía tiene su propia fila, aunque sea del mismo equipo", () => {
    const steps = blank();
    stayIn(steps, U1, 0, 2, "install");
    for (let i = 3; i <= 5; i++) steps[i] = { ...at(U1, i === 3 ? "relocate" : null), where: null, reason: "Se mina" };
    for (let i = 0; i <= 2; i++) steps[i] = { ...steps[i]!, where: null };
    const loose = build(steps, steps);
    expect(loose.locations.map((l) => l.where)).toEqual([null, null, null, null]);
    expect(loose.locations.map((l) => l.stays.map((s) => s.team))).toEqual([[0], [0], [1], [1]]);
    expect(loose.moves.map((m) => [m.team, m.from, m.to])).toEqual([[0, 0, 1], [1, 2, 3]]);
  });

  it("sin cota la fila no tiene nombre", () => {
    const steps = blank();
    for (let i = 0; i <= 8; i++) steps[i] = { ...at(U1, i === 0 ? "install" : null), cota: null };
    expect(build(steps).locations[0]!.name).toBeNull();
  });

  it("la cota se redondea: 963,5 da 964 y 1 009,6 da «1 010»", () => {
    const one = (z: number) => {
      const steps = blank();
      for (let i = 0; i <= 8; i++) steps[i] = { ...at(U1, i === 0 ? "install" : null), cota: z };
      return build(steps).locations[0]!.name;
    };
    expect(one(963.5)).toBe("Cota 964 m");
    expect(one(1009.6)).toBe(`Cota 1${NB_}010 m`);
    expect(one(99.4)).toBe("Cota 99 m");
  });

  it("X4: la cota se redondea como `roundTenths` (la mitad se aleja del cero) y conserva el signo", () => {
    const one = (z: number) => {
      const steps = blank();
      for (let i = 0; i <= 8; i++) steps[i] = { ...at(U1, i === 0 ? "install" : null), cota: z };
      return build(steps).locations[0]!.name;
    };
    expect(one(-964.5)).toBe("Cota -965 m");
    expect(one(-1234)).toBe(`Cota -1${NB_}234 m`);
    expect(one(954.5)).toBe("Cota 955 m");
    expect(one(-964.4)).toBe("Cota -964 m");
    expect(one(-0.4)).toBe("Cota 0 m");
    expect(one(-0.5)).toBe("Cota -1 m");
    expect(one(0.5)).toBe("Cota 1 m");
    expect(one(-99999.5)).toBe(`Cota -100${NB_}000 m`);
  });

  it("un traslado con estado no pone marca si otro equipo llega a esa ubicación en la misma foto", () => {
    const a = blank();
    stayIn(a, U1, 0, 3, "install");
    stayIn(a, U2, 4, 8, "relocate", { reason: "Se mina", leftStatus: "Minada" });
    const b = blank();
    stayIn(b, U2, 0, 3, "install");
    stayIn(b, U1, 4, 8, "relocate", { reason: "Cambio planificado" });
    const swap = build(a, b);
    expect(swap.locations.map((l) => l.fates)).toEqual([[], []]);
    expect(swap.locations.map((l) => l.free)).toEqual([[], []]);
  });

  it("un traslado sin estado (cambio planificado) deja «Libre» si nadie llega, y nada tras el último tramo", () => {
    const a = blank();
    stayIn(a, U1, 0, 3, "install");
    stayIn(a, U2, 4, 8, "relocate", { reason: "Cambio planificado" });
    const b = blank();
    stayIn(b, U3, 0, 1, "install");
    stayIn(b, U1, 6, 8, "install");
    const free = build(a, b);
    expect(free.locations.map((l) => l.where)).toEqual([U1, U2, U3]);
    expect(free.locations[0]!.free).toEqual([{ from: 4, to: 6 }]);
    expect(free.locations[0]!.fates).toEqual([]);
    expect(free.locations[2]!.free).toEqual([]);
  });

  it("el estado de la ubicación que ya no sirve cubre hasta que llega otro equipo, y ahí no hay «Libre»", () => {
    const a = blank();
    stayIn(a, U1, 0, 3, "install");
    stayIn(a, U2, 4, 8, "relocate", { reason: "Se mina", leftStatus: "Minada" });
    const b = blank();
    stayIn(b, U1, 6, 8, "install");
    const arrive = build(a, b);
    expect(arrive.locations[0]!.fates).toEqual([
      { from: 4, to: 6, since: 4, text: "Minada en Año 1", short: "Minada" },
    ]);
    expect(arrive.locations[0]!.free).toEqual([]);
  });

  /** Un equipo que se queda en `U1` hasta la foto 3 y se reubica en la 4; las fotos `bad` ya no sirven (tenues). */
  function leaves(bad: Readonly<Record<number, string>>, leftStatus: string): PlanGanttStep[] {
    const steps = blank();
    stayIn(steps, U1, 0, 3, "install");
    for (const [photo, status] of Object.entries(bad)) {
      const i = Number(photo);
      const first = Object.keys(bad).map(Number).sort((a, b) => a - b)[0];
      steps[i] = at(U1, i === first ? "pending" : null, { operational: false, statusText: status });
    }
    stayIn(steps, U2, 4, 8, "relocate", { reason: "Se mina", leftStatus });
    return steps;
  }
  const fatesOf = (steps: PlanGanttStep[]) => build(steps).locations[0]!.fates;

  it("X1: la fecha del rayado es la primera foto en que la posición dejó de servir, no la del traslado", () => {
    // Pendiente en T2 (foto 2), sigue minada en T3 y se reubica en Año 1 (foto 4).
    expect(fatesOf(leaves({ 2: "Minada", 3: "Minada" }, "Minada"))).toEqual([
      { from: 4, to: 8, since: 2, text: "Minada en T2", short: "Minada" },
    ]);
  });

  it("X1: si la posición dejó de servir justo en la foto del traslado, la fecha es la del traslado", () => {
    expect(fatesOf(leaves({}, "Minada"))).toEqual([
      { from: 4, to: 8, since: 4, text: "Minada en Año 1", short: "Minada" },
    ]);
  });

  it("X1: la racha se corta donde el estado cambia: Cubierta en T2 y Minada en T3 dan «Minada en T3»", () => {
    expect(fatesOf(leaves({ 2: "Cubierta", 3: "Minada" }, "Minada"))).toEqual([
      { from: 4, to: 8, since: 3, text: "Minada en T3", short: "Minada" },
    ]);
  });

  it("X1: una racha de otro estado justo antes del traslado no cuenta", () => {
    expect(fatesOf(leaves({ 3: "Cubierta" }, "Minada"))).toEqual([
      { from: 4, to: 8, since: 4, text: "Minada en Año 1", short: "Minada" },
    ]);
  });

  it("X1: la racha empieza en la instalación si el equipo se instaló en una posición que ya no servía", () => {
    const steps = blank();
    for (let i = 0; i <= 3; i++) {
      steps[i] = at(U1, i === 0 ? "install" : null, { operational: false, statusText: "Minada" });
    }
    stayIn(steps, U2, 4, 8, "relocate", { reason: "Se mina", leftStatus: "Minada" });
    expect(fatesOf(steps)).toEqual([{ from: 4, to: 8, since: 0, text: "Minada en Actual", short: "Minada" }]);
  });

  it("X1: la racha no sale de la estadía: lo que pasó en la ubicación anterior del equipo no cuenta", () => {
    const steps = blank();
    stayIn(steps, U1, 0, 1, "install");
    steps[1] = at(U1, null, { operational: false, statusText: "Minada" });
    stayIn(steps, U2, 2, 4, "relocate", { reason: "Se mina", leftStatus: "Minada" });
    stayIn(steps, U3, 5, 8, "relocate", { reason: "Se mina", leftStatus: "Minada" });
    const g = build(steps);
    expect(g.locations.map((l) => l.fates)).toEqual([
      [{ from: 2, to: 8, since: 1, text: "Minada en T1", short: "Minada" }],
      [{ from: 5, to: 8, since: 5, text: "Minada en Año 2", short: "Minada" }],
      [],
    ]);
  });

  it.each([
    ["Minada", "Minada en T3", "Minada"], ["Cubierta", "Cubierta en T3", "Cubierta"],
    ["Sin datos", "Sin datos en T3", "Sin datos"], ["Fuera", "Fuera del terreno en T3", "Fuera"],
  ])("X2: el estado «%s» dice «%s» y su forma corta «%s»", (status, text, short) => {
    expect(fatesOf(leaves({ 3: status }, status))).toEqual([{ from: 4, to: 8, since: 3, text, short }]);
  });

  it("X1: con un plan real, pendiente y reubicación al período siguiente fecha el rayado en el pendiente", () => {
    const placements = [first(0, 70, 70), copy(0, 70, 70), copy(0, 70, 70), copy(0, 70, 70), first(4, 130, 130),
      copy(4, 130, 130)];
    const model = buildPlanReportModel(realInput([placements]));
    expect(model.timeline.rows[0]!.cells).toEqual(["Equipo 1", "Instalar", "Operativa", "Operativa", "Minada",
      "Reubicar", "Operativa"]);
    expect(model.gantt.locations[0]!.fates).toEqual([
      { from: 4, to: 5, since: 3, text: "Minada en T3", short: "Minada" },
    ]);
  });

  it("X3: las mismas coordenadas a otra cota son otra fila, con su cota y a continuación de la anterior", () => {
    const a = blank();
    stayIn(a, U1, 0, 8, "install");
    const b = blank();
    for (let i = 4; i <= 8; i++) b[i] = { ...at(U1, i === 4 ? "install" : null), cota: 958 };
    const g = build(a, b);
    expect(g.locations.map((l) => [l.name, l.where])).toEqual([["Cota 964 m", U1], ["Cota 958 m", U1]]);
    expect(g.locations.map((l) => l.stays.map((s) => [s.team, s.from, s.to]))).toEqual([[[0, 0, 8]], [[1, 4, 8]]]);
  });

  it("X3: el nombre de la fila es la cota del equipo que la ocupa, aunque llegue primero el de otra cota", () => {
    const a = blank();
    for (let i = 4; i <= 8; i++) a[i] = { ...at(U1, i === 4 ? "install" : null), cota: 958 };
    const b = blank();
    stayIn(b, U1, 0, 3, "install");
    const g = build(a, b);
    expect(g.locations.map((l) => l.name)).toEqual(["Cota 958 m", "Cota 964 m"]);
    expect(g.locations.map((l) => l.stays.map((s) => s.team))).toEqual([[0], [1]]);
  });

  it("X3: el mismo equipo que vuelve a la misma coordenada a otra cota abre otra fila, y el orden no cambia", () => {
    const steps = blank();
    stayIn(steps, U1, 0, 1, "install");
    stayIn(steps, U2, 2, 3, "relocate", { reason: "Se mina", leftStatus: "Minada" });
    for (let i = 4; i <= 8; i++) {
      steps[i] = { ...at(U1, i === 4 ? "relocate" : null, i === 4 ? { reason: "Cambio planificado" } : {}), cota: 958 };
    }
    const g = build(steps);
    expect(g.locations.map((l) => l.name)).toEqual(["Cota 964 m", "Cota 989 m", "Cota 958 m"]);
    expect(g.moves.map((m) => [m.photo, m.from, m.to])).toEqual([[2, 0, 1], [4, 1, 2]]);
  });

  it("X3: dos cotas que redondean al mismo metro comparten fila y una sin cota es otra fila", () => {
    const mk = (cota: number | null, from: number, to: number): PlanGanttStep[] => {
      const steps = blank();
      for (let i = from; i <= to; i++) steps[i] = { ...at(U1, i === from ? "install" : null), cota };
      return steps;
    };
    const same = build(mk(963.6, 0, 3), mk(964.4, 4, 8));
    expect(same.locations).toHaveLength(1);
    const none = build(mk(964, 0, 3), mk(null, 4, 8));
    expect(none.locations.map((l) => l.name)).toEqual(["Cota 964 m", null]);
  });

  it("X3: un «Libre» no cruza cotas: la ubicación a otra cota no cierra el hueco de la anterior", () => {
    const a = blank();
    stayIn(a, U1, 0, 2, "install");
    stepsRetire(a, 3);
    const b = blank();
    for (let i = 6; i <= 8; i++) b[i] = { ...at(U1, i === 6 ? "install" : null), cota: 958 };
    const g = build(a, b);
    expect(g.locations.map((l) => [l.name, l.free])).toEqual([["Cota 964 m", []], ["Cota 958 m", []]]);
  });

  it("A12: el pendiente de un equipo reubicado va en la fila de la estadía donde ocurre, no en la primera", () => {
    const steps = blank();
    stayIn(steps, U1, 0, 1, "install");
    stayIn(steps, U2, 2, 8, "relocate", { reason: "Se mina", leftStatus: "Minada" });
    steps[5] = at(U2, "pending", { operational: false, statusText: "Minada" });
    const g = build(steps);
    expect(g.locations.map((l) => l.marks.map((m) => [m.photo, m.kind]))).toEqual([
      [[0, "install"]], [[2, "relocate"], [5, "pending"]],
    ]);
  });

  it("A8: una estadía contenida en otra no cierra el hueco antes de tiempo: no hay «Libre» bajo una barra", () => {
    const a = blank();
    stayIn(a, U1, 0, 5, "install");
    stepsRetire(a, 6);
    const b = blank();
    stayIn(b, U1, 1, 2, "install");
    const c = blank();
    stayIn(c, U1, 4, 8, "install");
    const g = build(a, b, c);
    expect(g.locations.every((l) => l.free.length === 0)).toBe(true);
  });

  it("A10: el rayado va en la fila de la estadía que se fue, aunque sea la segunda fila de la ubicación", () => {
    const a = blank();
    stayIn(a, U1, 0, 4, "install");
    stepsRetire(a, 5);
    const b = blank();
    stayIn(b, U1, 2, 4, "install");
    stayIn(b, U2, 5, 8, "relocate", { reason: "Se mina", leftStatus: "Minada" });
    const g = build(a, b);
    expect(g.locations.map((l) => [l.where, l.fates.length])).toEqual([[U1, 0], [U1, 1], [U2, 0]]);
    expect(g.locations[1]!.fates).toEqual([{ from: 5, to: 8, since: 5, text: "Minada en Año 2", short: "Minada" }]);
  });

  it("A1: la llegada en la última foto a una ubicación que sigue ocupada va en otra fila de la ubicación", () => {
    const a = blank();
    stayIn(a, U1, 0, 8, "install");
    const b = blank();
    stayIn(b, U2, 0, 7, "install");
    b[8] = at(U1, "relocate", { reason: "Cambio planificado" });
    const g = build(a, b);
    expect(g.locations.map((l) => [l.where, l.stays.map((s) => s.team)])).toEqual([[U1, [0]], [U1, []], [U2, [1]]]);
    expect(g.moves).toEqual([{ team: 1, photo: 8, from: 2, to: 1, reason: "Cambio planificado" }]);
  });

  it("N1: un paso operativo con `statusText` escrito corta la racha del rayado", () => {
    // Fotos 1 y 2 operativas con «Minada» escrito (dato sobrante); deja de servir en la 3 y se deja en la 4.
    const steps = blank();
    stayIn(steps, U1, 0, 3, "install");
    steps[1] = at(U1, null, { statusText: "Minada" });
    steps[2] = at(U1, null, { statusText: "Minada" });
    steps[3] = at(U1, "pending", { operational: false, statusText: "Minada" });
    stayIn(steps, U2, 4, 8, "relocate", { reason: "Se mina", leftStatus: "Minada" });
    expect(fatesOf(steps)).toEqual([{ from: 4, to: 8, since: 3, text: "Minada en T3", short: "Minada" }]);
  });

  it("N5: −964,5 y −965,2 en el mismo punto comparten la fila «Cota -965 m»", () => {
    const mk = (cota: number, from: number, to: number): PlanGanttStep[] => {
      const steps = blank();
      for (let i = from; i <= to; i++) steps[i] = { ...at(U1, i === from ? "install" : null), cota };
      return steps;
    };
    const g = build(mk(-964.5, 0, 3), mk(-965.2, 4, 8));
    expect(g.locations.map((l) => l.name)).toEqual(["Cota -965 m"]);
    expect(g.locations[0]!.stays.map((st) => st.team)).toEqual([0, 1]);
  });

  it("N6c: una cota nula y una cota 0 en el mismo punto van en dos filas", () => {
    const mk = (cota: number | null, from: number, to: number): PlanGanttStep[] => {
      const steps = blank();
      for (let i = from; i <= to; i++) steps[i] = { ...at(U1, i === from ? "install" : null), cota };
      return steps;
    };
    const g = build(mk(null, 0, 3), mk(0, 4, 8));
    expect(g.locations.map((l) => l.name)).toEqual([null, "Cota 0 m"]);
    expect(g.locations.map((l) => l.stays.map((st) => st.team))).toEqual([[0], [1]]);
  });

  it("la escala «uniform» no trae duraciones", () => {
    const uniform = buildPlanGantt({
      periods: NAMES.map((name) => ({ name, date: null })),
      radars: [{ label: "Equipo 1", color: "#000000", steps: team3() }],
    });
    expect(uniform.scale).toBe("uniform");
    expect(uniform.locations[0]!.stays.map((s) => s.duration)).toEqual([null]);
  });

  it("un tramo tenue lleva su estado, se funde con el siguiente igual y no lleva duración si no hay fechas", () => {
    const steps = blank();
    stayIn(steps, U1, 0, 8, "install");
    steps[3] = at(U1, "pending", { operational: false, statusText: "Minada" });
    steps[4] = at(U1, null, { operational: false, statusText: "Minada" });
    steps[5] = at(U1, null, { operational: false, statusText: "Cubierta" });
    const tenue = build(steps);
    expect(tenue.locations[0]!.stays.map((s) => [s.from, s.to, s.muted, s.statusText])).toEqual([
      [0, 3, false, null], [3, 5, true, "Minada"], [5, 6, true, "Cubierta"], [6, 8, false, null],
    ]);
    expect(tenue.locations[0]!.marks.map((m) => [m.photo, m.kind])).toEqual([[0, "install"], [3, "pending"]]);
  });

  it("la duración: con menos de 30 días se dice en días y desde 30 días en meses de 30,4375 días", () => {
    const dated = (dates: readonly string[]) => buildPlanGantt({
      periods: dates.map((date, i) => ({ name: `P${i + 1}`, date })),
      radars: [{ label: "Equipo 1", color: "#000000", steps: dates.map((_, i) => at(U1, i === 0 ? "install" : null)) }],
    }).locations[0]!.stays.map((s) => s.duration);
    expect(dated(["2027-01-01", "2027-01-02"])).toEqual(["1 día"]);
    expect(dated(["2027-01-01", "2027-01-16"])).toEqual(["15 días"]);
    expect(dated(["2027-01-01", "2027-01-21"])).toEqual(["20 días"]);
    expect(dated(["2027-01-01", "2027-01-30"])).toEqual(["29 días"]);
    expect(dated(["2027-01-01", "2027-01-31"])).toEqual(["1 mes"]);
    expect(dated(["2027-01-01", "2027-02-01"])).toEqual(["1 mes"]);
    expect(dated(["2027-01-01", "2027-02-15"])).toEqual(["1 mes"]);
    expect(dated(["2027-01-01", "2027-02-16"])).toEqual(["2 meses"]);
    expect(dated(["2027-01-01", "2027-12-31"])).toEqual(["12 meses"]);
    // 1 826 días son 59,98 meses de 30,4375 días y darían 60,87 con 30 días por mes.
    expect(dated(["2027-01-01", "2032-01-01"])).toEqual(["60 meses"]);
    expect(dated(["2027-01-01", "2027-12-01"])).toEqual(["11 meses"]);
    // 365 días son 11,99 meses: «12 meses».
    expect(dated(["2027-01-01", "2028-01-01"])).toEqual(["12 meses"]);
  });

  it("rechaza un equipo cuyos pasos no son uno por período", () => {
    expect(() => build([NONE, NONE])).toThrow(RangeError);
  });

  it("sin equipos instalados no hay filas y hay una página", () => {
    const empty = build([...blank()], [...blank()]);
    expect(empty.locations).toEqual([]);
    expect(empty.moves).toEqual([]);
    expect(empty.pages).toBe(1);
  });
});

describe("modelo por ubicación: páginas", () => {
  const many = (count: number) => {
    const steps = (k: number): PlanGanttStep[] => [
      { installed: true, operational: true, milestone: "install", where: `E ${k},0 · N 1,0`, cota: 900 + k },
      { installed: true, operational: true, milestone: null, where: `E ${k},0 · N 1,0`, cota: 900 + k },
    ];
    return buildPlanGantt({
      periods: [{ name: "A", date: null }, { name: "B", date: null }],
      radars: Array.from({ length: count }, (_, k) => ({
        label: `Equipo ${k + 1}`, color: "#000000", steps: steps(k),
      })),
    });
  };

  it("25 ubicaciones dan 3 páginas, repartidas 9, 8 y 8", () => {
    const gantt = many(25);
    expect(gantt.locations).toHaveLength(25);
    expect(gantt.pages).toBe(3);
    expect(ganttPageSlices(25, gantt.pages)).toEqual([[0, 9], [9, 17], [17, 25]]);
  });

  it.each([[0, 1], [1, 1], [9, 1], [10, 2], [18, 2], [19, 3], [27, 3], [28, 4]])(
    "%i filas dan %i página(s)", (rows, pages) => {
      expect(ganttPagesFor(rows)).toBe(pages);
    });

  it.each([[10, [5, 5]], [9, [9]], [18, [9, 9]], [28, [7, 7, 7, 7]], [11, [6, 5]], [0, [0]]])(
    "%i filas se reparten parejo y las primeras llevan la fila extra", (rows, sizes) => {
      expect(ganttPageSlices(rows, ganttPagesFor(rows)).map(([a, b]) => b - a)).toEqual(sizes);
    });

  it("X5: GANTT_ROWS_PER_PAGE es 9: con 10 filas la carta ocupa 2 hojas de 5", () => {
    expect(GANTT_ROWS_PER_PAGE).toBe(9);
    expect(ganttPageSlices(10, ganttPagesFor(10))).toEqual([[0, 5], [5, 10]]);
  });
});

describe("modelo por ubicación con `buildPlanReportModel` (plan real, terrenos distintos por período)", () => {
  const relocations = LEGIBLE_RELOCATIONS.map(([, from, to]) => [
    first(0, ...from), copy(0, ...from), copy(0, ...from), first(3, ...to), copy(3, ...to), copy(3, ...to),
  ]);
  const model = buildPlanReportModel(realInput(relocations));
  const LEFT = ["Minada", "Cubierta", "Sin datos", "Fuera", null] as const;

  it("las cinco razones: `reason` y `leftStatus` salen de la misma clasificación que «Qué pasa y cuándo»", () => {
    LEGIBLE_RELOCATIONS.forEach(([name, , , short, long], k) => {
      const move = model.gantt.moves.find((m) => m.team === k)!;
      expect(move.reason, name).toBe(short);
      const event = model.timeline.events.find((e) => e.startsWith(`Equipo ${k + 1}: reubicar`))!;
      expect(event, name).toContain(`(${long})`);
      const fate = model.gantt.locations[move.from]!.fates;
      if (LEFT[k] === null) expect(fate, name).toEqual([]);
      else {
        const phrase = LEFT[k] === "Fuera" ? "Fuera del terreno" : LEFT[k];
        expect(fate, name).toEqual([{ from: 3, to: 5, since: 3, text: `${phrase} en T3`, short: LEFT[k] }]);
      }
    });
  });

  it("cada equipo ocupa dos ubicaciones: 10 filas, y el traslado de cada uno va de la suya a la nueva", () => {
    expect(model.gantt.locations).toHaveLength(10);
    model.gantt.moves.forEach((move, k) => {
      expect([move.from, move.to, move.photo]).toEqual([2 * k, 2 * k + 1, 3]);
    });
  });

  it("la cota es la de instalación del equipo y el nombre la redondea", () => {
    for (const loc of model.gantt.locations) expect(loc.name).toBe("Cota 100 m");
  });

  it("la cota es igual a `installGroundZ` de la colocación: 987,4 da «Cota 987 m» y un valor no finito da null", () => {
    const at = (z: number): PlanPlacement[] => REAL_NAMES.map((_, i): PlanPlacement => ({
      kind: "installed", x: 70, y: 70, heightAboveGroundM: 2, installGroundZ: z, installedInPeriodId: pid(0),
      azCenterDeg: null, source: i === 0 ? "manual" : "copied",
    }));
    expect(buildPlanReportModel(realInput([at(987.4)])).gantt.locations.map((l) => l.name)).toEqual(["Cota 987 m"]);
    expect(buildPlanReportModel(realInput([at(1009.6)])).gantt.locations[0]!.name).toBe("Cota 1\u00a0010 m");
    expect(buildPlanReportModel(realInput([at(Number.NaN)])).gantt.locations[0]!.name).toBeNull();
  });

  it("X3 con un plan real (α-2): el mismo punto a otra cota tras minar es otra fila, con su propia cota", () => {
    const at = (z: number, p0: number): PlanPlacement[] => REAL_NAMES.map((_, i): PlanPlacement => (i < p0
      ? NOT_INSTALLED
      : { kind: "installed", x: 70, y: 70, heightAboveGroundM: 2, installGroundZ: z, installedInPeriodId: pid(p0),
        azCenterDeg: null, source: i === p0 ? "manual" : "copied" }));
    const mined = buildPlanReportModel(realInput([at(100, 0), at(94, 4)]));
    expect(mined.gantt.locations.map((l) => [l.name, l.where])).toEqual([
      ["Cota 100 m", "E 70,0 · N 70,0"], ["Cota 94 m", "E 70,0 · N 70,0"],
    ]);
    expect(mined.gantt.locations.map((l) => [...new Set(l.stays.map((s) => s.team))])).toEqual([[0], [1]]);
  });

  it("con más de 9 ubicaciones `pageCount` suma una página por cada hoja de continuación", () => {
    const many = (count: number) => buildPlanReportModel(realInput(
      Array.from({ length: count }, (_, k) => stay(0, 10 + k * 7, 20 + k * 5))));
    const twelve = many(12);
    expect(twelve.gantt.locations).toHaveLength(12);
    expect(twelve.gantt.pages).toBe(2);
    expect(twelve.pageCount).toBe(twelve.periods.length + 4 + 2);
    const nine = many(9);
    expect(nine.gantt.pages).toBe(1);
    expect(nine.pageCount).toBe(nine.periods.length + 5);
  });

  it("X5: con 10 filas (5 equipos con 2 ubicaciones) la carta ocupa 2 hojas y `pageCount` suma una página", () => {
    expect(model.gantt.pages).toBe(2);
    expect(model.pageCount).toBe(model.periods.length + 6);
  });
});

describe("B8: la Gantt nombra a los equipos por su número, como el resto del PDF", () => {
  it("con el Equipo 1 borrado, los equipos 2 y 3 se llaman igual en la Gantt, la línea de tiempo y las páginas", () => {
    const model = buildPlanReportModel(realInput([stay(0, 80, 80), stay(0, 240, 60)], [2, 3]));
    expect(model.gantt.teams.map((t) => t.label)).toEqual(["Equipo 2", "Equipo 3"]);
    expect(model.timeline.rows.map((r) => r.label)).toEqual(["Equipo 2", "Equipo 3"]);
    expect(model.timeline.rows.map((r) => r.cells[0])).toEqual(["Equipo 2", "Equipo 3"]);
  });
});

describe("brechas de las mutaciones de los revisores (commit 6): A15 y A22", () => {
  const at = (
    milestone: PlanGanttMilestoneKind | null, where: string, extra: Partial<PlanGanttStep> = {},
  ): PlanGanttStep => ({ installed: true, operational: true, milestone, where, cota: 900, ...extra });
  const dates = ["2026-12-01", "2027-03-01", "2027-06-01", "2027-09-01"];
  const periods = dates.map((date, i) => ({ name: `P${i + 1}`, date }));
  const team = (k: number, steps: PlanGanttStep[]) => ({ label: `Equipo ${k}`, color: `#00000${k}`, steps });

  it("A15: los traslados salen ordenados por foto y, en la misma foto, por equipo", () => {
    const gantt = buildPlanGantt({
      periods,
      radars: [
        team(1, [at("install", "A"), at(null, "A"), at(null, "A"), at("relocate", "B", { reason: "Se mina" })]),
        team(2, [
          at("install", "C"), at("relocate", "D", { reason: "Cambio planificado" }), at(null, "D"), at(null, "D"),
        ]),
        team(3, [at("install", "E"), at("relocate", "F", { reason: "Se mina" }), at(null, "F"), at(null, "F")]),
      ],
    });
    expect(gantt.moves.map((m) => [m.photo, m.team])).toEqual([[1, 1], [1, 2], [3, 0]]);
  });

  it("A22: una cota que no es finita se descarta: la fila queda sin nombre de cota", () => {
    for (const cota of [Infinity, -Infinity, NaN]) {
      const gantt = buildPlanGantt({
        periods,
        radars: [team(1, [
          at("install", "A", { cota }), at(null, "A", { cota }), at(null, "A", { cota }), at(null, "A", { cota }),
        ])],
      });
      expect(gantt.locations.map((l) => l.name), `cota ${cota}`).toEqual([null]);
    }
  });
});
