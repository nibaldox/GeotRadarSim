/**
 * Página «Carta Gantt de los equipos» del PDF del plan (DESIGN §5, §6 y §8.1): posición en el documento, tamaño de
 * letra, márgenes, solapes y casos extremos. El PDF se arma con modelos sintéticos y jsPDF registra cada `text()`.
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

interface Draw {
  readonly s: string;
  readonly left: number;
  readonly right: number;
  readonly y: number;
  readonly size: number;
  readonly page: number;
}
const captured = vi.hoisted(() => ({ draws: [] as Draw[] }));
vi.mock("jspdf", async (importOriginal) => {
  const real = await importOriginal<typeof import("jspdf")>();
  const Capturing = function (this: unknown, ...args: ConstructorParameters<typeof real.jsPDF>) {
    const doc = new real.jsPDF(...args);
    const original = doc.text.bind(doc) as (...a: unknown[]) => unknown;
    (doc as unknown as { text: (...a: unknown[]) => unknown }).text = (...a: unknown[]) => {
      const first = a[0];
      const x = Number(a[1]);
      const y = Number(a[2]);
      for (const piece of Array.isArray(first) ? first : [first]) {
        if (typeof piece !== "string") continue;
        const width = doc.getTextWidth(piece);
        const page = doc.getCurrentPageInfo().pageNumber;
        captured.draws.push({ s: piece, left: x, right: x + width, y, size: doc.getFontSize(), page });
      }
      return original(...a);
    };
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
const long = (n: number, fill = "Etapa de avance minero "): string => fill.repeat(n).slice(0, 60);

interface Rendered {
  readonly draws: Draw[];
  readonly gantt: Draw[];
  readonly text: string;
}

async function pdfText(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let result = "";
  for (let i = 0; i < bytes.length; i += 32768) result += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return result;
}

/** El contenido gráfico de una página (jsPDF sin comprimir escribe un `stream` por página, en orden). */
function pageContent(text: string, page: number): string {
  const streams = [...text.matchAll(/stream\n([\s\S]*?)\nendstream/g)].map((m) => m[1]!);
  return streams[page - 1]!;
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
  const blob = generatePlanReportPdf(modelFor(gantt), { render: raster });
  const draws = [...captured.draws];
  if (evidence) await writeEvidence(evidence, blob);
  return { draws, gantt: draws.filter((d) => d.page === 2), text: await pdfText(blob) };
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
    const dates = ["2026-12-01", "2026-12-02", "2027-12-01"];
    const { gantt: page } = await render(ganttOf(["A", "B", "C"], dates, [[INSTALL, KEEP, KEEP]]));
    const inside = page.filter((d) => /^Posición \d+$/.test(d.s));
    // El tramo de un día mide menos de 2 mm: su texto no se dibuja; el largo sí lleva «Posición 1».
    expect(inside).toHaveLength(1);
    expect(inside[0]!.left).toBeGreaterThan(AXIS_X0);
    expect(inside[0]!.right).toBeLessThan(AXIS_X1);
  });
});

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

  it("las muestras de la leyenda usan el gris neutro #4b5563, no el azul #406b98", async () => {
    const { text } = await render(ganttOf(["A", "B", "C"], monthly(3), [[INSTALL, PENDING, BAD]]));
    const content = pageContent(text, 2);
    // Barra normal, barra tenue y rombo de «Instalar» en gris; el color del equipo rojo va en las barras y el rombo.
    expect((content.match(/0\.29 0\.33 0\.39 rg/g) ?? []).length).toBe(3);
    expect(content).not.toMatch(/0\.25 0\.42 0\.6 rg/);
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
