/**
 * Página «Carta Gantt de los equipos» del PDF del plan (DESIGN §5, §6 y §8.1): posición en el documento, tamaño de
 * letra, márgenes, solapes y casos extremos. El PDF se arma con modelos sintéticos y jsPDF registra cada `text()`.
 *
 * También se capturan las formas (rectángulos, líneas, rombos y triángulos) con su relleno, su trazo y su opacidad,
 * para afirmar dónde se dibuja cada barra, cada hito y cada año.
 *
 * Con `GANTT_PDF_DIR` el test escribe los PDF de los casos grandes en esa carpeta (evidencia visual).
 */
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
}
const captured = vi.hoisted(() => ({ draws: [] as Draw[], shapes: [] as Shape[] }));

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
        lineWidth: state.lineWidth,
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
          s: piece, left: Number(x), right: Number(x) + doc.getTextWidth(piece), y: Number(y), size: doc.getFontSize(),
          page: page(), color: state.text,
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
const LEGEND = ["Posición operativa", "Posición que ya no sirve", "Instalar", "Reubicar", "Retirar",
  "Falta planificar la reubicación"];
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
    const names = EXAMPLE_NAMES.map((name) => page.find((d) => d.s === name && d.size === 9)!);
    expect(new Set(names.map((d) => d.y)).size).toBe(2);
    const levels = names.map((d) => d.y);
    for (let i = 2; i < levels.length; i++) expect(levels[i]).toBe(levels[i - 2]);
    expect(levels[0]).not.toBe(levels[1]);
  });

  it("el primer rótulo se alinea a la izquierda de su foto y el último a la derecha de la suya", async () => {
    const { gantt: page } = await render(gantt);
    const first = page.find((d) => d.s === "Actual" && d.size === 9)!;
    const last = page.find((d) => d.s === "Año 5" && d.size === 9)!;
    expect(first.left).toBeCloseTo(AXIS_X0, 1);
    expect(last.right).toBeCloseTo(AXIS_X1, 1);
  });

  it("el rótulo de la foto de T1 está centrado en su fecha, a escala de tiempo", async () => {
    const { gantt: page } = await render(gantt);
    const t1 = page.find((d) => d.s === "T1" && d.size === 9)!;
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
    // Dos filas de 14 mm bajo dos niveles de rótulos: las filas terminan en 53 + 28 = 81.
    expect(legendY(page)).toBeCloseTo(81 + 11, 5);
  });

  it("sin etiquetas de año va 7 mm bajo las filas", async () => {
    const { gantt: page } = await render(ganttOf(["A", "B", "C"], [], [lifeOf(0, 3), lifeOf(1, 3)]));
    const rowsBottom = lastRowY(page, "Equipo 2") - 1.2 + 7;
    expect(page.some((d) => /^20\d\d$/.test(d.s))).toBe(false);
    expect(legendY(page)).toBeCloseTo(rowsBottom + 7, 5);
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
    const years = page.filter((d) => /^20\d\d$/.test(d.s));
    expect(years.length).toBeGreaterThan(5);
    expect(years.length).toBeLessThan(60);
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
const BAR_HEIGHT = 5;
const MARK = 3.2;

const near = (a: number, b: number): boolean => Math.abs(a - b) < EPS;
const centerX = (shape: Shape): number => (shape.x0 + shape.x1) / 2;
const centerY = (shape: Shape): number => (shape.y0 + shape.y1) / 2;
/** El centro vertical de la fila `k`: el rótulo «Equipo n» va 1,2 mm bajo él. */
const rowCenter = (page: readonly Draw[], k: number): number => page.find((d) => d.s === `Equipo ${k + 1}`)!.y - 1.2;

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
    const top = rowCenter(r.gantt, 0) - 7;
    const bottom = rowCenter(r.gantt, gantt.rows.length - 1) + 7;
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
      expect(near((label.left + label.right) / 2, xOf(year.at)), `etiqueta de ${year.label}`).toBe(true);
    }
  });
});

