/**
 * Página «Carta Gantt de los equipos» del PDF del plan (DESIGN §5, §6 y §8.1): posición en el documento, tamaño de
 * letra, márgenes, solapes y casos extremos. El PDF se arma con modelos sintéticos y jsPDF registra cada `text()`.
 *
 * Paquete L (carta legible al proyectarla): coordenadas en las barras, estado en el tramo claro, motivo bajo la
 * reubicación, filas adaptables, tipografía de 10/9 pt y remisión a la página 3.
 *
 * También se capturan las formas (rectángulos, líneas, rombos y triángulos) con su relleno, su trazo y su opacidad,
 * para afirmar dónde se dibuja cada barra, cada hito y cada año.
 *
 * Con `GANTT_PDF_DIR` el test escribe los PDF de los casos grandes en esa carpeta (evidencia visual).
 */
import { jsPDF } from "jspdf";
import { describe, expect, it, vi } from "vitest";
import {
  GANTT_HEAD_CLEAR, GANTT_HEAD_WIDTH, GANTT_MARK_CLEARANCE_SHRUNK, GANTT_MARK_GAP, GANTT_MARK_MIN_SHRUNK,
  buildPlanGantt, ganttMarkRoom, ganttPageSlices,
} from "./planGantt";
import type { PlanGanttMilestoneKind, PlanGanttStep, PlanReportGantt, PlanReportGanttMove } from "./planGantt";
import { generatePlanReportPdf, winAnsiText } from "./planPdf";
import type { PlanReportModel, PlanReportPeriod } from "./planReport";
import type { ReportModel, ReportRaster } from "./types";

/** Página A4 apaisada, margen y eje de la Gantt (`planPdf.ts`), en mm. */
const W = 297;
const M = 12;
const AXIS_X0 = M + 30 + 4;
const AXIS_X1 = W - M - 4;
const PT_MM = 25.4 / 72;
const EPS = 0.01;
const INK = "#1f2a44";
const WHITE = "#ffffff";

interface Draw {
  readonly s: string;
  readonly left: number;
  readonly right: number;
  readonly y: number;
  readonly size: number;
  readonly page: number;
  readonly color: string;
  /** El orden de dibujo, común a textos y formas. */
  readonly seq: number;
}
interface Shape {
  readonly kind: "rect" | "line" | "lines" | "triangle";
  readonly page: number;
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  readonly fill: string;
  readonly draw: string;
  readonly opacity: number;
  readonly mode: string;
  readonly lineWidth: number;
  /** El patrón de trazo vigente: «» continuo, «1.2,1» discontinuo. */
  readonly dash: string;
  readonly seq: number;
}
const captured = vi.hoisted(() => ({ draws: [] as Draw[], shapes: [] as Shape[], next: 0 }));

type Method = (...a: unknown[]) => unknown;
const SHAPE_KINDS = ["rect", "line", "lines", "triangle"] as const;

vi.mock("jspdf", async (importOriginal) => {
  const real = await importOriginal<typeof import("jspdf")>();
  const Capturing = function (this: unknown, ...args: ConstructorParameters<typeof real.jsPDF>) {
    const doc = new real.jsPDF(...args);
    const api = doc as unknown as Record<string, Method>;
    const state = { fill: "", draw: "", text: "", opacity: 1, lineWidth: 0, dash: "", depth: 0, stack: [] as number[] };
    const page = (): number => doc.getCurrentPageInfo().pageNumber;
    const wrap = (name: string, before: Method): void => {
      const original = api[name]!.bind(doc);
      api[name] = (...a: unknown[]) => {
        before(...a);
        return original(...a);
      };
    };
    wrap("setFillColor", (...a) => { state.fill = a.join(","); });
    wrap("setDrawColor", (...a) => { state.draw = a.join(","); });
    wrap("setTextColor", (...a) => { state.text = a.join(","); });
    wrap("setLineWidth", (w) => { state.lineWidth = Number(w); });
    wrap("setLineDashPattern", (pattern) => { state.dash = (pattern as number[]).join(","); });
    wrap("setGState", (gs) => { state.opacity = (gs as { opacity?: number }).opacity ?? state.opacity; });
    wrap("saveGraphicsState", () => { state.stack.push(state.opacity); });
    wrap("restoreGraphicsState", () => { state.opacity = state.stack.pop() ?? 1; });
    // jsPDF dibuja `line` y `triangle` llamando a `this.lines`: solo cuenta la llamada exterior.
    for (const name of SHAPE_KINDS) {
      const original = api[name]!.bind(doc);
      api[name] = (...a: unknown[]) => {
        state.depth++;
        try {
          return original(...a);
        } finally {
          state.depth--;
        }
      };
    }
    const shape = (kind: Shape["kind"], xs: number[], ys: number[], mode: unknown): void => {
      if (state.depth > 0) return;
      captured.shapes.push({
        kind, page: page(), x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys),
        fill: state.fill, draw: state.draw, opacity: state.opacity, mode: String(mode ?? "S"),
        lineWidth: state.lineWidth, dash: state.dash, seq: captured.next++,
      });
    };
    wrap("rect", (x, y, w, h, mode) => {
      shape("rect", [Number(x), Number(x) + Number(w)], [Number(y), Number(y) + Number(h)], mode);
    });
    wrap("line", (x1, y1, x2, y2) => shape("line", [Number(x1), Number(x2)], [Number(y1), Number(y2)], "S"));
    wrap("triangle", (x1, y1, x2, y2, x3, y3, mode) =>
      shape("triangle", [Number(x1), Number(x2), Number(x3)], [Number(y1), Number(y2), Number(y3)], mode));
    wrap("lines", (segments, x, y, _scale, mode) => {
      const xs = [Number(x)];
      const ys = [Number(y)];
      for (const [dx, dy] of segments as number[][]) {
        xs.push(xs[xs.length - 1]! + dx!);
        ys.push(ys[ys.length - 1]! + dy!);
      }
      shape("lines", xs, ys, mode);
    });
    wrap("text", (first, x, y) => {
      for (const piece of Array.isArray(first) ? first : [first]) {
        if (typeof piece !== "string") continue;
        captured.draws.push({
          // El visor dibuja U+00A0 con el ancho de un espacio (0,28 em); jsPDF lo mide a 0,53 em.
          s: piece, left: Number(x), right: Number(x) + doc.getTextWidth(piece.replace(/\u00a0/g, " ")),
          y: Number(y), size: doc.getFontSize(),
          page: page(), color: state.text, seq: captured.next++,
        });
      }
    });
    return doc;
  } as unknown as typeof real.jsPDF;
  return { ...real, jsPDF: Capturing, default: Capturing };
});

const raster = (): ReportRaster => ({
  width: 4, height: 3, rgba: new Uint8ClampedArray(48).fill(190),
  worldToPx: (x, y) => ({ px: x / 100, py: 2 - y / 145 }),
  metersPerPx: 100, legend: [{ label: "Visto por 1 radar", color: "#9ecae1" }],
});

const BOUNDS = { min_x: 0, min_y: 0, max_x: 390, max_y: 290, min_z: 90, max_z: 110 };
const COLORS = ["#ff4444", "#44aaff", "#44ff88", "#ffaa00", "#cc44ff", "#ff88cc", "#00ffcc", "#ffff44"];

function periodStub(index: number, name: string): PlanReportPeriod {
  const row = {
    number: 1, label: "Equipo 1", color: COLORS[0]!, modelName: "GroundProbe SSR-FX", status: "OPERATIONAL" as const,
    statusText: "Operativa", position: { x: 50, y: 50 }, visiblePct: 50, usefulPct: 40, usefulAreaM2: 10000,
    areaUsefulPct: null, lossPts: 0, warning: null,
  };
  const map = { terrain: { bounds: BOUNDS } } as unknown as ReportModel;
  return {
    index, name, heading: name, rows: [row], operationalCount: 1, relocateCount: 0, union: null, pins: [], crosses: [],
    area: null, map,
  };
}

/** Un modelo del PDF con la Gantt dada; el resto es el mínimo que dibujan las demás páginas. */
function modelFor(gantt: PlanReportGantt): PlanReportModel {
  const periods = gantt.photos.map((photo, i) => periodStub(i, photo.name));
  const head = ["Equipo", ...periods.map((p) => p.name)];
  const section = (title: string) => ({ title, paragraphs: ["Texto del anexo."] });
  return {
    title: "Plan sintético", subtitle: "Plan de prueba", createdAtIso: "2026-12-07T00:00:00.000Z",
    pageCount: periods.length + 4 + gantt.pages, relocations: 0, cover: { figures: [["1", "Períodos"]] },
    timeline: {
      head,
      rows: gantt.teams.map((r) => ({
        label: r.label, color: r.color, cells: [r.label, ...periods.map(() => "Operativa")],
      })),
      events: [],
    },
    gantt, periods, figures: { head: ["Período"], rows: periods.map((p) => [p.name]) },
    annex: [section("Cómo leer"), section("Definiciones"), section("Limitaciones"), section("Procedencia")],
  };
}

type Spec = readonly [installed: boolean, operational: boolean, milestone: PlanGanttMilestoneKind | null];
const step = ([installed, operational, milestone]: Spec): PlanGanttStep => ({ installed, operational, milestone });
const INSTALL: Spec = [true, true, "install"];
const KEEP: Spec = [true, true, null];
const RELOCATE: Spec = [true, true, "relocate"];
const RETIRE: Spec = [false, false, "retire"];
const OUT: Spec = [false, false, null];
const PENDING: Spec = [true, false, "pending"];
const BAD: Spec = [true, false, null];

const NB = "\u00a0";
/** Lo que pone el modelo real en cada paso: coordenadas de la posición, estado del tramo tenue y motivo al reubicar. */
function richLife(life: readonly Spec[], reasons: Readonly<Record<number, string>> = {}): PlanGanttStep[] {
  let position = 0;
  return life.map((spec, i) => {
    const [installed, operational, milestone] = spec;
    if (milestone === "install" || milestone === "relocate") position++;
    if (installed && position === 0) position = 1;
    return {
      ...step(spec),
      where: installed ? `E 1${NB}${position}00,0 · N 1${NB}${position}00,0` : null,
      statusText: installed && !operational ? "Minada" : null,
      reason: milestone === "relocate" ? reasons[i] ?? "Se mina" : null,
    };
  });
}

function richGanttOf(
  names: readonly string[], dates: readonly (string | null)[], lives: readonly (readonly Spec[])[],
): PlanReportGantt {
  return buildPlanGantt({
    periods: names.map((name, i) => ({ name, date: dates[i] ?? null })),
    radars: lives.map((life, k) => ({
      label: `Equipo ${k + 1}`, color: COLORS[k % COLORS.length]!, steps: richLife(life),
    })),
  });
}

/** Una vida típica de un equipo: se instala, se reubica a mitad del plan y deja de servir al final. */
function lifeOf(k: number, count: number): Spec[] {
  const half = Math.floor(count / 2);
  return Array.from({ length: count }, (_, i): Spec => {
    if (i === 0) return INSTALL;
    if (i === half + (k % 3)) return RELOCATE;
    if (i === count - 1 && k % 2 === 1) return PENDING;
    return KEEP;
  });
}

function ganttOf(
  names: readonly string[], dates: readonly (string | null)[], lives: readonly (readonly Spec[])[],
): PlanReportGantt {
  return buildPlanGantt({
    periods: names.map((name, i) => ({ name, date: dates[i] ?? null })),
    radars: lives.map((life, k) => ({
      label: `Equipo ${k + 1}`, color: COLORS[k % COLORS.length]!, steps: life.map(step),
    })),
  });
}

