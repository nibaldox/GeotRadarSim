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
import { buildPlanGantt } from "./planGantt";
import type { PlanGanttMilestoneKind, PlanGanttStep, PlanReportGantt } from "./planGantt";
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
    const state = { fill: "", draw: "", text: "", opacity: 1, lineWidth: 0, depth: 0, stack: [] as number[] };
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
        lineWidth: state.lineWidth, seq: captured.next++,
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
    pageCount: periods.length + 5, relocations: 0, cover: { figures: [["1", "Períodos"]] },
    timeline: {
      head,
      rows: gantt.rows.map((r) => ({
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
const LEGEND = ["Posición operativa", "Posición que ya no sirve", "Instalar", "Reubicar (antes de esa fecha)",
  "Retirar", "Falta planificar la reubicación"];
/** La x de una foto o de un año a escala: `at` va de 0 a 1 sobre el eje. */
const xOf = (at: number): number => AXIS_X0 + at * (AXIS_X1 - AXIS_X0);
const long = (n: number, fill = "Etapa de avance minero "): string => fill.repeat(n).slice(0, 60);

interface Rendered {
  readonly draws: Draw[];
  readonly gantt: Draw[];
  /** Las formas de la página 2. */
  readonly shapes: Shape[];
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
  if (evidence) await writeEvidence(evidence, blob);
  return { draws, gantt: draws.filter((d) => d.page === 2), shapes, text: await pdfText(blob) };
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

describe("el plan de ejemplo (9 períodos con fechas, T1–T3 a 3 meses)", () => {
  const gantt = ganttOf(EXAMPLE_NAMES, EXAMPLE_DATES, [lifeOf(0, 9), lifeOf(1, 9)]);

  it("cumple las reglas de la página y trae nota, años, leyenda y rótulos de cada foto", async () => {
    const { gantt: page, text } = await render(gantt);
    expectCleanPage(page);
    const strings = page.map((d) => d.s);
    expect(strings).toContain(gantt.note);
    for (const year of ["2027", "2028", "2029", "2030", "2031"]) expect(strings).toContain(year);
    for (const item of LEGEND) expect(strings).toContain(item);
    for (const name of EXAMPLE_NAMES) expect(strings).toContain(name);
    expect(strings).toContain("1 dic 2026");
    expect(strings).toContain("1 dic 2031");
    expect(strings).toContain("Equipo 1");
    expect(strings).toContain("Equipo 2");
    expect(text).toContain("Posición 1");
  });

  it("alterna los rótulos en dos niveles porque T1–T3 quedan más cerca que su rótulo", async () => {
    const { gantt: page } = await render(gantt);
    const names = EXAMPLE_NAMES.map((name) => page.find((d) => d.s === name && d.size === 10)!);
    expect(new Set(names.map((d) => d.y)).size).toBe(2);
    const levels = names.map((d) => d.y);
    for (let i = 2; i < levels.length; i++) expect(levels[i]).toBe(levels[i - 2]);
    expect(levels[0]).not.toBe(levels[1]);
  });

  it("el primer rótulo se alinea a la izquierda de su foto y el último a la derecha de la suya", async () => {
    const { gantt: page } = await render(gantt);
    const first = page.find((d) => d.s === "Actual" && d.size === 10)!;
    const last = page.find((d) => d.s === "Año 5" && d.size === 10)!;
    expect(first.left).toBeCloseTo(AXIS_X0, 1);
    expect(last.right).toBeCloseTo(AXIS_X1, 1);
  });

  it("el rótulo de la foto de T1 está centrado en su fecha, a escala de tiempo", async () => {
    const { gantt: page } = await render(gantt);
    const t1 = page.find((d) => d.s === "T1" && d.size === 10)!;
    const at = gantt.photos[1]!.at;
    expect((t1.left + t1.right) / 2).toBeCloseTo(AXIS_X0 + at * (AXIS_X1 - AXIS_X0), 1);
  });

  it("no agrega imágenes: son las mismas que sin la página (portada + un mapa por período)", async () => {
    const { text } = await render(gantt);
    expect(text.match(/\/I\d+ Do/g)).toHaveLength(EXAMPLE_NAMES.length + 1);
  });

  it("ninguna fuente del PDF baja de 8 pt", async () => {
    const { text } = await render(gantt);
    const sizes = [...text.matchAll(/\/(?:F\d+)\s+([\d.]+)\s+Tf/g)].map((m) => Number(m[1]));
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(8);
  });
});

describe("casos extremos", () => {
  it("10 períodos × 8 equipos con nombres de 60 caracteres, con fechas mensuales", async () => {
    const names = Array.from({ length: 10 }, (_, i) => `${i + 1} ${long(3)}`.slice(0, 60));
    const lives = Array.from({ length: 8 }, (_, k) => lifeOf(k, 10));
    const { gantt: page, text } = await render(ganttOf(names, monthly(10), lives), "gantt-10x8");
    expectCleanPage(page);
    expect(page.filter((d) => /^Equipo \d$/.test(d.s))).toHaveLength(8);
    expect(text).toContain("/Count 15");
    expect(text.match(/\/I\d+ Do/g)).toHaveLength(11);
  });

  it("10 períodos × 8 equipos con nombres de 60 caracteres, sin fechas (igual distancia)", async () => {
    const names = Array.from({ length: 10 }, (_, i) => `${i + 1} ${long(3)}`.slice(0, 60));
    const lives = Array.from({ length: 8 }, (_, k) => lifeOf(k, 10));
    const { gantt: page } = await render(ganttOf(names, [], lives));
    expectCleanPage(page);
  });

  it("nombres hostiles: 60 «W», emoji y «≥» no se salen del margen ni se pisan", async () => {
    const hostile = ["W".repeat(60), "🚀".repeat(60), "≥".repeat(60), "W".repeat(60), "矿".repeat(60), "→".repeat(60)];
    const lives = [lifeOf(0, 6), lifeOf(1, 6), lifeOf(2, 6)];
    for (const dates of [[], monthly(6), ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05",
      "2027-12-06"]]) {
      const { gantt: page } = await render(ganttOf(hostile, dates, lives));
      expectCleanPage(page);
    }
  });

  it("fotos a un día de distancia: ningún rótulo se pisa aunque no quepan todos", async () => {
    const dates = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2028-12-01"];
    const names = ["Actual", "T1", "T2", "T3", "Año 1", "Año 2"];
    const { gantt: page } = await render(ganttOf(names, dates, [lifeOf(0, 6)]));
    expectCleanPage(page);
  });

  it("un plan con fechas faltantes, un retiro, un tramo tenue y un pendiente", async () => {
    const lives: Spec[][] = [
      [INSTALL, KEEP, RELOCATE, KEEP, PENDING, BAD],
      [INSTALL, KEEP, KEEP, RETIRE, OUT, OUT],
      [OUT, OUT, INSTALL, KEEP, KEEP, KEEP],
    ];
    const names = ["Actual", "T1", "T2", "T3", "Año 1", "Año 2"];
    const dates = ["2026-12-01", null, "2027-06-01", null, "2027-12-01", "2028-12-01"];
    const { gantt: page, text } = await render(ganttOf(names, dates, lives), "gantt-uniform-faltantes");
    expectCleanPage(page);
    expect(page.map((d) => d.s)).toContain(
      "Faltan fechas o no van en orden: los períodos se dibujan a igual distancia, no a escala de tiempo.",
    );
    expect(page.some((d) => /^20\d\d$/.test(d.s))).toBe(false);
    expect(text).toContain("Posición 1");
    expect(text).toContain("Posición 2");
  });

  it("un solo período: la página existe, con su nota y la leyenda", async () => {
    const { gantt: page } = await render(ganttOf(["Actual"], ["2026-12-01"], [[INSTALL]]));
    expectCleanPage(page);
    expect(page.map((d) => d.s)).toContain(
      "El plan tiene un solo período: la carta Gantt necesita al menos dos para dibujar tramos.",
    );
  });

  it("«Posición k» solo se escribe donde cabe en la barra, y nunca se sale de ella", async () => {
    // Reubicar al día siguiente deja un tramo de un día (0,13 mm) y otro largo: solo el largo lleva «Posición 2».
    const dates = ["2026-12-01", "2026-12-02", "2027-12-01"];
    const gantt = ganttOf(["A", "B", "C"], dates, [[INSTALL, RELOCATE, KEEP]]);
    expect(gantt.rows[0]!.bars.map((b) => [b.from, b.to, b.position])).toEqual([[0, 1, 1], [1, 2, 2]]);
    const { gantt: page } = await render(gantt);
    const inside = page.filter((d) => /^Posición \d+$/.test(d.s));
    expect(inside.map((d) => d.s)).toEqual(["Posición 2"]);
    expect(inside[0]!.left).toBeGreaterThan(xOf(gantt.photos[1]!.at));
    expect(inside[0]!.right).toBeLessThan(AXIS_X1);
  });
});

/** Las formas de la leyenda: las que caen sobre la línea de su primer texto. */
function legendShapes(r: Rendered): Shape[] {
  const legendY = r.gantt.find((d) => d.s === "Posición operativa")!.y;
  return r.shapes.filter((shape) => shape.y0 > legendY - 4 && shape.y1 < legendY + 1.5);
}

describe("leyenda bajo el gráfico", () => {
  const legendY = (page: readonly Draw[]): number => page.find((d) => d.s === "Posición operativa")!.y;
  const lastRowY = (page: readonly Draw[], label: string): number => page.find((d) => d.s === label)!.y;
  const LEGEND_LAST_Y = 192;

  it("con etiquetas de año va 11 mm bajo las filas, 7 mm bajo las etiquetas de año", async () => {
    const { gantt: page } = await render(ganttOf(EXAMPLE_NAMES, EXAMPLE_DATES, [lifeOf(0, 9), lifeOf(1, 9)]));
    const yearY = page.find((d) => d.s === "2027")!.y;
    expect(legendY(page)).toBeCloseTo(yearY + 7, 5);
    // Dos filas de 45 mm bajo dos niveles de rótulos de 10 mm: las filas terminan en 33 + 20 + 2 + 90 = 145.
    expect(legendY(page)).toBeCloseTo(145 + 11, 5);
  });

  it("sin etiquetas de año va 7 mm bajo las filas", async () => {
    const { gantt: page } = await render(ganttOf(["A", "B", "C"], [], [lifeOf(0, 3), lifeOf(1, 3)]));
    // Un solo nivel de rótulos de 10 mm: las filas de 45 mm van de 33 + 10 + 2 = 45 a 135.
    expect(page.some((d) => /^20\d\d$/.test(d.s))).toBe(false);
    expect(lastRowY(page, "Equipo 2")).toBeCloseTo(45 + 45 + 22.5 + 0.12 * 14, 5);
    expect(legendY(page)).toBeCloseTo(135 + 7, 5);
  });

  it("con 8 equipos la leyenda queda justo bajo las filas y nunca pasa de y = 192", async () => {
    const names = Array.from({ length: 10 }, (_, i) => `Etapa ${i + 1}`);
    const lives = Array.from({ length: 8 }, (_, k) => lifeOf(k, 10));
    for (const dates of [monthly(10), []]) {
      const { gantt: page } = await render(ganttOf(names, dates, lives));
      const legend = page.filter((d) => LEGEND.includes(d.s));
      expect(legend).toHaveLength(LEGEND.length);
      for (const d of legend) expect(d.y).toBeLessThanOrEqual(LEGEND_LAST_Y);
      expect(legendY(page)).toBeGreaterThan(lastRowY(page, "Equipo 8"));
    }
  });

  it("las muestras de barra son #4b5563 (la tenue con opacidad), no el azul #406b98", async () => {
    const r = await render(ganttOf(["A", "B", "C"], monthly(3), [[INSTALL, PENDING, BAD]]));
    const bars = legendShapes(r).filter((shape) => shape.kind === "rect" && shape.mode === "F");
    expect(bars.map((bar) => [bar.fill, bar.opacity])).toEqual([["#4b5563", 1], ["#4b5563", 0.45]]);
    expect(r.shapes.some((shape) => shape.fill === "#406b98" || shape.draw === "#406b98")).toBe(false);
  });

  it("el rombo de «Instalar» es gris claro con borde oscuro y el de «Reubicar» es oscuro", async () => {
    const r = await render(ganttOf(["A", "B", "C"], monthly(3), [[INSTALL, PENDING, BAD]]));
    const diamonds = legendShapes(r).filter((shape) => shape.kind === "lines");
    expect(diamonds.map((d) => [d.fill, d.draw, d.mode])).toEqual([
      ["#d1d5db", INK, "FD"], ["#1f2a44", INK, "FD"],
    ]);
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
/** Con 2 equipos las filas miden 45 mm: la barra, 13 mm y el hito, 8 mm (ARBITRAJE-L C1). */
const ROW_H = 45;
const BAR_HEIGHT = 13;
const MARK = 8;

const near = (a: number, b: number): boolean => Math.abs(a - b) < EPS;
const centerX = (shape: Shape): number => (shape.x0 + shape.x1) / 2;
const centerY = (shape: Shape): number => (shape.y0 + shape.y1) / 2;
/** El centro vertical de la fila `k`: la línea base del rótulo «Equipo n» va `0,12 · tamaño` mm bajo él. */
function rowCenter(page: readonly Draw[], k: number): number {
  const label = page.find((d) => d.s === `Equipo ${k + 1}`)!;
  return label.y - 0.12 * label.size;
}

/** El centro del tramo de un año: del 1 de enero al 1 de enero siguiente, recortado al fin del eje. */
function yearMiddle(gantt: PlanReportGantt, label: string): number {
  const k = gantt.years.findIndex((y) => y.label === label);
  return (xOf(gantt.years[k]!.at) + xOf(gantt.years[k + 1]?.at ?? 1)) / 2;
}

describe("las formas de la página 2 caen en su foto y en su fecha", () => {
  const gantt = ganttOf(SHAPE_NAMES, SHAPE_DATES, SHAPE_LIVES);

  it("el plan de la prueba tiene los cuatro hitos y un tramo tenue", () => {
    const kinds = new Set(gantt.rows.flatMap((row) => row.milestones.map((m) => m.kind)));
    expect([...kinds].sort()).toEqual(["install", "pending", "relocate", "retire"]);
    expect(gantt.rows.flatMap((row) => row.bars).filter((bar) => bar.muted)).toHaveLength(1);
    expect(gantt.scale).toBe("dates");
  });

  it("hay una barra por tramo del modelo, entre sus dos fotos, con el color y la opacidad del equipo", async () => {
    const r = await render(gantt);
    const rects = r.shapes.filter((s) => s.kind === "rect" && s.mode === "F" && near(s.y1 - s.y0, BAR_HEIGHT));
    expect(rects).toHaveLength(gantt.rows.flatMap((row) => row.bars).length);
    gantt.rows.forEach((row, k) => {
      const cy = rowCenter(r.gantt, k);
      for (const bar of row.bars) {
        const x0 = xOf(gantt.photos[bar.from]!.at);
        const x1 = xOf(gantt.photos[bar.to]!.at);
        const found = rects.filter((s) => near(s.x0, x0) && near(s.x1, x1) && near(centerY(s), cy));
        expect(found, `${row.label} ${bar.from}→${bar.to}`).toHaveLength(1);
        expect(found[0]!.fill).toBe(row.color);
        expect(found[0]!.opacity).toBe(bar.muted ? 0.45 : 1);
      }
    });
  });

  it("hay un hito por cada hito del modelo, centrado en su foto y en su fila, y ninguno más", async () => {
    const r = await render(gantt);
    const top = rowCenter(r.gantt, 0) - ROW_H / 2;
    const bottom = rowCenter(r.gantt, gantt.rows.length - 1) + ROW_H / 2;
    const inRows = r.shapes.filter((s) => centerY(s) > top && centerY(s) < bottom);
    const diamonds = inRows.filter((s) => s.kind === "lines");
    const triangles = inRows.filter((s) => s.kind === "triangle");
    const crosses = inRows.filter((s) => s.kind === "line" && s.lineWidth === 0.5 && near(s.x1 - s.x0, MARK));
    const count = (kind: string): number =>
      gantt.rows.flatMap((row) => row.milestones).filter((m) => m.kind === kind).length;
    expect(diamonds).toHaveLength(count("install") + count("relocate"));
    expect(triangles).toHaveLength(count("pending"));
    expect(crosses).toHaveLength(2 * count("retire"));
    gantt.rows.forEach((row, k) => {
      const cy = rowCenter(r.gantt, k);
      for (const { photo, kind } of row.milestones) {
        const x = xOf(gantt.photos[photo]!.at);
        const pool = kind === "pending" ? triangles : kind === "retire" ? crosses : diamonds;
        const found = pool.filter((s) => near(centerX(s), x) && Math.abs(centerY(s) - cy) < MARK);
        expect(found, `${row.label} ${kind} en la foto ${photo}`).not.toHaveLength(0);
        if (kind === "install") expect(found.some((s) => s.fill === row.color)).toBe(true);
        if (kind === "relocate") expect(found.some((s) => s.fill === INK)).toBe(true);
      }
    });
  });

  it("cada foto tiene su línea, y cada año su línea y su etiqueta, en su fecha", async () => {
    const r = await render(gantt);
    const lines = r.shapes.filter((s) => s.kind === "line" && s.lineWidth === 0.15 && near(s.x0, s.x1));
    const cyFirst = rowCenter(r.gantt, 0);
    const cyLast = rowCenter(r.gantt, gantt.rows.length - 1);
    for (const photo of gantt.photos) {
      const found = lines.filter((s) => near(s.x0, xOf(photo.at)));
      expect(found, photo.name).toHaveLength(1);
      expect(found[0]!.y0).toBeLessThan(cyFirst);
      expect(found[0]!.y1).toBeGreaterThan(cyLast);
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
    const legendY = r.gantt.find((d) => d.s === "Posición operativa")!.y;
    expect(legendY).toBeCloseTo(r.gantt.find((d) => d.s === "Equipo 1")!.y - 0.12 * 14 + 22.5 + 7, 3);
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
      const lives = colors.map(() => richLife([INSTALL, PENDING, BAD, BAD]));
      const gantt = buildPlanGantt({
        periods: names.map((name) => ({ name, date: null })),
        radars: lives.map((steps, k) => ({ label: `Equipo ${k + 1}`, color: colors[k]!, steps })),
      });
      const { gantt: page } = await render(gantt, evidence);
      colors.forEach((color, k) => {
        const cy = rowCenter(page, k);
        const texts = page.filter((d) => near(d.y, cy + 0.125 * d.size) && d.left > AXIS_X0 - EPS);
        byColor.set(color, texts.sort((a, b) => a.left - b.left));
      });
    }
    return byColor;
  }

  it("cada barra de cada color, normal y tenue, lleva su texto: las coordenadas y el estado", async () => {
    const texts = await barTexts();
    for (const color of PALETTE) {
      expect(texts.get(color)!.map((d) => d.s), color).toEqual([`E 1${NB}100,0 · N 1${NB}100,0`, "Minada"]);
    }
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

const SIGN_PAGE = "El detalle de cada cambio está en la línea de tiempo (página 3) y en la página de cada período.";
const FOOTERS = ["Uso interno: contiene coordenadas de ubicación"];
const PAGE_LAST_Y = 192;
const BAND_FILL = "245,246,248";

/** Ancho en mm de un texto de la página, medido con el mismo jsPDF (Helvetica) y con U+00A0 como un espacio. */
function measure(text: string, size: number, bold = false): number {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  doc.setFont("helvetica", bold ? "bold" : "normal");
  doc.setFontSize(size);
  return doc.getTextWidth(winAnsiText(text).replace(/\u00a0/g, " "));
}
/** El ancho de las coordenadas partidas en dos líneas («E …» y «N …»): el de la más ancha. */
function twoLinesWidth(where: string, size: number): number {
  const [east, north] = where.split(" · ") as [string, string];
  return Math.max(measure(east, size), measure(north, size));
}
const isFooter = (d: Draw): boolean => FOOTERS.includes(d.s) || /^Página \d+ de \d+$/.test(d.s);
/** Las bandas de las filas pares: el ancho de la hoja útil; los fondos de los textos bajo un rombo son más chicos. */
const bandsOf = (shapes: readonly Shape[]): Shape[] =>
  shapes.filter((s) => s.kind === "rect" && s.mode === "F" && s.fill === BAND_FILL && s.x1 - s.x0 > W - 2 * M - 1);
const bandHeights = (r: Rendered): number[] => bandsOf(r.shapes).map((s) => s.y1 - s.y0);
/** Las barras de la carta (los rectángulos de relleno que empiezan en el eje, sin la franja de color del equipo). */
const barRects = (r: Rendered, color?: string): Shape[] => r.shapes.filter((s) =>
  s.kind === "rect" && s.mode === "F" && s.x0 >= AXIS_X0 - EPS && (color ? s.fill === color : COLORS.includes(s.fill)));
/** Los rombos de las filas (instalar y reubicar), sin los de la leyenda. */
const rowDiamonds = (r: Rendered): Shape[] => {
  const legendY = r.gantt.find((d) => d.s === "Posición operativa")!.y;
  return r.shapes.filter((s) => s.kind === "lines" && s.y1 < legendY - 4);
};
const relocateDiamonds = (r: Rendered): Shape[] => rowDiamonds(r).filter((s) => s.fill === INK);
/** La coordenada x de una barra para la foto `i`, con la escala del eje. */
const photoX = (gantt: PlanReportGantt, i: number): number => xOf(gantt.photos[i]!.at);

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

describe("el ejemplo real: cuándo, dónde y por qué", () => {
  const gantt = exampleGantt();

  it("las barras dicen sus coordenadas, a 10 pt o más, centradas en su tramo", async () => {
    const { gantt: page } = await render(gantt, "gantt-legible-ejemplo");
    for (const [where, k] of [[WHERE_A, 0], [WHERE_B, 0], [WHERE_C, 1]] as const) {
      const found = page.filter((d) => d.s === where);
      expect(found, where).toHaveLength(1);
      expect(found[0]!.size).toBeGreaterThanOrEqual(10);
      expect(near(found[0]!.y, rowCenter(page, k) + 0.125 * found[0]!.size), where).toBe(true);
    }
    const [a, b] = [WHERE_A, WHERE_B].map((w) => page.find((d) => d.s === w)!);
    expect(a!.right).toBeLessThan(photoX(gantt, 4));
    expect(b!.left).toBeGreaterThan(photoX(gantt, 4));
    expect(page.some((d) => /^Posición \d+$/.test(d.s))).toBe(false);
    expectCleanPage(page);
  });

  it("«Se mina» está centrado bajo el rombo de reubicación del Equipo 1, justo bajo la barra", async () => {
    const r = await render(gantt);
    const reason = r.gantt.filter((d) => d.s === "Se mina");
    expect(reason).toHaveLength(1);
    const diamonds = relocateDiamonds(r);
    expect(diamonds).toHaveLength(1);
    expect(near(centerX(diamonds[0]!), photoX(gantt, 4))).toBe(true);
    expect(near((reason[0]!.left + reason[0]!.right) / 2, photoX(gantt, 4))).toBe(true);
    expect(reason[0]!.size).toBe(10);
    expect(reason[0]!.color).toBe("#343c49");
    const cy = rowCenter(r.gantt, 0);
    expect(reason[0]!.y).toBeCloseTo(cy + BAR_HEIGHT / 2 + 1.2 + 0.35 * 10, 5);
    expect(reason[0]!.y - 10 * PT_MM).toBeGreaterThan(cy + BAR_HEIGHT / 2);
  });

  it("la remisión va 6 mm bajo la leyenda, a 9 pt en el color del texto, en el margen izquierdo", async () => {
    const { gantt: page } = await render(gantt);
    const sign = page.filter((d) => d.s === SIGN_PAGE);
    expect(sign).toHaveLength(1);
    expect(sign[0]!.size).toBe(9);
    expect(sign[0]!.color).toBe("#343c49");
    expect(sign[0]!.left).toBeCloseTo(M, 5);
    expect(sign[0]!.y).toBeCloseTo(page.find((d) => d.s === "Posición operativa")!.y + 6, 5);
  });

  it("filas de 45 mm, barras de 13 mm, hitos de 8 mm y rótulos de período a 10 pt, sin nota de omitidos", async () => {
    const r = await render(gantt);
    expect(bandHeights(r).map((h) => +h.toFixed(3))).toEqual([ROW_H]);
    expect(barRects(r).map((s) => +(s.y1 - s.y0).toFixed(3))).toEqual([BAR_HEIGHT, BAR_HEIGHT, BAR_HEIGHT]);
    expect(rowDiamonds(r)).toHaveLength(3);
    for (const m of rowDiamonds(r)) expect(m.x1 - m.x0).toBeCloseTo(MARK, 5);
    expect(r.gantt.filter((d) => EXAMPLE_NAMES.includes(d.s) && d.y < 55).map((d) => d.size)).toEqual(
      EXAMPLE_NAMES.map(() => 10));
    // Las 9 fechas salen, con su hueco propio de 1,5 mm (ver `EXAMPLE_LABEL_BOXES`).
    const dates = r.gantt.filter((d) => /^\d+ [a-z]{3} 20\d\d$/.test(d.s));
    expect(dates).toHaveLength(9);
    for (const d of dates) expect(d.size, d.s).toBeGreaterThanOrEqual(8);
    expect(r.gantt.some((d) => d.s.includes("sin rótulo"))).toBe(false);
  });

  it("el nombre del equipo va a 14 pt y los años, la leyenda y la remisión a 9 pt", async () => {
    const { gantt: page } = await render(gantt);
    expect(page.filter((d) => /^Equipo \d$/.test(d.s)).map((d) => d.size)).toEqual([14, 14]);
    expect(page.filter((d) => /^20\d\d$/.test(d.s)).map((d) => d.size)).toEqual([9, 9, 9, 9, 9]);
    for (const item of LEGEND) expect(page.find((d) => d.s === item)!.size, item).toBe(9);
    expect(page.find((d) => d.s === gantt.note)!.size).toBe(9);
  });
});

describe("el estado en el tramo tenue", () => {
  const A = `E 1${NB}591,3 · N 1${NB}200,0`;
  const tenue = (statusText: string): PlanGanttStep => ({ ...step(BAD), where: A, statusText });
  const gantt = buildPlanGantt({
    periods: ["P1", "P2", "P3", "P4", "P5", "P6"].map((name) => ({ name, date: null })),
    radars: [{
      label: "Equipo 1", color: COLORS[0]!,
      steps: [
        { ...step(INSTALL), where: A }, { ...step(KEEP), where: A },
        { ...step(PENDING), where: A, statusText: "Minada" },
        tenue("Minada"), tenue("Cubierta"), tenue("Cubierta"),
      ],
    }],
  });

  it("el modelo corta la fusión en el cambio de estado: normal, «Minada» y «Cubierta»", () => {
    expect(gantt.rows[0]!.bars.map((b) => [b.from, b.to, b.muted, b.statusText])).toEqual([
      [0, 2, false, null], [2, 4, true, "Minada"], [4, 5, true, "Cubierta"],
    ]);
  });

  it("cada tramo tenue dice su estado, dentro de su barra y a 12 pt, y no repite las coordenadas", async () => {
    const r = await render(gantt, "gantt-legible-tenue");
    for (const [text, from, to] of [["Minada", 2, 4], ["Cubierta", 4, 5]] as const) {
      const found = r.gantt.filter((d) => d.s === text);
      expect(found, text).toHaveLength(1);
      expect(found[0]!.size).toBe(12);
      expect(found[0]!.left).toBeGreaterThan(photoX(gantt, from));
      expect(found[0]!.right).toBeLessThan(photoX(gantt, to));
    }
    expect(r.gantt.filter((d) => d.s === A)).toHaveLength(1);
    const muted = barRects(r, COLORS[0]!).filter((s) => s.opacity === 0.45);
    expect(muted).toHaveLength(2);
    expectCleanPage(r.gantt);
  });

  it("un tramo tenue sin estado escrito queda sin rótulo", async () => {
    const bare = buildPlanGantt({
      periods: ["P1", "P2", "P3"].map((name) => ({ name, date: null })),
      radars: [{ label: "Equipo 1", color: COLORS[0]!, steps: [
        { ...step(INSTALL), where: A }, { ...step(PENDING), where: A }, { ...step(BAD), where: A }] }],
    });
    const r = await render(bare);
    const cy = rowCenter(r.gantt, 0);
    const inBar = r.gantt.filter((d) => near(d.y, cy + 0.125 * d.size) && d.left > photoX(bare, 1) - EPS);
    expect(inBar).toEqual([]);
    expect(r.gantt.filter((d) => d.s === A)).toHaveLength(1);
  });
});

describe("la cadena de alternativas del rótulo de una barra", () => {
  /** Cinco posiciones seguidas; el ancho disponible de cada una de las cuatro primeras lo fija la prueba. */
  const whereOf = (k: number): string => `E 1${NB}${k}91,3 · N 1${NB}200,0`;
  const W10 = measure(whereOf(1), 10);
  const W9 = measure(whereOf(1), 9);
  const parts = (k: number): string[] => whereOf(k).split(" · ");
  const T10 = twoLinesWidth(whereOf(3), 10);
  const T8 = twoLinesWidth(whereOf(3), 8);
  /** El ancho útil de cada barra: cabe a 10 pt, a 9 pt, en dos líneas a 10 pt y no cabe nada (ni en dos a 8 pt). */
  const ROOMS = [W10 + 0.3, W9 + 0.3, T10 + 0.3, T8 - 0.5];

  function chainGantt(): PlanReportGantt {
    // Cada milímetro del eje son 10 días: el eje de 235 mm dura 2 350 días.
    const widths = ROOMS.map((room) => room + 2 + 4 + 4);
    const days = widths.map((w) => Math.round(w * 10));
    const offsets = [0, ...days.reduce<number[]>((acc, d) => [...acc, (acc[acc.length - 1] ?? 0) + d], [])];
    const dates = [...offsets, 2350].map((d) => plusDays("2027-01-01", d));
    const specs: Spec[] = [INSTALL, RELOCATE, RELOCATE, RELOCATE, RELOCATE, KEEP];
    const steps = specs.map((spec, i) => ({ ...step(spec), where: whereOf(Math.min(i + 1, 5)) }));
    return buildPlanGantt({
      periods: dates.map((date, i) => ({ name: `P${i + 1}`, date })),
      radars: [{ label: "Equipo 1", color: COLORS[0]!, steps }],
    });
  }

  it("la barra que no deja ni dos líneas queda sin rótulo, y las demás caen un peldaño cada una", async () => {
    const gantt = chainGantt();
    expect(gantt.scale).toBe("dates");
    expect(gantt.rows[0]!.bars.map((b) => b.position)).toEqual([1, 2, 3, 4, 5]);
    const { gantt: page } = await render(gantt, "gantt-legible-cadena");
    const cy = rowCenter(page, 0);
    const texts = page.filter((d) => Math.abs(d.y - 0.125 * d.size - cy) < 6 && d.left > AXIS_X0 - EPS)
      .sort((a, b) => a.y - b.y);
    const within = (k: number): Draw[] =>
      texts.filter((d) => d.left >= photoX(gantt, k) - EPS && d.right <= photoX(gantt, k + 1) + EPS);
    expect(within(0).map((d) => [d.s, d.size])).toEqual([[whereOf(1), 10]]);
    expect(within(1).map((d) => [d.s, d.size])).toEqual([[whereOf(2), 9]]);
    expect(within(2).map((d) => [d.s, d.size])).toEqual([[parts(3)[0], 10], [parts(3)[1], 10]]);
    expect(within(3)).toEqual([]);
    expect(within(4).map((d) => [d.s, d.size])).toEqual([[whereOf(5), 12]]);
    expect(page.some((d) => d.s === whereOf(4) || d.s === "Posición 4" || d.s === parts(4)[0])).toBe(false);
    expectCleanPage(page);
  });

  it("sin `where`, la barra pasa directo a «Posición k»", async () => {
    const gantt = ganttOf(["A", "B", "C"], monthly(3), [[INSTALL, KEEP, KEEP]]);
    const { gantt: page } = await render(gantt);
    expect(page.filter((d) => /^Posición \d+$/.test(d.s)).map((d) => [d.s, d.size])).toEqual([["Posición 1", 12]]);
  });
});

describe("el motivo bajo el rombo de reubicación", () => {
  const A = `E 1${NB}100,0 · N 1${NB}100,0`;
  const move = (reason: string | null, spec: Spec = RELOCATE): PlanGanttStep => ({ ...step(spec), where: A, reason });
  const keep = (): PlanGanttStep => ({ ...step(KEEP), where: A });

  /** Un equipo con seis fotos; `offsets` son los días de cada una (10 días = 1 mm: el eje dura 2 350 días). */
  function ganttAt(offsets: readonly number[], steps: readonly PlanGanttStep[]): PlanReportGantt {
    return buildPlanGantt({
      periods: offsets.map((d, i) => ({ name: `P${i + 1}`, date: plusDays("2027-01-01", d) })),
      radars: [{ label: "Equipo 1", color: COLORS[0]!, steps }],
    });
  }
  const reasonsOf = (page: readonly Draw[], texts: readonly string[]): string[] =>
    page.filter((d) => texts.includes(d.s) && d.size === 10).map((d) => d.s);
  const TEXTS = ["Se mina", "Sin datos", "Cubierta por relleno", "Fuera del terreno", "Cambio planificado"];

  it("dos reubicaciones cercanas en la misma fila dejan solo el motivo de la izquierda", async () => {
    const steps = [move(null, INSTALL), keep(), move("Se mina"), move("Cubierta por relleno"), keep(), keep()];
    const { gantt: page } = await render(ganttAt([0, 500, 1000, 1030, 1800, 2350], steps), "gantt-legible-choque");
    expect(reasonsOf(page, TEXTS)).toEqual(["Se mina"]);
  });

  it("si están lejos, salen los dos, cada uno centrado bajo su rombo", async () => {
    const steps = [move(null, INSTALL), keep(), move("Se mina"), keep(), move("Sin datos"), keep()];
    const gantt = ganttAt([0, 400, 800, 1200, 1600, 2350], steps);
    const { gantt: page } = await render(gantt);
    expect(reasonsOf(page, TEXTS)).toEqual(["Se mina", "Sin datos"]);
    for (const [text, photo] of [["Se mina", 2], ["Sin datos", 4]] as const) {
      const d = page.find((x) => x.s === text)!;
      expect(near((d.left + d.right) / 2, photoX(gantt, photo)), text).toBe(true);
    }
  });

  it("el hueco mínimo entre dos motivos es de 1,5 mm: a 1,2 se omite el de la derecha, a 1,8 salen ambos", async () => {
    const need = (measure("Se mina", 10) + measure("Sin datos", 10)) / 2 + 1.5;
    for (const [gap, both] of [[-0.3, false], [0.3, true]] as const) {
      const apart = Math.round((need + gap) * 10);
      const steps = [move(null, INSTALL), keep(), move("Se mina"), move("Sin datos"), keep(), keep()];
      const { gantt: page } = await render(ganttAt([0, 500, 1000, 1000 + apart, 1800, 2350], steps));
      expect(reasonsOf(page, TEXTS), `holgura ${gap}`).toEqual(both ? ["Se mina", "Sin datos"] : ["Se mina"]);
    }
  });

  it("el motivo de la última foto se corre hacia dentro: no pasa de x1 del eje", async () => {
    const steps = [move(null, INSTALL), keep(), keep(), keep(), keep(), move("Cubierta por relleno")];
    const { gantt: page } = await render(ganttAt([0, 400, 800, 1200, 1600, 2350], steps));
    const d = page.find((x) => x.s === "Cubierta por relleno")!;
    expect(d.right).toBeCloseTo(AXIS_X1, 5);
    expect(d.left).toBeGreaterThan(AXIS_X0);
    expectCleanPage(page);
  });

  it("el motivo de la primera foto se corre hacia dentro: no pasa de x0 del eje", async () => {
    const steps = [move("Cubierta por relleno", RELOCATE), keep(), keep(), keep(), keep(), keep()];
    const { gantt: page } = await render(ganttAt([0, 400, 800, 1200, 1600, 2350], steps));
    const d = page.find((x) => x.s === "Cubierta por relleno")!;
    expect(d.left).toBeCloseTo(AXIS_X0, 5);
    expectCleanPage(page);
  });

  it("los cinco motivos salen tal cual, uno por reubicación, sin recortes", async () => {
    const steps = [move(null, INSTALL), ...TEXTS.map((t) => move(t)), keep()];
    const dates = [0, 150, 650, 1150, 1650, 2150, 2350];
    const gantt = buildPlanGantt({
      periods: dates.map((d, i) => ({ name: `P${i + 1}`, date: plusDays("2027-01-01", d) })),
      radars: [{ label: "Equipo 1", color: COLORS[0]!, steps }],
    });
    const { gantt: page } = await render(gantt);
    expect(reasonsOf(page, TEXTS)).toEqual(TEXTS);
  });

  it("solo la reubicación lleva motivo, aunque otro hito traiga uno escrito", async () => {
    const pending = { ...step(PENDING), where: A, statusText: "Minada", reason: "Sin datos" };
    const steps = [move("Se mina", INSTALL), keep(), pending, { ...step(RETIRE), where: null, reason: "Fuera" }];
    const { gantt: page } = await render(ganttAt([0, 500, 1000, 1500], steps));
    expect(reasonsOf(page, TEXTS)).toEqual([]);
  });

  /** Equipos con una reubicación cada uno; los 7 u 8 equipos dejan la fila sin sitio bajo la barra. */
  async function renderTeams(count: number): Promise<{ page: Draw[] }> {
    const names = ["A", "B", "C", "D", "E"];
    const lives = Array.from({ length: count }, () => [INSTALL, KEEP, RELOCATE, KEEP, KEEP]);
    const { gantt: page } = await render(richGanttOf(names, monthly(5), lives));
    return { page };
  }

  it("con 1 a 8 equipos el motivo cabe en su fila o no se dibuja, sin salirse de ella", async () => {
    for (let count = 1; count <= 8; count++) {
      const { page } = await renderTeams(count);
      const rowsTop = 45;
      const expectedH = Math.min(45, (170 - rowsTop) / count);
      const size = expectedH >= 36 ? 10 : expectedH >= 18 ? 9 : 8;
      const barH = Math.min(13, Math.max(5, 0.32 * expectedH));
      const base = expectedH / 2 + barH / 2 + 1.2 + 0.35 * size;
      const fits = base + 0.1 * size <= expectedH - 0.5;
      const reasons = page.filter((d) => d.s === "Se mina");
      expect(reasons, `${count} equipos`).toHaveLength(fits ? count : 0);
      reasons.forEach((d, k) => {
        expect(d.size).toBe(size);
        expect(d.y, `${count} equipos, fila ${k}`).toBeLessThanOrEqual(rowsTop + (k + 1) * expectedH - 0.5);
      });
    }
  });

  it("el motivo es de 10 pt desde filas de 36 mm, de 9 pt desde 18 mm y de 8 pt con menos (con uno y dos niveles)",
    async () => {
    // Con dos niveles de rótulos (filas desde y = 55) 3 equipos miden 38,3 mm y 4 miden 28,75 mm.
    for (const [count, size] of [[3, 10], [4, 9]] as const) {
      const lives = Array.from({ length: count }, () => [INSTALL, KEEP, RELOCATE, KEEP, KEEP, KEEP, KEEP, KEEP, KEEP]);
      const { gantt: page } = await render(richGanttOf(EXAMPLE_NAMES, EXAMPLE_DATES, lives));
      const reasons = page.filter((d) => d.s === "Se mina");
      expect(reasons, `${count} equipos`).toHaveLength(count);
      for (const d of reasons) expect(d.size, `${count} equipos`).toBe(size);
    }
    const seven = await renderTeams(7);
    expect(seven.page.filter((d) => d.s === "Se mina")).toHaveLength(7);
    expect(seven.page.find((d) => d.s === "Se mina")!.size).toBe(8);
    const five = await renderTeams(5);
    expect(five.page.find((d) => d.s === "Se mina")!.size).toBe(9);
    const two = await renderTeams(2);
    expect(two.page.find((d) => d.s === "Se mina")!.size).toBe(10);
    });

  it("con dos niveles de rótulos las filas son más bajas y con 8 equipos el motivo ya no cabe", async () => {
    // Dos niveles de 10 mm: las filas empiezan en 55 y miden (170 − 55) / 8 = 14,4 mm; la línea base del motivo
    // (a 8 pt) queda a 7,2 + 2,5 + 1,2 + 2,8 = 13,7 mm del borde de arriba y no entra en 13,9 − 0,8.
    const lives = Array.from({ length: 8 }, () => [INSTALL, KEEP, RELOCATE, KEEP, KEEP, KEEP, KEEP, KEEP, KEEP]);
    const { gantt: page } = await render(richGanttOf(EXAMPLE_NAMES, EXAMPLE_DATES, lives));
    expect(page.filter((d) => d.s === "Se mina")).toEqual([]);
  });
});

describe("filas y tipografía adaptables", () => {
  const names = ["A", "B", "C", "D", "E"];

  it.each([[1, 45, 13, 8], [2, 45, 13, 8], [3, 41.667, 13, 8], [4, 31.25, 10, 7], [5, 25, 8, 5.6],
    [8, 15.625, 5, 3.5]] as const)(
    "con %i equipos: filas de %f mm, barras de %f mm e hitos de %f mm",
    async (count, rowH, barH, mark) => {
      const lives = Array.from({ length: count }, (_, k) => lifeOf(k, 5));
      const r = await render(richGanttOf(names, monthly(5), lives));
      expect(bandHeights(r).length).toBeGreaterThan(0);
      for (const h of bandHeights(r)) expect(h).toBeCloseTo(rowH, 3);
      expect(barRects(r).length).toBeGreaterThan(0);
      for (const bar of barRects(r)) expect(bar.y1 - bar.y0).toBeCloseTo(barH, 3);
      expect(rowDiamonds(r).length).toBeGreaterThan(0);
      for (const d of rowDiamonds(r)) expect(d.x1 - d.x0).toBeCloseTo(mark, 3);
    },
  );

  it("la barra y el hito crecen con la fila: 0,32 y 0,7 de ahí, entre 5 y 13 mm y entre 3,2 y 8 mm", async () => {
    // Con un nivel de rótulos las filas empiezan en 45 y con dos, en 55; con 8 equipos y dos niveles actúa el piso.
    for (const [count, top, dates, labels] of [
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, 45, monthly(5), names] as const),
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, 55, EXAMPLE_DATES, EXAMPLE_NAMES] as const),
    ]) {
      const lives = Array.from({ length: count }, (_, k) => lifeOf(k, labels.length));
      const r = await render(richGanttOf(labels, dates, lives));
      const rowH = Math.min(45, (170 - top) / count);
      const barH = Math.min(13, Math.max(5, 0.32 * rowH));
      const mark = Math.min(8, Math.max(3.2, 0.7 * barH));
      for (const bar of barRects(r)) expect(bar.y1 - bar.y0, `${count} equipos`).toBeCloseTo(barH, 3);
      for (const d of rowDiamonds(r)) expect(d.x1 - d.x0, `${count} equipos`).toBeCloseTo(mark, 3);
    }
  });

  it("el nombre del equipo va a 14 pt desde filas de 36 mm, a 12 pt desde 18 mm y a 10 pt con menos", async () => {
    for (const count of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const lives = Array.from({ length: count }, (_, k) => lifeOf(k, 5));
      const { gantt: page } = await render(richGanttOf(names, monthly(5), lives));
      const sizes = page.filter((d) => /^Equipo \d$/.test(d.s)).map((d) => d.size);
      const rowH = Math.min(45, (170 - 45) / count);
      const size = rowH >= 36 ? 14 : rowH >= 18 ? 12 : 10;
      expect(sizes, `${count} equipos`).toEqual(Array.from({ length: count }, () => size));
    }
  });

  it("la letra de la barra: 12 pt desde 11 mm, 10 pt desde 8 mm, 9 pt desde 6,5 mm y 8 pt con menos", async () => {
    // Un nivel de rótulos: las filas empiezan en 45 y con 1 a 8 equipos las barras miden
    // 13, 13, 13, 10, 8, 6,7, 5,7 y 5 mm.
    const expected: [number, number][] = [[1, 12], [3, 12], [4, 10], [5, 10], [6, 9], [7, 8], [8, 8]];
    for (const [count, size] of expected) {
      const lives = Array.from({ length: count }, () => [INSTALL, KEEP, KEEP, KEEP, KEEP]);
      const { gantt: page } = await render(richGanttOf(names, monthly(5), lives));
      const texts = page.filter((d) => d.s.startsWith("E 1"));
      expect(texts, `${count} equipos`).toHaveLength(count);
      for (const d of texts) expect(d.size, `${count} equipos`).toBe(size);
    }
  });
});

describe("rótulos de período a 10/9 pt, con vuelta a 9/8 pt si omiten algo", () => {
  const sizesOf = (page: readonly Draw[]): { names: number[]; dates: number[] } => ({
    names: page.filter(onRow(NAME_YS)).map((d) => d.size),
    dates: page.filter(onRow(DATE_YS)).map((d) => d.size),
  });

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

  it("mensual + 5 años, semana + 5 años y QA omitirían a 10/9: pasan a 9/8 y la nota cuenta todo", async () => {
    const monthly5 = ganttOf(["Actual", "Mes 1", "Mes 2", "Mes 3", "Año 1", "Año 5"],
      ["2026-12-01", "2027-01-01", "2027-02-01", "2027-03-01", "2027-12-01", "2031-12-01"], [lifeOf(0, 6)]);
    const week = ganttOf(["Actual", "Día 2", "Día 3", "Día 4", "Día 5", "Día 6", "Día 7", "Día 8", "Día 9", "Año 5"],
      Array.from({ length: 9 }, (_, i) => plusDays("2026-12-01", i)).concat(["2031-12-01"]),
      [lifeOf(0, 10), lifeOf(1, 10)]);
    const qa = ganttOf(QA_NAMES, QA_DATES, [lifeOf(0, 9), lifeOf(1, 9)]);
    // [caso, nombres sin dibujar, períodos sin rótulo completo (nombre o fecha) que cuenta la nota]
    for (const [gantt, missing, noted] of [[monthly5, 3, 3], [week, 8, 8], [qa, 1, 3]] as const) {
      const { gantt: page } = await render(gantt);
      expect(page.filter(onRow(NAME_YS_LARGE))).toEqual([]);
      expect(page.filter(onRow(NAME_YS_SMALL)).length).toBe(gantt.photos.length - missing);
      expect(expectNoteCounts(page, gantt)).toBe(noted);
      const { names, dates } = sizesOf(page);
      expect(names.every((size) => size === 9)).toBe(true);
      expect(dates.every((size) => size === 8)).toBe(true);
    }
  });

  it("el alto de nivel acompaña al tamaño: dos niveles de 10 mm a 10/9 y de 9 mm a 9/8", async () => {
    const large = await render(ganttOf(EXAMPLE_NAMES, EXAMPLE_DATES, [lifeOf(0, 9)]));
    const small = await render(ganttOf(["Actual", "Mes 1", "Mes 2", "Mes 3", "Año 1", "Año 5"],
      ["2026-12-01", "2027-01-01", "2027-02-01", "2027-03-01", "2027-12-01", "2031-12-01"], [lifeOf(0, 6)]));
    // Las filas empiezan en 33 + 2 niveles + 2 y, con un equipo, miden 45 mm.
    expect(rowCenter(large.gantt, 0)).toBeCloseTo(33 + 20 + 2 + 22.5, 5);
    expect(rowCenter(small.gantt, 0)).toBeCloseTo(33 + 18 + 2 + 22.5, 5);
  });
});

describe("la remisión y el tope de y = 192", () => {
  it("con 8 equipos la leyenda queda bajo las filas y la remisión 6 mm más abajo, sin pasar de 192", async () => {
    const names = Array.from({ length: 10 }, (_, i) => `Etapa ${i + 1}`);
    const lives = Array.from({ length: 8 }, (_, k) => lifeOf(k, 10));
    for (const dates of [monthly(10), []]) {
      const { gantt: page } = await render(richGanttOf(names, dates, lives));
      const legend = page.find((d) => d.s === "Posición operativa")!;
      const sign = page.find((d) => d.s === SIGN_PAGE)!;
      expect(sign.y).toBeCloseTo(legend.y + 6, 5);
      expect(sign.y).toBeLessThanOrEqual(PAGE_LAST_Y);
      expect(legend.y).toBeGreaterThan(170);
    }
  });
});

// ---- Commit 3: la carta usa la hoja, separa los rótulos de período y dice dónde está el tramo tenue inicial ----

/** Un equipo instalado en una posición que ya no sirve: el primer tramo nace tenue. */
const INSTALL_MINED: Spec = [true, false, "install"];
const RELOCATE_MINED: Spec = [true, false, "relocate"];

describe("c3: el ejemplo real llena la hoja (filas de 45 mm)", () => {
  const gantt = exampleGantt();

  it("filas de 45 mm, barras de 13 mm, hitos de 8 mm, nombres a 14 pt y motivo a 10 pt", async () => {
    const r = await render(gantt, "gantt-legible-c3-ejemplo");
    expect(bandHeights(r).map((h) => +h.toFixed(3))).toEqual([45]);
    expect(barRects(r).map((s) => +(s.y1 - s.y0).toFixed(3))).toEqual([13, 13, 13]);
    expect(rowDiamonds(r)).toHaveLength(3);
    for (const m of rowDiamonds(r)) expect(m.x1 - m.x0).toBeCloseTo(8, 5);
    expect(r.gantt.filter((d) => /^Equipo \d$/.test(d.s)).map((d) => d.size)).toEqual([14, 14]);
    const reason = r.gantt.find((d) => d.s === "Se mina")!;
    expect(reason.size).toBe(10);
    const cy = rowCenter(r.gantt, 0);
    expect(reason.y).toBeCloseTo(cy + 13 / 2 + 1.2 + 0.35 * 10, 5);
    expect(near((reason.left + reason.right) / 2, photoX(gantt, 4))).toBe(true);
  });

  it("las filas terminan en 55 + 2 · 45 = 145 y la remisión queda por encima de y = 170", async () => {
    const { gantt: page } = await render(gantt);
    const legend = page.find((d) => d.s === "Posición operativa")!;
    const sign = page.find((d) => d.s === SIGN_PAGE)!;
    expect(legend.y).toBeCloseTo(145 + 11, 5);
    expect(sign.y).toBeCloseTo(145 + 11 + 6, 5);
    expect(sign.y).toBeLessThan(170);
    for (const d of page.filter((x) => !isFooter(x))) expect(d.y, `«${d.s}»`).toBeLessThanOrEqual(PAGE_LAST_Y);
  });

  it("cada barra dice sus coordenadas al mayor tamaño que cabe, de 12 pt a 8 pt", async () => {
    const { gantt: page } = await render(gantt);
    const marked = 4;
    const rooms: [string, number][] = [
      [WHERE_A, photoX(gantt, 4) - photoX(gantt, 0) - 2 - 2 * marked],
      [WHERE_B, photoX(gantt, 8) - photoX(gantt, 4) - 2 - marked],
      [WHERE_C, photoX(gantt, 8) - photoX(gantt, 0) - 2 - marked],
    ];
    for (const [where, room] of rooms) {
      const fitting = [12, 11, 10, 9, 8].find((size) => measure(where, size) <= room)!;
      const found = page.filter((d) => d.s === where);
      expect(found, where).toHaveLength(1);
      expect(found[0]!.size, where).toBe(fitting);
    }
    expect(page.filter((d) => d.s === WHERE_C)[0]!.size).toBe(12);
  });
});

describe("c3: la cadena de alternativas baja de 1 pt en 1 pt antes de pasar a la siguiente", () => {
  const whereOf = (k: number): string => `E 1${NB}${k}91,3 · N 1${NB}200,0`;
  const W = (size: number): number => measure(whereOf(1), size);
  const T = (size: number): number => twoLinesWidth(whereOf(3), size);
  const parts = (k: number): string[] => whereOf(k).split(" · ");
  /** 10 días son 1 mm: el eje de 235 mm dura 2 350 días. Cada barra lleva un rombo en cada extremo (8 mm en total). */
  function gantt4(rooms: readonly number[]): PlanReportGantt {
    const days = rooms.map((room) => Math.round((room + 2 + 8) * 10));
    const offsets = [0, ...days.reduce<number[]>((acc, d) => [...acc, (acc[acc.length - 1] ?? 0) + d], [])];
    const dates = [...offsets, 2350].map((d) => plusDays("2027-01-01", d));
    const specs: Spec[] = [INSTALL, RELOCATE, RELOCATE, RELOCATE, RELOCATE, KEEP];
    const steps = specs.map((spec, i) => ({ ...step(spec), where: whereOf(Math.min(i + 1, 5)) }));
    return buildPlanGantt({
      periods: dates.map((date, i) => ({ name: `P${i + 1}`, date })),
      radars: [{ label: "Equipo 1", color: COLORS[0]!, steps }],
    });
  }

  it("`where` que no cabe a 12 pt pero sí a 10 pt sale a 10 pt, no a 8; a 9 pt, a 9; dos líneas, igual", async () => {
    const gantt = gantt4([W(10) + 0.3, W(9) + 0.3, T(10) + 0.3, T(9) + 0.3]);
    expect(W(11)).toBeGreaterThan(W(10) + 0.3);
    expect(W(10)).toBeGreaterThan(W(9) + 0.3);
    expect(T(11)).toBeGreaterThan(T(10) + 0.3);
    expect(W(8)).toBeGreaterThan(T(10) + 0.3);
    const { gantt: page } = await render(gantt, "gantt-legible-c3-cadena");
    const cy = rowCenter(page, 0);
    const texts = page.filter((d) => Math.abs(d.y - 0.125 * d.size - cy) < 6 && d.left > AXIS_X0 - EPS)
      .sort((a, b) => a.y - b.y);
    const within = (k: number): Draw[] =>
      texts.filter((d) => d.left >= photoX(gantt, k) - EPS && d.right <= photoX(gantt, k + 1) + EPS);
    expect(within(0).map((d) => [d.s, d.size])).toEqual([[whereOf(1), 10]]);
    expect(within(1).map((d) => [d.s, d.size])).toEqual([[whereOf(2), 9]]);
    expect(within(2).map((d) => [d.s, d.size])).toEqual([[parts(3)[0], 10], [parts(3)[1], 10]]);
    expect(within(3).map((d) => [d.s, d.size])).toEqual([[parts(4)[0], 9], [parts(4)[1], 9]]);
    expect(within(4).map((d) => [d.s, d.size])).toEqual([[whereOf(5), 12]]);
    expectCleanPage(page);
  });
});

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

describe("c3: la primera barra de cada posición dice dónde está, aunque sea tenue", () => {
  const A = `E 1${NB}591,3 · N 1${NB}200,0`;
  const B = `E 2${NB}093,3 · N 1${NB}732,0`;
  const mined = (spec: Spec, where: string | null, statusText: string): PlanGanttStep =>
    ({ ...step(spec), ...(where === null ? {} : { where }), statusText });
  const MC = `Minada · ${A}`;
  const MC_B = `Minada · ${B}`;

  /** Cuatro tramos de 10 días por mm: el ancho útil de cada uno lo fija la prueba. */
  function tenueGantt(rooms: readonly number[], steps: readonly PlanGanttStep[]): PlanReportGantt {
    const days = rooms.map((room) => Math.round((room + 2 + 8) * 10));
    const offsets = [0, ...days.reduce<number[]>((acc, d) => [...acc, (acc[acc.length - 1] ?? 0) + d], [])];
    const dates = [...offsets, 2350].map((d) => plusDays("2027-01-01", d));
    return buildPlanGantt({
      periods: dates.map((date, i) => ({ name: `P${i + 1}`, date })),
      radars: [{ label: "Equipo 1", color: COLORS[0]!, steps }],
    });
  }
  const barTexts = (page: readonly Draw[], gantt: PlanReportGantt, from: number, to: number): Draw[] => {
    const cy = rowCenter(page, 0);
    return page.filter((d) => near(d.y, cy + 0.125 * d.size) && d.left >= photoX(gantt, from) - EPS
      && d.right <= photoX(gantt, to) + EPS);
  };

  it("instalar en una posición minada: «Minada · E … · N …» al mayor tamaño que cabe", async () => {
    const steps = [mined(INSTALL_MINED, A, "Minada"), mined(BAD, A, "Minada"), mined(BAD, A, "Minada")];
    const gantt = buildPlanGantt({
      periods: ["P1", "P2", "P3", "P4"].map((name, i) => ({ name, date: monthly(4)[i]! })),
      radars: [{ label: "Equipo 1", color: COLORS[0]!, steps: [...steps, mined(BAD, A, "Minada")] }],
    });
    expect(gantt.rows[0]!.bars.map((b) => [b.from, b.to, b.position, b.muted, b.where])).toEqual([[0, 3, 1, true, A]]);
    const { gantt: page } = await render(gantt, "gantt-legible-c3-tenue-inicial");
    const texts = barTexts(page, gantt, 0, 3);
    expect(texts.map((d) => d.s)).toEqual([MC]);
    expect(texts[0]!.size).toBe(12);
    expectCleanPage(page);
  });

  it("si no cabe con las coordenadas ni a 8 pt, vuelve a «Minada» solo, y sin `where` también", async () => {
    const steps: PlanGanttStep[] = [
      mined(INSTALL_MINED, A, "Minada"), mined(RELOCATE_MINED, B, "Minada"),
      mined(RELOCATE_MINED, null, "Cubierta"), mined(BAD, null, "Sin datos"),
    ];
    const rooms = [measure(MC, 8) - 1, measure(MC_B, 8) - 1, 60];
    const gantt = tenueGantt(rooms, [...steps, mined(BAD, null, "Sin datos")]);
    const { gantt: page } = await render(gantt, "gantt-legible-c3-tenue-vuelta");
    expect(barTexts(page, gantt, 0, 1).map((d) => d.s)).toEqual(["Minada"]);
    expect(barTexts(page, gantt, 1, 2).map((d) => d.s)).toEqual(["Minada"]);
    expect(barTexts(page, gantt, 2, 3).map((d) => d.s)).toEqual(["Cubierta"]);
    expect(page.some((d) => d.s.includes("·") && d.s.startsWith("Minada"))).toBe(false);
    expectCleanPage(page);
  });

  it("el tamaño baja de 1 pt en 1 pt: con lo justo para 10 pt, «Minada · E …» sale a 10 pt", async () => {
    const steps: PlanGanttStep[] = [
      mined(INSTALL_MINED, A, "Minada"), mined(RELOCATE_MINED, B, "Minada"), mined(RELOCATE_MINED, B, "Minada"),
      mined(BAD, B, "Minada"),
    ];
    const rooms = [measure(MC, 10) + 0.3, measure(MC_B, 9) + 0.3, 80];
    const gantt = tenueGantt(rooms, [...steps, mined(BAD, B, "Minada")]);
    const { gantt: page } = await render(gantt);
    expect(barTexts(page, gantt, 0, 1).map((d) => [d.s, d.size])).toEqual([[MC, 10]]);
    expect(barTexts(page, gantt, 1, 2).map((d) => [d.s, d.size])).toEqual([[MC_B, 9]]);
  });

  it("un tramo tenue que sigue a uno normal de la misma posición dice solo el estado", async () => {
    const steps: PlanGanttStep[] = [
      { ...step(INSTALL), where: A }, { ...step(KEEP), where: A }, mined(PENDING, A, "Minada"),
      mined(BAD, A, "Cubierta"), mined(BAD, A, "Cubierta"),
    ];
    const gantt = buildPlanGantt({
      periods: monthly(5).map((date, i) => ({ name: `P${i + 1}`, date })),
      radars: [{ label: "Equipo 1", color: COLORS[0]!, steps }],
    });
    const { gantt: page } = await render(gantt);
    expect(page.filter((d) => d.s.startsWith("Minada") || d.s.startsWith("Cubierta")).map((d) => d.s))
      .toEqual(["Minada", "Cubierta"]);
    expect(page.filter((d) => d.s === A)).toHaveLength(1);
  });

  it("al reubicar a una posición ya minada, su primer tramo dice «Minada · E …»; el cambio de estado, no", async () => {
    const steps: PlanGanttStep[] = [
      { ...step(INSTALL), where: A }, mined(RELOCATE_MINED, B, "Minada"), mined(BAD, B, "Cubierta"),
      mined(BAD, B, "Cubierta"), mined(BAD, B, "Cubierta"),
    ];
    const gantt = buildPlanGantt({
      periods: monthly(5).map((date, i) => ({ name: `P${i + 1}`, date })),
      radars: [{ label: "Equipo 1", color: COLORS[0]!, steps }],
    });
    const { gantt: page } = await render(gantt);
    const found = page.filter((d) => d.s.includes("·"));
    expect(found.map((d) => d.s).sort()).toEqual([A, MC_B].sort());
    expect(page.some((d) => d.s === "Cubierta")).toBe(true);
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

/** Los hitos de las filas: rombos, triángulos y los dos trazos de cada ×; sin los de la leyenda. */
function rowMarks(r: Rendered): Shape[] {
  const legendY = r.gantt.find((d) => d.s === "Posición operativa")!.y;
  return r.shapes.filter((s) => s.y1 < legendY - 4
    && (s.kind === "lines" || s.kind === "triangle" || (s.kind === "line" && s.lineWidth === 0.5)));
}
/** La caja de tinta aproximada de un texto: mayúsculas (0,72 em) arriba y descendentes (0,21 em) abajo. */
const inkOf = (d: Draw) => ({
  x0: d.left, x1: d.right, y0: d.y - 0.72 * d.size * PT_MM, y1: d.y + 0.21 * d.size * PT_MM,
});
const crosses = (a: { x0: number; x1: number; y0: number; y1: number }, b: typeof a): boolean =>
  !(a.x1 <= b.x0 + EPS || b.x1 <= a.x0 + EPS || a.y1 <= b.y0 + EPS || b.y1 <= a.y0 + EPS);
/** Los textos que se dibujan sobre las barras y bajo los rombos de las filas (a la derecha de las etiquetas). */
const rowTexts = (r: Rendered): Draw[] => {
  const top = Math.min(...bandsOf(r.shapes).map((s) => s.y0));
  const legendY = r.gantt.find((d) => d.s === "Posición operativa")!.y;
  return r.gantt.filter((d) => d.y > top && d.y < legendY - 4 && d.left >= AXIS_X0 - EPS);
};
/** Una posición por paso, con coordenadas que dependen de la posición, como las de un plan con UTM. */
function withWhere(life: readonly Spec[], whereOf: (position: number) => string, reasons: readonly string[] = []):
  PlanGanttStep[] {
  let position = 0;
  let relocation = 0;
  return life.map((spec) => {
    if (spec[2] === "install" || spec[2] === "relocate") position++;
    if (spec[0] && position === 0) position = 1;
    const reason = spec[2] === "relocate" ? reasons[relocation++] ?? "Se mina" : null;
    return { ...step(spec), where: spec[0] ? whereOf(position) : null, statusText: null, reason };
  });
}
const UTM = (position: number): string => `E 34${position}${NB}178,9 · N 7${NB}654${NB}311,0`;
/** Cada milímetro del eje son 10 días: el eje de 235 mm dura 2 350 días. */
const spread = (offsets: readonly number[]): string[] => offsets.map((d) => plusDays("2027-01-01", d));
function oneTeam(offsets: readonly number[], steps: readonly PlanGanttStep[], label = "Equipo 1"): PlanReportGantt {
  return buildPlanGantt({
    periods: spread(offsets).map((date, i) => ({ name: `P${i + 1}`, date })),
    radars: [{ label, color: COLORS[0]!, steps }],
  });
}

describe("c5 · F1: el texto de la página 2 se mide con el espacio duro a 0,28 em, como lo dibuja el visor", () => {
  it("jsPDF mide U+00A0 más ancho que el espacio; el PDF lo dibuja como un espacio", () => {
    const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
    doc.setFontSize(10);
    const hard = doc.getTextWidth(`1${NB}2`);
    const soft = doc.getTextWidth("1 2");
    expect(hard).toBeGreaterThan(soft + 0.8);
    expect(measure(`1${NB}2`, 10)).toBeCloseTo(soft, 5);
  });

  it("UTM de 6+7 cifras, 2 equipos, barra de 1 año: las coordenadas caben a 8 pt y no cae a «Posición 1»", async () => {
    const life: Spec[] = [INSTALL, KEEP, KEEP, KEEP, RELOCATE, KEEP, KEEP, KEEP, KEEP];
    const gantt = buildPlanGantt({
      periods: EXAMPLE_NAMES.map((name, i) => ({ name, date: EXAMPLE_DATES[i]! })),
      radars: [0, 1].map((k) => ({ label: `Equipo ${k + 1}`, color: COLORS[k]!, steps: withWhere(life, UTM) })),
    });
    const room = (photoX(gantt, 4) - photoX(gantt, 0)) - 2 - 8;
    const where = UTM(1);
    expect(measure(where, 8)).toBeLessThanOrEqual(room);
    expect(measure(where, 9)).toBeGreaterThan(room);
    const { gantt: page } = await render(gantt, "gantt-legible-c5-utm");
    const found = page.filter((d) => d.s === where);
    expect(found).toHaveLength(2);
    for (const d of found) expect(d.size).toBe(8);
    expect(page.some((d) => d.s === "Posición 1")).toBe(false);
  });

  it("instalar en una posición ya cubierta: «Cubierta · E … · N …» cabe a 8 pt con 0,3 mm de sobra", async () => {
    const text = `Cubierta · ${WHERE_A}`;
    const room = measure(text, 8) + 0.3;
    const installed = { ...step(INSTALL_MINED), where: WHERE_A, statusText: "Cubierta" };
    const moved = { ...step(RELOCATE), where: WHERE_B, reason: "Se mina" };
    const steps = [installed, moved, { ...step(KEEP), where: WHERE_B }];
    const gantt = oneTeam([0, Math.round((room + 2 + 8) * 10), 2350], steps);
    // Medido con el espacio duro a 0,53 em el texto no cabría: son dos separadores de miles.
    expect(room - measure(text, 8)).toBeLessThan(0.5);
    const { gantt: page } = await render(gantt);
    expect(page.filter((d) => d.s === text).map((d) => d.size)).toEqual([8]);
    expect(page.some((d) => d.s === "Cubierta")).toBe(false);
  });

  it("todo texto de coordenadas queda centrado en el espacio de su barra, con su ancho real", async () => {
    const gantt = exampleGantt();
    const { gantt: page } = await render(gantt);
    const marked = (row: number, photo: number): number =>
      gantt.rows[row]!.milestones.some((m) => m.photo === photo) ? MARK / 2 : 0;
    const cases: [string, number, number, number][] = [[WHERE_A, 0, 0, 4], [WHERE_B, 0, 4, 8], [WHERE_C, 1, 0, 8]];
    for (const [where, row, from, to] of cases) {
      const d = page.find((x) => x.s === where)!;
      const x1 = photoX(gantt, from);
      const x2 = photoX(gantt, to);
      const room = x2 - x1 - 2 - marked(row, from) - marked(row, to);
      const center = x1 + marked(row, from) + 1 + room / 2;
      expect((d.left + d.right) / 2, where).toBeCloseTo(center, 2);
    }
  });
});

describe("c5 · F5: el hito no pasa de la distancia al hito vecino de su fila menos 1 mm", () => {
  const A = `E 1${NB}100,0 · N 1${NB}100,0`;
  const at = (spec: Spec): PlanGanttStep =>
    ({ ...step(spec), where: A, reason: spec[2] === "relocate" ? "Se mina" : null });
  const side = (r: Rendered): number[] => rowMarks(r).map((m) => +(m.x1 - m.x0).toFixed(3));

  it("dos hitos a 7 mm: los rombos miden 6 mm, y no se pisan", async () => {
    const gantt = oneTeam([0, 600, 670, 1200, 2350], [at(INSTALL), at(RELOCATE), at(RELOCATE), at(KEEP), at(KEEP)]);
    const apart = (gantt.photos[2]!.at - gantt.photos[1]!.at) * (AXIS_X1 - AXIS_X0);
    expect(apart).toBeCloseTo(7, 1);
    const r = await render(gantt);
    const expected = Math.min(0.7 * BAR_HEIGHT, apart - 1);
    for (const w of side(r)) expect(w).toBeCloseTo(expected, 2);
    const marks = rowMarks(r).sort((a, b) => a.x0 - b.x0);
    marks.slice(1).forEach((m, k) => expect(m.x0).toBeGreaterThanOrEqual(marks[k]!.x1 - EPS));
  });

  it("la distancia más corta de cualquier fila fija el hito de todas las filas", async () => {
    const near2 = [at(INSTALL), at(RELOCATE), at(RELOCATE), at(KEEP), at(KEEP)];
    const far = [at(INSTALL), at(KEEP), at(KEEP), at(KEEP), at(KEEP)];
    const gantt = buildPlanGantt({
      periods: spread([0, 600, 670, 1200, 2350]).map((date, i) => ({ name: `P${i + 1}`, date })),
      radars: [
        { label: "Equipo 1", color: COLORS[0]!, steps: far }, { label: "Equipo 2", color: COLORS[1]!, steps: near2 },
      ],
    });
    const r = await render(gantt);
    expect(new Set(side(r)).size).toBe(1);
    expect(side(r)[0]).toBeCloseTo(6, 1);
  });

  it("dos reubicaciones a 4 mm (un mes y medio): el hito baja al mínimo de 3,2 mm y quedan separados", async () => {
    const gantt = oneTeam([0, 1100, 1140, 1500, 2350],
      [at(INSTALL), at(RELOCATE), at(RELOCATE), at(KEEP), at(KEEP)]);
    const r = await render(gantt);
    for (const w of side(r)) expect(w).toBeCloseTo(3.2, 3);
    const marks = rowMarks(r).sort((a, b) => a.x0 - b.x0);
    marks.slice(1).forEach((m, k) => expect(m.x0, `hito ${k + 1}`).toBeGreaterThanOrEqual(marks[k]!.x1 - EPS));
  });

  it("sin dos hitos en una misma fila, o con todos a más de 9 mm, el hito mide lo de siempre (8 mm)", async () => {
    const lone = oneTeam([0, 1000, 2350], [at(INSTALL), at(KEEP), at(KEEP)]);
    const spaced = oneTeam([0, 600, 1200, 2350], [at(INSTALL), at(RELOCATE), at(RELOCATE), at(KEEP)]);
    for (const gantt of [lone, spaced]) for (const w of side(await render(gantt))) expect(w).toBeCloseTo(8, 3);
  });

  it("hitos de filas distintas en la misma foto no cuentan: no hay distancia entre filas", async () => {
    const gantt = ganttOf(EXAMPLE_NAMES, EXAMPLE_DATES, [lifeOf(0, 9), lifeOf(1, 9)]);
    for (const w of side(await render(gantt))) expect(w).toBeCloseTo(8, 3);
  });
});

describe("c5 · F10: lo que las pruebas no protegían (B3, W4, G5, R3, R7, W1, W3)", () => {
  /** Cuatro barras seguidas con hito en los dos extremos y el texto al límite: sobran 0,3 mm de espacio. */
  function tightGantt(): PlanReportGantt {
    const whereOf = (k: number): string => `E 1${NB}${k}91,3 · N 1${NB}200,0`;
    const rooms = [measure(whereOf(1), 10), measure(whereOf(2), 9), measure(whereOf(3), 12), measure(whereOf(4), 8)];
    const days = rooms.map((room) => Math.round((room + 0.3 + 2 + 8) * 10));
    const offsets = [0, ...days.reduce<number[]>((acc, d) => [...acc, (acc[acc.length - 1] ?? 0) + d], [])];
    const steps = withWhere([INSTALL, RELOCATE, RELOCATE, RELOCATE, RELOCATE, KEEP], (p) => whereOf(Math.min(p, 4)));
    return oneTeam([...offsets, 2350], steps);
  }

  it("B3: ningún texto de una barra toca un hito, ni con el texto al límite ni en el ejemplo ni con UTM", async () => {
    const utm = buildPlanGantt({
      periods: EXAMPLE_NAMES.map((name, i) => ({ name, date: EXAMPLE_DATES[i]! })),
      radars: [0, 1].map((k) => ({
        label: `Equipo ${k + 1}`, color: COLORS[k]!,
        steps: withWhere([INSTALL, KEEP, KEEP, KEEP, RELOCATE, KEEP, KEEP, KEEP, KEEP], UTM),
      })),
    });
    let texts = 0;
    for (const gantt of [tightGantt(), exampleGantt(), utm]) {
      const r = await render(gantt);
      const marks = rowMarks(r);
      expect(marks.length).toBeGreaterThan(0);
      for (const d of rowTexts(r).filter((x) => x.s.includes("·") || /^Posición/.test(x.s))) {
        texts++;
        for (const m of marks) expect(crosses(inkOf(d), m), `«${d.s}» y un hito en ${m.x0.toFixed(1)}`).toBe(false);
      }
    }
    expect(texts).toBeGreaterThan(6);
  });

  it("W4: cada hito se dibuja después de la barra que cruza", async () => {
    const lives: Spec[][] = [
      [INSTALL, KEEP, KEEP, KEEP, RELOCATE, KEEP, KEEP, PENDING, BAD],
      [INSTALL, KEEP, KEEP, RETIRE, OUT, INSTALL, KEEP, KEEP, KEEP],
    ];
    const r = await render(richGanttOf(EXAMPLE_NAMES, EXAMPLE_DATES, lives));
    const bars = barRects(r);
    let pairs = 0;
    for (const mark of rowMarks(r)) {
      const under = bars.filter((b) => b.x0 - EPS <= centerX(mark) && centerX(mark) <= b.x1 + EPS
        && Math.abs(centerY(b) - centerY(mark)) < 1);
      for (const bar of under) {
        pairs++;
        expect(r.shapes.indexOf(bar), `hito en ${centerX(mark).toFixed(1)}`).toBeLessThan(r.shapes.indexOf(mark));
      }
    }
    expect(pairs).toBeGreaterThan(5);
  });

  it("G5: con 8 equipos y dos niveles de rótulos la barra mide 5 mm y el hito 3,5 mm", async () => {
    const lives = Array.from({ length: 8 }, (_, k) => lifeOf(k, 9));
    const r = await render(richGanttOf(EXAMPLE_NAMES, EXAMPLE_DATES, lives));
    for (const h of bandHeights(r)) expect(h).toBeCloseTo((170 - 55) / 8, 3);
    for (const bar of barRects(r)) expect(bar.y1 - bar.y0).toBeCloseTo(5, 3);
    for (const d of rowDiamonds(r)) expect(d.x1 - d.x0).toBeCloseTo(3.5, 3);
  });

  it("R3: con 3 equipos y dos niveles (filas de 38,3 mm) el motivo es de 10 pt", async () => {
    const lives = Array.from({ length: 3 }, () => [INSTALL, KEEP, RELOCATE, KEEP, KEEP, KEEP, KEEP, KEEP, KEEP]);
    const r = await render(richGanttOf(EXAMPLE_NAMES, EXAMPLE_DATES, lives));
    for (const h of bandHeights(r)) expect(h).toBeCloseTo(115 / 3, 3);
    const reasons = r.gantt.filter((d) => d.s === "Se mina");
    expect(reasons).toHaveLength(3);
    for (const d of reasons) expect(d.size).toBe(10);
  });

  it("R7: con tres motivos en una fila, el de en medio se omite y el tercero se dibuja tras el primero", async () => {
    const steps = withWhere([INSTALL, KEEP, RELOCATE, RELOCATE, RELOCATE, KEEP], () => `E 1${NB}100,0 · N 1${NB}100,0`,
      ["Se mina", "Sin datos", "Se mina"]);
    // Los rombos van a 10 y a 22 mm del primero: el segundo choca con el primero y el tercero no.
    const gantt = oneTeam([0, 800, 1200, 1300, 1420, 2350], steps);
    const apart = (gantt.photos[3]!.at - gantt.photos[2]!.at) * (AXIS_X1 - AXIS_X0);
    expect(apart).toBeLessThan((measure("Se mina", 10) + measure("Sin datos", 10)) / 2 + 1.5);
    const { gantt: page } = await render(gantt);
    const drawn = page.filter((d) => ["Se mina", "Sin datos"].includes(d.s) && d.size === 10);
    expect(drawn.map((d) => d.s)).toEqual(["Se mina", "Se mina"]);
    const third = drawn[1]!;
    expect(third.left).toBeGreaterThanOrEqual(drawn[0]!.right + 1.5 - EPS);
    expect((third.left + third.right) / 2).toBeCloseTo(photoX(gantt, 4), 2);
  });

  it("W1: el nombre del equipo, aunque sea muy largo, termina antes del eje", async () => {
    const steps = withWhere([INSTALL, KEEP, KEEP], () => `E 1${NB}100,0 · N 1${NB}100,0`);
    for (const label of ["W".repeat(60), "Radar interferométrico del sector norte de la mina"]) {
      const { gantt: page } = await render(oneTeam([0, 1000, 2350], steps, label));
      const name = page.find((d) => d.size >= 8 && d.left < AXIS_X0 && d.y > 60 && d.s !== "Posición operativa"
        && d.left >= M + 4 - EPS)!;
      expect(name.right).toBeLessThanOrEqual(M + 4 + 25 + EPS);
      expect(name.right).toBeLessThan(AXIS_X0);
    }
  });

  it("W3: cada fila lleva su franja de color a la izquierda", async () => {
    const gantt = exampleGantt();
    const r = await render(gantt);
    const stripes = r.shapes.filter((s) => s.kind === "rect" && s.mode === "F" && near(s.x0, M + 0.8)
      && near(s.x1 - s.x0, 1.2));
    expect(stripes.map((s) => s.fill)).toEqual(gantt.rows.map((row) => row.color));
    stripes.forEach((s, k) => expect(centerY(s)).toBeCloseTo(rowCenter(r.gantt, k), 3));
  });
});

// ---- Commit 6: coordenadas en dos líneas, dónde en la última foto, aviso de lo omitido, años centrados y fondo ----

const LOCAL = (position: number): string => `E 1${NB}${position}00,0 · N 1${NB}${position}00,0`;
const UTM77 = (position: number): string => `E 1${NB}234${NB}5${position}7,8 · N 7${NB}654${NB}3${position}1,0`;
/** Lo que dice el aviso «En el gráfico no caben N motivos y M ubicaciones.»; ceros si la página no lo trae. */
function omittedNote(page: readonly Draw[]): { reasons: number; places: number; line: Draw | null } {
  const line = page.find((d) => d.s.startsWith("En el gráfico no cab")) ?? null;
  const count = (noun: RegExp): number => Number(noun.exec(line?.s ?? "")?.[1] ?? 0);
  return { reasons: count(/(\d+) motivos?/), places: count(/(\d+) ubicaci(?:ón|ones)/), line };
}
/** Una vida con el `where` de cada posición y el motivo de cada reubicación; la última foto puede reubicar. */
function livesWhere(lives: readonly (readonly Spec[])[], whereOf: (position: number) => string): PlanGanttStep[][] {
  return lives.map((life) => withWhere(life, whereOf));
}
function gridGantt(
  names: readonly string[], dates: readonly (string | null)[], steps: readonly (readonly PlanGanttStep[])[],
): PlanReportGantt {
  return buildPlanGantt({
    periods: names.map((name, i) => ({ name, date: dates[i] ?? null })),
    radars: steps.map((one, k) => ({ label: `Equipo ${k + 1}`, color: COLORS[k % COLORS.length]!, steps: one })),
  });
}
const EXAMPLE_PERIODS = [EXAMPLE_NAMES, EXAMPLE_DATES] as const;
const LINE = 1.15 * PT_MM;

describe("c6 · F2: coordenadas en dos líneas cuando no caben en una", () => {
  const life: Spec[] = [INSTALL, KEEP, KEEP, KEEP, RELOCATE, KEEP, KEEP, KEEP, KEEP];
  /** El mayor tamaño en que las dos líneas caben en el espacio dado y en el alto de la barra. */
  const bestTwoLines = (where: string, room: number, barH: number): number | undefined => {
    const [east, north] = where.split(" · ") as [string, string];
    return [12, 11, 10, 9, 8].find((size) => Math.max(measure(east, size), measure(north, size)) <= room
      && 2 * LINE * size <= barH - 1);
  };

  it("UTM 7+7, 2 equipos, barra de 1 año: «E …» arriba y «N …» abajo, centradas y dentro de la barra", async () => {
    const gantt = gridGantt(...EXAMPLE_PERIODS, livesWhere([life, life], UTM77));
    const room = (photoX(gantt, 4) - photoX(gantt, 0)) - 2 - 8;
    const where = UTM77(1);
    expect(measure(where, 8)).toBeGreaterThan(room);
    const size = bestTwoLines(where, room, BAR_HEIGHT)!;
    expect(size).toBeGreaterThanOrEqual(8);
    const { gantt: page } = await render(gantt, "gantt-legible-c6-dos-lineas");
    const [east, north] = where.split(" · ") as [string, string];
    const cy = rowCenter(page, 0);
    const up = page.find((d) => d.s === east && near(d.y, cy - LINE * size / 2 + 0.125 * size))!;
    const down = page.find((d) => d.s === north && near(d.y, cy + LINE * size / 2 + 0.125 * size))!;
    expect(up && down).toBeTruthy();
    expect([up.size, down.size]).toEqual([size, size]);
    const center = photoX(gantt, 0) + MARK / 2 + 1 + room / 2;
    expect((up.left + up.right) / 2).toBeCloseTo(center, 2);
    expect((down.left + down.right) / 2).toBeCloseTo(center, 2);
    expect(up.y - size * 0.72 * PT_MM).toBeGreaterThan(cy - BAR_HEIGHT / 2);
    expect(down.y + size * 0.21 * PT_MM).toBeLessThan(cy + BAR_HEIGHT / 2);
    expect(page.some((d) => d.s === where || d.s === "Posición 1")).toBe(false);
    expect(omittedNote(page).places).toBe(0);
    expectCleanPage(page);
  });

  it("si la línea entera cabe, aunque sea a 8 pt, no se parte: una línea antes que dos", async () => {
    const gantt = gridGantt(...EXAMPLE_PERIODS, livesWhere([life], UTM));
    const { gantt: page } = await render(gantt);
    expect(page.filter((d) => d.s === UTM(1))).toHaveLength(1);
    expect(page.some((d) => d.s === "E 341 178,9")).toBe(false);
  });

  it("con dos líneas tampoco cabe: cae a «Posición k» y el aviso cuenta la ubicación", async () => {
    const narrow = [INSTALL, RELOCATE, KEEP];
    const gantt = oneTeam([0, 200, 2350], withWhere(narrow, UTM77));
    const { gantt: page } = await render(gantt);
    expect(page.some((d) => d.s.startsWith("E 1") && !d.s.includes("·"))).toBe(false);
    expect(page.some((d) => d.s === "Posición 1")).toBe(false);
    expect(omittedNote(page).places).toBeGreaterThanOrEqual(1);
  });

  it("con barras bajas (8 equipos, 5 mm) las dos líneas no caben en alto: cae a «Posición k»", async () => {
    // Una barra de 30 mm deja 24,5 mm: las dos líneas de 8 pt (18 mm) cabrían de ancho, pero no de alto (6,5 > 4 mm).
    const steps = withWhere([INSTALL, RELOCATE, KEEP], UTM77);
    const gantt = buildPlanGantt({
      periods: spread([0, 300, 2350]).map((date, i) => ({ name: `P${i + 1}`, date })),
      radars: Array.from({ length: 8 }, (_, k) => ({ label: `Equipo ${k + 1}`, color: COLORS[k]!, steps })),
    });
    const { gantt: page } = await render(gantt);
    expect(2 * LINE * 8).toBeGreaterThan(5 - 1);
    expect(page.some((d) => d.s.startsWith("E 1 234") || d.s.startsWith("N 7 654"))).toBe(false);
    expect(page.filter((d) => d.s === "Posición 1" && d.size === 8)).toHaveLength(8);
    expect(omittedNote(page).places).toBe(8);
  });
});

describe("c6 · F3: dónde queda el equipo que se instala o reubica en la última foto", () => {
  const at = (where: string, spec: Spec, reason: string | null = null): PlanGanttStep =>
    ({ ...step(spec), where, reason });
  const lastRelocation = (): PlanReportGantt => gridGantt(...EXAMPLE_PERIODS, [
    [at(WHERE_A, INSTALL), ...Array.from({ length: 7 }, () => at(WHERE_A, KEEP)), at(WHERE_B, RELOCATE, "Se mina")],
    [at(WHERE_C, INSTALL), ...Array.from({ length: 8 }, () => at(WHERE_C, KEEP))],
  ]);

  it("la reubicación de la última foto dice el motivo y, en la línea siguiente, las coordenadas nuevas", async () => {
    const gantt = lastRelocation();
    const { gantt: page } = await render(gantt, "gantt-legible-c6-ultima-foto");
    const cy = rowCenter(page, 0);
    const base = cy + BAR_HEIGHT / 2 + 1.2 + 0.35 * 10;
    const reason = page.find((d) => d.s === "Se mina")!;
    const where = page.filter((d) => d.s === WHERE_B);
    expect(reason.y).toBeCloseTo(base, 5);
    expect(where).toHaveLength(1);
    expect(where[0]!.y).toBeCloseTo(base + LINE * 10, 5);
    expect([reason.size, where[0]!.size]).toEqual([10, 10]);
    expect(where[0]!.color).toBe("#343c49");
    expect(reason.right).toBeCloseTo(AXIS_X1, 2);
    expect(where[0]!.right).toBeCloseTo(AXIS_X1, 2);
    expect(omittedNote(page)).toMatchObject({ reasons: 0, places: 0 });
    expectCleanPage(page);
  });

  it("instalar en la última foto: las coordenadas van bajo el rombo, sin motivo, en la primera línea", async () => {
    const gantt = gridGantt(...EXAMPLE_PERIODS, [
      [step(OUT), ...Array.from({ length: 7 }, () => step(OUT)), at(WHERE_B, INSTALL)],
      [at(WHERE_C, INSTALL), ...Array.from({ length: 8 }, () => at(WHERE_C, KEEP))],
    ].map((one) => one.map((st) => ({ ...st, where: st.where ?? null }))));
    const { gantt: page } = await render(gantt);
    const cy = rowCenter(page, 0);
    const where = page.find((d) => d.s === WHERE_B)!;
    expect(where.y).toBeCloseTo(cy + BAR_HEIGHT / 2 + 1.2 + 0.35 * 10, 5);
    expect(where.right).toBeCloseTo(AXIS_X1, 2);
  });

  it("una reubicación que no está en la última foto no repite las coordenadas bajo el rombo", async () => {
    const { gantt: page } = await render(exampleGantt());
    expect(page.filter((d) => d.s === WHERE_B)).toHaveLength(1);
  });

  it("con 8 equipos (filas de 14 mm) no cabe: ni motivo ni coordenadas, y el aviso los cuenta", async () => {
    const keeps = Array.from({ length: 7 }, () => at(WHERE_A, KEEP));
    const one = [at(WHERE_A, INSTALL), ...keeps, at(WHERE_B, RELOCATE, "Se mina")];
    const gantt = gridGantt(...EXAMPLE_PERIODS, Array.from({ length: 8 }, () => one));
    const { gantt: page } = await render(gantt);
    expect(page.some((d) => d.s === "Se mina")).toBe(false);
    expect(page.filter((d) => d.s === WHERE_B)).toHaveLength(0);
    const note = omittedNote(page);
    expect(note.reasons).toBe(8);
    expect(note.places).toBe(8);
    expect(note.line!.s.startsWith("En el gráfico no caben 8 motivos y 8 ubicaciones.")).toBe(true);
    expectCleanPage(page);
  });
});

describe("c6 · F4: nada desaparece sin aviso, y el aviso cuenta lo mismo que se dejó de dibujar", () => {
  it("dos reubicaciones en trimestres seguidos: «En el gráfico no caben 1 motivo y 2 ubicaciones.»", async () => {
    const life2: Spec[] = [INSTALL, RELOCATE, RELOCATE, KEEP, KEEP, KEEP, KEEP, KEEP, KEEP];
    const gantt = gridGantt(...EXAMPLE_PERIODS, livesWhere([life2], (p) => `E 1${NB}${p}00,0 · N 1${NB}${p}00,0`));
    const { gantt: page } = await render(gantt, "gantt-legible-c6-trimestres");
    const note = omittedNote(page);
    expect(note.line!.s.startsWith("En el gráfico no caben 1 motivo y 2 ubicaciones.")).toBe(true);
    expect([note.reasons, note.places]).toEqual([1, 2]);
    expect(page.filter((d) => d.s === "Se mina")).toHaveLength(1);
    expectCleanPage(page);
  });

  it("el ejemplo real: nada omitido, con la remisión nueva y la leyenda «Reubicar (antes de esa fecha)»", async () => {
    const { gantt: page } = await render(exampleGantt());
    expect(page.some((d) => d.s.includes("no caben"))).toBe(false);
    const sign = page.find((d) => d.s === SIGN_PAGE)!;
    expect(sign).toBeTruthy();
    expect(page.some((d) => d.s === "Reubicar (antes de esa fecha)")).toBe(true);
    expect(page.some((d) => d.s === "Reubicar")).toBe(false);
    expect(page.some((d) => d.s.includes("con su motivo y sus coordenadas"))).toBe(false);
    expect(sign.y).toBeLessThan(170);
  });

  it("con aviso, el texto y la remisión van siempre en una línea, 6 mm bajo la leyenda, a 9 pt", async () => {
    const life2: Spec[] = [INSTALL, RELOCATE, RELOCATE, KEEP, KEEP, KEEP, KEEP, KEEP, KEEP];
    const gantt = gridGantt(...EXAMPLE_PERIODS, livesWhere([life2], () => `E 1${NB}100,0 · N 1${NB}100,0`));
    const { gantt: page } = await render(gantt);
    const note = omittedNote(page).line!;
    expect(note.size).toBe(9);
    expect(note.color).toBe("#343c49");
    expect(note.s.endsWith(SIGN_PAGE)).toBe(true);
    const legend = page.find((d) => d.s === "Posición operativa")!;
    expect(note.y).toBeCloseTo(legend.y + 6, 5);
    expect(page.filter((d) => d.s.includes(SIGN_PAGE))).toHaveLength(1);
    for (const d of page.filter((x) => !isFooter(x))) expect(d.y, `«${d.s}»`).toBeLessThanOrEqual(PAGE_LAST_Y);
  });

  it("el aviso cuenta lo mismo que no se dibujó, con 1 a 8 equipos y coordenadas locales o UTM", async () => {
    let withNotes = 0;
    for (const teams of [1, 2, 3, 4, 5, 8]) {
      for (const [whereOf, tag] of [[LOCAL, "local"], [UTM77, "utm"]] as const) {
        for (const [names, dates] of [EXAMPLE_PERIODS, [["A", "B", "C", "D", "E"], monthly(5)]] as const) {
          const n = names.length;
          const lives = Array.from({ length: teams }, (_, k) => lifeOfLast(k, n));
          const gantt = gridGantt(names, dates, livesWhere(lives, whereOf));
          const { gantt: page, shapes } = await render(gantt);
          const note = omittedNote(page);
          const real = notDrawn(page, shapes, gantt);
          const label = `${teams} equipos ${tag} ${n} períodos`;
          expect([note.reasons, note.places], label).toEqual([real.reasons, real.places]);
          if (note.line) withNotes++;
        }
      }
    }
    expect(withNotes).toBeGreaterThan(5);
  });
});

/** Como `lifeOf` pero la última foto reubica a los equipos pares: así hay hitos en la última foto. */
function lifeOfLast(k: number, count: number): Spec[] {
  const life = lifeOf(k, count);
  if (k % 2 === 0) life[count - 1] = RELOCATE;
  return life;
}

/**
 * Lo que la página dejó sin dibujar, contado desde lo dibujado y no desde el código: los motivos de reubicación que no
 * están bajo su rombo y las coordenadas (de una barra normal o de un hito en la última foto) que no están en la página.
 */
function notDrawn(
  page: readonly Draw[], shapes: readonly Shape[], gantt: PlanReportGantt,
): { reasons: number; places: number } {
  const bands = bandsOf(shapes);
  const rowH = bands[0]!.y1 - bands[0]!.y0;
  const top = Math.min(...bands.map((s) => s.y0));
  let reasons = 0;
  let places = 0;
  gantt.rows.forEach((row, k) => {
    const lo = top + k * rowH;
    const cy = lo + rowH / 2;
    const inRow = page.filter((d) => d.y > lo && d.y < lo + rowH && d.left >= AXIS_X0 - EPS);
    row.bars.forEach((bar, at) => {
      if (bar.where === null) return;
      // Un tramo tenue cuenta solo si es la primera barra de su posición: ahí debe decir sus coordenadas (G2).
      const first = !row.bars.slice(0, at).some((other) => other.position === bar.position);
      if (bar.muted && !first) return;
      const x0 = xOf(gantt.photos[bar.from]!.at);
      const x1 = xOf(gantt.photos[bar.to]!.at);
      const inside = inRow.filter((d) => d.left >= x0 - EPS && d.right <= x1 + EPS && d.y < cy + 7);
      const [east, north] = bar.where.split(" · ") as [string, string];
      const whole = inside.some((d) => d.s === bar.where || (bar.muted && d.s.endsWith(`· ${bar.where}`)));
      const split = inside.some((d) => d.s === east) && inside.some((d) => d.s === north);
      if (!whole && !split) places++;
    });
    const lastPhoto = gantt.photos.length - 1;
    const below = inRow.filter((d) => d.y > cy + 5);
    const wanted = row.milestones.filter((m) => m.kind === "relocate" && m.reason !== null);
    reasons += wanted.length - below.filter((d) => d.s === "Se mina").length;
    for (const m of row.milestones) {
      const lastWhere = m.photo === lastPhoto && m.where !== null && (m.kind === "install" || m.kind === "relocate");
      if (lastWhere && !below.some((d) => d.s === m.where)) places++;
    }
  });
  return { reasons, places };
}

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

describe("c6 · F8: cada texto bajo un rombo tiene su fondo para que la línea del período no lo cruce", () => {
  it("el motivo tiene un rectángulo del color de su fila (banda o blanco) con 0,6 mm de margen", async () => {
    const lives = [lifeOf(0, 9), lifeOf(1, 9), lifeOf(2, 9)];
    const { gantt: page, shapes } = await render(richGanttOf(EXAMPLE_NAMES, EXAMPLE_DATES, lives));
    const bands = bandsOf(shapes);
    const rowH = bands[0]!.y1 - bands[0]!.y0;
    const top = bands[0]!.y0;
    for (let row = 0; row < 3; row++) {
      const reason = page.find((d) => d.s === "Se mina" && d.y > top + row * rowH && d.y < top + (row + 1) * rowH)!;
      expect(reason, `fila ${row}`).toBeTruthy();
      const fill = row % 2 === 0 ? BAND_FILL : "255,255,255";
      const hit = shapes.find((x) => x.kind === "rect" && x.mode === "F" && x.fill === fill
        && near(x.x0, reason.left - 0.6) && near(x.x1, reason.right + 0.6)
        && near(x.y0, reason.y - 0.72 * reason.size * PT_MM - 0.6));
      expect(hit, `fila ${row}`).toBeTruthy();
    }
  });

  it("el fondo del motivo se dibuja después de la línea del período que cruza (la tapa)", async () => {
    const { gantt: page, shapes } = await render(exampleGantt());
    const reason = page.find((d) => d.s === "Se mina")!;
    const cx = (reason.left + reason.right) / 2;
    const line = shapes.findIndex((x) => x.kind === "line" && x.lineWidth === 0.15 && near(x.x0, cx));
    const back = shapes.findIndex((x) => x.kind === "rect" && x.mode === "F" && x.fill === BAND_FILL
      && x.x0 < cx && x.x1 > cx && x.x1 - x.x0 < 40);
    expect(line).toBeGreaterThanOrEqual(0);
    expect(back).toBeGreaterThan(line);
  });

  it("también lo lleva el texto de las coordenadas bajo el rombo de la última foto", async () => {
    const at = (where: string, spec: Spec, reason: string | null = null): PlanGanttStep =>
      ({ ...step(spec), where, reason });
    const gantt = gridGantt(...EXAMPLE_PERIODS, [
      [at(WHERE_A, INSTALL), ...Array.from({ length: 7 }, () => at(WHERE_A, KEEP)), at(WHERE_B, RELOCATE, "Se mina")],
    ]);
    const { gantt: page, shapes } = await render(gantt);
    const where = page.find((d) => d.s === WHERE_B)!;
    const hit = shapes.find((x) => x.kind === "rect" && x.mode === "F" && x.fill === BAND_FILL
      && near(x.x0, where.left - 0.6) && near(x.x1, where.right + 0.6));
    expect(hit).toBeTruthy();
  });
});

// ---- Commit 7: choques del texto de la última foto, tramo tenue contado, concordancia y año inicial ----

/** Los fondos de los textos bajo un rombo: rectángulos del color de la banda o blancos, más chicos que la hoja. */
const backsOf = (shapes: readonly Shape[]): Shape[] =>
  shapes.filter((x) => x.kind === "rect" && x.mode === "F" && (x.fill === BAND_FILL || x.fill === "255,255,255")
    && x.x1 - x.x0 < W - 2 * M - 1 && x.y1 - x.y0 < 10);
/** Ningún texto de las filas pisa a otro, y el fondo de un texto no tapa la tinta de otro (G1). */
function expectNoPisados(r: Rendered): void {
  const texts = rowTexts(r);
  texts.forEach((a, i) => {
    for (const b of texts.slice(i + 1)) expect(crosses(inkOf(a), inkOf(b)), `«${a.s}» pisa a «${b.s}»`).toBe(false);
  });
  for (const back of backsOf(r.shapes)) {
    const own = texts.filter((d) => near(d.left - 0.6, back.x0) && near(d.right + 0.6, back.x1));
    for (const d of texts) {
      if (own.includes(d)) continue;
      expect(crosses(back, inkOf(d)), `el fondo de ${own.map((o) => o.s).join(", ")} tapa «${d.s}»`).toBe(false);
    }
  }
}
const midOf = (d: Draw): number => (d.left + d.right) / 2;
const noWhere = (steps: readonly PlanGanttStep[]): PlanGanttStep[] => steps.map((st) => ({ ...st, where: null }));

describe("c7 · G1: las coordenadas de la última foto no pisan ningún texto ni le tapan su fondo", () => {
  const names = ["Actual", "Año 1", "Año 2", "T1", "T2"];
  const dates = ["2026-12-01", "2027-12-01", "2028-12-01", "2029-03-01", "2029-06-01"];
  const reinstall = (): PlanReportGantt => gridGantt(names, dates, [
    withWhere([INSTALL, KEEP, KEEP, KEEP, KEEP], LOCAL),
    withWhere([INSTALL, KEEP, RELOCATE, RETIRE, INSTALL], LOCAL, ["Cubierta por relleno"]),
  ]);

  it("N-1: reubicar, retirar y reinstalar al final: el motivo queda entero y las coordenadas se cuentan", async () => {
    const r = await render(reinstall(), "gantt-legible-c7-n1");
    expect(r.gantt.filter((d) => d.s === "Cubierta por relleno")).toHaveLength(1);
    expect(r.gantt.some((d) => d.s === LOCAL(3))).toBe(false);
    const note = omittedNote(r.gantt);
    expect([note.reasons, note.places]).toEqual([0, 1]);
    expect(note.line!.s).toBe(`En el gráfico no cabe 1 ubicación. ${SIGN_PAGE}`);
    expectNoPisados(r);
    expectCleanPage(r.gantt);
  });

  it("el motivo omitido por choque no sube las coordenadas: van en la segunda línea", async () => {
    const steps = withWhere([INSTALL, KEEP, RELOCATE, RELOCATE], LOCAL, ["Se mina", "Se mina"]);
    const r = await render(oneTeam([0, 1000, 2200, 2350], steps), "gantt-legible-c7-motivo-omitido");
    expect(r.gantt.filter((d) => d.s === "Se mina")).toHaveLength(1);
    const where = r.gantt.filter((d) => d.s === LOCAL(3));
    expect(where).toHaveLength(1);
    const cy = rowCenter(r.gantt, 0);
    expect(where[0]!.y).toBeCloseTo(cy + BAR_HEIGHT / 2 + 1.2 + 0.35 * 10 + LINE * 10, 5);
    expect(omittedNote(r.gantt).reasons).toBe(1);
    expectNoPisados(r);
  });

  it("dos reubicaciones al final, la última en la última foto: gana la anterior y se cuenta el otro", async () => {
    const steps = withWhere([INSTALL, KEEP, RELOCATE, RELOCATE], LOCAL, ["Se mina", "Sin datos del terreno"]);
    const r = await render(oneTeam([0, 1000, 2200, 2350], steps));
    expect(r.gantt.some((d) => d.s === "Sin datos del terreno")).toBe(false);
    expect(omittedNote(r.gantt).reasons).toBe(1);
    expectNoPisados(r);
  });
});

describe("c7 · G2: el tramo tenue que es la primera barra de su posición y no dijo sus coordenadas se cuenta", () => {
  const bad = (where: string, milestone: PlanGanttMilestoneKind | null): PlanGanttStep =>
    ({ installed: true, operational: false, milestone, where, statusText: "Minada", reason: null });
  const good = (where: string, milestone: PlanGanttMilestoneKind | null, reason: string | null = null): PlanGanttStep =>
    ({ installed: true, operational: true, milestone, where, statusText: null, reason });

  it("instalar en una posición que ya no sirve, con la barra corta: dice «Minada» y el aviso la cuenta", async () => {
    const steps = [bad(LOCAL(1), "install"), good(LOCAL(2), "relocate", "Se mina"), good(LOCAL(2), null)];
    const r = await render(oneTeam([0, 300, 2350], steps), "gantt-legible-c7-tenue-corto");
    expect(r.gantt.some((d) => d.s === "Minada")).toBe(true);
    expect(r.gantt.some((d) => d.s.includes(LOCAL(1)))).toBe(false);
    expect(omittedNote(r.gantt)).toMatchObject({ reasons: 0, places: 1 });
    expect(omittedNote(r.gantt).line!.s).toBe(`En el gráfico no cabe 1 ubicación. ${SIGN_PAGE}`);
    expect(notDrawn(r.gantt, r.shapes, oneTeam([0, 300, 2350], steps))).toEqual({ reasons: 0, places: 1 });
  });

  it("con la barra ancha, «Minada · E … · N …» cabe y no hay aviso", async () => {
    const steps = [bad(LOCAL(1), "install"), good(LOCAL(2), "relocate", "Se mina"), good(LOCAL(2), null)];
    const r = await render(oneTeam([0, 1500, 2350], steps));
    expect(r.gantt.some((d) => d.s === `Minada · ${LOCAL(1)}`)).toBe(true);
    expect(omittedNote(r.gantt).line).toBeNull();
  });

  it("un tramo tenue que no es el primero de su posición dice solo el estado y no se cuenta", async () => {
    const steps = [good(LOCAL(1), "install"), bad(LOCAL(1), null), bad(LOCAL(1), null)];
    const gantt = oneTeam([0, 2000, 2350], steps);
    const r = await render(gantt);
    expect(gantt.rows[0]!.bars.map((b) => [b.muted, b.position])).toEqual([[false, 1], [true, 1]]);
    expect(r.gantt.some((d) => d.s === "Minada")).toBe(true);
    expect(r.gantt.filter((d) => d.s.includes(LOCAL(1)))).toHaveLength(1);
    expect(omittedNote(r.gantt).line).toBeNull();
  });

  it("una barra tenue corta, sin estado ni coordenadas, también se cuenta", async () => {
    const steps = [bad(LOCAL(1), "install"), good(LOCAL(2), "relocate", "Se mina"), good(LOCAL(2), null)]
      .map((st, i) => (i === 0 ? { ...st, statusText: null } : st));
    const gantt = oneTeam([0, 100, 2350], steps);
    const r = await render(gantt);
    expect(omittedNote(r.gantt).places).toBe(1);
    expect(notDrawn(r.gantt, r.shapes, gantt).places).toBe(1);
  });
});

describe("c7 · G3: el verbo concuerda: «cabe» con una sola parte de conteo 1 y «caben» en los demás casos", () => {
  const noteOf = async (gantt: PlanReportGantt): Promise<string> => {
    const { gantt: page } = await render(gantt);
    return omittedNote(page).line!.s;
  };
  const reasons = (spread: readonly number[], specs: readonly Spec[]): PlanReportGantt =>
    oneTeam(spread, noWhere(withWhere(specs, LOCAL)));

  it("1 motivo: «En el gráfico no cabe 1 motivo.»", async () => {
    const gantt = reasons([0, 1000, 1030, 2350], [INSTALL, RELOCATE, RELOCATE, KEEP]);
    expect(await noteOf(gantt)).toBe(`En el gráfico no cabe 1 motivo. ${SIGN_PAGE}`);
  });

  it("1 ubicación: «En el gráfico no cabe 1 ubicación.»", async () => {
    const gantt = oneTeam([0, 100, 2350], withWhere([INSTALL, RELOCATE, KEEP], LOCAL));
    expect(await noteOf(gantt)).toBe(`En el gráfico no cabe 1 ubicación. ${SIGN_PAGE}`);
  });

  it("2 motivos: «En el gráfico no caben 2 motivos.»", async () => {
    const gantt = reasons([0, 1000, 1030, 1060, 2350], [INSTALL, RELOCATE, RELOCATE, RELOCATE, KEEP]);
    expect(await noteOf(gantt)).toBe(`En el gráfico no caben 2 motivos. ${SIGN_PAGE}`);
  });

  it("1 motivo y 1 ubicación: «En el gráfico no caben 1 motivo y 1 ubicación.»", async () => {
    const placed = withWhere([INSTALL, RELOCATE, RELOCATE, KEEP], LOCAL);
    const steps = placed.map((st, i) => (i === 0 ? st : { ...st, where: null }));
    const gantt = oneTeam([0, 100, 130, 2350], steps);
    expect(await noteOf(gantt)).toBe(`En el gráfico no caben 1 motivo y 1 ubicación. ${SIGN_PAGE}`);
  });
});

describe("c7 · G4: el aviso va siempre en una línea", () => {
  it("con 999 motivos y 999 ubicaciones, el aviso y la remisión caben en una línea de 273 mm", () => {
    const whole = `En el gráfico no caben 999 motivos y 999 ubicaciones. ${SIGN_PAGE}`;
    expect(measure(whole, 9)).toBeLessThan(W - 2 * M);
    expect(measure(whole, 9)).toBeGreaterThan(200);
  });

  it("con 8 equipos y 10 períodos el aviso sigue en una línea, dentro de la hoja y de y = 192", async () => {
    const lives = Array.from({ length: 8 }, (_, k) => lifeOfLast(k, 10));
    const gantt = gridGantt(Array.from({ length: 10 }, (_, i) => `P${i + 1}`), monthly(10), livesWhere(lives, UTM77));
    const { gantt: page } = await render(gantt);
    const note = omittedNote(page);
    expect(note.reasons + note.places).toBeGreaterThan(0);
    const line = note.line!;
    expect(line.s.endsWith(SIGN_PAGE)).toBe(true);
    expect(line.left).toBeGreaterThanOrEqual(M - EPS);
    expect(line.right).toBeLessThanOrEqual(W - M + EPS);
    expect(line.y).toBeLessThanOrEqual(PAGE_LAST_Y);
    expect(page.filter((d) => d.s.includes(SIGN_PAGE))).toHaveLength(1);
  });
});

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

describe("c7 · G6: el fondo va antes que su texto, y las dos líneas de UTM 6+7 caben en la barra", () => {
  it("C25: el fondo del motivo y el de las coordenadas se dibujan antes que su texto", async () => {
    const at = (where: string, spec: Spec, reason: string | null = null): PlanGanttStep =>
      ({ ...step(spec), where, reason });
    const gantt = gridGantt(...EXAMPLE_PERIODS, [
      [at(WHERE_A, INSTALL), ...Array.from({ length: 7 }, () => at(WHERE_A, KEEP)), at(WHERE_B, RELOCATE, "Se mina")],
    ]);
    const { gantt: page, shapes } = await render(gantt);
    for (const text of [page.find((d) => d.s === "Se mina")!, page.find((d) => d.s === WHERE_B)!]) {
      const back = shapes.find((x) => x.kind === "rect" && x.mode === "F" && x.fill === BAND_FILL
        && near(x.x0, text.left - 0.6) && near(x.x1, text.right + 0.6))!;
      expect(back, text.s).toBeTruthy();
      expect(back.seq, text.s).toBeLessThan(text.seq);
    }
  });

  it("C6: con UTM 6+7 («N» es la más ancha) las dos líneas caben en la barra y no tocan sus hitos", async () => {
    const [east, north] = UTM(1).split(" · ") as [string, string];
    expect(measure(north, 10)).toBeGreaterThan(measure(east, 10) + 3);
    // Que quepa «E …» a 10 pt pero no «N …»: la barra deja 0,5 mm menos de lo que pide la más ancha.
    const room = twoLinesWidth(UTM(1), 10) - 0.5;
    const days = Math.ceil((room + 2 + MARK) * 10);
    const gantt = oneTeam([0, days, 2350], withWhere([INSTALL, RELOCATE, KEEP], UTM));
    expect(measure(UTM(1), 8)).toBeGreaterThan(room);
    const { gantt: page } = await render(gantt, "gantt-legible-c7-utm67");
    const up = page.find((d) => d.s === east)!;
    const down = page.find((d) => d.s === north)!;
    expect(up && down).toBeTruthy();
    expect(up.size).toBeLessThan(10);
    expect(up.size).toBe(down.size);
    for (const d of [up, down]) {
      expect(d.left, d.s).toBeGreaterThanOrEqual(photoX(gantt, 0) + MARK / 2 + 1 - EPS);
      expect(d.right, d.s).toBeLessThanOrEqual(photoX(gantt, 1) - MARK / 2 - 1 + EPS);
    }
    expect(omittedNote(page).places).toBe(0);
  });
});

// ---- Barrido de seguridad ----

describe("barrido: 1 a 8 equipos con 2, 5 y 10 períodos, con y sin fechas, con coordenadas locales y UTM", () => {
  for (const teams of [1, 2, 3, 4, 5, 8]) {
    for (const count of [2, 5, 10]) {
      for (const dated of [true, false]) {
        for (const [whereOf, tag] of [[LOCAL, "locales"], [UTM77, "UTM"]] as const) {
          it(`${teams} equipos × ${count} períodos ${dated ? "con" : "sin"} fechas, coordenadas ${tag}`, async () => {
            const names = Array.from({ length: count }, (_, i) => (i % 2 ? `Etapa ${i + 1} de avance` : `P${i + 1}`));
            const lives = Array.from({ length: teams }, (_, k) => lifeOfLast(k, count));
            const gantt = gridGantt(names, dated ? monthly(count) : [], livesWhere(lives, whereOf));
            const r = await render(gantt);
            expectCleanPage(r.gantt);
            expectNoPisados(r);
            expectNoOverlapInMargins(r.gantt);
            const body = r.gantt.filter((x) => !isFooter(x));
            for (const d of body) expect(d.y, `«${d.s}»`).toBeLessThanOrEqual(PAGE_LAST_Y);
            for (const shape of r.shapes.filter((x) => x.y0 < 195)) expect(shape.y1).toBeLessThanOrEqual(PAGE_LAST_Y);
            expect(r.gantt.filter((d) => d.s === SIGN_PAGE || d.s.endsWith(SIGN_PAGE))).toHaveLength(1);
            expect(gapViolations(r.gantt)).toEqual([]);
            expectNoteCounts(r.gantt, gantt);
            for (const bar of barRects(r)) expect(bar.y1 - bar.y0).toBeLessThanOrEqual(13 + EPS);
            for (const h of bandHeights(r)) expect(h).toBeLessThanOrEqual(45 + EPS);
            const note = omittedNote(r.gantt);
            const real = notDrawn(r.gantt, r.shapes, gantt);
            expect([note.reasons, note.places]).toEqual([real.reasons, real.places]);
          });
        }
      }
    }
  }
});