describe("el año se dibuja siempre; solo se omite la etiqueta que se pisaría", () => {
  it("en un eje de 60 años cada 1 de enero tiene su línea y las etiquetas son menos", async () => {
    const gantt = ganttOf(["Actual", "Año 60"], ["2026-12-01", "2086-12-01"], [[INSTALL, KEEP]]);
    const r = await render(gantt);
    const photoXs = gantt.photos.map((p) => xOf(p.at));
    const vertical = r.shapes.filter((s) => s.kind === "line" && s.lineWidth === 0.15 && near(s.x0, s.x1));
    const yearLines = vertical.filter((s) => photoXs.every((x) => !near(s.x0, x)));
    expect(gantt.years).toHaveLength(60);
    expect(yearLines).toHaveLength(60);
    const labels = r.gantt.filter((d) => /^20\d\d$/.test(d.s));
    expect(labels.length).toBeGreaterThan(5);
    expect(labels.length).toBeLessThan(60);
    expect(r.gantt.find((d) => d.s === "Posición operativa")!.y).toBeGreaterThan(0);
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

describe("el texto de «Posición k» tiene el mayor contraste posible sobre su barra", () => {
  /** Los 8 colores de equipo de un plan y dos oscuros, que van en otro dibujo (un plan admite 8 equipos). */
  const DARK = ["#008877", "#777700"];
  const PALETTE = [...COLORS, ...DARK];

  async function barTexts(): Promise<Map<string, Draw[]>> {
    const byColor = new Map<string, Draw[]>();
    for (const [colors, evidence] of [[COLORS, "b4-contraste"], [DARK, undefined]] as const) {
      const names = ["Actual", "Año 1", "Año 2", "Año 3"];
      const lives: Spec[][] = colors.map(() => [INSTALL, PENDING, BAD, BAD]);
      const gantt = buildPlanGantt({
        periods: names.map((name) => ({ name, date: null })),
        radars: lives.map((life, k) => ({ label: `Equipo ${k + 1}`, color: colors[k]!, steps: life.map(step) })),
      });
      const { gantt: page } = await render(gantt, evidence);
      colors.forEach((color, k) => {
        const cy = rowCenter(page, k);
        const texts = page.filter((d) => /^Posición \d+$/.test(d.s) && near(d.y, cy + 1));
        byColor.set(color, texts.sort((a, b) => a.left - b.left));
      });
    }
    return byColor;
  }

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

const NAME_YS = [36.5, 45.5];
const DATE_YS = [40.5, 49.5];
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

  it("una fecha que no cabe entera no se dibuja, aunque su nombre sí", async () => {
    const names = ["Actual", "Mes 1", "Mes 2", "Mes 3", "Año 1", "Año 5"];
    const dates = [0, 61, 122, 183].map((d) => plusDays("2026-12-01", d)).concat(["2027-12-01", "2031-12-01"]);
    const gantt = ganttOf(names, dates, [lifeOf(0, 6)]);
    const { gantt: page } = await render(gantt);
    expectCleanPage(page);
    expectWholeOrAbsent(page, gantt);
    // «2 abr 2027» no cabe entera (sin año quedaría «2 abr…»): no se dibuja. La del primer período se extiende.
    expect(namesDrawn(page)).toEqual(names);
    expect(datesDrawn(page)).toEqual(["1 dic 2026", "31 ene 2027", "2 jun 2027", "1 dic 2027", "1 dic 2031"]);
    expect(expectOmittedNote(page, gantt)).toBe(0);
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

/** Cada rótulo de foto del ejemplo real, como lo dibuja `2fcd47d`: [texto, izquierda, derecha, y, tamaño]. */
const EXAMPLE_LABEL_BOXES: readonly (readonly [string, number, number, number, number])[] = [
  ["Actual", 46, 55.652, 36.5, 9], ["1 dic 2026", 46, 58.926, 40.5, 8], ["T1", 55.741, 59.424, 45.5, 9],
  ["1 mar 2027", 50.499, 64.666, 49.5, 8], ["T2", 67.581, 71.264, 36.5, 9], ["1 jun 2027", 62.889, 75.956, 40.5, 8],
  ["T3", 79.421, 83.104, 45.5, 9], ["1 sep 2027", 74.334, 88.191, 49.5, 8], ["Año 1", 88.577, 97.372, 36.5, 9],
  ["1 dic 2027", 86.511, 99.437, 40.5, 8], ["Año 2", 135.68, 144.475, 45.5, 9],
  ["1 dic 2028", 133.614, 146.54, 49.5, 8], ["Año 3", 182.654, 191.449, 36.5, 9],
  ["1 dic 2029", 180.589, 193.514, 40.5, 8], ["Año 4", 229.628, 238.423, 45.5, 9],
  ["1 dic 2030", 227.563, 240.489, 49.5, 8], ["Año 5", 272.205, 281, 36.5, 9], ["1 dic 2031", 268.074, 281, 40.5, 8],
];
const labelBoxes = (page: readonly Draw[]) => page
  .filter((d) => d.y > 33 && d.y < 53 && d.size < 10 && d.s !== "Equipo 1")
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
  it("ejemplo real: las cajas de los 9 rótulos están donde las dibujaba 2fcd47d (nada se mueve)", async () => {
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
    expect(expectOmittedNote(page, gantt)).toBe(9 - drawn.length);
    const actual = page.find((d) => d.s === "Actual" && d.size === 9)!;
    // Como no cabe a la derecha de su foto, se extiende sobre la columna de nombres de equipo, sin pasar de M.
    expect(actual.left).toBeGreaterThanOrEqual(M - EPS);
    expect(actual.left).toBeLessThan(AXIS_X0);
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
    expect(expectOmittedNote(page, gantt)).toBe(8 - namesDrawn(page).length);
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
    expectOmittedNote(page, gantt);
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