function monthly(count: number): string[] {
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(2026, 11 + i, 1);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-01`;
  });
}

const EXAMPLE_NAMES = ["Actual", "T1", "T2", "T3", "Año 1", "Año 2", "Año 3", "Año 4", "Año 5"];
const EXAMPLE_DATES = ["2026-12-01", "2027-03-01", "2027-06-01", "2027-09-01", "2027-12-01", "2028-12-01",
  "2029-12-01", "2030-12-01", "2031-12-01"];
/** La x de una foto o de un año a escala: `at` va de 0 a 1 sobre el eje. */
const xOf = (at: number): number => AXIS_X0 + at * (AXIS_X1 - AXIS_X0);
interface Rendered {
  readonly draws: Draw[];
  readonly gantt: Draw[];
  /** Las formas de la página 2. */
  readonly shapes: Shape[];
  /** Las formas de todas las páginas. */
  readonly allShapes: Shape[];
  readonly text: string;
}

async function pdfText(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let result = "";
  for (let i = 0; i < bytes.length; i += 32768) result += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return result;
}

async function writeEvidence(name: string, blob: Blob): Promise<void> {
  const env = (globalThis as unknown as { process?: { env: Record<string, string | undefined> } }).process?.env;
  const dir = env?.GANTT_PDF_DIR;
  if (!dir) return;
  const fsName = "node:fs";
  const fs = await import(/* @vite-ignore */ fsName) as { writeFileSync(path: string, data: Uint8Array): void };
  fs.writeFileSync(`${dir}/${name}.pdf`, new Uint8Array(await blob.arrayBuffer()));
}

async function render(gantt: PlanReportGantt, evidence?: string): Promise<Rendered> {
  captured.draws.length = 0;
  captured.shapes.length = 0;
  const blob = generatePlanReportPdf(modelFor(gantt), { render: raster });
  const draws = [...captured.draws];
  const shapes = captured.shapes.filter((shape) => shape.page === 2);
  const allShapes = [...captured.shapes];
  if (evidence) await writeEvidence(evidence, blob);
  return { draws, gantt: draws.filter((d) => d.page === 2), shapes, allShapes, text: await pdfText(blob) };
}

const box = (d: Draw) => ({ x0: d.left, x1: d.right, y0: d.y - d.size * PT_MM, y1: d.y });
function overlapping(draws: readonly Draw[]): string[] {
  const found: string[] = [];
  draws.forEach((a, i) => {
    for (const b of draws.slice(i + 1)) {
      const p = box(a);
      const q = box(b);
      const apart = p.x1 <= q.x0 + EPS || q.x1 <= p.x0 + EPS || p.y1 <= q.y0 + EPS || q.y1 <= p.y0 + EPS;
      if (!apart) found.push(`«${a.s}» pisa a «${b.s}» (${a.left.toFixed(1)}–${a.right.toFixed(1)} mm, y ${a.y})`);
    }
  });
  return found;
}

/** Las reglas de la página 2 (DESIGN §5): ≥ 8 pt, dentro de [M, W − M], sin solapes y todo en WinAnsi. */
function expectCleanPage(gantt: readonly Draw[]): void {
  expect(gantt.length).toBeGreaterThan(10);
  for (const d of gantt) {
    expect(d.size, `«${d.s}»`).toBeGreaterThanOrEqual(8);
    expect(d.left, `«${d.s}»`).toBeGreaterThanOrEqual(M - EPS);
    expect(d.right, `«${d.s}»`).toBeLessThanOrEqual(W - M + EPS);
    expect(winAnsiText(d.s), d.s).toBe(d.s);
  }
  expect(overlapping(gantt)).toEqual([]);
}

describe("posición de la página", () => {
  it("la Gantt es la página 2 y la línea de tiempo pasa a la 3", async () => {
    const { draws, text } = await render(ganttOf(EXAMPLE_NAMES, EXAMPLE_DATES, [lifeOf(0, 9), lifeOf(1, 9)]));
    const onPage = (page: number, s: string): boolean => draws.some((d) => d.page === page && d.s === s);
    expect(onPage(2, "Carta Gantt de los equipos")).toBe(true);
    expect(onPage(3, "Línea de tiempo de instalaciones y reubicaciones")).toBe(true);
    expect(onPage(2, "Línea de tiempo de instalaciones y reubicaciones")).toBe(false);
    expect(onPage(1, "Carta Gantt de los equipos")).toBe(false);
    expect(text).toContain("/Count 14");
    expect(draws.some((d) => d.page === 4 && d.s === "Actual · 1 de diciembre de 2026")).toBe(false);
  });

  it("el pie numera la página de la Gantt como «Página 2 de n»", async () => {
    const { draws } = await render(ganttOf(["A", "B", "C"], monthly(3), [lifeOf(0, 3)]));
    expect(draws.some((d) => d.page === 2 && d.s === "Página 2 de 8")).toBe(true);
  });
});

describe("años densos y tramos tenues", () => {
  it("60 años en el eje: las etiquetas de año que se pisarían se omiten y nada se solapa", async () => {
    const dates = ["2026-12-01", "2086-12-01"];
    const { gantt: page } = await render(ganttOf(["Actual", "Año 60"], dates, [[INSTALL, KEEP]]));
    expectCleanPage(page);
    // Cada año mide 3,9 mm de eje y la etiqueta, 7,1 mm: ninguna cabe en su tramo.
    expect(page.filter((d) => /^20\d\d$/.test(d.s))).toEqual([]);
  });

  it("cada tramo tenue activa un estado gráfico con opacidad 0,45; los normales no", async () => {
    const gsOps = (text: string): number => (text.match(/\/GS\d+ gs/g) ?? []).length;
    const plain = await render(ganttOf(["A", "B", "C"], monthly(3), [[INSTALL, KEEP, KEEP]]));
    const muted = await render(ganttOf(["A", "B", "C"], monthly(3), [[INSTALL, PENDING, BAD]]));
    expect(muted.text).toContain("/ca 0.45");
    expect(gsOps(muted.text) - gsOps(plain.text)).toBe(1);
  });
});

// ---- Las formas: cada barra, cada hito y cada año en su fecha ----

const SHAPE_NAMES = ["Actual", "T1", "T2", "T3", "Año 1", "Año 2"];
const SHAPE_DATES = ["2026-12-01", "2027-03-01", "2027-09-01", "2028-03-01", "2028-12-01", "2029-06-01"];
/** Equipo 1: instala, reubica, queda sin servir. Equipo 2: instala y se retira. Están los cuatro hitos. */
const SHAPE_LIVES: Spec[][] = [
  [INSTALL, KEEP, RELOCATE, KEEP, PENDING, BAD],
  [INSTALL, KEEP, KEEP, RETIRE, OUT, OUT],
];
const near = (a: number, b: number): boolean => Math.abs(a - b) < EPS;
const centerX = (shape: Shape): number => (shape.x0 + shape.x1) / 2;
const centerY = (shape: Shape): number => (shape.y0 + shape.y1) / 2;
/** El centro del tramo de un año: del 1 de enero al 1 de enero siguiente, recortado al fin del eje. */
function yearMiddle(gantt: PlanReportGantt, label: string): number {
  const k = gantt.years.findIndex((y) => y.label === label);
  return (xOf(gantt.years[k]!.at) + xOf(gantt.years[k + 1]?.at ?? 1)) / 2;
}

describe("las líneas de foto y de año de la carta caen en su foto y en su fecha", () => {
  const gantt = ganttOf(SHAPE_NAMES, SHAPE_DATES, SHAPE_LIVES);

  it("el plan de la prueba tiene los cuatro hitos y un tramo tenue", () => {
    const kinds = new Set(gantt.locations.flatMap((row) => row.marks.map((m) => m.kind)));
    expect([...kinds].sort()).toEqual(["install", "pending", "relocate", "retire"]);
    expect(gantt.locations.flatMap((row) => row.stays).filter((bar) => bar.muted)).toHaveLength(1);
    expect(gantt.scale).toBe("dates");
  });

  it("cada foto tiene su línea, y cada año su línea y su etiqueta, en su fecha", async () => {
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, gantt.locations.length);
    const lines = r.shapes.filter((s) => s.kind === "line" && s.lineWidth === 0.15 && near(s.x0, s.x1));
    for (const photo of gantt.photos) {
      const found = lines.filter((s) => near(s.x0, xOf(photo.at)));
      expect(found, photo.name).toHaveLength(1);
      expect(found[0]!.y0).toBeCloseTo(sheet.rowsTop, 5);
      expect(found[0]!.y1).toBeCloseTo(rowsBottomOf(sheet), 5);
    }
    expect(gantt.years.map((y) => y.label)).toEqual(["2027", "2028", "2029"]);
    for (const year of gantt.years) {
      expect(lines.filter((s) => near(s.x0, xOf(year.at))), `línea de ${year.label}`).toHaveLength(1);
      const label = r.gantt.find((d) => d.s === year.label)!;
      const middle = yearMiddle(gantt, year.label);
      expect(near((label.left + label.right) / 2, middle), `etiqueta de ${year.label}`).toBe(true);
    }
  });
});

describe("el año se dibuja siempre; solo se omite la etiqueta que se pisaría", () => {
  it("en un eje de 60 años cada 1 de enero tiene su línea y ninguna etiqueta cabe en su tramo", async () => {
    const gantt = ganttOf(["Actual", "Año 60"], ["2026-12-01", "2086-12-01"], [[INSTALL, KEEP]]);
    const r = await render(gantt);
    const photoXs = gantt.photos.map((p) => xOf(p.at));
    const vertical = r.shapes.filter((s) => s.kind === "line" && s.lineWidth === 0.15 && near(s.x0, s.x1));
    const yearLines = vertical.filter((s) => photoXs.every((x) => !near(s.x0, x)));
    expect(gantt.years).toHaveLength(60);
    expect(yearLines).toHaveLength(60);
    // Cada año mide 3,9 mm de eje: ninguna etiqueta cabe en su tramo (8,1 mm y 2 de aire); el eje sigue con sus líneas.
    expect(r.gantt.filter((d) => /^20\d\d$/.test(d.s))).toEqual([]);
    // Con años en el eje, la primera línea de la leyenda va 11 mm bajo las filas.
    const sheet = sheetOf(r, 2, 1);
    expect(r.gantt.find((d) => d.s === "Instalar")!.y).toBeCloseTo(rowsBottomOf(sheet) + 11, 3);
  });
});

// ---- Contraste del texto de las barras ----

function luminance(hex: string, opacity = 1): number {
  const value = parseInt(hex.slice(1), 16);
  const channel = (c: number): number => {
    const mixed = (c * opacity + 255 * (1 - opacity)) / 255;
    return mixed <= 0.03928 ? mixed / 12.92 : ((mixed + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(value >> 16) + 0.7152 * channel((value >> 8) & 255) + 0.0722 * channel(value & 255);
}
function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe("el texto de las barras tiene el mayor contraste posible sobre su barra", () => {
  /** Los 8 colores de equipo de un plan y dos oscuros, que van en otro dibujo (un plan admite 8 equipos). */
  const DARK = ["#008877", "#777700"];
  const PALETTE = [...COLORS, ...DARK];

  async function barTexts(): Promise<Map<string, Draw[]>> {
    const byColor = new Map<string, Draw[]>();
    for (const [colors, evidence] of [[COLORS, "b4-contraste"], [DARK, undefined]] as const) {
      const names = ["Actual", "Año 1", "Año 2", "Año 3"];
      const lives = colors.map((_, k) => uLife(4, [
        { where: `E ${k},0 · N 1,0`, from: 0, to: 3, entry: "install", bad: [1, "Minada"] }]));
      const gantt = buildPlanGantt({
        periods: names.map((name) => ({ name, date: null })),
        radars: lives.map((steps, k) => ({ label: `Equipo ${k + 1}`, color: colors[k]!, steps })),
      });
      const r = await render(gantt, evidence);
      const sheet = sheetOf(r, 2, colors.length);
      colors.forEach((color, k) => {
        const texts = sheet.draws.filter((d) => d.left > AXIS_X0 - EPS && d.y > rowTopOf(sheet, k)
          && d.y < rowTopOf(sheet, k + 1) && near(d.y, rowMid(sheet, k) + 0.125 * d.size));
        byColor.set(color, texts.sort((a, b) => a.left - b.left));
      });
    }
    return byColor;
  }

  it("cada barra de cada color, normal y tenue, lleva su texto: el equipo y el estado", async () => {
    const texts = await barTexts();
    PALETTE.forEach((color, k) => {
      const team = k < COLORS.length ? k + 1 : k - COLORS.length + 1;
      expect(texts.get(color)!.map((d) => d.s), color).toEqual([`Equipo ${team}`, `Equipo ${team} · Minada`]);
    });
  });

  it("en cada color, normal y tenue, elige entre blanco e INK el de mayor contraste WCAG", async () => {
    const texts = await barTexts();
    for (const color of PALETTE) {
      const [normal, muted] = texts.get(color)!;
      expect(normal && muted, color).toBeTruthy();
      for (const [text, opacity] of [[normal!, 1], [muted!, 0.45]] as const) {
        const white = contrast(luminance(WHITE), luminance(color, opacity));
        const ink = contrast(luminance(INK), luminance(color, opacity));
        expect(text.color, `${color} a ${opacity}`).toBe(white > ink ? WHITE : INK);
      }
    }
  });

  it("sobre el celeste #44aaff (Equipo 2) el texto es INK, con más de 4,5:1; sobre #008877 es blanco", async () => {
    const texts = await barTexts();
    const sky = texts.get("#44aaff")![0]!;
    expect(sky.color).toBe(INK);
    expect(contrast(luminance(INK), luminance("#44aaff"))).toBeGreaterThan(4.5);
    expect(texts.get("#008877")![0]!.color).toBe(WHITE);
  });
});

// ---- Rótulos de foto: enteros o ausentes, con aviso ----

/** Las líneas base de los rótulos de período: a 10/9 pt (33 + 3,9 y 33 + 8,3; el segundo nivel, 10 mm más abajo)... */
const NAME_YS_LARGE = [36.9, 46.9];
const DATE_YS_LARGE = [41.3, 51.3];
/** ... y a 9/8 pt (33 + 3,5 y 33 + 7,5; el segundo nivel, 9 mm más abajo). */
const NAME_YS_SMALL = [36.5, 45.5];
const DATE_YS_SMALL = [40.5, 49.5];
const NAME_YS = [...NAME_YS_LARGE, ...NAME_YS_SMALL];
const DATE_YS = [...DATE_YS_LARGE, ...DATE_YS_SMALL];
const onRow = (ys: readonly number[]) => (d: Draw): boolean => ys.some((y) => near(d.y, y));
const namesDrawn = (page: readonly Draw[]): string[] => page.filter(onRow(NAME_YS)).map((d) => d.s);
const datesDrawn = (page: readonly Draw[]): string[] => page.filter(onRow(DATE_YS)).map((d) => d.s);
const OMITTED_ONE =
  "Un período quedó sin rótulo por falta de espacio; su nombre y su fecha están en la línea de tiempo.";
const omitted = (n: number): string =>
  `${n} períodos quedaron sin rótulo por falta de espacio; sus nombres y fechas están en la línea de tiempo.`;
const NOTE_LINE_Y = 32.6;

function plusDays(start: string, days: number): string {
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Todo nombre dibujado es el original o su principio con al menos 3 caracteres; toda fecha dibujada es entera. */
function expectWholeOrAbsent(page: readonly Draw[], gantt: PlanReportGantt): void {
  const names = gantt.photos.map((p) => p.name);
  const dates = gantt.photos.flatMap((p) => (p.dateText ? [p.dateText] : []));
  for (const d of page.filter(onRow(DATE_YS))) expect(dates, `fecha «${d.s}»`).toContain(d.s);
  for (const d of page.filter(onRow(NAME_YS))) {
    const clipped = d.s.endsWith("…");
    const original = names.find((n) => (clipped ? n.startsWith(d.s.slice(0, -1)) : n === d.s));
    expect(original, `nombre «${d.s}»`).toBeDefined();
    if (clipped) expect(d.s.length - 1, `«${d.s}» conserva`).toBeGreaterThanOrEqual(3);
  }
}

/** La nota de rótulos omitidos: dice cuántos períodos quedaron sin nombre dibujado. */
function expectOmittedNote(page: readonly Draw[], gantt: PlanReportGantt): number {
  const missing = gantt.photos.length - namesDrawn(page).length;
  const notes = page.filter((d) => d.s.includes("sin rótulo"));
  if (missing === 0) {
    expect(notes).toHaveLength(0);
    return 0;
  }
  expect(notes.map((d) => d.s)).toEqual([missing === 1 ? OMITTED_ONE : omitted(missing)]);
  expect(notes[0]!.size).toBe(8);
  expect(notes[0]!.color).toBe("#6b7280");
  expect(near(notes[0]!.y, NOTE_LINE_Y)).toBe(true);
  return missing;
}

describe("rótulos de foto: enteros o ausentes, y un aviso si falta alguno", () => {
  const QUARTERS = Array.from({ length: 10 }, (_, i) => `Trimestre ${(i % 4) + 1} ${2027 + Math.floor(i / 4)}`);

  it("10 trimestres sin fecha: los 10 nombres salen enteros, en dos niveles (β-1)", async () => {
    const gantt = ganttOf(QUARTERS, [], [lifeOf(0, 10), lifeOf(1, 10)]);
    const { gantt: page } = await render(gantt, "b2-sin-fechas-10");
    expect(namesDrawn(page)).toEqual(QUARTERS);
    expect(page.some((d) => d.s.includes("…"))).toBe(false);
    expect(new Set(page.filter(onRow(NAME_YS)).map((d) => d.y)).size).toBe(2);
    expectCleanPage(page);
    expectOmittedNote(page, gantt);
  });

  it("10 semestres, más anchos que el hueco: también salen enteros (no hay recortes no monótonos)", async () => {
    const names = Array.from({ length: 10 }, (_, i) => `Semestre ${(i % 2) + 1} de ${2027 + Math.floor(i / 2)}`);
    const { gantt: page } = await render(ganttOf(names, [], [lifeOf(0, 10)]));
    expect(namesDrawn(page)).toEqual(names);
  });

  it("nombres de 14 caracteres en 10 períodos sin fecha salen enteros", async () => {
    const names = Array.from({ length: 10 }, (_, i) => `Etapa ${i + 1} norte`);
    const { gantt: page } = await render(ganttOf(names, [], [lifeOf(0, 10)]));
    expect(namesDrawn(page)).toEqual(names);
  });

  it("fotos mensuales al inicio de un plan de 5 años: nada queda en «…» y la nota cuenta los que faltan", async () => {
    const names = ["Actual", "Mes 1", "Mes 2", "Mes 3", "Año 1", "Año 5"];
    const dates = ["2026-12-01", "2027-01-01", "2027-02-01", "2027-03-01", "2027-12-01", "2031-12-01"];
    const gantt = ganttOf(names, dates, [
      [INSTALL, RELOCATE, KEEP, PENDING, BAD, BAD],
      [INSTALL, RETIRE, INSTALL, RELOCATE, KEEP, KEEP],
    ]);
    const { gantt: page } = await render(gantt, "b2-mensual-mas-5a");
    expectCleanPage(page);
    expectWholeOrAbsent(page, gantt);
    const drawn = namesDrawn(page);
    expect(drawn).toContain("Actual");
    expect(drawn).toContain("Año 5");
    expect(page.some((d) => /^.{0,2}…$/.test(d.s))).toBe(false);
    expectOmittedNote(page, gantt);
  });

  it("9 fotos en una semana y una a 5 años: el primero y el último llevan rótulo, y la nota dice 8", async () => {
    const names = ["Actual", "Día 2", "Día 3", "Día 4", "Día 5", "Día 6", "Día 7", "Día 8", "Día 9", "Año 5"];
    const dates = Array.from({ length: 9 }, (_, i) => plusDays("2026-12-01", i)).concat(["2031-12-01"]);
    const gantt = ganttOf(names, dates, [lifeOf(0, 10), lifeOf(1, 10)]);
    const { gantt: page } = await render(gantt, "b2-semana-mas-5a");
    expectCleanPage(page);
    expect(namesDrawn(page)).toEqual(["Actual", "Año 5"]);
    expect(datesDrawn(page)).toEqual(["1 dic 2026", "1 dic 2031"]);
    expect(expectOmittedNote(page, gantt)).toBe(8);
  });

  it("una fecha que no cabe entera no se dibuja, aunque su nombre sí, y la nota cuenta ese período", async () => {
    const names = ["Actual", "Mes 1", "Mes 2", "Mes 3", "Año 1", "Año 5"];
    const dates = [0, 61, 122, 183].map((d) => plusDays("2026-12-01", d)).concat(["2027-12-01", "2031-12-01"]);
    const gantt = ganttOf(names, dates, [lifeOf(0, 6)]);
    const { gantt: page } = await render(gantt);
    expectCleanPage(page);
    expectWholeOrAbsent(page, gantt);
    // Con 3 mm entre nombres «Mes 2» no cabe: se rehace a 9/8 pt. La fecha de «Mes 3» («2 jun 2027») no cabe entera
    // en su hueco de 1,5 mm (sin año quedaría «2 jun…»): no se dibuja aunque su nombre sí, y la nota cuenta ese período
    // junto con el de «Mes 2»: 2.
    expect(namesDrawn(page)).toEqual(["Actual", "Mes 1", "Mes 3", "Año 1", "Año 5"]);
    expect(datesDrawn(page)).toEqual(["1 dic 2026", "31 ene 2027", "1 dic 2027", "1 dic 2031"]);
    expect(expectNoteCounts(page, gantt)).toBe(2);
  });

  it("con un solo período omitido la nota va en singular", async () => {
    const names = ["Actual", "Día 2", "Día 3", "Año 5"];
    const dates = ["2026-12-01", "2026-12-02", "2026-12-03", "2031-12-01"];
    const gantt = ganttOf(names, dates, [lifeOf(0, 4)]);
    const { gantt: page } = await render(gantt);
    expectCleanPage(page);
    expect(expectOmittedNote(page, gantt)).toBe(1);
  });
});

// ---- Prioridad de los extremos y rótulo del primero que se extiende a la izquierda ----

/**
 * Cada rótulo de foto del ejemplo real, a 10/9 pt y en dos niveles de 10 mm: [texto, izquierda, derecha, y, tamaño].
 * Los nombres van a 3 mm unos de otros y las fechas a 1,5 mm; la fecha de «T2» baja a 8 pt para caber a 2,35 mm de la
 * de «Actual». Salen los 9 nombres y las 9 fechas, y no hay nota.
 */
const QA_NAMES = ["Actual", "T1", "T2", "T3", "Año 1", "Año 2", "Año 3", "Año 4", "Año 5"];
const QA_DATES = ["2026-12-01", "2027-01-01", "2027-02-01", "2027-03-01", "2027-12-01", "2028-12-01", "2029-12-01",
  "2030-12-01", "2031-12-01"];

/** Ninguna caja de texto de la página se pisa con otra y todas están dentro de [M, W − M]. */
function expectNoOverlapInMargins(page: readonly Draw[]): void {
  expect(overlapping(page)).toEqual([]);
  for (const d of page) {
    expect(d.left, d.s).toBeGreaterThanOrEqual(M - EPS);
    expect(d.right, d.s).toBeLessThanOrEqual(W - M + EPS);
  }
}

/**
 * Cada rótulo de foto del ejemplo real, a 10/9 pt y en dos niveles de 10 mm: [texto, izquierda, derecha, y, tamaño].
 * Los nombres van a 3 mm unos de otros y las fechas a 1,5 mm; la fecha de «T2» baja a 8 pt para caber a 2,35 mm de la
 * de «Actual». Salen los 9 nombres y las 9 fechas, y no hay nota.
 */
const EXAMPLE_LABEL_BOXES: readonly (readonly [string, number, number, number, number])[] = [
  ["Actual", 46, 56.724, 36.9, 10], ["1 dic 2026", 46, 60.541, 41.3, 9], ["T1", 55.537, 59.629, 46.9, 10],
  ["1 mar 2027", 49.613, 65.552, 51.3, 9], ["T2", 67.377, 71.469, 36.9, 10],
  ["1 jun 2027", 62.889, 75.956, 41.3, 8], ["T3", 79.217, 83.309, 46.9, 10], ["1 sep 2027", 73.468, 89.057, 51.3, 9],
  ["Año 1", 88.088, 97.86, 36.9, 10],
  ["1 dic 2027", 85.704, 100.245, 41.3, 9], ["Año 2", 135.191, 144.963, 46.9, 10],
  ["1 dic 2028", 132.806, 147.348, 51.3, 9], ["Año 3", 182.166, 191.937, 36.9, 10],
  ["1 dic 2029", 179.781, 194.322, 41.3, 9], ["Año 4", 229.14, 238.912, 46.9, 10],
  ["1 dic 2030", 226.755, 241.296, 51.3, 9], ["Año 5", 271.228, 281, 36.9, 10],
  ["1 dic 2031", 266.459, 281, 41.3, 9],
];
const labelBoxes = (page: readonly Draw[]) => page
  .filter((d) => d.y > 33 && d.y < 53 && d.s !== "Equipo 1")
  .map((d) => [d.s, +d.left.toFixed(3), +d.right.toFixed(3), d.y, d.size]);

describe("el primer y el último período siempre llevan rótulo", () => {
  it("ejemplo real: las cajas de los 9 rótulos, a 10/9 pt, y ninguno omitido", async () => {
    const { gantt: page } = await render(ganttOf(EXAMPLE_NAMES, EXAMPLE_DATES, [lifeOf(0, 9), lifeOf(1, 9)]));
    expect(labelBoxes(page)).toEqual(EXAMPLE_LABEL_BOXES.map((box) => [...box]));
  });

  it("QA D1: con T1 a T3 mensuales, «Actual» lleva nombre y fecha enteros; la nota cuenta los que faltan", async () => {
    const gantt = ganttOf(QA_NAMES, QA_DATES, [lifeOf(0, 9), lifeOf(1, 9)]);
    const { gantt: page } = await render(gantt, "c5-qa-mensual-T1-T2-T3");
    expectCleanPage(page);
    expectNoOverlapInMargins(page);
    expectWholeOrAbsent(page, gantt);
    const drawn = namesDrawn(page);
    expect(drawn).toContain("Actual");
    expect(drawn).toContain("Año 5");
    expect(datesDrawn(page)).toContain("1 dic 2026");
    expect(expectNoteCounts(page, gantt)).toBe(3);
    const actual = page.find((d) => d.s === "Actual" && onRow(NAME_YS)(d))!;
    // A 9 pt y con el hueco de 3 mm cabe a la derecha de su foto: ya no hace falta extenderlo sobre la columna.
    expect(actual.left).toBeGreaterThanOrEqual(M - EPS);
    expect(actual.left).toBeLessThanOrEqual(AXIS_X0 + EPS);
  });

  it("un primer nombre que no cabe a la derecha de su foto se extiende sobre la columna de equipos", async () => {
    // Con 62 días entre fotos, «WWWW» y su fecha solo caben alineados al borde derecho de su hueco.
    const names = ["WWWW", "T1", "T2", "T3", "Final"];
    const dates = [0, 62, 124, 186].map((d) => plusDays("2026-12-01", d)).concat(["2031-12-01"]);
    const { gantt: page } = await render(ganttOf(names, dates, [lifeOf(0, 5)]));
    const first = page.find((d) => d.s === "WWWW" && onRow(NAME_YS)(d))!;
    expect(first.left).toBeGreaterThanOrEqual(M - EPS);
    expect(first.left).toBeLessThan(AXIS_X0);
    expectCleanPage(page);
  });

  it("barrido: ningún rótulo, con primer nombre de 1 a 60 caracteres y vecinos a 1–120 días, pasa de M", async () => {
    for (const length of [1, 6, 10, 14, 20, 30, 45, 60]) {
      for (const gap of [1, 5, 15, 31, 62, 90, 120]) {
        const names = ["W".repeat(length), "T1", "T2", "T3", "Año 5"];
        const dates = [0, gap, 2 * gap, 3 * gap].map((d) => plusDays("2026-12-01", d)).concat(["2031-12-01"]);
        const { gantt: page } = await render(ganttOf(names, dates, [lifeOf(0, 5)]));
        const first = page.filter((d) => d.s.startsWith("W") && d.size >= 8 && d.y < 40);
        expect(first.length, `${length} caracteres a ${gap} días`).toBeGreaterThan(0);
        for (const d of page) expect(d.left, `${length} / ${gap}: «${d.s}»`).toBeGreaterThanOrEqual(M - EPS);
      }
    }
  });

  it("caso simétrico: tres períodos mensuales antes del último: «Final» lleva su nombre y su fecha", async () => {
    const names = ["Actual", "Año 1", "Año 2", "Año 3", "T-3", "T-2", "T-1", "Final"];
    const dates = ["2026-12-01", "2027-12-01", "2028-12-01", "2029-12-01", "2031-10-01", "2031-11-01", "2031-12-01",
      "2032-01-01"];
    const gantt = ganttOf(names, dates, [lifeOf(0, 8), lifeOf(1, 8)]);
    const { gantt: page } = await render(gantt, "c5-simetrico-ultimo");
    expectCleanPage(page);
    expectNoOverlapInMargins(page);
    expectWholeOrAbsent(page, gantt);
    expect(namesDrawn(page)).toContain("Actual");
    expect(namesDrawn(page)).toContain("Final");
    expect(datesDrawn(page)).toContain("1 ene 2032");
    expect(expectNoteCounts(page, gantt)).toBe(3);
  });

  it("dos períodos pegados al final y dos al inicio: los extremos ganan a sus vecinos interiores", async () => {
    const names = ["Actual", "Día 2", "Día 3", "Medio", "Día 8", "Día 9", "Final"];
    const dates = ["2026-12-01", "2026-12-03", "2026-12-05", "2028-06-01", "2031-11-29", "2031-11-30", "2031-12-01"];
    const gantt = ganttOf(names, dates, [lifeOf(0, 7)]);
    const { gantt: page } = await render(gantt);
    expectNoOverlapInMargins(page);
    expect(namesDrawn(page)).toContain("Actual");
    expect(namesDrawn(page)).toContain("Final");
    expect(namesDrawn(page)).toContain("Medio");
    expectNoteCounts(page, gantt);
  });

  it("c4: semana + 5 años, mensual + 5 años y 10 trimestres dan lo mismo o algo mejor", async () => {
    const week = ganttOf(["Actual", "Día 2", "Día 3", "Día 4", "Día 5", "Día 6", "Día 7", "Día 8", "Día 9", "Año 5"],
      Array.from({ length: 9 }, (_, i) => plusDays("2026-12-01", i)).concat(["2031-12-01"]),
      [lifeOf(0, 10), lifeOf(1, 10)]);
    const monthly5 = ganttOf(["Actual", "Mes 1", "Mes 2", "Mes 3", "Año 1", "Año 5"],
      ["2026-12-01", "2027-01-01", "2027-02-01", "2027-03-01", "2027-12-01", "2031-12-01"], [lifeOf(0, 6)]);
    const quarterNames = Array.from({ length: 10 }, (_, i) => `Trimestre ${(i % 4) + 1} ${2027 + Math.floor(i / 4)}`);
    const quarters = ganttOf(quarterNames, [], [lifeOf(0, 10), lifeOf(1, 10)]);
    for (const gantt of [week, monthly5, quarters]) {
      const { gantt: page } = await render(gantt);
      expectCleanPage(page);
      expectNoOverlapInMargins(page);
      expectWholeOrAbsent(page, gantt);
      const drawn = namesDrawn(page);
      expect(drawn[0]).toBe(gantt.photos[0]!.name);
      expect(drawn).toContain(gantt.photos[gantt.photos.length - 1]!.name);
      expectOmittedNote(page, gantt);
    }
    expect(namesDrawn((await render(week)).gantt)).toEqual(["Actual", "Año 5"]);
    expect(namesDrawn((await render(monthly5)).gantt)).toEqual(["Actual", "Año 1", "Año 5"]);
    expect(namesDrawn((await render(quarters)).gantt)).toHaveLength(10);
  });
});

// ---- Paquete L: coordenadas, estado, motivo, filas adaptables, tipografía y remisión ----

const FOOTERS = ["Uso interno: contiene coordenadas de ubicación"];
const BAND_FILL = "245,246,248";

/** Ancho en mm de un texto de la página, medido con el mismo jsPDF (Helvetica) y con U+00A0 como un espacio. */
function measure(text: string, size: number, bold = false): number {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  doc.setFont("helvetica", bold ? "bold" : "normal");
  doc.setFontSize(size);
  return doc.getTextWidth(winAnsiText(text).replace(/\u00a0/g, " "));
}
const isFooter = (d: Draw): boolean => FOOTERS.includes(d.s) || /^Página \d+ de \d+$/.test(d.s);
/** Equipo 1 y Equipo 2 del ejemplo del plan, con las coordenadas y el motivo que dibuja el PDF real. */
const WHERE_A = `E 2${NB}093,3 · N 1${NB}732,0`;
const WHERE_B = `E 1${NB}591,3 · N 1${NB}200,0`;
const WHERE_C = `E 1${NB}321,3 · N 1${NB}250,0`;
function exampleGantt(): PlanReportGantt {
  const at = (where: string, extra: Partial<PlanGanttStep> = {}, spec: Spec = KEEP): PlanGanttStep =>
    ({ ...step(spec), where, ...extra });
  const equipo1 = [
    at(WHERE_A, {}, INSTALL), at(WHERE_A), at(WHERE_A), at(WHERE_A),
    at(WHERE_B, { reason: "Se mina" }, RELOCATE), at(WHERE_B), at(WHERE_B), at(WHERE_B), at(WHERE_B),
  ];
  const equipo2 = [at(WHERE_C, {}, INSTALL), ...Array.from({ length: 8 }, () => at(WHERE_C))];
  return buildPlanGantt({
    periods: EXAMPLE_NAMES.map((name, i) => ({ name, date: EXAMPLE_DATES[i]! })),
    radars: [
      { label: "Equipo 1", color: COLORS[0]!, steps: equipo1 },
      { label: "Equipo 2", color: COLORS[1]!, steps: equipo2 },
    ],
  });
}

describe("rótulos de período a 10/9 pt, con vuelta a 9/8 pt si omiten algo", () => {
  it("el ejemplo y los 10 trimestres sin fecha caben a 10/9 y no omiten nada", async () => {
    const quarters = Array.from({ length: 10 }, (_, i) => `Trimestre ${(i % 4) + 1} ${2027 + Math.floor(i / 4)}`);
    const cases = [
      ganttOf(EXAMPLE_NAMES, EXAMPLE_DATES, [lifeOf(0, 9), lifeOf(1, 9)]),
      ganttOf(quarters, [], [lifeOf(0, 10), lifeOf(1, 10)]),
    ];
    for (const gantt of cases) {
      const { gantt: page } = await render(gantt);
      expect(namesDrawn(page)).toHaveLength(gantt.photos.length);
      expect(page.some((d) => d.s.includes("sin rótulo"))).toBe(false);
      expect(page.filter(onRow(NAME_YS_LARGE)).length).toBe(gantt.photos.length);
      expect(page.filter(onRow(NAME_YS_SMALL))).toEqual([]);
      for (const d of page.filter(onRow(NAME_YS_LARGE))) expect(d.size).toBeGreaterThanOrEqual(9);
    }
  });

  it("el alto de nivel acompaña al tamaño: dos niveles de 10 mm a 10/9 y de 9 mm a 9/8", async () => {
    const large = await render(ganttOf(EXAMPLE_NAMES, EXAMPLE_DATES, [lifeOf(0, 9)]));
    const small = await render(ganttOf(["Actual", "Mes 1", "Mes 2", "Mes 3", "Año 1", "Año 5"],
      ["2026-12-01", "2027-01-01", "2027-02-01", "2027-03-01", "2027-12-01", "2031-12-01"], [lifeOf(0, 6)]));
    // Las filas empiezan en 33 + 2 niveles + 2 y.
    expect(sheetOf(large, 2, 2).rowsTop).toBeCloseTo(33 + 20 + 2, 5);
    expect(sheetOf(small, 2, 2).rowsTop).toBeCloseTo(33 + 18 + 2, 5);
  });
});

// ---- Commit 3: la carta usa la hoja, separa los rótulos de período y dice dónde está el tramo tenue inicial ----

describe("c3: hueco de 3 mm entre rótulos de período del mismo nivel", () => {
  /** Los rótulos de período de un mismo nivel y clase a menos de su hueco: 3 mm los nombres, 1,5 mm las fechas. */
  function tooClose(page: readonly Draw[]): string[] {
    const labels = page.filter((d) => d.y > 33 && d.y < 56 && !/^Equipo \d$/.test(d.s));
    const lines = new Set(labels.map((d) => d.y.toFixed(2)));
    const found: string[] = [];
    for (const y of lines) {
      const line = labels.filter((d) => d.y.toFixed(2) === y).sort((a, b) => a.left - b.left);
      const need = onRow(DATE_YS)(line[0]!) ? 1.5 : 3;
      line.slice(1).forEach((d, k) => {
        const gap = d.left - line[k]!.right;
        if (gap < need - EPS) found.push(`«${line[k]!.s}» y «${d.s}» a ${gap.toFixed(2)} mm (y ${y})`);
      });
    }
    return found;
  }

  it("QA mensual: «Actual» y «T2» (mismo nivel) quedan a 3 mm o más", async () => {
    const gantt = ganttOf(QA_NAMES, QA_DATES, [lifeOf(0, 9), lifeOf(1, 9)]);
    const { gantt: page } = await render(gantt);
    const actual = page.find((d) => d.s === "Actual" && onRow(NAME_YS)(d))!;
    const t2 = page.find((d) => d.s === "T2" && onRow(NAME_YS)(d));
    if (t2) {
      expect(t2.y).toBeCloseTo(actual.y, 5);
      expect(t2.left - actual.right).toBeGreaterThanOrEqual(3 - EPS);
    }
    expect(tooClose(page)).toEqual([]);
  });

  it("el ejemplo, la semana, el mensual, los trimestres y la QA: nombres a 3 mm, fechas a 1,5 mm", async () => {
    const week = ganttOf(["Actual", "Día 2", "Día 3", "Día 4", "Día 5", "Día 6", "Día 7", "Día 8", "Día 9", "Año 5"],
      Array.from({ length: 9 }, (_, i) => plusDays("2026-12-01", i)).concat(["2031-12-01"]),
      [lifeOf(0, 10), lifeOf(1, 10)]);
    const monthly5 = ganttOf(["Actual", "Mes 1", "Mes 2", "Mes 3", "Año 1", "Año 5"],
      ["2026-12-01", "2027-01-01", "2027-02-01", "2027-03-01", "2027-12-01", "2031-12-01"], [lifeOf(0, 6)]);
    const quarterNames = Array.from({ length: 10 }, (_, i) => `Trimestre ${(i % 4) + 1} ${2027 + Math.floor(i / 4)}`);
    const cases = [
      ganttOf(EXAMPLE_NAMES, EXAMPLE_DATES, [lifeOf(0, 9), lifeOf(1, 9)]), week, monthly5,
      ganttOf(quarterNames, [], [lifeOf(0, 10), lifeOf(1, 10)]),
      ganttOf(QA_NAMES, QA_DATES, [lifeOf(0, 9), lifeOf(1, 9)]),
    ];
    for (const gantt of cases) {
      const { gantt: page } = await render(gantt);
      expect(tooClose(page)).toEqual([]);
    }
  });

  it("fotos a menos de 4 mm una de otra: ningún par de rótulos queda a menos de 3 mm", async () => {
    const names = ["Actual", "T1", "T2", "Final"];
    const dates = ["2026-12-01", "2026-12-30", "2027-01-20", "2031-12-01"];
    const { gantt: page } = await render(ganttOf(names, dates, [lifeOf(0, 4)]));
    expect(tooClose(page)).toEqual([]);
  });
});

// ---- Commit 4 (C5): las fechas tienen su propio hueco y ninguna desaparece sin contarse ----

/** Por cada período: si se dibujó su nombre y, si tiene fecha, si se dibujó su fecha (`null` si no tiene). */
interface LabelState {
  readonly name: string;
  readonly named: boolean;
  readonly dated: boolean | null;
}
function labelState(page: readonly Draw[], gantt: PlanReportGantt): LabelState[] {
  const names = page.filter(onRow(NAME_YS));
  const dates = page.filter(onRow(DATE_YS));
  return gantt.photos.map((photo) => ({
    name: photo.name,
    named: names.some((d) => d.s === photo.name || (d.s.endsWith("…") && photo.name.startsWith(d.s.slice(0, -1)))),
    dated: photo.dateText === null ? null : dates.some((d) => d.s === photo.dateText),
  }));
}
/** Los períodos sin rótulo completo: sin nombre dibujado o con fecha y sin ella dibujada. */
const unlabeled = (page: readonly Draw[], gantt: PlanReportGantt): number =>
  labelState(page, gantt).filter((state) => !state.named || state.dated === false).length;

/** La nota cuenta exactamente los períodos sin rótulo completo (nombre o fecha); devuelve esa cuenta. */
function expectNoteCounts(page: readonly Draw[], gantt: PlanReportGantt): number {
  const missing = unlabeled(page, gantt);
  const notes = page.filter((d) => d.s.includes("sin rótulo"));
  if (missing === 0) {
    expect(notes).toHaveLength(0);
    return 0;
  }
  expect(notes.map((d) => d.s)).toEqual([missing === 1 ? OMITTED_ONE : omitted(missing)]);
  return missing;
}

const NAME_GAP = 3;
const DATE_GAP = 1.5;
/** Los rótulos de período de un mismo nivel y clase más cerca que su hueco: 3 mm los nombres, 1,5 mm las fechas. */
function gapViolations(page: readonly Draw[]): string[] {
  const labels = page.filter((d) => onRow(NAME_YS)(d) || onRow(DATE_YS)(d));
  const found: string[] = [];
  for (const y of new Set(labels.map((d) => d.y.toFixed(2)))) {
    const line = labels.filter((d) => d.y.toFixed(2) === y).sort((a, b) => a.left - b.left);
    const need = onRow(DATE_YS)(line[0]!) ? DATE_GAP : NAME_GAP;
    line.slice(1).forEach((d, k) => {
      const gap = d.left - line[k]!.right;
      if (gap < need - EPS) found.push(`«${line[k]!.s}» y «${d.s}» a ${gap.toFixed(2)} mm (y ${y}, mínimo ${need})`);
    });
  }
  return found;
}

describe("c4: las fechas de período tienen su propio hueco de 1,5 mm y ninguna desaparece sin contarse", () => {
  const exampleDates = ["1 dic 2026", "1 mar 2027", "1 jun 2027", "1 sep 2027", "1 dic 2027", "1 dic 2028",
    "1 dic 2029", "1 dic 2030", "1 dic 2031"];
  it("el ejemplo real: los 9 nombres a 10 pt, las 9 fechas y ninguna nota", async () => {
    const gantt = ganttOf(EXAMPLE_NAMES, EXAMPLE_DATES, [lifeOf(0, 9), lifeOf(1, 9)]);
    const { gantt: page } = await render(gantt, "gantt-legible-c4-ejemplo");
    expect(namesDrawn(page)).toEqual(EXAMPLE_NAMES);
    for (const d of page.filter(onRow(NAME_YS))) expect(d.size, d.s).toBe(10);
    expect(datesDrawn(page)).toEqual(exampleDates);
    for (const d of page.filter(onRow(DATE_YS))) expect(d.size, d.s).toBeGreaterThanOrEqual(8);
    expect(labelState(page, gantt).every((state) => state.named && state.dated)).toBe(true);
    expect(expectNoteCounts(page, gantt)).toBe(0);
    expect(gapViolations(page)).toEqual([]);
    expectCleanPage(page);
  });

  it("con 1 y con 3 equipos el ejemplo también trae las 9 fechas", async () => {
    for (const count of [1, 3]) {
      const lives = Array.from({ length: count }, (_, k) => lifeOf(k, 9));
      const gantt = richGanttOf(EXAMPLE_NAMES, EXAMPLE_DATES, lives);
      const { gantt: page } = await render(gantt);
      expect(datesDrawn(page), `${count} equipos`).toEqual(exampleDates);
      expect(expectNoteCounts(page, gantt)).toBe(0);
    }
  });

  it("una fecha que no cabe ni a 8 pt, con su nombre dibujado, se cuenta en la nota", async () => {
    // A 11,7 mm una de otra, la fecha del tercer período (14,5 mm) no cabe en su hueco, pero su nombre «C» sí.
    const names = ["A", "B", "C", "Z"];
    const dates = ["2026-12-01", "2027-01-16", "2027-03-02", "2031-12-01"];
    const gantt = ganttOf(names, dates, [lifeOf(0, 4)]);
    const { gantt: page } = await render(gantt, "gantt-legible-c4-fecha-omitida");
    const state = labelState(page, gantt);
    expect(state.filter((x) => x.named && x.dated === false).length).toBeGreaterThanOrEqual(1);
    expect(state.every((x) => x.named)).toBe(true);
    const missing = expectNoteCounts(page, gantt);
    expect(missing).toBeGreaterThanOrEqual(1);
    expect(page.some((d) => d.s.includes("sin rótulo") && d.size === 8)).toBe(true);
    expectCleanPage(page);
  });

  it("si a 10/9 pt cabe todo nombre pero una fecha no, se rehace a 9/8 pt y la nota cuenta la que falta", async () => {
    // 30 y 40 días entre las tres primeras fotos: los 4 nombres caben a 10 pt y la fecha de la tercera no.
    const names = ["A", "B", "C", "Z"];
    const dates = [0, 30, 70].map((d) => plusDays("2026-12-01", d)).concat(["2031-12-01"]);
    const gantt = ganttOf(names, dates, [lifeOf(0, 4)]);
    const { gantt: page } = await render(gantt);
    expect(labelState(page, gantt).every((state) => state.named)).toBe(true);
    expect(page.filter(onRow(NAME_YS_LARGE))).toEqual([]);
    expect(page.filter(onRow(NAME_YS_SMALL)).map((d) => d.size)).toEqual([9, 9, 9, 9]);
    expect(expectNoteCounts(page, gantt)).toBe(1);
  });

  it("nombres a 3 mm y fechas a 1,5 mm: los casos de rótulos de plan-gantt los cumplen", async () => {
    const week = ganttOf(["Actual", "Día 2", "Día 3", "Día 4", "Día 5", "Día 6", "Día 7", "Día 8", "Día 9", "Año 5"],
      Array.from({ length: 9 }, (_, i) => plusDays("2026-12-01", i)).concat(["2031-12-01"]),
      [lifeOf(0, 10), lifeOf(1, 10)]);
    const monthly5 = ganttOf(["Actual", "Mes 1", "Mes 2", "Mes 3", "Año 1", "Año 5"],
      ["2026-12-01", "2027-01-01", "2027-02-01", "2027-03-01", "2027-12-01", "2031-12-01"], [lifeOf(0, 6)]);
    const quarterNames = Array.from({ length: 10 }, (_, i) => `Trimestre ${(i % 4) + 1} ${2027 + Math.floor(i / 4)}`);
    const cases = [
      ganttOf(EXAMPLE_NAMES, EXAMPLE_DATES, [lifeOf(0, 9), lifeOf(1, 9)]), week, monthly5,
      ganttOf(quarterNames, [], [lifeOf(0, 10), lifeOf(1, 10)]),
      ganttOf(QA_NAMES, QA_DATES, [lifeOf(0, 9), lifeOf(1, 9)]),
    ];
    for (const gantt of cases) {
      const { gantt: page } = await render(gantt);
      expect(gapViolations(page)).toEqual([]);
      expectNoteCounts(page, gantt);
    }
  });

  it("QA mensual: «Actual» y el nombre siguiente de su nivel quedan a 3 mm o más", async () => {
    const gantt = ganttOf(QA_NAMES, QA_DATES, [lifeOf(0, 9), lifeOf(1, 9)]);
    const { gantt: page } = await render(gantt);
    const sameLevel = page.filter((d) => onRow(NAME_YS)(d) && near(d.y, page.find((x) => x.s === "Actual" &&
      onRow(NAME_YS)(x))!.y)).sort((a, b) => a.left - b.left);
    expect(sameLevel[0]!.s).toBe("Actual");
    expect(sameLevel[1]!.left - sameLevel[0]!.right).toBeGreaterThanOrEqual(NAME_GAP - EPS);
  });
});

// ---- Commit 5: medidas con el ancho real del espacio duro, hitos que no se pisan y pruebas de lo que faltaba ----

// ---- Commit 6: coordenadas en dos líneas, dónde en la última foto, aviso de lo omitido, años centrados y fondo ----

describe("c6 · F7: la etiqueta de cada año va centrada en su tramo, y se omite si no cabe", () => {
  it("«2027» queda entre el 1 de enero de 2027 y el 1 de enero de 2028, no sobre la línea", async () => {
    const gantt = exampleGantt();
    const { gantt: page, shapes } = await render(gantt);
    for (const year of gantt.years) {
      const label = page.find((d) => d.s === year.label)!;
      expect((label.left + label.right) / 2, year.label).toBeCloseTo(yearMiddle(gantt, year.label), 2);
      const line = shapes.find((x) => x.kind === "line" && x.lineWidth === 0.15 && near(x.x0, xOf(year.at)))!;
      expect(line).toBeTruthy();
      expect(Math.abs((label.left + label.right) / 2 - xOf(year.at))).toBeGreaterThan(10);
    }
    expect(gantt.years.map((y) => y.label)).toEqual(["2027", "2028", "2029", "2030", "2031"]);
  });

  it("el último año, si su tramo recortado es de 2 semanas, no lleva etiqueta pero sí su línea", async () => {
    const gantt = ganttOf(["Actual", "Final"], ["2026-12-01", "2029-01-15"], [[INSTALL, KEEP]]);
    expect(gantt.years.map((y) => y.label)).toEqual(["2027", "2028", "2029"]);
    const { gantt: page, shapes } = await render(gantt);
    // «2026» (G5): el plan empieza el 1 dic 2026, a 9,4 mm de la primera línea, y la etiqueta cabe con 2 mm de aire.
    expect(page.filter((d) => /^20\d\d$/.test(d.s)).map((d) => d.s)).toEqual(["2026", "2027", "2028"]);
    const lines = shapes.filter((x) => x.kind === "line" && x.lineWidth === 0.15 && near(x.x0, x.x1)
      && near(x.x0, xOf(gantt.years[2]!.at)));
    expect(lines).toHaveLength(1);
    const dashed = shapes.filter((x) => x.kind === "line" && x.lineWidth === 0.15 && near(x.x0, x.x1)).length;
    expect(dashed).toBe(5);
  });

  it("un eje de 10 años lleva una etiqueta centrada por año", async () => {
    const gantt = ganttOf(["Actual", "Año 10"], ["2026-12-01", "2036-12-01"], [[INSTALL, KEEP]]);
    const { gantt: page } = await render(gantt);
    const labels = page.filter((d) => /^20\d\d$/.test(d.s));
    expect(labels).toHaveLength(10);
    for (const d of labels) expect((d.left + d.right) / 2, d.s).toBeCloseTo(yearMiddle(gantt, d.s), 2);
  });
});

// ---- Commit 7: choques del texto de la última foto, tramo tenue contado, concordancia y año inicial ----

const midOf = (d: Draw): number => (d.left + d.right) / 2;
describe("c7 · G5: el tramo anterior al primer 1 de enero lleva la etiqueta del año anterior", () => {
  it("un plan que empieza en julio: «2026» centrada en su tramo y «2027» en el suyo", async () => {
    const gantt = ganttOf(["P1", "P2", "P3", "P4"], ["2026-07-01", "2026-10-01", "2027-02-01", "2027-06-01"],
      [[INSTALL, KEEP, KEEP, KEEP]]);
    expect(gantt.years.map((y) => y.label)).toEqual(["2027"]);
    const { gantt: page } = await render(gantt, "gantt-legible-c7-julio");
    const before = page.find((d) => d.s === "2026")!;
    const after = page.find((d) => d.s === "2027")!;
    const january = xOf(gantt.years[0]!.at);
    expect(midOf(before)).toBeCloseTo((AXIS_X0 + january) / 2, 2);
    expect(midOf(after)).toBeCloseTo((january + AXIS_X1) / 2, 2);
    expect(before.y).toBeCloseTo(after.y, 5);
    expect(before.size).toBe(after.size);
  });

  it("si el eje no cruza ningún 1 de enero no hay etiquetas de año", async () => {
    const gantt = ganttOf(["P1", "P2"], ["2027-03-01", "2027-10-01"], [[INSTALL, KEEP]]);
    expect(gantt.years).toEqual([]);
    const { gantt: page } = await render(gantt);
    expect(page.filter((d) => /^20\d\d$/.test(d.s))).toEqual([]);
  });

  it("un plan que empieza el 1 de enero no lleva etiqueta antes de su primer año", async () => {
    const gantt = ganttOf(["P1", "P2"], ["2027-01-01", "2029-06-01"], [[INSTALL, KEEP]]);
    const { gantt: page } = await render(gantt);
    expect(page.filter((d) => /^20\d\d$/.test(d.s)).map((d) => d.s)).toEqual(["2027", "2028", "2029"]);
  });

  it("la etiqueta se omite si su tramo no deja 2 mm de aire, al principio y al final del eje", async () => {
    // El eje dura 2 350 días sobre 235 mm: cada día son 0,1 mm.
    const width = measure("2026", 9);
    const days = (extra: number): number => Math.ceil((width + extra) / 0.1);
    const head = async (lead: number): Promise<string[]> => {
      const end = plusDays("2027-01-01", 2350 - lead);
      const gantt = ganttOf(["A", "B"], [plusDays("2027-01-01", -lead), end], [[INSTALL, KEEP]]);
      return (await render(gantt)).gantt.filter((d) => d.s === "2026").map((d) => d.s);
    };
    expect(await head(days(1))).toEqual([]);
    expect(await head(days(3))).toEqual(["2026"]);
    const tail = async (span: number): Promise<string[]> => {
      const end = plusDays("2033-01-01", span);
      const gantt = ganttOf(["A", "B"], [plusDays(end, -2350), end], [[INSTALL, KEEP]]);
      return (await render(gantt)).gantt.filter((d) => d.s === "2033").map((d) => d.s);
    };
    expect(await tail(days(1))).toEqual([]);
    expect(await tail(days(3))).toEqual(["2033"]);
  });
});

// ---- Barrido de seguridad ----

// ============================================================
// Paquete U: una fila por ubicación (DESIGN §1, §3.2 «Páginas», §4, §5 y §6)
// ============================================================

const U_FATE_FILL = "#eceef1";
const U_FATE_LINE = "#a3a9b3";
const U_FREE_EDGE = "#a3a9b3";
const U_BODY = "#343c49";
const U_MUTED = "#6b7280";
const U_REFERRAL = (page: number): string =>
  `El detalle de cada cambio está en la línea de tiempo (página ${page}) y en la página de cada período.`;
const U_LEGEND_TAIL = ["Instalar", "Reubicar (antes de esa fecha)", "Traslado", "Retirar",
  "Falta planificar la reubicación",
  "Equipo en una ubicación que ya no sirve", "Ubicación que se dejó porque ya no servía", "Libre"];

/**
 * El color del texto de una barra: blanco o INK, el de mayor contraste WCAG contra el relleno (mezclado si es tenue).
 */
function contrastColor(color: string, muted: boolean): string {
  const back = luminance(color, muted ? 0.45 : 1);
  return contrast(luminance("#ffffff"), back) > contrast(luminance(INK), back) ? "#ffffff" : INK;
}
/** El tamaño del motivo de un traslado: 10 pt desde filas de 36 mm, 9 pt desde 18 mm y 8 pt si son menores. */
const ganttReasonSize = (rowH: number): number => (rowH >= 36 ? 10 : rowH >= 18 ? 9 : 8);

const UA = `E 2${NB}093,3 · N 1${NB}732,0`;
const UB = `E 1${NB}591,3 · N 1${NB}200,0`;
const UC = `E 1${NB}321,3 · N 1${NB}250,0`;
const UD = `E 1${NB}812,0 · N 1${NB}455,7`;
const UE = `E 1${NB}402,6 · N 1${NB}318,4`;
const UF = `E 2${NB}210,5 · N 1${NB}160,2`;
const U_COTAS: Readonly<Record<string, number>> = { [UA]: 964, [UB]: 989, [UC]: 955, [UD]: 940, [UE]: 970, [UF]: 1010 };

/** Una estadía escrita a mano: de la foto `from` a la `to` (incluida), cómo entra y, si sale, el motivo y el estado. */
interface UStay {
  readonly where: string | null;
  readonly from: number;
  readonly to: number;
  readonly entry: PlanGanttMilestoneKind | null;
  readonly reason?: string;
  readonly left?: string;
  readonly cota?: number | null;
  /** Desde la foto dada la posición ya no sirve, con ese estado. */
  readonly bad?: readonly [photo: number, status: string];
}
function uLife(count: number, stays: readonly UStay[], retire?: number): PlanGanttStep[] {
  const steps: PlanGanttStep[] = Array.from({ length: count }, () => (
    { installed: false, operational: false, milestone: null, where: null, cota: null }));
  for (const stay of stays) {
    for (let i = stay.from; i <= stay.to; i++) {
      const bad = stay.bad !== undefined && i >= stay.bad[0];
      const relocating = i === stay.from && stay.entry === "relocate";
      steps[i] = {
        installed: true, operational: !bad,
        milestone: i === stay.from ? stay.entry : bad && i === stay.bad![0] ? "pending" : null,
        where: stay.where, cota: stay.cota === undefined ? (stay.where ? U_COTAS[stay.where] ?? 900 : 900) : stay.cota,
        statusText: bad ? stay.bad![1] : null, reason: relocating ? stay.reason ?? "Se mina" : null,
        leftStatus: relocating ? stay.left ?? null : null,
      };
    }
  }
  if (retire !== undefined) steps[retire] = { installed: false, operational: false, milestone: "retire", where: null };
  return steps;
}
const uGantt = (
  names: readonly string[], dates: readonly (string | null)[], lives: readonly (readonly PlanGanttStep[])[],
): PlanReportGantt => buildPlanGantt({
  periods: names.map((name, i) => ({ name, date: dates[i] ?? null })),
  radars: lives.map((steps, k) => ({ label: `Equipo ${k + 1}`, color: COLORS[k % COLORS.length]!, steps })),
});

/** El plan de la maqueta `sketch-v2-6u5e`, pestaña A: 5 equipos y 6 ubicaciones (U1, U2, U3, U5, U4, U6). */
function maqueta(): PlanReportGantt {
  return uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
    uLife(9, [
      { where: UA, from: 0, to: 3, entry: "install" },
      { where: UB, from: 4, to: 8, entry: "relocate", reason: "Se mina", left: "Minada" },
    ]),
    uLife(9, [
      { where: UC, from: 0, to: 5, entry: "install" },
      { where: UE, from: 6, to: 8, entry: "relocate", reason: "Cubierta por relleno", left: "Cubierta" },
    ]),
    uLife(9, [{ where: UD, from: 0, to: 8, entry: "install" }]),
    uLife(9, [{ where: UE, from: 0, to: 4, entry: "install" }], 5),
    uLife(9, [{ where: UF, from: 4, to: 8, entry: "install" }]),
  ]);
}
/** Dónde queda cada fila de una hoja: de las bandas pares y del alto de una de ellas. */
interface USheet {
  readonly page: number;
  readonly draws: Draw[];
  readonly shapes: Shape[];
  readonly rowsTop: number;
  readonly rowH: number;
  readonly rows: number;
}
function sheetOf(r: Rendered, page: number, rows: number): USheet {
  const shapes = r.allShapes.filter((s) => s.page === page);
  const bands = shapes.filter((s) => s.kind === "rect" && s.mode === "F" && s.fill === BAND_FILL
    && s.x1 - s.x0 > W - 2 * M - 1);
  // Una hoja sin filas no tiene bandas.
  const rowsTop = bands.length ? Math.min(...bands.map((s) => s.y0)) : 0;
  const rowH = bands.length ? bands[0]!.y1 - bands[0]!.y0 : 0;
  return { page, draws: r.draws.filter((d) => d.page === page), shapes, rowsTop, rowH, rows };
}
const rowTopOf = (sheet: USheet, k: number): number => sheet.rowsTop + k * sheet.rowH;
const rowMid = (sheet: USheet, k: number): number => rowTopOf(sheet, k) + sheet.rowH / 2;
const rowsBottomOf = (sheet: USheet): number => sheet.rowsTop + sheet.rows * sheet.rowH;
const inRowsY = (sheet: USheet, s: Shape): boolean => s.y0 >= sheet.rowsTop - EPS && s.y1 <= rowsBottomOf(sheet) + EPS;
/** Los rectángulos de color de equipo de las filas (barras). */
const uBars = (sheet: USheet): Shape[] => sheet.shapes.filter((s) =>
  s.kind === "rect" && s.mode === "F" && COLORS.includes(s.fill) && s.x0 >= AXIS_X0 - EPS && inRowsY(sheet, s));
const uFateRects = (sheet: USheet): Shape[] => sheet.shapes.filter((s) =>
  s.kind === "rect" && s.mode === "F" && s.fill === U_FATE_FILL && inRowsY(sheet, s));
const uFreeRects = (sheet: USheet): Shape[] => sheet.shapes.filter((s) =>
  s.kind === "rect" && s.mode === "S" && s.draw === U_FREE_EDGE && inRowsY(sheet, s));
const uDiamonds = (sheet: USheet): Shape[] => sheet.shapes.filter((s) => s.kind === "lines" && inRowsY(sheet, s));
const uHatchLines = (sheet: USheet): Shape[] => sheet.shapes.filter((s) =>
  s.kind === "line" && s.draw === U_FATE_LINE && near(s.lineWidth, 0.25) && inRowsY(sheet, s));
const uArrows = (sheet: USheet): { halo: Shape; shaft: Shape; head: Shape }[] => {
  const halos = sheet.shapes.filter((s) => s.kind === "line" && s.draw === WHITE && near(s.lineWidth, 1.4));
  return halos.map((halo) => {
    const shaft = sheet.shapes.find((s) => s.kind === "line" && s.draw === INK && near(s.lineWidth, 0.5)
      && near(s.x0, halo.x0) && near(s.x1, halo.x0) && s.seq > halo.seq && (near(s.y0, halo.y0) || near(s.y1,
        halo.y1)))!;
    const head = sheet.shapes.find((s) => s.kind === "triangle" && s.fill === INK && near(centerX(s), halo.x0)
      && s.seq > halo.seq && (near(s.y1, halo.y1) || near(s.y0, halo.y0)))!;
    return { halo, shaft, head };
  });
};
const uPhotoX = (gantt: PlanReportGantt, i: number): number => xOf(gantt.photos[i]!.at);
const uTextsOf = (sheet: USheet, s: string): Draw[] => sheet.draws.filter((d) => d.s === s);
/** Los textos de un traslado (motivo, «… · pasa a …» o «Pasa a …») dibujados en las filas de la hoja. */
const MOVE_TEXT =
  /^(Se mina|Cubierta por relleno|Sin datos del terreno|Fuera del terreno|Cambio planificado)( · pasa a .*)?$|^Pasa a /;
const moveTextsOf = (sheet: USheet): Draw[] => sheet.draws.filter((d) => MOVE_TEXT.test(d.s)
  && d.y > sheet.rowsTop && d.y < rowsBottomOf(sheet));
/** Cuántos motivos dice el aviso de la hoja («En el gráfico no cabe 1 motivo.»), o 0 si no hay aviso. */
const noticeCount = (sheet: USheet): number => Number(
  sheet.draws.find((d) => d.s.startsWith("En el gráfico no"))?.s.match(/(\d+) motivo/)?.[1] ?? 0);

describe("U · la columna de rótulos (30 mm): una fila por ubicación, con su nombre por cota y sus coordenadas", () => {
  const LABEL_LEFT = M + 2;
  const LABEL_RIGHT = M + 2 + 28;

  it("cada fila dice «Cota n m» a 12 pt en negrita y sus coordenadas debajo, en una línea a 8 pt en gris", async () => {
    const gantt = maqueta();
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 6);
    const rows: readonly (readonly [string, string])[] = [["Cota 964 m", UA], ["Cota 989 m", UB], ["Cota 955 m", UC],
      ["Cota 970 m", UE], ["Cota 940 m", UD], [`Cota 1${NB}010 m`, UF]];
    rows.forEach(([name, where], k) => {
      const [title] = uTextsOf(sheet, name);
      const [coords] = uTextsOf(sheet, where);
      expect(title, name).toBeDefined();
      expect(coords, where).toBeDefined();
      expect(title!.size).toBe(12);
      expect(title!.color).toBe(INK);
      expect(coords!.size).toBe(8);
      expect(coords!.color).toBe(U_MUTED);
      expect(title!.y).toBeLessThan(coords!.y);
      expect(title!.left).toBeCloseTo(LABEL_LEFT, 5);
      expect(coords!.left).toBeCloseTo(LABEL_LEFT, 5);
      expect(Math.max(title!.right, coords!.right)).toBeLessThanOrEqual(LABEL_RIGHT + EPS);
      // El bloque va centrado en la fila.
      const top = title!.y - 0.72 * 12 * PT_MM;
      const bottom = coords!.y + 0.21 * 8 * PT_MM;
      expect(Math.abs((top + bottom) / 2 - rowMid(sheet, k))).toBeLessThan(1);
      expect(top).toBeGreaterThan(rowTopOf(sheet, k));
      expect(bottom).toBeLessThan(rowTopOf(sheet, k) + sheet.rowH);
    });
    expectCleanPage(r.gantt);
  });

  it("las locales del ejemplo caben en una línea (26,5 mm); las UTM van en dos líneas «E …» y «N …»", async () => {
    const utm = `E 345${NB}178,9 · N 7${NB}654${NB}311,0`;
    expect(measure(UA, 8)).toBeLessThanOrEqual(28);
    expect(measure(utm, 8)).toBeGreaterThan(28);
    const gantt = uGantt(["A", "B", "C"], monthly(3), [uLife(3, [{ where: utm, from: 0, to: 2, entry: "install" }])]);
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 1);
    const [east] = uTextsOf(sheet, `E 345${NB}178,9`);
    const [north] = uTextsOf(sheet, `N 7${NB}654${NB}311,0`);
    expect(uTextsOf(sheet, utm)).toEqual([]);
    for (const d of [east!, north!]) {
      expect(d.size).toBe(8);
      expect(d.color).toBe(U_MUTED);
      expect(d.right).toBeLessThanOrEqual(LABEL_RIGHT + EPS);
    }
    expect(east!.y).toBeLessThan(north!.y);
    const [name] = uTextsOf(sheet, "Cota 900 m");
    expect(name!.y).toBeLessThan(east!.y);
    expect(name!.size).toBe(12);
  });

  it("las coordenadas no bajan de 8 pt: si el bloque no cabe en `rowH − 1`, baja el nombre, hasta 9 pt", async () => {
    // Con rótulos de período en dos niveles las nueve filas miden 12,2 mm: el bloque de 12 pt no cabe en 11,2 mm.
    const periods = Array.from({ length: 10 }, (_, i) => (i % 2 ? `Etapa ${i + 1} de avance minero` : `P${i + 1}`));
    const lives = Array.from({ length: 9 }, (_, k) => uLife(10, [
      { where: `E 34${k}${NB}178,9 · N 7${NB}654${NB}31${k},0`, from: 0, to: 9, entry: "install", cota: 1000 + k }]));
    const gantt = uGantt(periods, monthly(10), lives);
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 9);
    expect(sheet.rowH).toBeLessThan(12.5);
    const names = sheet.draws.filter((d) => /^Cota /.test(d.s));
    expect(names).toHaveLength(9);
    for (const d of names) {
      expect(d.size).toBeGreaterThanOrEqual(9);
      expect(d.size).toBeLessThan(12);
    }
    for (const d of sheet.draws.filter((x) => /^[EN] /.test(x.s) && x.left < AXIS_X0)) expect(d.size).toBe(8);
  });

  it("un nombre ancho baja con `fitText` hasta 9 pt y no se pisa con el hito de la primera foto", async () => {
    const gantt = uGantt(["A", "B", "C"], monthly(3), [uLife(3, [
      { where: `E 1${NB}0,0 · N 1,0`, from: 0, to: 2, entry: "install", cota: 123456789 }])]);
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 1);
    const [name] = sheet.draws.filter((d) => /^Cota /.test(d.s));
    expect(name!.size).toBeGreaterThanOrEqual(9);
    expect(name!.right).toBeLessThanOrEqual(LABEL_RIGHT + EPS);
    const diamond = uDiamonds(sheet)[0]!;
    expect(name!.right).toBeLessThanOrEqual(diamond.x0 + EPS);
  });

  it("sin nombre (sin cota) solo van las coordenadas: a 9 pt en INK si caben en una línea, si no a 8 pt", async () => {
    const short = "E 5,0 · N 7,0";
    const gantt = uGantt(["A", "B", "C"], monthly(3), [
      uLife(3, [{ where: short, from: 0, to: 2, entry: "install", cota: null }]),
      uLife(3, [{ where: UA, from: 0, to: 2, entry: "install", cota: null }]),
    ]);
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 2);
    const [a] = uTextsOf(sheet, short);
    const [b] = uTextsOf(sheet, UA);
    expect(a!.size).toBe(9);
    expect(a!.color).toBe(INK);
    expect(b!.size).toBe(8);
    expect(b!.color).toBe(INK);
    expect(r.gantt.some((d) => d.s.startsWith("Cota"))).toBe(false);
  });

  it("sin coordenadas dice «Sin coordenadas» a 8 pt en gris, y el nombre arriba si lo hay", async () => {
    const gantt = uGantt(["A", "B", "C"], monthly(3), [
      uLife(3, [{ where: null, from: 0, to: 2, entry: "install", cota: 950 }]),
      uLife(3, [{ where: null, from: 0, to: 2, entry: "install", cota: null }]),
    ]);
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 2);
    const none = uTextsOf(sheet, "Sin coordenadas");
    expect(none).toHaveLength(2);
    for (const d of none) {
      expect(d.size).toBe(8);
      expect(d.color).toBe(U_MUTED);
    }
    expect(uTextsOf(sheet, "Cota 950 m")[0]!.y).toBeLessThan(none[0]!.y);
  });

  it("las filas van en el orden del plan: U1, U2, U3, U5, U4, U6 (de arriba abajo)", async () => {
    const r = await render(maqueta());
    const sheet = sheetOf(r, 2, 6);
    const ys = [UA, UB, UC, UE, UD, UF].map((w) => uTextsOf(sheet, w)[0]!.y);
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
  });

  it("las bandas alternas no llevan franja de color, porque la fila ya no es de un equipo", async () => {
    const r = await render(maqueta());
    const sheet = sheetOf(r, 2, 6);
    const strips = sheet.shapes.filter((s) => s.kind === "rect" && s.mode === "F" && COLORS.includes(s.fill)
      && s.x1 < AXIS_X0 - EPS && inRowsY(sheet, s));
    expect(strips).toEqual([]);
    expect(sheet.shapes.filter((s) => s.kind === "rect" && s.fill === BAND_FILL && s.x1 - s.x0 > W - 2 * M - 1))
      .toHaveLength(3);
  });
});

describe("U · las barras dicen el equipo y la duración", () => {
  it("la maqueta: «Equipo n · N meses» centrado en cada barra, en su color de equipo", async () => {
    const gantt = maqueta();
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 6);
    const expected: readonly (readonly [number, string, number, number, number])[] = [
      [0, "Equipo 1 · 12 meses", 0, 0, 4], [1, "Equipo 1 · 48 meses", 0, 4, 8], [2, "Equipo 2 · 36 meses", 1, 0, 6],
      [3, "Equipo 4 · 24 meses", 3, 0, 5], [3, "Equipo 2 · 24 meses", 1, 6, 8], [4, "Equipo 3 · 60 meses", 2, 0, 8],
      [5, "Equipo 5 · 48 meses", 4, 4, 8],
    ];
    for (const [row, text, team, from, to] of expected) {
      const [d] = uTextsOf(sheet, text);
      expect(d, text).toBeDefined();
      const bar = uBars(sheet).find((b) => b.fill === COLORS[team] && near(b.x0, uPhotoX(gantt, from)) && near(b.x1,
        uPhotoX(gantt, to)));
      expect(bar, text).toBeDefined();
      expect(near(centerY(bar!), rowMid(sheet, row)), text).toBe(true);
      expect(d!.left).toBeGreaterThanOrEqual(bar!.x0);
      expect(d!.right).toBeLessThanOrEqual(bar!.x1);
      expect(Math.abs((d!.left + d!.right) / 2 - (bar!.x0 + bar!.x1) / 2), text).toBeLessThan(4);
      expect(d!.size).toBeGreaterThanOrEqual(8);
      expect(d!.color).toBe(contrastColor(COLORS[team]!, false));
    }
    expect(uBars(sheet)).toHaveLength(7);
  });

  it("sin fechas (escala «uniform») la barra dice solo el equipo", async () => {
    const gantt = uGantt(["A", "B", "C"], [], [uLife(3, [{ where: UA, from: 0, to: 2, entry: "install" }])]);
    expect(gantt.scale).toBe("uniform");
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 1);
    expect(uTextsOf(sheet, "Equipo 1")).toHaveLength(2);
    expect(r.gantt.some((d) => d.s.includes(" meses") || d.s.includes(" días"))).toBe(false);
  });

  const NARROW_DATES = ["2027-01-01", "2027-01-11", "2027-01-21", "2029-01-01"];
  const narrowLife = (): PlanGanttStep[] => uLife(4, [
    { where: UA, from: 0, to: 0, entry: "install" }, { where: UB, from: 2, to: 3, entry: "install" }], 1);

  it("si «Equipo n · duración» no cabe, la barra dice solo el equipo; si tampoco, queda sin texto", async () => {
    const gantt = uGantt(["A", "B", "C", "D"], NARROW_DATES, [narrowLife()]);
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 2);
    const bars = uBars(sheet).sort((a, b) => a.x0 - b.x0);
    expect(bars).toHaveLength(2);
    const narrow = bars[0]!;
    expect(narrow.x1 - narrow.x0).toBeLessThan(5);
    const inside = sheet.draws.filter((d) => d.left >= narrow.x0 - EPS && d.right <= narrow.x1 + EPS
      && d.y > narrow.y0 && d.y < narrow.y1 + EPS);
    expect(inside).toEqual([]);
    expect(sheet.draws.filter((d) => /^Equipo 1 · \d+ meses$/.test(d.s))).toHaveLength(1);
  });

  it("una barra de ancho medio dice solo «Equipo 1», sin la duración", async () => {
    const gantt = uGantt(["A", "B", "C", "D"], ["2027-01-01", "2027-06-01", "2027-07-01", "2031-01-01"], [uLife(4, [
      { where: UA, from: 0, to: 0, entry: "install" }, { where: UB, from: 2, to: 3, entry: "install" }], 1)]);
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 2);
    const first = uBars(sheet).sort((a, b) => a.x0 - b.x0)[0]!;
    const room = first.x1 - first.x0;
    expect(room).toBeGreaterThan(measure("Equipo 1", 8, true) + 2);
    expect(room).toBeLessThan(measure("Equipo 1 · 5 meses", 8, true) + 2);
    const inside = sheet.draws.filter((d) => d.left >= first.x0 - EPS && d.right <= first.x1 + EPS && d.y < first.y1
      + EPS
      && d.y > first.y0);
    expect(inside.map((d) => d.s)).toEqual(["Equipo 1"]);
  });

  it("la barra tenue dice «Equipo · estado», luego el estado y luego el equipo, y va a 0,45 de opacidad", async () => {
    const gantt = uGantt(["A", "B", "C", "D"], monthly(4), [uLife(4, [
      { where: UA, from: 0, to: 3, entry: "install", bad: [1, "Minada"] },
    ])]);
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 1);
    const muted = uBars(sheet).filter((b) => b.opacity === 0.45);
    expect(muted).toHaveLength(1);
    expect(r.gantt.map((d) => d.s)).toContain("Equipo 1 · Minada");
    expect(uBars(sheet).filter((b) => b.opacity === 1)).toHaveLength(1);
  });

  it("la barra tenue angosta baja a «Minada» solo, sin el nombre del equipo", async () => {
    // P1 → P2 son 140 días de 1 461: unos 20 mm de eje, con un hito en cada extremo.
    const gantt = uGantt(["A", "B", "C", "D"], ["2027-01-01", "2027-01-20", "2027-06-09", "2031-01-01"], [uLife(4, [
      { where: UA, from: 0, to: 1, entry: "install", bad: [1, "Minada"] }], 2)]);
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 1);
    const muted = uBars(sheet).filter((b) => b.opacity === 0.45);
    expect(muted).toHaveLength(1);
    const inside = sheet.draws.filter((d) => d.left >= muted[0]!.x0 && d.right <= muted[0]!.x1 && d.y > muted[0]!.y0
      && d.y < muted[0]!.y1 + EPS);
    expect(inside.map((d) => d.s)).toEqual(["Minada"]);
  });

  it("un equipo sin nombre dibujado en su barra no suma ningún aviso: la leyenda trae su color", async () => {
    const r = await render(uGantt(["A", "B", "C", "D"], NARROW_DATES, [narrowLife()]));
    expect(r.gantt.some((d) => d.s.startsWith("En el gráfico no"))).toBe(false);
  });

  it("el hito va encima de la barra: cada rombo se dibuja después de las barras de su fila", async () => {
    const r = await render(maqueta());
    const sheet = sheetOf(r, 2, 6);
    expect(uDiamonds(sheet).length).toBeGreaterThan(5);
    for (const bar of uBars(sheet)) {
      for (const m of uDiamonds(sheet).filter((d) => near(centerY(d), centerY(bar)))) {
        expect(m.seq, `rombo y ${m.y0.toFixed(1)}`).toBeGreaterThan(bar.seq);
      }
    }
  });
});

describe("U · la ubicación que ya no sirve (rayado) y «Libre»", () => {
  const maquetaFates = maqueta;

  it("el rectángulo es del alto de la barra, de la foto del traslado a la última, y lleva su texto", async () => {
    const gantt = maquetaFates();
    expect(gantt.locations[0]!.fates).toEqual([
      { from: 4, to: 8, since: 4, text: "Minada en Año 1", short: "Minada" },
    ]);
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 6);
    const rects = uFateRects(sheet);
    expect(rects).toHaveLength(2);
    const [first, second] = rects.sort((a, b) => a.y0 - b.y0) as [Shape, Shape];
    expect(near(first.x0, uPhotoX(gantt, 4))).toBe(true);
    expect(near(first.x1, uPhotoX(gantt, 8))).toBe(true);
    expect(near(second.x0, uPhotoX(gantt, 6))).toBe(true);
    const barH = uBars(sheet)[0]!.y1 - uBars(sheet)[0]!.y0;
    expect(first.y1 - first.y0).toBeCloseTo(barH, 5);
    expect(near(centerY(first), rowMid(sheet, 0))).toBe(true);
    expect(near(centerY(second), rowMid(sheet, 2))).toBe(true);
    const [t1] = uTextsOf(sheet, "Minada en Año 1");
    const [t2] = uTextsOf(sheet, "Cubierta en Año 3");
    for (const t of [t1!, t2!]) {
      expect(t.size).toBe(9);
      expect(t.color).toBe(U_BODY);
    }
    expect(t1!.left).toBeGreaterThanOrEqual(first.x0);
    expect(t1!.right).toBeLessThanOrEqual(first.x1);
  });

  it("el texto va sobre un parche blanco que se dibuja después del rayado y antes del texto", async () => {
    const gantt = maquetaFates();
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 6);
    const [text] = uTextsOf(sheet, "Minada en Año 1");
    const rect = uFateRects(sheet).sort((a, b) => a.y0 - b.y0)[0]!;
    const patch = sheet.shapes.filter((s) => s.kind === "rect" && s.mode === "F" && s.fill === "255,255,255"
      && s.seq < text!.seq && s.x0 <= text!.left && s.x1 >= text!.right && s.y0 >= rect.y0 - EPS && s.y1 <= rect.y1
        + EPS);
    expect(patch.length).toBeGreaterThan(0);
    const lastHatch = Math.max(...uHatchLines(sheet).filter((l) => l.y0 >= rect.y0 - EPS && l.y1 <= rect.y1 + EPS)
      .map((l) => l.seq));
    expect(Math.min(...patch.map((p) => p.seq))).toBeGreaterThan(lastHatch);
  });

  it("el rayado son líneas a 45° de 0,25 mm cada 2,2 mm, recortadas al rectángulo, sin patrones", async () => {
    const gantt = maquetaFates();
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 6);
    const rect = uFateRects(sheet).sort((a, b) => a.y0 - b.y0)[0]!;
    const lines = uHatchLines(sheet).filter((l) => l.y0 >= rect.y0 - EPS && l.y1 <= rect.y1 + EPS
      && l.x0 >= rect.x0 - EPS
      && l.x1 <= rect.x1 + EPS);
    expect(lines.length).toBeGreaterThan(40);
    for (const l of lines) {
      expect(near(l.x1 - l.x0, l.y1 - l.y0), "a 45°").toBe(true);
      expect(l.x0).toBeGreaterThanOrEqual(rect.x0 - EPS);
      expect(l.x1).toBeLessThanOrEqual(rect.x1 + EPS);
      expect(l.y0).toBeGreaterThanOrEqual(rect.y0 - EPS);
      expect(l.y1).toBeLessThanOrEqual(rect.y1 + EPS);
    }
    // Ninguna línea del rayado de esa fila sale del rectángulo.
    const row0 = uHatchLines(sheet).filter((l) => l.y0 >= rowTopOf(sheet, 0) && l.y1 <= rowTopOf(sheet, 1));
    for (const l of row0) {
      expect(l.x0).toBeGreaterThanOrEqual(rect.x0 - EPS);
      expect(l.x1).toBeLessThanOrEqual(rect.x1 + EPS);
    }
    // La separación entre líneas de una misma diagonal es de 2,2 mm medidos en x (x + y crece de 2,2 en 2,2).
    const diagonals = [...new Set(lines.map((l) => +(Math.max(l.x0, l.x1) + Math.min(l.y0, l.y1)).toFixed(3)))];
    expect(diagonals.length).toBeGreaterThan(10);
    const steps = diagonals.sort((a, b) => a - b).slice(1).map((d, i) => +(d - [...diagonals][i]!).toFixed(2));
    for (const step of steps) expect(step).toBeCloseTo(2.2, 1);
    expect(r.text).not.toContain("/Pattern");
  });

  it("si «Minada en Año 1» no cabe, dice «Minada»; si tampoco, queda solo el rayado", async () => {
    const dates = ["2027-01-01", "2027-02-01", "2027-03-01", "2027-04-01"];
    const make = (names: readonly string[], d: readonly string[]) => uGantt(names, d, [
      uLife(4, [{ where: UA, from: 0, to: 0, entry: "install" },
        { where: UB, from: 1, to: 3, entry: "relocate", reason: "Se mina", left: "Minada" }]),
    ]);
    const long = make(["Actual", "T1", "T2", "T3"], dates);
    const r = await render(long);
    const strings = r.gantt.map((d) => d.s);
    expect(strings.includes("Minada en T1")).toBe(true);
    const tight = make(["Actual", "T1", "T2", "T3"], ["2027-01-01", "2027-01-05", "2027-01-08", "2031-01-01"]);
    const r2 = await render(tight);
    const sheet2 = sheetOf(r2, 2, 2);
    const rect = uFateRects(sheet2)[0]!;
    expect(rect.x1 - rect.x0).toBeGreaterThan(30);
  });

  it("«Libre»: rectángulo del alto de la barra, borde discontinuo de 0,3 mm y la palabra a 9 pt en gris", async () => {
    const gantt = maquetaFates();
    expect(gantt.locations[3]!.free).toEqual([{ from: 5, to: 6 }]);
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 6);
    const free = uFreeRects(sheet);
    expect(free).toHaveLength(1);
    const f = free[0]!;
    expect(near(f.x0, uPhotoX(gantt, 5))).toBe(true);
    expect(near(f.x1, uPhotoX(gantt, 6))).toBe(true);
    expect(f.y1 - f.y0).toBeCloseTo(uBars(sheet)[0]!.y1 - uBars(sheet)[0]!.y0, 5);
    expect(near(centerY(f), rowMid(sheet, 3))).toBe(true);
    expect(f.lineWidth).toBeCloseTo(0.3, 5);
    expect(f.dash).not.toBe("");
    const label = sheet.draws.filter((d) => d.s === "Libre" && d.y < rowsBottomOf(sheet));
    expect(label).toHaveLength(1);
    expect(label[0]!.size).toBe(9);
    expect(label[0]!.color).toBe(U_MUTED);
    expect(label[0]!.left).toBeGreaterThanOrEqual(f.x0);
    expect(label[0]!.right).toBeLessThanOrEqual(f.x1);
    // El trazo discontinuo se restablece: lo que se dibuja después ya no es discontinuo.
    const after = sheet.shapes.filter((s) => s.seq > f.seq);
    expect(after.some((s) => s.dash === "")).toBe(true);
  });

  it("sin «Libre» ni rayado cuando no hay hueco ni ubicación que ya no sirve", async () => {
    const r = await render(uGantt(["A", "B", "C"], monthly(3), [uLife(3, [{ where: UA, from: 0, to: 2,
      entry: "install" }])]));
    const sheet = sheetOf(r, 2, 1);
    expect(uFreeRects(sheet)).toEqual([]);
    expect(uFateRects(sheet)).toEqual([]);
    expect(uHatchLines(sheet)).toEqual([]);
  });
});

/** X6: 12 ubicaciones en dos hojas (6 y 6); el Equipo 6 pasa de la fila 5 a la 6 y el Equipo 7 llega a la fila 5. */
function twoSheets(): PlanReportGantt {
  const days = (n: number): string => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
  const dates = [days(0), days(1000), days(2290), days(2350)];
  const filler = (k: number) => uLife(4, [{ where: `E ${k},0 · N 1,0`, from: 0, to: 3, entry: "install" }]);
  return uGantt(["A", "B", "C", "D"], dates, [
    ...[0, 1, 2, 3, 4].map(filler),
    uLife(4, [{ where: UB, from: 0, to: 1, entry: "install" },
      { where: UC, from: 2, to: 3, entry: "relocate", reason: "Se mina" }]),
    uLife(4, [{ where: UD, from: 0, to: 1, entry: "install" },
      { where: UB, from: 2, to: 2, entry: "relocate", reason: "Cubierta por relleno" },
      { where: UE, from: 3, to: 3, entry: "relocate", reason: "Fuera del terreno" }]),
    ...[7, 8, 9].map(filler),
  ]);
}

/** b4: tres traslados en «Año 2»; la flecha de Cota 955 a Cota 964 pasaría por el rombo de Cota 989. */
function b4Gantt(): PlanReportGantt {
  return uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
    uLife(9, [{ where: UA, from: 0, to: 4, entry: "install" },
      { where: UB, from: 5, to: 8, entry: "relocate", reason: "Se mina", left: "Minada" }]),
    uLife(9, [{ where: UC, from: 0, to: 4, entry: "install" },
      { where: UA, from: 5, to: 8, entry: "relocate", reason: "Cubierta por relleno", left: "Cubierta" }]),
    uLife(9, [{ where: UD, from: 0, to: 4, entry: "install" },
      { where: UC, from: 5, to: 8, entry: "relocate", reason: "Fuera del terreno", left: "Fuera" }]),
  ]);
}

describe("U · traslados: la flecha con su halo y el motivo al lado", () => {
  const gantt = (() => {
    return uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [
        { where: UA, from: 0, to: 3, entry: "install" },
        { where: UB, from: 4, to: 8, entry: "relocate", reason: "Se mina", left: "Minada" },
      ]),
      uLife(9, [
        { where: UC, from: 0, to: 5, entry: "install" },
        { where: UE, from: 6, to: 8, entry: "relocate", reason: "Cubierta por relleno", left: "Cubierta" },
      ]),
      uLife(9, [{ where: UD, from: 0, to: 8, entry: "install" }]),
      uLife(9, [{ where: UE, from: 0, to: 4, entry: "install" }], 5),
      uLife(9, [{ where: UF, from: 4, to: 8, entry: "install" }]),
    ]);
  })();

  it("hay una flecha por traslado, en la x de su foto, del borde de la barra de origen a la punta del rombo",
    async () => {
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 6);
    const arrows = uArrows(sheet);
    expect(arrows).toHaveLength(2);
    const barH = uBars(sheet)[0]!.y1 - uBars(sheet)[0]!.y0;
    const mark = uDiamonds(sheet)[0]!.x1 - uDiamonds(sheet)[0]!.x0;
    const expected: readonly (readonly [number, number, number])[] = [[4, 0, 1], [6, 2, 3]];
    for (const [photo, from, to] of expected) {
      const x = uPhotoX(gantt, photo);
      const arrow = arrows.find((a) => near(a.halo.x0, x))!;
      expect(arrow, `foto ${photo}`).toBeDefined();
      expect(arrow.halo.y0).toBeCloseTo(rowMid(sheet, from) + barH / 2, 4);
      const tip = rowMid(sheet, to) - mark / 2;
      expect(arrow.halo.y1).toBeCloseTo(tip, 4);
      expect(arrow.head.y1).toBeCloseTo(tip, 4);
      expect(arrow.shaft.y0).toBeCloseTo(arrow.halo.y0, 4);
      expect(arrow.shaft.y1).toBeCloseTo(tip - 2.6, 4);
    }
  });

  it("el halo es blanco de 1,4 mm y va antes de la línea INK de 0,5 mm, con punta de 2,6 × 2 mm", async () => {
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 6);
    for (const { halo, shaft, head } of uArrows(sheet)) {
      expect(halo.draw).toBe(WHITE);
      expect(halo.lineWidth).toBeCloseTo(1.4, 5);
      expect(shaft.draw).toBe(INK);
      expect(shaft.lineWidth).toBeCloseTo(0.5, 5);
      expect(halo.seq).toBeLessThan(shaft.seq);
      expect(head.x1 - head.x0).toBeCloseTo(2, 5);
      expect(head.y1 - head.y0).toBeCloseTo(2.6, 5);
      expect(head.mode).toBe("F");
    }
  });

  it("V3: orden de dibujo: barras, rayado y «Libre», flechas, hitos y, al final, los textos", async () => {
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 6);
    const arrows = uArrows(sheet).map((a) => a.halo.seq);
    const firstArrow = Math.min(...arrows);
    const lastArrow = Math.max(...uArrows(sheet).map((a) => a.head.seq));
    for (const s of [...uBars(sheet), ...uFateRects(sheet), ...uFreeRects(sheet), ...uHatchLines(sheet)]) {
      expect(s.seq, `${s.kind} ${s.fill}`).toBeLessThan(firstArrow);
    }
    const marks = [...uDiamonds(sheet), ...sheet.shapes.filter((s) => s.kind === "line" && s.lineWidth === 0.5
      && s.draw === INK
      && !arrows.includes(s.seq) && inRowsY(sheet, s) && near(s.x1 - s.x0, s.y1 - s.y0))];
    expect(marks.length).toBeGreaterThan(5);
    for (const m of marks) expect(m.seq).toBeGreaterThan(lastArrow);
    const lastMark = Math.max(...marks.map((m) => m.seq));
    const texts = sheet.draws.filter((d) => d.y > sheet.rowsTop && d.y < rowsBottomOf(sheet));
    expect(texts.length).toBeGreaterThan(10);
    for (const d of texts) expect(d.seq, `«${d.s}»`).toBeGreaterThan(lastMark);
  });

  it("el motivo va pegado a la barra de origen, a la izquierda de la flecha y 1,2 mm antes de ella", async () => {
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 6);
    const barH = uBars(sheet)[0]!.y1 - uBars(sheet)[0]!.y0;
    const cases: readonly (readonly [string, number, number])[] = [["Se mina", 4, 0], ["Cubierta por relleno", 6, 2]];
    for (const [text, photo, row] of cases) {
      const found = uTextsOf(sheet, text);
      expect(found, text).toHaveLength(1);
      const d = found[0]!;
      expect(d.right).toBeCloseTo(uPhotoX(gantt, photo) - 1.2, 3);
      expect(d.color).toBe(U_BODY);
      expect(d.size).toBe(ganttReasonSize(sheet.rowH));
      const inkTop = d.y - 0.72 * d.size * PT_MM;
      const barBottom = rowMid(sheet, row) + barH / 2;
      expect(inkTop).toBeGreaterThan(barBottom);
      expect(inkTop).toBeLessThan(barBottom + 1.5);
      expect(d.y).toBeLessThan(rowTopOf(sheet, row) + sheet.rowH);
    }
  });

  it("el motivo lleva un parche de fondo del color de su fila, que no toca la barra", async () => {
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 6);
    const barH = uBars(sheet)[0]!.y1 - uBars(sheet)[0]!.y0;
    const [text] = uTextsOf(sheet, "Se mina");
    const patch = sheet.shapes.filter((s) => s.kind === "rect" && s.mode === "F" && s.seq < text!.seq
      && s.x0 <= text!.left && s.x1 >= text!.right && s.y0 < text!.y && s.y1 > text!.y - 2 && s.x1 - s.x0 < 60).pop()!;
    expect(patch).toBeDefined();
    expect(patch.fill).toBe(BAND_FILL);
    expect(patch.y0).toBeGreaterThanOrEqual(rowMid(sheet, 0) + barH / 2 - EPS);
    expect(patch.y1).toBeLessThanOrEqual(rowTopOf(sheet, 1) + EPS);
  });

  it("si el motivo se saldría de GANTT_X0 por la izquierda, va a la derecha de la flecha, desde 1,2 mm", async () => {
    const dates = ["2027-01-01", "2027-01-08", "2031-01-01"];
    const early = uGantt(["A", "B", "C"], dates, [uLife(3, [
      { where: UA, from: 0, to: 0, entry: "install" },
      { where: UB, from: 1, to: 2, entry: "relocate", reason: "Cubierta por relleno" },
    ])]);
    const r = await render(early);
    const sheet = sheetOf(r, 2, 2);
    const [d] = uTextsOf(sheet, "Cubierta por relleno");
    expect(d).toBeDefined();
    expect(d!.left).toBeCloseTo(uPhotoX(early, 1) + 1.2, 3);
    expect(d!.left).toBeGreaterThanOrEqual(AXIS_X0);
  });

  it("si la flecha sube (el destino está en una fila anterior), el motivo va sobre la barra de origen", async () => {
    const up = uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 3, entry: "install" }], 4),
      uLife(9, [
        { where: UB, from: 0, to: 3, entry: "install" },
        { where: UA, from: 4, to: 8, entry: "relocate", reason: "Se mina" },
      ]),
    ]);
    expect(up.moves).toEqual([{ team: 1, photo: 4, from: 1, to: 0, reason: "Se mina" }]);
    const r = await render(up);
    const sheet = sheetOf(r, 2, 2);
    const barH = uBars(sheet)[0]!.y1 - uBars(sheet)[0]!.y0;
    const [d] = uTextsOf(sheet, "Se mina");
    expect(d).toBeDefined();
    const originTop = rowMid(sheet, 1) - barH / 2;
    expect(d!.y).toBeLessThan(originTop);
    expect(d!.y - 0.72 * d!.size * PT_MM).toBeGreaterThan(rowTopOf(sheet, 1) - EPS);
    const [arrow] = uArrows(sheet);
    // La flecha sube: la forma captura el mínimo y el máximo, así que el origen es `y1` y la punta `y0`.
    expect(arrow!.halo.y1).toBeCloseTo(originTop, 4);
    const mark = uDiamonds(sheet)[0]!.x1 - uDiamonds(sheet)[0]!.x0;
    expect(arrow!.halo.y0).toBeCloseTo(rowMid(sheet, 0) + mark / 2, 4);
    expect(arrow!.head.y1 - arrow!.head.y0).toBeCloseTo(2.6, 5);
    expect(arrow!.head.y0).toBeCloseTo(arrow!.halo.y0, 4);
  });

  it("β-2 (X8): en un intercambio los dos motivos se dibujan: el segundo prueba el otro lado de la flecha",
    async () => {
    const swap = swapGantt();
    expect(swap.moves.map((m) => [m.team, m.from, m.to])).toEqual([[0, 0, 1], [1, 1, 0]]);
    const r = await render(swap);
    const sheet = sheetOf(r, 2, 2);
    const x = uPhotoX(swap, 4);
    const [planned] = uTextsOf(sheet, "Cambio planificado");
    const [mine] = uTextsOf(sheet, "Se mina");
    // La del Equipo 1 (fila 0) va a x − 0,9 y su motivo a la izquierda; la del Equipo 2 va a x + 0,9: a su izquierda
    // el motivo pisaría la flecha del otro, así que va a la derecha (lugar 2).
    expect(planned!.right).toBeCloseTo(x - 0.9 - 1.2, 3);
    expect(mine!.left).toBeCloseTo(x + 0.9 + 1.2, 3);
    expect(r.gantt.some((d) => d.s.startsWith("En el gráfico no"))).toBe(false);
  });

  it("X8: sin lugar junto a la barra de origen, el motivo va junto a la barra de destino, del lado que mira al origen",
    async () => {
    const days = (n: number): string => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
    const dates = [days(0), days(1000), days(2290), days(2350)];
    const lives = [
      uLife(4, [{ where: UA, from: 0, to: 1, entry: "install" }, { where: UB, from: 2, to: 3, entry: "relocate",
        reason: "Se mina" }]),
      uLife(4, [{ where: UC, from: 0, to: 1, entry: "install" }, { where: UA, from: 2, to: 2, entry: "relocate",
        reason: "Cubierta por relleno" }, { where: UD, from: 3, to: 3, entry: "relocate",
          reason: "Fuera del terreno" }]),
    ];
    const g = uGantt(["A", "B", "C", "D"], dates, lives);
    const r = await render(g);
    const sheet = sheetOf(r, 2, g.locations.length);
    const texts = moveTextsOf(sheet);
    expect(texts).toHaveLength(3);
    expect(noticeCount(sheet)).toBe(0);
    // «Fuera del terreno» sale en la última foto, pegada al borde: a su izquierda, bajo la barra de origen, ya está el
    // motivo de «Se mina»; a su derecha no cabe. Va junto a la barra de destino, sobre ella (del lado que mira al
    // origen).
    const [far] = uTextsOf(sheet, "Fuera del terreno");
    const barH = uBars(sheet)[0]!.y1 - uBars(sheet)[0]!.y0;
    // A la altura de la punta de su flecha el texto se ancla a `GANTT_HEAD_CLEAR` del eje, más el relleno del parche.
    expect(far!.right).toBeCloseTo(uPhotoX(g, 3) - GANTT_HEAD_CLEAR - 0.6, 3);
    expect(far!.y).toBeGreaterThan(rowTopOf(sheet, 3));
    expect(far!.y).toBeLessThan(rowMid(sheet, 3) - barH / 2);
  });

  it("X6 (b4): la flecha que pasaría por el hito de otra fila va con rótulo: flecha corta y «· pasa a Cota 964 m»",
    async () => {
    const g = b4Gantt();
    const r = await render(g);
    const sheet = sheetOf(r, 2, 4);
    const arrows = uArrows(sheet);
    expect(arrows).toHaveLength(3);
    const lengths = arrows.map((a) => +(a.halo.y1 - a.halo.y0).toFixed(2)).sort((a, b) => a - b);
    // La flecha de Cota 955 a Cota 964 pasaría por el rombo de Cota 989: sale una flecha corta de 3,5 mm.
    expect(lengths[0]).toBeCloseTo(3.5, 5);
    expect(uTextsOf(sheet, "Cubierta por relleno · pasa a Cota 964 m")).toHaveLength(1);
    expect(uTextsOf(sheet, "Se mina")).toHaveLength(1);
    expect(uTextsOf(sheet, "Fuera del terreno")).toHaveLength(1);
    // Ninguna flecha larga cruza la caja de un hito de una fila intermedia.
    const mark = uDiamonds(sheet)[0]!.x1 - uDiamonds(sheet)[0]!.x0;
    for (const { halo } of arrows) {
      for (let row = 0; row < 4; row++) {
        const cy = rowMid(sheet, row);
        const cut = uDiamonds(sheet).some((d) => near(centerY(d), cy) && halo.y0 < cy - mark / 2 && halo.y1 > cy
          + mark / 2
          && Math.abs(halo.x0 - centerX(d)) < mark / 2 + 0.7);
        expect(cut, `fila ${row}`).toBe(false);
      }
    }
  });

  it("X6 (b6): un traslado a otra hoja lleva su flecha corta de 3,5 mm y «Se mina · pasa a Cota 955 m, pág. 3»",
    async () => {
    const g = twoSheets();
    expect(g.pages).toBe(2);
    expect(g.moves.map((m) => [m.team, m.photo, m.from, m.to])).toEqual([[5, 2, 5, 6], [6, 2, 7, 5], [6, 3, 5, 8]]);
    const r = await render(g);
    const sheet1 = sheetOf(r, 2, 6);
    const barH = uBars(sheet1)[0]!.y1 - uBars(sheet1)[0]!.y0;
    const arrows = uArrows(sheet1);
    expect(arrows).toHaveLength(2);
    for (const { halo } of arrows) {
      expect(halo.y0).toBeCloseTo(rowMid(sheet1, 5) + barH / 2, 4);
      expect(halo.y1 - halo.y0).toBeCloseTo(3.5, 5);
    }
    const [text] = uTextsOf(sheet1, "Se mina · pasa a Cota 955 m, pág. 3");
    expect(text).toBeDefined();
    expect(text!.right).toBeCloseTo(uPhotoX(g, 2) - GANTT_HEAD_CLEAR - 0.6, 3);
    expect(text!.color).toBe(U_BODY);
  });

  it("X6: el traslado cuyo texto no cabe en ningún lugar deja su flecha corta y se cuenta en el aviso", async () => {
    const g = twoSheets();
    const r = await render(g);
    const sheet1 = sheetOf(r, 2, 6);
    // El Equipo 7 sale de la fila 5 en la última foto, pegada al borde: su texto choca con el del Equipo 6 y
    // no entra a la derecha. Solo el del Equipo 6 se dibuja.
    expect(moveTextsOf(sheet1).map((d) => d.s)).toEqual(["Se mina · pasa a Cota 955 m, pág. 3"]);
    expect(noticeCount(sheet1)).toBe(1);
    expect(uArrows(sheet1).map((a) => +a.halo.x0.toFixed(2)).sort((a, b) => a - b)).toEqual([275, 281]);
  });

  it("X6: la llegada desde otra hoja dice «Viene de la pág. 2» a la izquierda de su rombo", async () => {
    const g = twoSheets();
    const r = await render(g);
    const sheet2 = sheetOf(r, 3, 6);
    const arrivals = uTextsOf(sheet2, "Viene de la pág. 2");
    expect(arrivals).toHaveLength(2);
    const mark = uDiamonds(sheet2)[0]!.x1 - uDiamonds(sheet2)[0]!.x0;
    // La del Equipo 6 llega a la fila 6 (la primera de la hoja 2) en la foto 2.
    const first = arrivals.find((d) => d.y > rowTopOf(sheet2, 0) && d.y < rowTopOf(sheet2, 1))!;
    expect(first.right).toBeCloseTo(uPhotoX(g, 2) - mark / 2 - 1.2, 3);
    expect(first.size).toBe(ganttReasonSize(sheet2.rowH));
    // La hoja 2 trae además la flecha corta del Equipo 7 hacia arriba, con su texto «… pág. 2».
    expect(uTextsOf(sheet2, "Cubierta por relleno · pasa a Cota 989 m, pág. 2")).toHaveLength(1);
    expect(uArrows(sheet2)).toHaveLength(1);
    expect(noticeCount(sheet2)).toBe(0);
  });

  it("sin motivo omitido no hay aviso: solo la remisión", async () => {
    const r = await render(gantt);
    expect(r.gantt.some((d) => d.s.startsWith("En el gráfico no"))).toBe(false);
    expect(r.gantt.filter((d) => d.s === U_REFERRAL(3))).toHaveLength(1);
  });
});

/**
 * V3 y V4: cuatro filas; dos equipos se retiran de U1 y U2 en la foto 4 y otros dos llegan a ellas en esa misma foto.
 */
function crossing(): PlanReportGantt {
  return uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
    uLife(9, [{ where: UA, from: 0, to: 3, entry: "install" }], 4),
    uLife(9, [{ where: UB, from: 0, to: 3, entry: "install" }], 4),
    uLife(9, [{ where: UC, from: 0, to: 3, entry: "install" },
      { where: UA, from: 4, to: 8, entry: "relocate", reason: "Se mina", left: "Minada" }]),
    uLife(9, [{ where: UD, from: 0, to: 3, entry: "install" },
      { where: UB, from: 4, to: 8, entry: "relocate", reason: "Fuera del terreno", left: "Fuera" }]),
  ]);
}
/** Dos equipos intercambian ubicación en la foto 4 (β-2): sus flechas se tocan y van a x ∓ 0,9 mm. */
function swapGantt(last = false): PlanReportGantt {
  const from = last ? 8 : 4;
  return uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
    uLife(9, [{ where: UA, from: 0, to: from - 1, entry: "install" },
      { where: UB, from: from, to: 8, entry: "relocate", reason: "Cambio planificado" }]),
    uLife(9, [{ where: UB, from: 0, to: from - 1, entry: "install" },
      { where: UA, from: from, to: 8, entry: "relocate", reason: "Se mina", left: "Minada" }]),
  ]);
}
/** Las × de las filas: cada una son dos líneas con la misma caja, y aquí cuenta una sola. */
const uCrosses = (sheet: USheet): Shape[] => sheet.shapes.filter((s) => s.kind === "line" && s.draw === INK
  && near(s.lineWidth, 0.5) && !near(s.x0, s.x1) && near(s.x1 - s.x0, s.y1 - s.y0) && inRowsY(sheet, s))
  .filter((c, i, all) => all.findIndex((o) => near(o.x0, c.x0) && near(o.y0, c.y0)) === i);

describe("U · V3: flechas de una misma foto repartidas en x; V4: hitos de una misma foto y fila uno al lado", () => {
  const gantt = crossing();

  it("X9: dos flechas que se tocan (un intercambio) van a x ∓ 0,9 mm, la de la fila de origen más alta a la izquierda",
    async () => {
    const swap = swapGantt();
    const r = await render(swap);
    const sheet = sheetOf(r, 2, 2);
    const x = uPhotoX(swap, 4);
    const arrows = uArrows(sheet).sort((a, b) => a.halo.x0 - b.halo.x0);
    expect(arrows.map((a) => +(a.halo.x0 - x).toFixed(3))).toEqual([-0.9, 0.9]);
    const barH = uBars(sheet)[0]!.y1 - uBars(sheet)[0]!.y0;
    expect(arrows[0]!.halo.y0).toBeCloseTo(rowMid(sheet, 0) + barH / 2, 4);
    expect(arrows[1]!.halo.y1).toBeCloseTo(rowMid(sheet, 1) - barH / 2, 4);
  });

  it("X9: la punta termina en el borde de su rombo medido en su propia x: y = cy ∓ (mark/2 − |dx|)", async () => {
    const swap = swapGantt();
    const r = await render(swap);
    const sheet = sheetOf(r, 2, 2);
    const mark = uDiamonds(sheet)[0]!.x1 - uDiamonds(sheet)[0]!.x0;
    const [down, up] = uArrows(sheet).sort((a, b) => a.halo.x0 - b.halo.x0);
    expect(down!.halo.y1).toBeCloseTo(rowMid(sheet, 1) - (mark / 2 - 0.9), 4);
    expect(up!.halo.y0).toBeCloseTo(rowMid(sheet, 0) + (mark / 2 - 0.9), 4);
    expect(down!.head.y1).toBeCloseTo(down!.halo.y1, 4);
    expect(up!.head.y0).toBeCloseTo(up!.halo.y0, 4);
  });

  it("X9: se dibujan primero todos los halos y después todas las líneas y puntas", async () => {
    const r = await render(crossing());
    const sheet = sheetOf(r, 2, 4);
    const arrows = uArrows(sheet);
    expect(arrows.length).toBeGreaterThanOrEqual(2);
    const lastHalo = Math.max(...arrows.map((a) => a.halo.seq));
    for (const a of arrows) {
      expect(a.shaft.seq).toBeGreaterThan(lastHalo);
      expect(a.head.seq).toBeGreaterThan(lastHalo);
    }
  });

  it("X9: el grupo se corre entero para quedar a 0,5 mm del eje: un intercambio en la última foto", async () => {
    const swap = swapGantt(true);
    const r = await render(swap);
    const sheet = sheetOf(r, 2, 2);
    const xs = uArrows(sheet).map((a) => a.halo.x0).sort((a, b) => a - b);
    const edge = uPhotoX(swap, 8);
    expect(edge).toBeCloseTo(281, 5);
    expect(xs[1]).toBeCloseTo(281 - 0.5, 5);
    expect(xs[1]! - xs[0]!).toBeCloseTo(1.8, 5);
  });

  it("X9: una flecha que no alcanza su rombo pasa a ser un traslado con rótulo (hitos de 2,5 mm, paso mínimo de 1 mm)",
    async () => {
    // Fotos 2 y 3 a 2,8 mm: el hito baja a 2,5 mm. Tres flechas encadenadas van a −1, 0 y +1 mm (paso mínimo): las de
    // ±1 mm ya no alcanzan su rombo (límite 2,5 / 2 − 0,4 = 0,85 mm) y salen con rótulo; la del centro sigue entera.
    const days = (n: number): string => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
    const dates = [days(0), days(1000), days(2290), days(2318), days(2350)];
    const hop = (from: string, to: string, reason: string) => uLife(5, [
      { where: from, from: 2, to: 2, entry: "install" }, { where: to, from: 3, to: 3, entry: "relocate", reason }]);
    const cyc = uGantt(["A", "B", "C", "D", "E"], dates, [hop(UA, UB, "Se mina"), hop(UB, UC, "Se mina"),
      hop(UC, UA, "Se mina")]);
    const r = await render(cyc);
    const sheet = sheetOf(r, 2, 3);
    const mark = uDiamonds(sheet)[0]!.x1 - uDiamonds(sheet)[0]!.x0;
    expect(mark).toBeCloseTo(2.5, 2);
    const x = uPhotoX(cyc, 3);
    const arrows = uArrows(sheet).sort((a, b) => a.halo.x0 - b.halo.x0);
    expect(arrows.map((a) => +(a.halo.x0 - x).toFixed(3))).toEqual([-1, 0, 1]);
    expect(arrows[0]!.halo.y1 - arrows[0]!.halo.y0).toBeCloseTo(3.5, 5);
    expect(arrows[2]!.halo.y1 - arrows[2]!.halo.y0).toBeCloseTo(3.5, 5);
    expect(arrows[1]!.halo.y1 - arrows[1]!.halo.y0).toBeGreaterThan(10);
  });

  it("una flecha sola sigue en la x de su foto y llega a la punta del rombo (cy ± mark/2)", async () => {
    const lone = uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 3, entry: "install" }], 4),
      uLife(9, [{ where: UB, from: 0, to: 3, entry: "install" },
        { where: UA, from: 4, to: 8, entry: "relocate", reason: "Se mina" }]),
    ]);
    const r = await render(lone);
    const sheet = sheetOf(r, 2, 2);
    const [arrow] = uArrows(sheet);
    const mark = uDiamonds(sheet)[0]!.x1 - uDiamonds(sheet)[0]!.x0;
    expect(arrow!.halo.x0).toBeCloseTo(uPhotoX(lone, 4), 5);
    expect(arrow!.halo.y0).toBeCloseTo(rowMid(sheet, 0) + mark / 2, 5);
  });

  it("flechas de la misma foto cuyos tramos no se tocan quedan las dos en la x de la foto", async () => {
    const apart = uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 3, entry: "install" }, { where: UB, from: 4, to: 8, entry: "relocate" }]),
      uLife(9, [{ where: UC, from: 0, to: 3, entry: "install" }, { where: UD, from: 4, to: 8, entry: "relocate" }]),
    ]);
    const r = await render(apart);
    const sheet = sheetOf(r, 2, 4);
    const arrows = uArrows(sheet);
    expect(arrows).toHaveLength(2);
    for (const a of arrows) expect(a.halo.x0).toBeCloseTo(uPhotoX(apart, 4), 5);
  });

  it("X9: tres flechas encadenadas se reparten con el paso `(hito − 0,8) / 2` y la que pasa por un hito va con rótulo",
    async () => {
    const cyc = uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 3, entry: "install" }, { where: UB, from: 4, to: 8, entry: "relocate",
        reason: "Se mina" }]),
      uLife(9, [{ where: UB, from: 0, to: 3, entry: "install" }, { where: UC, from: 4, to: 8, entry: "relocate",
        reason: "Se mina" }]),
      uLife(9, [{ where: UC, from: 0, to: 3, entry: "install" }, { where: UA, from: 4, to: 8, entry: "relocate",
        reason: "Se mina" }]),
    ]);
    const r = await render(cyc);
    const sheet = sheetOf(r, 2, 3);
    const x = uPhotoX(cyc, 4);
    const xs = uArrows(sheet).map((a) => +(a.halo.x0 - x).toFixed(3)).sort((a, b) => a - b);
    // Con 3 filas el hito mide 8 mm: paso = clamp(7,2 / 2, 1, 1,8) = 1,8. La flecha 2→0 pasa por el rombo de la fila 1:
    // su flecha corta queda en su lugar del reparto.
    expect(xs).toEqual([-1.8, 0, 1.8]);
    const lengths = uArrows(sheet).map((a) => +(a.halo.y1 - a.halo.y0).toFixed(1)).sort((a, b) => a - b);
    expect(lengths[0]).toBeCloseTo(3.5, 5);
  });

  it("V4: la llegada queda en x y el retiro de la misma foto y fila a su izquierda, a 0,4 mm", async () => {
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 4);
    const x = uPhotoX(gantt, 4);
    const mark = uDiamonds(sheet)[0]!.x1 - uDiamonds(sheet)[0]!.x0;
    for (const row of [0, 1]) {
      const diamonds = uDiamonds(sheet).filter((d) => near(centerX(d), x) && near(centerY(d), rowMid(sheet, row)));
      expect(diamonds, `fila ${row}`).toHaveLength(1);
      const cross = uCrosses(sheet).filter((c) => near(centerY(c), rowMid(sheet, row)) && centerX(c) < x);
      expect(cross, `fila ${row}`).toHaveLength(1);
      expect(diamonds[0]!.x0 - cross[0]!.x1).toBeCloseTo(0.4, 5);
      expect(cross[0]!.x1 - cross[0]!.x0).toBeCloseTo(mark, 5);
    }
  });

  it("V4: la llegada y el retiro en x distintas (fotos distintas) siguen cada uno en su foto", async () => {
    const g = uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 3, entry: "install" }], 4),
      uLife(9, [{ where: UA, from: 5, to: 8, entry: "install" }]),
    ]);
    const r = await render(g);
    const sheet = sheetOf(r, 2, 1);
    expect(centerX(uCrosses(sheet)[0]!)).toBeCloseTo(uPhotoX(g, 4), 5);
    expect(centerX(uDiamonds(sheet).find((d) => centerX(d) > uPhotoX(g, 4))!)).toBeCloseTo(uPhotoX(g, 5), 5);
  });

  it("la barra que termina en una foto con retiro y llegada deja su texto fuera de los dos hitos", async () => {
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 4);
    const [text] = uTextsOf(sheet, "Equipo 1 · 12 meses");
    const bar = uBars(sheet).find((b) => b.fill === COLORS[0] && near(b.x1, uPhotoX(gantt, 4)))!;
    const crossesAt = uCrosses(sheet).filter((c) => near(centerY(c), centerY(bar)));
    expect(text).toBeDefined();
    for (const c of crossesAt) expect(text!.right).toBeLessThanOrEqual(c.x0 + EPS);
  });

  it("la carta con retiro y llegada en la misma foto y flechas repartidas cumple las reglas de seguridad", async () => {
    const r = await render(gantt);
    expectSafeSheets(r, gantt, "V3·V4");
    const swap = swapGantt();
    expectSafeSheets(await render(swap), swap, "intercambio");
  });
});

describe("U · V5: duraciones en días y V7: estadías superpuestas en una ubicación", () => {
  it("las barras de menos de 30 días dicen «N días» y desde 30 días «N meses»", async () => {
    const dates = ["2027-01-01", "2027-01-21", "2027-02-20", "2028-02-20"];
    const g = uGantt(["A", "B", "C", "D"], dates, [uLife(4, [
      { where: UA, from: 0, to: 0, entry: "install" }, { where: UB, from: 1, to: 1, entry: "relocate",
        reason: "Se mina" },
      { where: UC, from: 2, to: 3, entry: "relocate", reason: "Se mina" }])]);
    const r = await render(g);
    const strings = r.gantt.map((d) => d.s);
    expect(g.locations.map((l) => l.stays[0]!.duration)).toEqual(["20 días", "1 mes", "12 meses"]);
    expect(strings.some((t) => t === "Equipo 1 · 20 días" || t === "Equipo 1")).toBe(true);
    expect(strings).toContain("Equipo 1 · 12 meses");
  });

  it("V7: dos equipos que se cruzan en una ubicación ocupan dos filas con el mismo rótulo, sin barras encimadas",
    async () => {
    const g = uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 8, entry: "install" }]),
      uLife(9, [{ where: UA, from: 2, to: 8, entry: "install" }]),
      uLife(9, [{ where: UB, from: 0, to: 8, entry: "install" }]),
    ]);
    expect(g.locations.map((l) => l.where)).toEqual([UA, UA, UB]);
    const r = await render(g);
    const sheet = sheetOf(r, 2, 3);
    const titles = sheet.draws.filter((d) => d.s === "Cota 964 m");
    expect(titles).toHaveLength(2);
    expect(sheet.draws.filter((d) => d.s === UA)).toHaveLength(2);
    expect(titles[1]!.y - titles[0]!.y).toBeCloseTo(sheet.rowH, 4);
    const bars = uBars(sheet);
    bars.forEach((b, i) => {
      for (const o of bars.slice(i + 1)) expect(uCut(uShapeBox(b), uShapeBox(o)), "barras superpuestas").toBe(false);
    });
    expectSafeSheets(r, g, "V7");
  });
});

describe("U · la leyenda trae los equipos y las formas de la carta", () => {
  it("un cuadro de color y el nombre de cada equipo del plan, y después las formas, en este orden", async () => {
    const gantt = maqueta();
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 6);
    const below = r.gantt.filter((d) => d.y > rowsBottomOf(sheet) + 5 && d.size === 9 && !d.s.includes("El detalle")
      && !/^20\d\d$/.test(d.s));
    const names = ["Equipo 1", "Equipo 2", "Equipo 3", "Equipo 4", "Equipo 5"];
    const order = below.map((d) => d.s);
    expect(order).toEqual([...names, ...U_LEGEND_TAIL]);
    names.forEach((name, k) => {
      const label = below.find((d) => d.s === name)!;
      const swatch = sheet.shapes.find((s) => s.kind === "rect" && s.mode === "F" && s.fill === COLORS[k]
        && s.y0 > rowsBottomOf(sheet) && near(s.x1 + 2, label.left));
      expect(swatch, name).toBeDefined();
    });
  });

  it("incluye los equipos que no tienen ninguna ubicación", async () => {
    const gantt = uGantt(["A", "B", "C"], monthly(3), [
      uLife(3, [{ where: UA, from: 0, to: 2, entry: "install" }]), uLife(3, []),
    ]);
    const r = await render(gantt);
    expect(r.gantt.some((d) => d.s === "Equipo 2" && d.y > 100)).toBe(true);
  });

  it("la leyenda de 8 equipos ocupa 3 líneas como máximo y la remisión va bajo ella, sin pasar de y = 192",
    async () => {
    const lives = Array.from({ length: 8 }, (_, k) => uLife(4, [{ where: `E ${k},0 · N 1,0`, from: 0, to: 3,
      entry: "install" }]));
    const r = await render(uGantt(["A", "B", "C", "D"], monthly(4), lives));
    const legend = r.gantt.filter((d) => d.size === 9 && d.y > 150 && d.y < 195 && !/^20\d\d$/.test(d.s));
    const lines = new Set(legend.filter((d) => !d.s.includes("El detalle")).map((d) => +d.y.toFixed(1)));
    expect(lines.size).toBeLessThanOrEqual(3);
    const referral = r.gantt.find((d) => d.s.includes("El detalle"))!;
    expect(referral.y).toBeLessThanOrEqual(192 + EPS);
    expect(referral.y).toBeCloseTo(Math.max(...lines) + 6, 5);
  });

  it("el cuadro de «Traslado» es una flecha corta y el de «Libre» un rectángulo discontinuo", async () => {
    const r = await render(maqueta());
    const sheet = sheetOf(r, 2, 6);
    const legendY = rowsBottomOf(sheet);
    const traslado = r.gantt.find((d) => d.s === "Traslado")!;
    const shaft = sheet.shapes.find((s) => s.kind === "line" && s.y0 > legendY && s.draw === INK && s.x1 < traslado.left
      && s.x0 > traslado.left - 9);
    expect(shaft).toBeDefined();
    const free = sheet.shapes.find((s) => s.kind === "rect" && s.mode === "S" && s.y0 > legendY
      && s.draw === U_FREE_EDGE);
    expect(free).toBeDefined();
    expect(free!.dash).not.toBe("");
  });
});

describe("U · hojas de continuación, remisión y hoja sin filas", () => {
  /** `count` ubicaciones repartidas entre `teams` equipos; cada equipo pasa de una a otra en fotos seguidas. */
  function manyLocations(count: number, teams = 8): PlanReportGantt {
    const photos = Math.max(2, Math.ceil(count / teams) + 1);
    const lives = Array.from({ length: teams }, (_, t) => {
      const mine = Array.from({ length: count }, (_, k) => k).filter((k) => k % teams === t);
      return uLife(photos, mine.map((k, n): UStay => ({
        where: `E ${k},5 · N ${k},5`, from: n, to: n === mine.length - 1 ? photos - 1 : n,
        entry: n === 0 ? "install" : "relocate", reason: "Se mina",
      })));
    });
    return uGantt(Array.from({ length: photos }, (_, i) => `P${i + 1}`), monthly(photos), lives);
  }

  it("25 ubicaciones dan 3 hojas de 9, 8 y 8 filas, con el mismo eje y leyenda y la remisión a la página 5",
    async () => {
    const gantt = manyLocations(25);
    expect(gantt.locations).toHaveLength(25);
    expect(gantt.pages).toBe(3);
    const r = await render(gantt);
    const sizes = [9, 8, 8];
    sizes.forEach((rows, i) => {
      const sheet = sheetOf(r, 2 + i, rows);
      expect(sheet.rowsTop).toBeGreaterThan(0);
      const heading = i === 0 ? "Carta Gantt de los equipos" : "Carta Gantt de los equipos (continuación)";
      expect(sheet.draws.filter((d) => d.s === heading), `hoja ${i + 1}`).toHaveLength(1);
      expect(sheet.draws.some((d) => d.s === gantt.note)).toBe(true);
      for (const name of gantt.photos.map((p) => p.name)) expect(sheet.draws.some((d) => d.s === name)).toBe(true);
      for (const item of U_LEGEND_TAIL) expect(sheet.draws.some((d) => d.s === item), item).toBe(true);
      expect(sheet.draws.filter((d) => d.s.includes(U_REFERRAL(5)))).toHaveLength(1);
      const bands = sheet.shapes.filter((s) => s.kind === "rect" && s.fill === BAND_FILL
        && s.x1 - s.x0 > W - 2 * M - 1);
      expect(bands.length).toBe(Math.ceil(rows / 2));
    });
    expect(r.draws.some((d) => d.page === 5 && d.s === "Línea de tiempo de instalaciones y reubicaciones")).toBe(true);
    expect(r.draws.some((d) => d.page === 4 && d.s === "Carta Gantt de los equipos (continuación)")).toBe(true);
    expect(r.draws.some((d) => d.page === 2 && d.s.startsWith("Página 2 de "))).toBe(true);
  });

  it("X5: con 10 ubicaciones la carta ocupa 2 hojas de 5 filas, y con 9 una sola", async () => {
    const ten = manyLocations(10);
    expect(ten.locations).toHaveLength(10);
    expect(ten.pages).toBe(2);
    const r = await render(ten);
    expect(sheetOf(r, 2, 5).rows).toBe(5);
    expect(r.draws.some((d) => d.page === 3 && d.s === "Carta Gantt de los equipos (continuación)")).toBe(true);
    expect(manyLocations(9).pages).toBe(1);
  });

  it("el documento trae una página más por cada hoja de continuación: /Count = períodos + 5 + hojas", async () => {
    const gantt = manyLocations(25);
    const r = await render(gantt);
    const periods = gantt.photos.length;
    expect(r.text).toContain(`/Count ${1 + gantt.pages + 1 + periods + 1 + 1}`);
    expect(modelFor(gantt).pageCount).toBe(periods + 4 + gantt.pages);
  });

  it("la remisión dice la página real de la línea de tiempo: 3 con una hoja, 4 con dos y 5 con tres", async () => {
    for (const [count, page] of [[3, 3], [11, 4], [25, 5]] as const) {
      const gantt = manyLocations(count);
      const r = await render(gantt);
      const referral = r.draws.filter((d) => d.s.includes("El detalle de cada cambio"));
      expect(referral.map((d) => d.s.replace(/^En el gráfico no .*?\. /, ""))).toEqual(
        Array.from({ length: gantt.pages }, () => U_REFERRAL(page)));
      expect(r.draws.some((d) => d.page === page
        && d.s === "Línea de tiempo de instalaciones y reubicaciones")).toBe(true);
    }
  });

  it("el aviso de cada hoja cuenta solo sus propias omisiones", async () => {
    const g = twoSheets();
    const r = await render(g);
    expect(noticeCount(sheetOf(r, 2, 6))).toBe(1);
    expect(noticeCount(sheetOf(r, 3, 6))).toBe(0);
    expect(r.draws.filter((d) => d.page === 3 && d.s === U_REFERRAL(4))).toHaveLength(1);
    expect(r.draws.filter((d) => d.page === 2 && d.s === `En el gráfico no cabe 1 motivo. ${U_REFERRAL(4)}`))
      .toHaveLength(1);
  });

  it("sin filas la hoja dice «No hay equipos instalados en el plan.» a 10 pt bajo los rótulos", async () => {
    const gantt = uGantt(["A", "B", "C"], monthly(3), [uLife(3, []), uLife(3, [])]);
    expect(gantt.locations).toEqual([]);
    const r = await render(gantt);
    const [d] = r.gantt.filter((x) => x.s === "No hay equipos instalados en el plan.");
    expect(d).toBeDefined();
    expect(d!.size).toBe(10);
    expect(d!.color).toBe(U_BODY);
    const labels = r.gantt.filter((x) => ["A", "B", "C"].includes(x.s));
    expect(labels.length).toBe(3);
    expect(d!.y).toBeGreaterThan(Math.max(...labels.map((x) => x.y)));
    for (const item of U_LEGEND_TAIL) expect(r.gantt.some((x) => x.s === item), item).toBe(true);
    expect(r.gantt.some((x) => x.s === U_REFERRAL(3))).toBe(true);
    expectCleanPage(r.gantt);
  });
});

describe("U · el alto de la fila", () => {
  it("con pocas filas la fila mide 45 mm como máximo", async () => {
    const r = await render(uGantt(["A", "B", "C"], monthly(3), [uLife(3, [{ where: UA, from: 0, to: 2,
      entry: "install" }])]));
    expect(sheetOf(r, 2, 1).rowH).toBeLessThanOrEqual(45 + EPS);
  });

  /** Lo que necesita la fila para un motivo: la barra de 5 mm y, a cada lado, 0,7 mm, la tinta a 8 pt y 0,1 mm. */
  const REASON_ROW_H = 5 + 2 * (0.7 + 0.93 * 8 * PT_MM + 0.1);
  const WORST_NAMES = Array.from({ length: 10 }, (_, i) => (i % 2 ? `Etapa ${i + 1} de avance minero` : `P${i + 1}`));

  it("X5: el peor caso (2 niveles de rótulos, leyenda de 3 líneas, 8 equipos, 9 filas) da filas de 11,85 mm",
    async () => {
    expect(REASON_ROW_H).toBeCloseTo(11.85, 2);
    const lives = Array.from({ length: 8 }, (_, k) => uLife(10, [
      { where: `E ${k},1 · N 1,0`, from: 0, to: 4, entry: "install" },
      ...(k < 1 ? [{ where: `E ${k},2 · N 2,0`, from: 5, to: 9, entry: "relocate" as const, reason: "Se mina" }] : []),
    ]));
    const gantt = uGantt(WORST_NAMES, monthly(10), lives);
    expect(gantt.locations).toHaveLength(9);
    expect(gantt.pages).toBe(1);
    const r = await render(gantt);
    const sheet = sheetOf(r, 2, 9);
    const legendLines = new Set(r.gantt.filter((d) => d.size === 9
      && d.y > rowsBottomOf(sheet)).map((d) => +d.y.toFixed(1)));
    expect(legendLines.size).toBeGreaterThanOrEqual(3);
    expect(sheet.rowH).toBeGreaterThanOrEqual(REASON_ROW_H - EPS);
    expect(rowsBottomOf(sheet)).toBeLessThanOrEqual(192);
  });

  it("X5: con 9 filas y traslados a la fila vecina sin otros obstáculos se dibujan todos los motivos", async () => {
    const reasons = ["Se mina", "Cubierta por relleno", "Sin datos del terreno", "Fuera del terreno"];
    const lives = [
      ...reasons.map((reason, k) => uLife(10, [
        { where: `E ${k},1 · N 1,0`, from: 0, to: 4, entry: "install" as const },
        { where: `E ${k},2 · N 2,0`, from: 5, to: 9, entry: "relocate" as const, reason },
      ])),
      ...[4, 5, 6, 7].map((k) => uLife(10, [{ where: `E ${k},1 · N 1,0`, from: 0, to: 9, entry: "install" as const }])),
    ];
    const gantt = uGantt(WORST_NAMES, monthly(10), lives);
    expect(gantt.locations).toHaveLength(12);
    const nine = uGantt(WORST_NAMES, monthly(10), [...lives.slice(0, 4), lives[4]!]);
    expect(nine.locations).toHaveLength(9);
    const r = await render(nine);
    const sheet = sheetOf(r, 2, 9);
    expect(sheet.rowH).toBeGreaterThanOrEqual(REASON_ROW_H - EPS);
    for (const reason of reasons) expect(uTextsOf(sheet, reason), reason).toHaveLength(1);
    expect(r.gantt.some((d) => d.s.startsWith("En el gráfico no"))).toBe(false);
  });
});

// ---- Revisión Fable (ARBITRAJE-U2): X7, X10 y las brechas de las mutaciones ----

/** Los casos b3 de la lente β: una flecha que cruza filas con texto de barra y rayado a su paso. */
const B3_NAMES = ["Actual", "Año 1", "Año 2"];
const B3_DATES = ["2026-12-01", "2027-12-01", "2028-12-01"];
function b3Texto(): PlanReportGantt {
  return uGantt(B3_NAMES, B3_DATES, [
    uLife(3, [{ where: UA, from: 0, to: 0, entry: "install" }], 1),
    uLife(3, [{ where: UB, from: 0, to: 2, entry: "install" }]),
    uLife(3, [{ where: UC, from: 0, to: 0, entry: "install" },
      { where: UA, from: 1, to: 2, entry: "relocate", reason: "Se mina", left: "Minada" }]),
  ]);
}
function b3Parche(): PlanReportGantt {
  const names = ["Actual", "Año 1", "Año 2", "Año 3", "Año 5"];
  const dates = ["2026-12-01", "2027-12-01", "2028-12-01", "2029-12-01", "2031-12-01"];
  return uGantt(names, dates, [
    uLife(5, [{ where: UA, from: 0, to: 2, entry: "install" }], 3),
    uLife(5, [{ where: UB, from: 0, to: 0, entry: "install" },
      { where: UD, from: 1, to: 4, entry: "relocate", reason: "Se mina", left: "Minada" }]),
    uLife(5, [{ where: UC, from: 0, to: 2, entry: "install" },
      { where: UA, from: 3, to: 4, entry: "relocate", reason: "Cubierta por relleno", left: "Cubierta" }]),
  ]);
}
const uArrowBoxes = (sheet: USheet): UBox[] => uArrows(sheet).map(({ halo }) => (
  { x0: halo.x0 - 0.7, x1: halo.x0 + 0.7, y0: halo.y0, y1: halo.y1 }));
/** El parche blanco que se dibuja justo antes del texto `d`. */
const patchOf = (sheet: USheet, d: Draw): Shape => sheet.shapes.filter((s) => s.kind === "rect" && s.mode === "F"
  && s.fill === "255,255,255" && s.seq < d.seq && s.x0 <= d.left && s.x1 >= d.right).pop()!;

describe("X7: los textos de las barras, del rayado y de «Libre» esquivan las flechas", () => {
  it("b3: la flecha que cruza «Equipo 2 · 24 meses» ya no la parte: el texto va en el tramo libre más ancho",
    async () => {
    const g = b3Texto();
    const r = await render(g);
    const sheet = sheetOf(r, 2, 3);
    const [arrow] = uArrows(sheet);
    expect(uArrows(sheet)).toHaveLength(1);
    expect(arrow!.halo.x0).toBeCloseTo(uPhotoX(g, 1), 5);
    const inRow = sheet.draws.filter((d) => /^Equipo 2/.test(d.s) && d.y > rowTopOf(sheet, 1) && d.y < rowTopOf(sheet,
      2));
    expect(inRow).toHaveLength(1);
    const ink = uInk(inRow[0]!);
    for (const box of uArrowBoxes(sheet)) expect(uCut(ink, box)).toBe(false);
    // Va entero a un lado de la flecha, a 1 mm de su caja como mínimo.
    const x = arrow!.halo.x0;
    expect(inRow[0]!.right <= x - 0.7 || inRow[0]!.left >= x + 0.7).toBe(true);
    expect(r.gantt.some((d) => d.s.startsWith("En el gráfico no"))).toBe(false);
  });

  it("b3: el parche de «Minada en …» y el texto de otra barra no tapan la flecha que cruza sus filas", async () => {
    const g = b3Parche();
    const r = await render(g);
    const sheet = sheetOf(r, 2, 4);
    const boxes = uArrowBoxes(sheet);
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    const fateTexts = sheet.draws.filter((d) => d.color === U_BODY && d.size === 9 && !MOVE_TEXT.test(d.s)
      && /^(Minada|Cubierta)/.test(d.s));
    expect(fateTexts.length).toBeGreaterThanOrEqual(1);
    for (const d of fateTexts) {
      const patch = patchOf(sheet, d);
      expect(patch).toBeDefined();
      for (const box of boxes) {
        expect(uCut(uShapeBox(patch), box), `parche de «${d.s}»`).toBe(false);
        expect(uCut(uInk(d), box), `texto «${d.s}»`).toBe(false);
      }
    }
    for (const d of sheet.draws.filter((x) => /^Equipo \d/.test(x.s) && x.y > sheet.rowsTop
      && x.y < rowsBottomOf(sheet))) {
      for (const box of boxes) expect(uCut(uInk(d), box), `texto «${d.s}»`).toBe(false);
    }
    expectSafeSheets(r, g, "b3");
  });
});

describe("X10: los hitos de una misma foto y fila se achican juntos en fotos cercanas", () => {
  const names = [...EXAMPLE_NAMES, "Año 10"];
  const dates = [...EXAMPLE_DATES, "2036-12-01"];
  const close = (): PlanReportGantt => uGantt(names, dates, [
    uLife(10, [{ where: UA, from: 1, to: 1, entry: "install" }], 2),
    uLife(10, [{ where: UA, from: 2, to: 9, entry: "install" }]),
  ]);

  it("retiro y llegada en una foto a 5,8 mm de la anterior: el hito mide (d − 0,3 − 0,4) / 2 y deja 0,3 mm libres",
    async () => {
    const g = close();
    const r = await render(g);
    const sheet = sheetOf(r, 2, 1);
    const gap = uPhotoX(g, 2) - uPhotoX(g, 1);
    expect(gap).toBeGreaterThan(5);
    expect(gap).toBeLessThan(7);
    const expected = (gap - GANTT_MARK_CLEARANCE_SHRUNK - GANTT_MARK_GAP) / 2;
    expect(expected).toBeGreaterThan(GANTT_MARK_MIN_SHRUNK);
    expect(expected).toBeLessThan(3.2);
    const first = uDiamonds(sheet).find((d) => near(centerX(d), uPhotoX(g, 1)))!;
    const cross = uCrosses(sheet)[0]!;
    expect(first.x1 - first.x0).toBeCloseTo(expected, 3);
    expect(cross.x1 - cross.x0).toBeCloseTo(expected, 3);
    expect(cross.x0 - first.x1).toBeGreaterThanOrEqual(GANTT_MARK_CLEARANCE_SHRUNK - 1e-3);
    expectSafeSheets(r, g, "X10");
  });

  it("la constante compartida: con menos de `ganttMarkRoom` entre fotos el hito llega a 2,4 mm y puede tocar al vecino",
    async () => {
    expect(GANTT_MARK_MIN_SHRUNK).toBe(2.4);
    expect(GANTT_MARK_CLEARANCE_SHRUNK).toBe(0.3);
    expect(GANTT_MARK_GAP).toBe(0.4);
    expect(ganttMarkRoom(0)).toBeCloseTo(2.7, 5);
    expect(ganttMarkRoom(1)).toBeCloseTo(5.5, 5);
    const days = (n: number): string => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
    // Fotos a 3 mm con retiro y llegada: 3 mm < 5,5 mm, el hito no baja de 2,4 mm.
    const g = uGantt(["A", "B", "C", "D"], [days(0), days(1000), days(2320), days(2350)], [
      uLife(4, [{ where: UA, from: 2, to: 2, entry: "install" }], 3),
      uLife(4, [{ where: UA, from: 3, to: 3, entry: "install" }]),
    ]);
    const r = await render(g);
    const sheet = sheetOf(r, 2, 1);
    expect(uPhotoX(g, 3) - uPhotoX(g, 2)).toBeLessThan(ganttMarkRoom(1));
    expect(uDiamonds(sheet)[0]!.x1 - uDiamonds(sheet)[0]!.x0).toBeCloseTo(GANTT_MARK_MIN_SHRUNK, 3);
  });

  it("con fotos lejanas el hito conserva su tamaño: 0,7 veces la barra", async () => {
    const r = await render(maqueta());
    const sheet = sheetOf(r, 2, 6);
    const barH = uBars(sheet)[0]!.y1 - uBars(sheet)[0]!.y0;
    expect(uDiamonds(sheet)[0]!.x1 - uDiamonds(sheet)[0]!.x0).toBeCloseTo(0.7 * barH, 2);
  });
});

describe("brechas de las mutaciones de los revisores (lente β)", () => {
  it("B-M32: el rombo de reubicación va en INK y el de instalación en el color de su equipo", async () => {
    const r = await render(maqueta());
    const sheet = sheetOf(r, 2, 6);
    const ink = uDiamonds(sheet).filter((d) => d.fill === INK);
    const colored = uDiamonds(sheet).filter((d) => COLORS.includes(d.fill));
    expect(ink).toHaveLength(2);
    expect(colored).toHaveLength(5);
  });

  it("B-M51: la leyenda dibuja el rayado en «Ubicación que se dejó…» y la barra tenue en «Equipo en una ubicación…»",
    async () => {
    const r = await render(maqueta());
    const sheet = sheetOf(r, 2, 6);
    const hatchLabel = r.gantt.find((d) => d.s === "Ubicación que se dejó porque ya no servía")!;
    const mutedLabel = r.gantt.find((d) => d.s === "Equipo en una ubicación que ya no sirve")!;
    const near8 = (label: Draw, s: Shape): boolean => s.y0 > rowsBottomOf(sheet) && s.x1 <= label.left - 1
      && s.x0 >= label.left - 9 && s.y1 < label.y + 1 && s.y0 > label.y - 5;
    const hatch = sheet.shapes.filter((s) => s.kind === "line" && s.draw === U_FATE_LINE && near8(hatchLabel, s));
    expect(hatch.length).toBeGreaterThanOrEqual(2);
    const swatch = sheet.shapes.find((s) => s.kind === "rect" && s.mode === "F" && s.fill === "#4b5563"
      && near8(mutedLabel, s))!;
    expect(swatch).toBeDefined();
    expect(swatch.opacity).toBeCloseTo(0.45, 5);
    expect(sheet.shapes.some((s) => s.kind === "line" && s.draw === U_FATE_LINE && near8(mutedLabel, s))).toBe(false);
  });

  it("B-M16: un rayado angosto no escribe su texto (ni el corto) y deja solo el rayado", async () => {
    const days = (n: number): string => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
    const g = uGantt(["A", "B", "C", "D", "E"], [days(0), days(1000), days(2300), days(2330), days(2350)], [
      uLife(5, [{ where: UA, from: 0, to: 1, entry: "install" }, { where: UB, from: 2, to: 4, entry: "relocate",
        reason: "Se mina", left: "Minada" }]),
      uLife(5, [{ where: UC, from: 0, to: 2, entry: "install" }, { where: UA, from: 3, to: 4, entry: "relocate",
        reason: "Cambio planificado" }]),
    ]);
    const r = await render(g);
    const sheet = sheetOf(r, 2, 3);
    const [fate] = uFateRects(sheet);
    expect(fate!.x1 - fate!.x0).toBeLessThan(4);
    expect(sheet.draws.filter((d) => /^Minada/.test(d.s) && d.size === 9 && d.color === U_BODY)).toEqual([]);
  });

  it("B-M20: un hueco «Libre» angosto no escribe la palabra", async () => {
    const days = (n: number): string => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
    const g = uGantt(["A", "B", "C", "D", "E"], [days(0), days(1000), days(2300), days(2330), days(2350)], [
      uLife(5, [{ where: UA, from: 0, to: 1, entry: "install" }, { where: UB, from: 2, to: 4, entry: "relocate",
        reason: "Cambio planificado" }]),
      uLife(5, [{ where: UC, from: 0, to: 2, entry: "install" }, { where: UA, from: 3, to: 4, entry: "relocate",
        reason: "Cambio planificado" }]),
    ]);
    const r = await render(g);
    const sheet = sheetOf(r, 2, 3);
    const [free] = uFreeRects(sheet);
    expect(free!.x1 - free!.x0).toBeLessThan(4);
    expect(sheet.draws.filter((d) => d.s === "Libre" && d.y < rowsBottomOf(sheet))).toEqual([]);
  });

  it("B-M14: el rayado cubre su rectángulo de esquina a esquina: la primera y la última línea están a menos de 2,2 mm",
    async () => {
    const r = await render(maqueta());
    const sheet = sheetOf(r, 2, 6);
    const rect = uFateRects(sheet).sort((a, b) => a.y0 - b.y0)[0]!;
    const sums = uHatchLines(sheet).filter((l) => l.y0 >= rect.y0 - EPS && l.y1 <= rect.y1 + EPS
      && l.x0 >= rect.x0 - EPS && l.x1 <= rect.x1 + EPS).map((l) => l.x0 + l.y1);
    expect(Math.min(...sums) - (rect.x0 + rect.y0)).toBeLessThan(2.2 + EPS);
    expect(rect.x1 + rect.y1 - Math.max(...sums)).toBeLessThan(2.2 + EPS);
  });

  it("B-M17: el texto del rayado se centra entre los hitos de sus extremos", async () => {
    const g = uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 3, entry: "install" }, { where: UB, from: 4, to: 8, entry: "relocate",
        reason: "Se mina", left: "Minada" }]),
      uLife(9, [{ where: UC, from: 0, to: 5, entry: "install" }, { where: UA, from: 6, to: 8, entry: "relocate",
        reason: "Cambio planificado" }]),
    ]);
    const r = await render(g);
    const sheet = sheetOf(r, 2, 3);
    const mark = uDiamonds(sheet)[0]!.x1 - uDiamonds(sheet)[0]!.x0;
    const [text] = uTextsOf(sheet, "Minada en Año 1");
    expect(text).toBeDefined();
    // La llegada del Equipo 2 a la ubicación en «Año 3» deja medio hito a la derecha del rayado.
    const center = (uPhotoX(g, 4) + uPhotoX(g, 6) - mark / 2) / 2;
    expect((text!.left + text!.right) / 2).toBeCloseTo(center, 2);
  });

  it("B-M21: «Libre» se centra entre los hitos de sus extremos", async () => {
    const g = uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 2, entry: "install" }, { where: UB, from: 3, to: 8, entry: "relocate",
        reason: "Cambio planificado" }]),
      uLife(9, [{ where: UC, from: 0, to: 8, entry: "install" }]),
      uLife(9, [{ where: UD, from: 0, to: 4, entry: "install" }, { where: UA, from: 6, to: 8, entry: "relocate",
        reason: "Cambio planificado" }]),
    ]);
    expect(g.locations[0]!.free).toEqual([{ from: 3, to: 6 }]);
    const r = await render(g);
    const sheet = sheetOf(r, 2, g.locations.length);
    const mark = uDiamonds(sheet)[0]!.x1 - uDiamonds(sheet)[0]!.x0;
    const [libre] = sheet.draws.filter((d) => d.s === "Libre" && d.y < rowsBottomOf(sheet));
    const center = (uPhotoX(g, 3) + uPhotoX(g, 6) - mark / 2) / 2;
    expect((libre!.left + libre!.right) / 2).toBeCloseTo(center, 2);
  });

  it("B-M56: el texto de la barra sigue a su alto: 12 pt desde 11 mm, 10 pt desde 8, 9 pt desde 6,5 y 8 pt",
    async () => {
    const sizes: number[] = [];
    for (const rows of [3, 4, 5, 6]) {
      const lives = Array.from({ length: rows }, (_, k) => uLife(9, [
        { where: `E ${k},0 · N 1,0`, from: 0, to: 8, entry: "install" }]));
      const r = await render(uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, lives));
      const sheet = sheetOf(r, 2, rows);
      sizes.push(uTextsOf(sheet, "Equipo 1 · 60 meses")[0]!.size);
    }
    expect(sizes).toEqual([12, 10, 9, 8]);
  });
});

// ---- Barrido y casos de evidencia ----

const U_LOCAL = (team: number,
  pos: number): string => `E ${1000 + team * 37 + pos * 11},${pos} · N ${2000 + team * 53 + pos * 7},${team}`;
const U_UTM = (team: number, pos: number): string =>
  `E 34${team}${NB}${pos}78,9 · N 7${NB}654${NB}${team}1${pos},0`;
const U_REASONS: readonly (readonly [string, string | undefined])[] = [
  ["Se mina", "Minada"], ["Cubierta por relleno", "Cubierta"], ["Sin datos del terreno", "Sin datos"],
  ["Fuera del terreno", "Fuera"], ["Cambio planificado", undefined],
];

/**
 * Un plan de `teams` equipos y `count` fotos con hasta `moves` traslados por equipo (el último pendiente o retirado a
 * veces).
 */
function sweepGantt(
  teams: number, count: number, dated: boolean, whereOf: (team: number, pos: number) => string, moves: number,
): PlanReportGantt {
  const names = Array.from({ length: count }, (_, i) => (i % 2 ? `Etapa ${i + 1} de avance` : `P${i + 1}`));
  const lives = Array.from({ length: teams }, (_, k) => {
    const start = k % 2 === 1 && count > 3 ? 1 : 0;
    const n = Math.min(moves, count - 1);
    const cuts = Array.from({ length: n }, (_, j) => 1 + Math.floor((j * (count - 1)) / n)).filter((p) => p > start);
    const stays: UStay[] = [];
    const bounds = [start, ...cuts, count];
    bounds.slice(0, -1).forEach((from, p) => {
      const last = p === bounds.length - 2;
      const shared = last && cuts.length > 0 && teams >= 3 && k === 2;
      stays.push({
        where: shared ? whereOf(0, 0) : whereOf(k, p), from, to: bounds[p + 1]! - 1,
        entry: p === 0 ? "install" : "relocate",
        reason: U_REASONS[(k + p) % 5]![0], left: U_REASONS[(k + p) % 5]![1],
        ...(last && k % 3 === 2 && count >= 3 && from < count - 1 ? { bad: [count - 1, "Minada"] as const } : {}),
      });
    });
    const retire = cuts.length === 0 && k % 4 === 3 && count >= 3 ? count - 1 : undefined;
    if (retire !== undefined) stays[0] = { ...stays[0]!, to: retire - 1 };
    return uLife(count, stays, retire);
  });
  return uGantt(names, dated ? monthly(count) : [], lives);
}

interface UBox { readonly x0: number; readonly x1: number; readonly y0: number; readonly y1: number }
const uInk = (d: Draw): UBox => ({ x0: d.left, x1: d.right, y0: d.y - 0.72 * d.size * PT_MM, y1: d.y
  + 0.21 * d.size * PT_MM });
const uShapeBox = (s: Shape): UBox => ({ x0: s.x0, x1: s.x1, y0: s.y0, y1: s.y1 });
const uCut = (a: UBox, b: UBox): boolean => a.x0 < b.x1 - EPS && b.x0 < a.x1 - EPS && a.y0 < b.y1 - EPS
  && b.y0 < a.y1 - EPS;
const uInside = (a: UBox, b: UBox): boolean => a.x0 >= b.x0 - EPS && a.x1 <= b.x1 + EPS && a.y0 >= b.y0 - EPS
  && a.y1 <= b.y1 + EPS;

/** El relleno extra del parche de un texto de traslado, a cada lado de su tinta (`GANTT_BACK_MARGIN`). */
const PATCH_PAD = 0.6;
/** Las partes de cada flecha de una hoja: el tronco (la caja de V8, ±0,5 mm) y la punta (±`GANTT_HEAD_CLEAR`). */
function uArrowParts(sheet: USheet): { x: number; shaft: UBox; head: UBox }[] {
  return uArrows(sheet).map(({ halo, head }) => ({
    x: halo.x0,
    shaft: { x0: halo.x0 - 0.5, x1: halo.x0 + 0.5, y0: halo.y0, y1: halo.y1 },
    head: { x0: halo.x0 - GANTT_HEAD_CLEAR, x1: halo.x0 + GANTT_HEAD_CLEAR, y0: head.y0, y1: head.y1 },
  }));
}
/** Los parches de texto de las filas de una hoja: rectángulos blancos o de la banda, más angostos que ella. */
const uPatches = (sheet: USheet): Shape[] => sheet.shapes.filter((s) => s.kind === "rect" && s.mode === "F"
  && (s.fill === "255,255,255" || s.fill === BAND_FILL) && inRowsY(sheet, s) && s.x1 - s.x0 < W - 2 * M - 1);
/** Un texto de traslado: el motivo, «… · pasa a …», «Pasa a …» o «Viene de la pág. N». */
const isMoveText = (d: Draw): boolean => MOVE_TEXT.test(d.s) || /^Viene de la pág\. \d+$/.test(d.s);

/** Las reglas de seguridad de una carta de varias hojas (DESIGN §6, «Barrido de seguridad»). */
function expectSafeSheets(r: Rendered, gantt: PlanReportGantt, label: string): void {
  const slices = ganttPageSlices(gantt.locations.length, gantt.pages);
  slices.forEach(([a, b], i) => {
    const page = 2 + i;
    const sheet = sheetOf(r, page, Math.max(b - a, 0));
    const draws = sheet.draws.filter((d) => !isFooter(d));
    const tag = `${label} · hoja ${i + 1}`;
    for (const d of draws) {
      expect(d.size, `${tag}: «${d.s}» tamaño`).toBeGreaterThanOrEqual(8);
      expect(d.left, `${tag}: «${d.s}» izquierda`).toBeGreaterThanOrEqual(M - EPS);
      expect(d.right, `${tag}: «${d.s}» derecha`).toBeLessThanOrEqual(W - M + EPS);
      expect(d.y, `${tag}: «${d.s}» pasa de 192`).toBeLessThanOrEqual(192 + EPS);
    }
    for (const s of sheet.shapes.filter((x) => x.y0 < 195)) expect(s.y1,
      `${tag}: forma pasa de 192`).toBeLessThanOrEqual(192 + EPS);
    expect(overlapping(draws), tag).toEqual([]);
    if (b - a === 0) return;
    const bars = [...uBars(sheet), ...uFateRects(sheet), ...uFreeRects(sheet)].map(uShapeBox);
    const marks = [
      ...uDiamonds(sheet), ...sheet.shapes.filter((s) => s.kind === "triangle" && s.fill !== INK && inRowsY(sheet, s)),
      ...sheet.shapes.filter((s) => s.kind === "line" && s.draw === INK && near(s.lineWidth, 0.5) && !near(s.x0, s.x1)
        && inRowsY(sheet, s)),
    ].map(uShapeBox);
    const arrows = uArrows(sheet).map(({ halo }) => ({ x0: halo.x0 - 0.7, x1: halo.x0 + 0.7, y0: halo.y0,
      y1: halo.y1 }));
    const inRows = draws.filter((x) => x.y > sheet.rowsTop && x.y < rowsBottomOf(sheet));
    // Y1 y Y2: ningún parche corta el tronco ni la punta de una flecha, y todos quedan dentro de [M, W − M].
    const parts = uArrowParts(sheet);
    for (const patch of uPatches(sheet)) {
      const at = `parche x ${patch.x0.toFixed(2)}–${patch.x1.toFixed(2)} y ${patch.y0.toFixed(2)}`;
      expect(patch.x0, `${tag}: ${at} pasa del margen izquierdo`).toBeGreaterThanOrEqual(M - EPS);
      expect(patch.x1, `${tag}: ${at} pasa del margen derecho`).toBeLessThanOrEqual(W - M + EPS);
      for (const part of parts) {
        expect(uCut(uShapeBox(patch), part.shaft), `${tag}: ${at} corta el tronco de una flecha`).toBe(false);
        expect(uCut(uShapeBox(patch), part.head), `${tag}: ${at} corta la punta de una flecha`).toBe(false);
      }
    }
    // V2: el rótulo de la fila no pisa el hito de la primera foto, que está en GANTT_X0.
    for (const d of inRows.filter((x) => x.left < AXIS_X0 - EPS)) {
      for (const m of marks) expect(uCut(uInk(d), m), `${tag}: el rótulo «${d.s}» pisa un hito`).toBe(false);
    }
    // V4: dos hitos de una misma fila no se superponen.
    const shapesOfMarks = [...uDiamonds(sheet), ...sheet.shapes.filter((s) => s.kind === "triangle" && s.fill !== INK
      && inRowsY(sheet, s)), ...sheet.shapes.filter((s) => s.kind === "line" && s.draw === INK && near(s.lineWidth, 0.5)
      && !near(s.x0, s.x1) && inRowsY(sheet, s))];
    // Con fotos tan juntas que ni achicados (2,4 mm, con 0,3 mm libres) caben, los hitos pueden tocarse.
    const tight = gantt.locations.slice(a, b).some((loc) => {
      const counts = new Map<number, number>();
      for (const m of loc.marks) counts.set(m.photo, (counts.get(m.photo) ?? 0) + 1);
      const photos = [...counts.keys()].sort((p, q) => p - q);
      return photos.slice(1).some((photo, k) => {
        const extra = counts.get(photo)! - 1;
        const distance = uPhotoX(gantt, photo) - uPhotoX(gantt, photos[k]!);
        // X10: por debajo de lo que cabe con los hitos achicados al mínimo se admite que se toquen.
        return distance < ganttMarkRoom(extra);
      });
    });
    shapesOfMarks.forEach((m, k) => {
      for (const o of shapesOfMarks.slice(k + 1)) {
        const twin = m.kind === "line" && o.kind === "line" && near(m.x0, o.x0) && near(m.x1, o.x1);
        expect(twin || tight || !uCut(uShapeBox(m), uShapeBox(o)), `${tag}: dos hitos se superponen`).toBe(true);
      }
    });
    // X9: las flechas de una misma foto cuyos tramos se tocan van a 1 mm o más una de otra.
    const found = uArrows(sheet).map(({ halo }) => halo);
    // Solo se reparten las flechas de una misma foto; con fotos a menos de 8 mm no se distinguen por su x.
    const gaps = gantt.photos.slice(1).map((photo, k) => uPhotoX(gantt, k + 1) - uPhotoX(gantt, k) + 0 * photo.at);
    const apart = Math.min(...gaps) < 8;
    found.forEach((a, k) => {
      for (const o of found.slice(k + 1)) {
        const touch = a.y0 <= o.y1 + EPS && o.y0 <= a.y1 + EPS;
        expect(!touch || apart || Math.abs(a.x0 - o.x0) >= 1 - EPS, `${tag}: flechas encimadas`).toBe(true);
      }
    });
    for (const d of inRows.filter((x) => x.left >= AXIS_X0 - EPS)) {
      const ink = uInk(d);
      for (const m of marks) expect(uCut(ink, m), `${tag}: «${d.s}» pisa un hito`).toBe(false);
      // X7: ningún texto, tampoco el de su propia barra, corta la caja de una flecha.
      for (const arrow of arrows) expect(uCut(ink, arrow), `${tag}: «${d.s}» pisa una flecha`).toBe(false);
      for (const part of parts) expect(uCut(ink, part.head), `${tag}: «${d.s}» pisa una punta`).toBe(false);
      // Solo el texto de una barra, del rayado o de «Libre» va dentro de ella; el de un traslado no.
      const holder = isMoveText(d) ? undefined : bars.find((bar) => uInside(ink, bar));
      if (holder) continue;
      for (const bar of bars) expect(uCut(ink, bar), `${tag}: «${d.s}» pisa una barra`).toBe(false);
    }
    // X6: ninguna flecha pasa por la caja de un hito de una fila intermedia.
    for (const { halo } of uArrows(sheet)) {
      for (const m of shapesOfMarks) {
        const between = centerY(m) > halo.y0 + EPS && centerY(m) < halo.y1 - EPS;
        const box = { x0: halo.x0 - 0.7, x1: halo.x0 + 0.7, y0: halo.y0, y1: halo.y1 };
        expect(!between || !uCut(box, uShapeBox(m)), `${tag}: una flecha pasa por un hito ajeno`).toBe(true);
      }
    }
    // El aviso cuenta lo mismo que se omitió: cada traslado que sale de la hoja dice su motivo o su destino, o se
    // cuenta.
    const rows = gantt.locations.slice(a, b);
    const leaving = gantt.moves.filter((m) => m.from >= a && m.from < b && m.reason !== null);
    const missing = leaving.length - moveTextsOf(sheet).length;
    expect(noticeCount(sheet), `${tag}: aviso (${rows.length} filas)`).toBe(missing);
    // Cada traslado que sale de la hoja tiene su flecha, larga o corta.
    const expectedArrows = gantt.moves.filter((m) => m.from >= a && m.from < b && m.from !== m.to);
    expect(uArrows(sheet).length, `${tag}: flechas`).toBe(expectedArrows.length);
    expect(draws.filter((d) => d.s.includes("El detalle de cada cambio")), tag).toHaveLength(1);
  });
}

describe("Y1 y Y2: la punta de las flechas queda libre de textos y el margen vale para el parche", () => {
  /** El parche de un texto dibujado en una hoja: el último rectángulo de fondo que lo cubre. */
  const patchFor = (sheet: USheet, d: Draw): Shape => uPatches(sheet).filter((s) => s.seq < d.seq && s.x0 <= d.left
    && s.x1 >= d.right && s.y0 <= d.y && s.y1 >= d.y - 2).pop()!;
  /** Una flecha corta (3,5 mm) que sale de la fila del texto y la mide: su x, su punta y el aire con el parche. */
  function shortArrowAir(sheet: USheet, d: Draw): { x: number; air: number; side: "left" | "right" } {
    const patch = patchFor(sheet, d);
    expect(patch, `parche de «${d.s}»`).toBeDefined();
    const shorts = uArrowParts(sheet).filter((part) => near(part.shaft.y1 - part.shaft.y0, 3.5)
      && uCut({ x0: part.head.x0 - 6, x1: part.head.x1 + 6, y0: part.head.y0, y1: part.head.y1 }, uShapeBox(patch)));
    expect(shorts.length, `flecha corta de «${d.s}»`).toBeGreaterThan(0);
    const own = shorts.sort((a, b) => Math.abs(a.x - d.left) - Math.abs(b.x - d.left))[0]!;
    const side = patch.x1 <= own.x ? "left" : "right";
    // La punta dibujada mide `GANTT_HEAD_WIDTH` de ancho; `head` es su caja con la holgura.
    const half = GANTT_HEAD_WIDTH / 2;
    return { x: own.x, side, air: side === "left" ? own.x - half - patch.x1 : patch.x0 - (own.x + half) };
  }

  it("b4: el texto del traslado con rótulo se ancla a la mitad de la punta más 0,3 mm del eje, más el relleno",
    async () => {
    const r = await render(b4Gantt());
    const sheet = sheetOf(r, 2, 4);
    const [d] = uTextsOf(sheet, "Cubierta por relleno · pasa a Cota 964 m");
    expect(d).toBeDefined();
    const { x, side } = shortArrowAir(sheet, d!);
    expect(GANTT_HEAD_CLEAR).toBeCloseTo(1.3, 9);
    if (side === "left") expect(d!.right).toBeCloseTo(x - GANTT_HEAD_CLEAR - PATCH_PAD, 3);
    else expect(d!.left).toBeCloseTo(x + GANTT_HEAD_CLEAR + PATCH_PAD, 3);
  });

  it("b4 y b6: entre el parche y la punta de su flecha corta queda 0,3 mm o más, hacia abajo y hacia arriba",
    async () => {
    const b4 = await render(b4Gantt());
    const b6 = await render(twoSheets());
    const cases: readonly (readonly [Rendered, number, number, string])[] = [
      [b4, 2, 4, "Cubierta por relleno · pasa a Cota 964 m"],
      [b6, 2, 6, "Se mina · pasa a Cota 955 m, pág. 3"],
      [b6, 3, 6, "Cubierta por relleno · pasa a Cota 989 m, pág. 2"],
    ];
    for (const [r, page, rows, text] of cases) {
      const sheet = sheetOf(r, page, rows);
      const [d] = uTextsOf(sheet, text);
      expect(d, text).toBeDefined();
      const { air } = shortArrowAir(sheet, d!);
      expect(air, `aire de «${text}»`).toBeGreaterThanOrEqual(0.3 - 1e-6);
    }
  });

  it("Y1: el motivo no deja su parche sobre la punta de una flecha ajena, y cambia de lugar si hace falta",
    async () => {
    // Las fotos 1 y 2 están a un día (0,12 mm): la flecha del Equipo 2, que sube a la fila 0, queda a la derecha de la
    // del Equipo 1 y su punta cae donde estaría el parche del motivo, a la izquierda de la flecha del Equipo 1. El
    // tronco de la ajena queda a más de 0,5 mm del parche y solo la punta lo toca.
    const days = [0, 1000, 1001, 2000].map((n) => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10));
    const built = uGantt(["A", "B", "C", "D"], days, [
      uLife(4, [{ where: UA, from: 0, to: 0, entry: "install" },
        { where: UC, from: 1, to: 3, entry: "relocate", reason: "Se mina" }]),
      uLife(4, [{ where: UB, from: 0, to: 1, entry: "install" },
        { where: UA, from: 2, to: 3, entry: "relocate", reason: "Cubierta por relleno" }]),
    ]);
    // El modelo arma las filas por equipo: U1, U3, U2. Se pasan a U1, U2, U3 para que la flecha del Equipo 2 suba de
    // la fila 1 a la 0 sin cruzar el hito de llegada del Equipo 1.
    const order = [0, 2, 1];
    const g: PlanReportGantt = {
      ...built, locations: order.map((k) => built.locations[k]!),
      moves: built.moves.map((m) => ({ ...m, from: order.indexOf(m.from), to: order.indexOf(m.to) })),
    };
    expect(g.moves.map((m) => [m.team, m.photo, m.from, m.to])).toEqual([[0, 1, 0, 2], [1, 2, 1, 0]]);
    const r = await render(g);
    const sheet = sheetOf(r, 2, 3);
    const parts = uArrowParts(sheet);
    expect(parts).toHaveLength(2);
    expect(parts[1]!.x - parts[0]!.x).toBeGreaterThan(0.05);
    expect(parts[1]!.x - parts[0]!.x).toBeLessThan(0.2);
    for (const d of moveTextsOf(sheet)) {
      const patch = patchFor(sheet, d);
      for (const part of parts) {
        expect(uCut(uShapeBox(patch), part.head), `parche de «${d.s}» sobre una punta`).toBe(false);
        expect(uCut(uShapeBox(patch), part.shaft), `parche de «${d.s}» sobre un tronco`).toBe(false);
      }
    }
    expect(uTextsOf(sheet, "Se mina")).toHaveLength(1);
    expect(uTextsOf(sheet, "Cubierta por relleno")).toHaveLength(1);
    expect(noticeCount(sheet)).toBe(0);
    expectSafeSheets(r, g, "Y1 ajena");
  });

  it("Y2: el parche del motivo no pasa de W − M, aunque su tinta sí quepa: el motivo se omite y se cuenta",
    async () => {
    // El Equipo 2 sale de U1 en la foto 1 y su flecha y su texto tapan el lado izquierdo del motivo del Equipo 1 (foto
    // 2). A la derecha de su flecha la tinta cabría, con menos de 0,6 mm hasta el margen derecho, pero el parche
    // pasaría.
    const mk = (day: number): PlanReportGantt => {
      const days = [0, 2800, day, 3000].map((n) => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10));
      return uGantt(["A", "B", "C", "D"], days, [
        uLife(4, [{ where: UA, from: 1, to: 1, entry: "install" },
          { where: UB, from: 2, to: 3, entry: "relocate", reason: "Se mina" }]),
        uLife(4, [{ where: UA, from: 0, to: 0, entry: "install" },
          { where: UC, from: 1, to: 3, entry: "relocate", reason: "Cubierta por relleno" }]),
      ]);
    };
    const inkRight = (day: number): number => uPhotoX(mk(day), 2) + 1.2 + measure("Se mina", 10);
    const day = Array.from({ length: 199 }, (_, k) => 2801 + k).find((n) => {
      const right = inkRight(n);
      return right > W - M - PATCH_PAD + 0.05 && right <= W - M - 0.05;
    });
    expect(day).toBeDefined();
    const g = mk(day!);
    expect(g.moves.map((m) => [m.team, m.photo, m.from])).toEqual([[1, 1, 0], [0, 2, 0]]);
    const r = await render(g);
    const sheet = sheetOf(r, 2, g.locations.length);
    expect(sheet.rowH).toBeGreaterThanOrEqual(36);
    for (const patch of uPatches(sheet)) expect(patch.x1).toBeLessThanOrEqual(W - M + EPS);
    // A la izquierda de su flecha chocan la flecha y el texto del Equipo 2; a la derecha el parche pasaría de W − M; y
    // junto a su destino la flecha del Equipo 2 también cruza el lugar. El motivo se omite y se cuenta.
    expect(uTextsOf(sheet, "Se mina")).toHaveLength(0);
    expect(uTextsOf(sheet, "Cubierta por relleno")).toHaveLength(1);
    expect(noticeCount(sheet)).toBe(1);
    expectSafeSheets(r, g, "Y2");
  });
});

describe("U · barrido: 1 a 8 equipos × 2, 5 y 10 períodos × con y sin fechas × locales y UTM × 0, 1 y 3 traslados",
  () => {
  for (const teams of [1, 2, 3, 5, 8]) {
    for (const count of [2, 5, 10]) {
      for (const dated of [true, false]) {
        for (const [whereOf, tag] of [[U_LOCAL, "locales"], [U_UTM, "UTM"]] as const) {
          for (const moves of [0, 1, 3]) {
            it(`${teams} equipos × ${count} períodos ${dated ? "con" : "sin"} fechas, ${tag}, ${moves} traslados`,
              async () => {
              const gantt = sweepGantt(teams, count, dated, whereOf, moves);
              const r = await render(gantt);
              expectSafeSheets(r, gantt, `${teams}×${count}`);
              for (const d of r.draws) expect(winAnsiText(d.s), d.s).toBe(d.s);
            });
          }
        }
      }
    }
  }

  it("con más de 10 ubicaciones el barrido da varias hojas y todas cumplen las reglas", async () => {
    const gantt = sweepGantt(8, 10, true, U_UTM, 3);
    expect(gantt.locations.length).toBeGreaterThan(20);
    expect(gantt.pages).toBeGreaterThanOrEqual(3);
    expectSafeSheets(await render(gantt), gantt, "8×10 con 3 traslados");
  });
});

describe("U · casos de evidencia visual (con GANTT_PDF_DIR escriben los PDF)", () => {
  const cases: readonly (readonly [string, () => PlanReportGantt])[] = [
    ["u-maqueta", maqueta],
    ["u-8-equipos-3-traslados", () => sweepGantt(8, 10, true, U_LOCAL, 3)],
    ["u-sin-fechas", () => sweepGantt(5, 6, false, U_LOCAL, 1)],
    ["u-utm", () => sweepGantt(3, 6, true, U_UTM, 1)],
    ["u-reubicacion-ultima-foto", () => uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 7, entry: "install" },
        { where: UB, from: 8, to: 8, entry: "relocate", reason: "Se mina", left: "Minada" }]),
      uLife(9, [{ where: UC, from: 0, to: 8, entry: "install" }]),
    ])],
    ["u-cruces", crossing],
    ["b2-intercambio", () => swapGantt()],
    ["b3-flecha-sobre-texto", b3Texto],
    ["b3-flecha-bajo-parche", b3Parche],
    ["b4-flecha-bajo-hito", b4Gantt],
    ["b5-minada-desde", () => uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 4, entry: "install", bad: [4, "Minada"] },
        { where: UB, from: 5, to: 8, entry: "relocate", reason: "Se mina", left: "Minada" }]),
    ])],
    ["b6-salida-sin-rastro", twoSheets],
    ["b7-punta-al-aire", () => uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 4, entry: "install" },
        { where: UB, from: 5, to: 8, entry: "relocate", reason: "Se mina", left: "Minada" }]),
      uLife(9, [{ where: UC, from: 0, to: 4, entry: "install" },
        { where: UA, from: 5, to: 8, entry: "relocate", reason: "Cubierta por relleno", left: "Cubierta" }]),
      uLife(9, [{ where: UD, from: 0, to: 4, entry: "install" },
        { where: UB, from: 5, to: 8, entry: "relocate", reason: "Fuera del terreno", left: "Fuera" }]),
      ...[0, 1, 2].map((k) => uLife(9, [
        { where: `E ${3000 + k * 100},0 · N 500,0`, from: 0, to: 8, entry: "install" }])),
    ])],
    ["b8-hitos-encimados", () => uGantt([...EXAMPLE_NAMES, "Año 10"], [...EXAMPLE_DATES, "2036-12-01"], [
      uLife(10, [{ where: UA, from: 1, to: 1, entry: "install" }], 2),
      uLife(10, [{ where: UA, from: 2, to: 9, entry: "install" }]),
    ])],
    ["alpha-1-pendiente-y-reubicar", () => uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 5, entry: "install", bad: [3, "Minada"] },
        { where: UB, from: 6, to: 8, entry: "relocate", reason: "Se mina", left: "Minada" }]),
      uLife(9, [{ where: UC, from: 0, to: 8, entry: "install" }]),
    ])],
    ["alpha-2-mismo-punto-otro-banco", () => uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 8, entry: "install" }]),
      uLife(9, [{ where: UA, from: 4, to: 8, entry: "install", cota: 958 }]),
    ])],
    ["u-pendiente", () => uGantt(EXAMPLE_NAMES, EXAMPLE_DATES, [
      uLife(9, [{ where: UA, from: 0, to: 8, entry: "install", bad: [4, "Minada"] }]),
      uLife(9, [{ where: UC, from: 0, to: 8, entry: "install" }]),
    ])],
  ];
  it.each(cases)("%s: la carta cumple las reglas de seguridad", async (name, make) => {
    const gantt = make();
    const r = await render(gantt, name);
    expectSafeSheets(r, gantt, name);
  });
});

/** Un día en formato ISO, a partir del 1 de enero de 2027. */
const dayStr = (n: number): string => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
/** Una ubicación escrita a mano: el equipo se instala en la foto `from` (0 si falta) y la cota es 900 + su número. */
interface HandRow {
  readonly from?: number;
  readonly cota?: number | null;
}
/**
 * Una carta armada a mano: una ubicación por fila, instalada desde su foto, y los traslados tal cual, sin que los pasos
 * de los equipos los expliquen. Sirve para colocar flechas y hitos en la x que se quiera.
 */
function handGantt(
  days: readonly number[], rows: readonly HandRow[], moves: readonly PlanReportGanttMove[],
): PlanReportGantt {
  const lives = rows.map((row, k) => uLife(days.length, [{
    where: `E ${1000 + k * 100},0 · N 500,0`, from: row.from ?? 0, to: days.length - 1, entry: "install" as const,
    cota: row.cota === undefined ? 900 + k : row.cota,
  }]));
  const built = uGantt(days.map((_, i) => `F${i + 1}`), days.map(dayStr), lives);
  return { ...built, moves };
}
/** Con 2 350 días entre la primera foto y la última, cada día son 0,1 mm del eje. */
const MM_DAY = 0.1;
const DAYS = 2350;

interface ChainOpts {
  /** Una hoja de 3 filas (el destino se cruza con un hito) o dos hojas de 5 (el destino está en la segunda). */
  readonly sheets: 1 | 2;
  readonly reason: string | null;
  /** El día de la foto del traslado con rótulo (de la x = 46 + 0,1 · día). */
  readonly day?: number;
  /** El aire que se deja a cada lado de la flecha, entre dos flechas ajenas sin texto que cierran el lugar. */
  readonly room?: number;
  /** El destino no tiene cota y la fila no tiene nombre. */
  readonly nameless?: boolean;
}
/** Un traslado con rótulo (flecha corta) con `room` mm libres a cada lado, entre dos flechas ajenas sin motivo. */
function chainGantt({ sheets, reason, day = 1100, room, nameless = false }: ChainOpts): PlanReportGantt {
  const gap = room === undefined ? 30 : Math.round((room + 3) / MM_DAY);
  const days = [0, day - gap, day, day + gap, DAYS];
  if (sheets === 1) {
    const moves: PlanReportGanttMove[] = [{ team: 2, photo: 2, from: 2, to: 0, reason }];
    // Las flechas ajenas suben de la fila 2 a la 1 y cierran, a cada lado, el lugar sobre la barra de origen.
    if (room !== undefined) {
      moves.push({ team: 2, photo: 1, from: 2, to: 1, reason: null });
      moves.push({ team: 2, photo: 3, from: 2, to: 1, reason: null });
    }
    // La foto del traslado lleva un hito en la fila 1: la flecha larga pasaría por él y por eso lleva rótulo.
    return handGantt(days, [{ cota: nameless ? null : 900 }, { from: 2 }, {}], moves);
  }
  const moves: PlanReportGanttMove[] = [{ team: 2, photo: 2, from: 2, to: 7, reason }];
  // Las flechas ajenas bajan de la fila 1 a la 3 y cruzan la fila 2, bajo su barra.
  if (room !== undefined) {
    moves.push({ team: 1, photo: 1, from: 1, to: 3, reason: null });
    moves.push({ team: 1, photo: 3, from: 1, to: 3, reason: null });
  }
  const rows: HandRow[] = Array.from({ length: 10 }, (_, k) => (k === 7 && nameless ? { cota: null } : {}));
  return handGantt(days, rows, moves);
}
/** Lo que dibuja la carta del caso: la hoja, sus textos de traslado, la x de la flecha del rótulo y el aviso. */
async function chainTexts(opts: ChainOpts) {
  const g = chainGantt(opts);
  const r = await render(g);
  const sheet = sheetOf(r, 2, opts.sheets === 1 ? 3 : 5);
  const texts = moveTextsOf(sheet);
  return { g, r, sheet, texts, names: texts.map((d) => d.s), x: uPhotoX(g, 2), notice: noticeCount(sheet) };
}
/** El aire para que el texto `k` de la cadena sea el primero que cabe: a medio camino entre su ancho y el anterior. */
const roomFor = (widths: readonly number[], k: number): number => (widths[k]! + widths[k - 1]!) / 2;

describe("Y3 · la cadena de textos de un traslado con rótulo, texto por texto", () => {
  const SAME = (dest: string): string[] => ["Se mina · pasa a " + dest, "Pasa a " + dest, "Se mina"];
  const OTHER = (dest: string): string[] => [
    `Se mina · pasa a ${dest}, pág. 3`, `Pasa a ${dest}, pág. 3`, "Pasa a la pág. 3"];

  it("N03: en la misma hoja prueba «motivo · pasa a destino», después «Pasa a destino» y al final el motivo solo",
    async () => {
    const control = await chainTexts({ sheets: 1, reason: "Se mina" });
    expect(control.names).toEqual(["Se mina · pasa a Cota 900 m"]);
    const size = ganttReasonSize(control.sheet.rowH);
    const chain = SAME("Cota 900 m");
    const widths = chain.map((text) => measure(text, size));
    expect(widths[0]!).toBeGreaterThan(widths[1]!);
    expect(widths[1]!).toBeGreaterThan(widths[2]!);
    for (const k of [1, 2]) {
      const t = await chainTexts({ sheets: 1, reason: "Se mina", room: roomFor(widths, k) });
      expect(t.names, `texto ${k + 1} de la cadena`).toEqual([chain[k]]);
      expect(t.notice).toBe(0);
      // Va a la izquierda de su flecha corta, a 1,3 mm del eje más el relleno del parche.
      expect(t.texts[0]!.right).toBeCloseTo(t.x - GANTT_HEAD_CLEAR - PATCH_PAD, 2);
    }
  });

  it("N13: en otra hoja prueba «motivo · pasa a destino, pág. N», «Pasa a destino, pág. N» y «Pasa a la pág. N»",
    async () => {
    const control = await chainTexts({ sheets: 2, reason: "Se mina" });
    expect(control.names).toEqual(["Se mina · pasa a Cota 907 m, pág. 3"]);
    const size = ganttReasonSize(control.sheet.rowH);
    const chain = OTHER("Cota 907 m");
    const widths = chain.map((text) => measure(text, size));
    expect(widths[0]!).toBeGreaterThan(widths[1]!);
    expect(widths[1]!).toBeGreaterThan(widths[2]!);
    for (const k of [1, 2]) {
      const t = await chainTexts({ sheets: 2, reason: "Se mina", room: roomFor(widths, k) });
      expect(t.names, `texto ${k + 1} de la cadena`).toEqual([chain[k]]);
      expect(t.notice).toBe(0);
      expect(t.texts[0]!.right).toBeCloseTo(t.x - GANTT_HEAD_CLEAR - PATCH_PAD, 2);
    }
    // Con menos aire que el último texto, el traslado queda con su flecha y el aviso lo cuenta.
    const none = await chainTexts({ sheets: 2, reason: "Se mina", room: widths[2]! - 1 });
    expect(none.names).toEqual([]);
    expect(none.notice).toBe(1);
  });

  it("N14: sin lugar a la izquierda de su flecha corta, el traslado con rótulo prueba el lado derecho", async () => {
    // La flecha queda a 10 mm del eje: a su izquierda ningún texto de la cadena cabe antes de GANTT_X0.
    const t = await chainTexts({ sheets: 1, reason: "Se mina", day: 100 });
    expect(t.names).toEqual(["Se mina · pasa a Cota 900 m"]);
    expect(t.notice).toBe(0);
    expect(t.texts[0]!.left).toBeCloseTo(t.x + GANTT_HEAD_CLEAR + PATCH_PAD, 2);
    const other = await chainTexts({ sheets: 2, reason: "Se mina", day: 100 });
    expect(other.names).toEqual(["Se mina · pasa a Cota 907 m, pág. 3"]);
    expect(other.texts[0]!.left).toBeCloseTo(other.x + GANTT_HEAD_CLEAR + PATCH_PAD, 2);
  });

  it("N22 y N25: un traslado con rótulo sin motivo no escribe «null»: dice «Pasa a destino» (y la página)",
    async () => {
    const same = await chainTexts({ sheets: 1, reason: null });
    expect(same.names).toEqual(["Pasa a Cota 900 m"]);
    const other = await chainTexts({ sheets: 2, reason: null });
    expect(other.names).toEqual(["Pasa a Cota 907 m, pág. 3"]);
    for (const t of [same, other]) {
      expect(t.r.draws.some((d) => /null/.test(d.s))).toBe(false);
      expect(t.notice).toBe(0);
    }
  });

  it("N12: el destino sin nombre (sin cota) es «otra ubicación», en la misma hoja y en otra", async () => {
    const same = await chainTexts({ sheets: 1, reason: "Se mina", nameless: true });
    expect(same.names).toEqual(["Se mina · pasa a otra ubicación"]);
    const sameNull = await chainTexts({ sheets: 1, reason: null, nameless: true });
    expect(sameNull.names).toEqual(["Pasa a otra ubicación"]);
    const other = await chainTexts({ sheets: 2, reason: "Se mina", nameless: true });
    expect(other.names).toEqual(["Se mina · pasa a otra ubicación, pág. 3"]);
    const otherNull = await chainTexts({ sheets: 2, reason: null, nameless: true });
    expect(otherNull.names).toEqual(["Pasa a otra ubicación, pág. 3"]);
  });

  it("N02: un traslado a una hoja anterior sale con su flecha corta hacia arriba y su texto sobre la barra",
    async () => {
    const g = twoSheets();
    const sheet2 = sheetOf(await render(g), 3, 6);
    const barH = uBars(sheet2)[0]!.y1 - uBars(sheet2)[0]!.y0;
    // El Equipo 7 sale de la fila 7 (la segunda de la hoja 2) hacia la fila 5, que está en la hoja 1.
    const [arrow] = uArrows(sheet2);
    expect(uArrows(sheet2)).toHaveLength(1);
    const originTop = rowMid(sheet2, 1) - barH / 2;
    expect(arrow!.halo.y1).toBeCloseTo(originTop, 4);
    expect(arrow!.halo.y0).toBeCloseTo(originTop - 3.5, 4);
    expect(arrow!.head.y0).toBeCloseTo(arrow!.halo.y0, 4);
    const [d] = uTextsOf(sheet2, "Cubierta por relleno · pasa a Cota 989 m, pág. 2");
    expect(d).toBeDefined();
    expect(d!.y).toBeLessThan(originTop);
  });
});

describe("Y3 · textos de barra, de rayado y de «Libre» entre flechas", () => {
  /** Lo que apartan los textos de una flecha: la mitad del halo y 0,3 mm. */
  const TEXT_CLEAR = 0.7 + 0.3;

  it("N10: el texto de la barra va centrado en el más ancho de sus tramos libres, a 1 mm de la flecha", async () => {
    const g = b3Texto();
    const sheet = sheetOf(await render(g), 2, 3);
    const [arrow] = uArrows(sheet);
    const [text] = sheet.draws.filter((d) => /^Equipo 2/.test(d.s) && d.y > rowTopOf(sheet, 1)
      && d.y < rowTopOf(sheet, 2));
    // A su izquierda queda el tramo de la instalación (más corto, por el hito); a su derecha, hasta el final.
    const right = [arrow!.halo.x0 + TEXT_CLEAR, uPhotoX(g, 2)] as const;
    expect((text!.left + text!.right) / 2).toBeCloseTo((right[0] + right[1]) / 2, 1);
    expect(text!.left).toBeGreaterThanOrEqual(right[0] - EPS);
  });

  /** Una fila libre (U2: se retira en la foto 1 y otro equipo llega en la 4) con dos flechas ajenas que la cruzan. */
  function freeGantt(width: number): PlanReportGantt {
    const mm = (n: number): number => Math.round(n / MM_DAY);
    const p1 = 300;
    const pa = p1 + mm(width);
    const pb = pa + mm(width);
    const p4 = pb + mm(width + 2);
    const loc = (k: number): string => `E ${1000 + k * 100},0 · N 500,0`;
    const lives = [
      uLife(6, [{ where: loc(0), from: 0, to: 5, entry: "install" }]),
      uLife(6, [{ where: loc(1), from: 0, to: 0, entry: "install" }], 1),
      uLife(6, [{ where: loc(1), from: 4, to: 5, entry: "install" }]),
      uLife(6, [{ where: loc(2), from: 0, to: 5, entry: "install" }]),
    ];
    const built = uGantt(["A", "B", "C", "D", "E", "F"], [0, p1, pa, pb, p4, DAYS].map(dayStr), lives);
    const moves: PlanReportGanttMove[] = [
      { team: 0, photo: 2, from: 0, to: 2, reason: null }, { team: 0, photo: 3, from: 0, to: 2, reason: null },
    ];
    return { ...built, moves };
  }
  const libreOf = (sheet: USheet): Draw[] => uTextsOf(sheet, "Libre").filter((d) => d.y > sheet.rowsTop
    && d.y < rowsBottomOf(sheet));

  it("N21: «Libre» esquiva las flechas que cruzan su rectángulo y se centra en el tramo libre más ancho", async () => {
    const wide = measure("Libre", 9) + 5;
    const g = freeGantt(wide);
    expect(g.locations.map((l) => l.free.length)).toEqual([0, 1, 0]);
    const r = await render(g);
    const sheet = sheetOf(r, 2, 3);
    const [a, b] = uArrows(sheet).map(({ halo }) => halo.x0).sort((p, q) => p - q);
    expect(uArrows(sheet)).toHaveLength(2);
    expect(libreOf(sheet)).toHaveLength(1);
    const [libre] = libreOf(sheet);
    // Entre las dos flechas: el tramo más ancho, no el centro del rectángulo (que está a 1 mm de él).
    expect((libre!.left + libre!.right) / 2).toBeCloseTo((a! + b!) / 2, 1);
    expect(libre!.left).toBeGreaterThanOrEqual(a! + TEXT_CLEAR - EPS);
    expect(libre!.right).toBeLessThanOrEqual(b! - TEXT_CLEAR + EPS);
  });

  it("N09: el tramo libre deja 0,3 mm más que medio halo a cada lado: entre flechas muy juntas «Libre» no se escribe",
    async () => {
    // El tramo entre las flechas mide `width − 2` mm y «Libre» pide 2 mm más de aire: con `width = Libre + 3,7` no cabe
    // (sin los 0,3 mm de cada lado, sí cabría).
    const g = freeGantt(measure("Libre", 9) + 3.7);
    const sheet = sheetOf(await render(g), 2, 3);
    expect(uArrows(sheet)).toHaveLength(2);
    expect(libreOf(sheet)).toHaveLength(0);
  });
});

describe("Y3 · flechas: cruce de hitos, reparto en el margen izquierdo y holgura del motivo", () => {
  it("N08: la flecha que pasa a menos de medio halo del borde de un hito ajeno va con rótulo", async () => {
    // La fila 1 tiene un hito en la foto 1; la flecha de la foto 2 cae a 0,35 mm del borde de ese hito: su línea no lo
    // toca, pero su halo (0,7 mm de cada lado) sí.
    const build = (offset: number): PlanReportGantt => handGantt([0, 800, 800 + offset, DAYS], [{}, { from: 1 }, {}],
      [{ team: 0, photo: 2, from: 0, to: 2, reason: "Se mina" }]);
    const probe = sheetOf(await render(build(30)), 2, 3);
    const mark = uDiamonds(probe)[0]!.x1 - uDiamonds(probe)[0]!.x0;
    const offset = Math.round((mark / 2 + 0.35) / MM_DAY);
    const g = build(offset);
    const gap = uPhotoX(g, 2) - uPhotoX(g, 1) - mark / 2;
    expect(gap).toBeGreaterThan(0.2);
    expect(gap).toBeLessThan(0.5);
    const sheet = sheetOf(await render(g), 2, 3);
    const [arrow] = uArrows(sheet);
    expect(uArrows(sheet)).toHaveLength(1);
    expect(arrow!.halo.y1 - arrow!.halo.y0).toBeCloseTo(3.5, 4);
    expect(uTextsOf(sheet, "Se mina · pasa a Cota 902 m")).toHaveLength(1);
  });

  it("N18: dos flechas de la primera foto se corren a la derecha para quedar a 0,5 mm del eje del lado izquierdo",
    async () => {
    const g = handGantt([0, 1000, DAYS], [{}, {}], [
      { team: 0, photo: 0, from: 0, to: 1, reason: "Se mina" },
      { team: 1, photo: 0, from: 1, to: 0, reason: "Cambio planificado" },
    ]);
    const sheet = sheetOf(await render(g), 2, 2);
    const xs = uArrows(sheet).map(({ halo }) => halo.x0).sort((a, b) => a - b);
    expect(xs).toHaveLength(2);
    expect(xs[0]!).toBeCloseTo(AXIS_X0 + 0.5, 4);
    expect(xs[1]! - xs[0]!).toBeCloseTo(1.8, 4);
  });

  it("N24: el motivo deja 0,5 mm de aire a la línea de una flecha ajena, y prueba el otro lado si no los tiene",
    async () => {
    // La flecha ajena, sin motivo, sale 0,35 mm antes que la propia: el parche del motivo a la izquierda de la propia
    // quedaría a 0,25 mm de su línea.
    const days = [0, 2000, 2007, 4700];
    const g = handGantt(days, [{}, {}], [
      { team: 1, photo: 1, from: 0, to: 1, reason: null }, { team: 0, photo: 2, from: 0, to: 1, reason: "Se mina" },
    ]);
    const x = uPhotoX(g, 2);
    expect(x - uPhotoX(g, 1)).toBeCloseTo(0.35, 2);
    const r = await render(g);
    const sheet = sheetOf(r, 2, 2);
    const [d] = uTextsOf(sheet, "Se mina");
    expect(d).toBeDefined();
    expect(d!.left).toBeCloseTo(x + 1.2, 3);
    for (const patch of uPatches(sheet)) {
      for (const { shaft } of uArrowParts(sheet)) expect(uCut(uShapeBox(patch), shaft)).toBe(false);
    }
  });
});

describe("Y3 · la llegada desde otra hoja que choca no se dibuja", () => {
  it("N26: «Viene de la pág. 2» que no cabe entre el margen y su rombo se omite, sin contarla", async () => {
    const early = [0, 40, 60, 2350].map(dayStr);
    const base = twoSheets();
    const filler = (k: number) => uLife(4, [{ where: `E ${k},0 · N 1,0`, from: 0, to: 3, entry: "install" }]);
    const g = uGantt(["A", "B", "C", "D"], early, [
      ...[0, 1, 2, 3, 4].map(filler),
      uLife(4, [{ where: UB, from: 0, to: 1, entry: "install" },
        { where: UC, from: 2, to: 3, entry: "relocate", reason: "Se mina" }]),
      uLife(4, [{ where: UD, from: 0, to: 1, entry: "install" },
        { where: UB, from: 2, to: 2, entry: "relocate", reason: "Cubierta por relleno" },
        { where: UE, from: 3, to: 3, entry: "relocate", reason: "Fuera del terreno" }]),
      ...[7, 8, 9].map(filler),
    ]);
    expect(g.pages).toBe(base.pages);
    const r = await render(g);
    const sheet2 = sheetOf(r, 3, 6);
    // La llegada existe (hay un rombo de llegada a la hoja 2 en la foto 2) pero a su izquierda no hay lugar.
    expect(g.moves.some((m) => m.photo === 2 && m.from < 6 && m.to >= 6)).toBe(true);
    expect(uPhotoX(g, 2) - AXIS_X0).toBeLessThan(10);
    // Solo la llegada de la foto 3, junto al borde derecho, cabe a la izquierda de su rombo.
    const arrivals = sheet2.draws.filter((d) => /^Viene de la pág/.test(d.s));
    expect(arrivals).toHaveLength(1);
    expect(arrivals[0]!.right).toBeGreaterThan(uPhotoX(g, 3) - 10);
    for (const d of sheet2.draws) expect(d.left, `«${d.s}»`).toBeGreaterThanOrEqual(M - EPS);
    expect(noticeCount(sheet2)).toBe(0);
  });
});

describe("brechas de las mutaciones de los revisores (commit 5): B-M42 y B-M41", () => {
  it("B-M42: un texto que pisaría a otro ya dibujado va al lugar siguiente y los dos quedan separados", async () => {
    // Fotos 1 y 2 a 56 y 99 mm. El motivo del primer traslado no cabe a la izquierda de su flecha (saldría del eje) y
    // va a su derecha, hasta cerca de los 92 mm. El del segundo, a la izquierda de la suya, caería sobre la cola del
    // primero sin tocar su flecha: solo lo frena el texto ya dibujado, así que va al otro lado de su flecha.
    const days = (n: number): string => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
    const g = uGantt(["A", "B", "C", "D"], [days(0), days(100), days(530), days(2350)], [
      uLife(4, [{ where: UA, from: 0, to: 0, entry: "install" },
        { where: UB, from: 1, to: 3, entry: "relocate", reason: "Cubierta por relleno" }]),
      uLife(4, [{ where: UA, from: 1, to: 1, entry: "install" },
        { where: UC, from: 2, to: 3, entry: "relocate", reason: "Se mina" }]),
    ]);
    expect(g.moves.map((m) => [m.team, m.photo, m.from, m.to])).toEqual([[0, 1, 0, 1], [1, 2, 0, 2]]);
    const sheet = sheetOf(await render(g), 2, g.locations.length);
    const [first] = uTextsOf(sheet, "Cubierta por relleno");
    const [second] = uTextsOf(sheet, "Se mina");
    expect(first!.left).toBeCloseTo(uPhotoX(g, 1) + 1.2, 3);
    // A la izquierda de su flecha, el segundo empezaría antes de donde termina el primero.
    expect(first!.right).toBeGreaterThan(uPhotoX(g, 2) - 1.2 - (second!.right - second!.left));
    expect(uCut(uInk(first!), uInk(second!))).toBe(false);
    expect(second!.left).toBeCloseTo(uPhotoX(g, 2) + 1.2, 3);
    expect(noticeCount(sheet)).toBe(0);
  });

  it("B-M41: ningún texto de un traslado pasa del margen derecho, aunque sea el único lugar libre", async () => {
    // Un intercambio en la última foto (x = 281 mm): a la derecha de la flecha, «Se mina» llegaría a unos 294 mm.
    const swap = swapGantt(true);
    const sheet = sheetOf(await render(swap), 2, 2);
    const texts = moveTextsOf(sheet);
    for (const d of texts) expect(d.right, `«${d.s}» pasa del margen`).toBeLessThanOrEqual(W - M + EPS);
    expect(texts.length + noticeCount(sheet)).toBe(2);
  });
});
