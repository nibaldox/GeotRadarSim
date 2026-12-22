/**
 * B2 · riesgo por par en el informe para reunión. Mallas construidas en el test (sin topografías reales). El nivel de
 * cada par sale de `assessInterference`; el PDF solo lo escribe, y un espía de `doc.text` registra cada cadena con su
 * página, posición, tamaño y ancho medido.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const control = vi.hoisted(() => ({ drawn: [] as Drawn[], assessCalls: [] as unknown[][] }));
interface Drawn { page: number; text: string; x: number; y: number; width: number; size: number; style: string }

vi.mock("jspdf", async (importOriginal) => {
  const original = await importOriginal<typeof import("jspdf")>();
  class SpyDoc extends original.jsPDF {
    constructor(...args: ConstructorParameters<typeof original.jsPDF>) {
      super(...args);
      const draw = this.text.bind(this) as (...a: unknown[]) => unknown;
      const self = this as unknown as import("jspdf").jsPDF;
      (this as unknown as { text: (...a: unknown[]) => unknown }).text = (...a: unknown[]): unknown => {
        const [value, x, y] = a as [string | string[], number, number];
        const lines = Array.isArray(value) ? value : [value];
        control.drawn.push({
          page: self.getCurrentPageInfo().pageNumber, text: lines.join("\n"), x, y,
          width: Math.max(...lines.map((line) => self.getTextWidth(line))), size: self.getFontSize(),
          style: self.getFont().fontStyle,
        });
        return draw(...a);
      };
    }
  }
  return { ...original, jsPDF: SpyDoc, default: SpyDoc };
});
vi.mock("../utils/interference", async (importOriginal) => {
  const original = await importOriginal<typeof import("../utils/interference")>();
  return {
    ...original,
    assessInterference: (...args: Parameters<typeof original.assessInterference>) => {
      control.assessCalls.push(args);
      return original.assessInterference(...args);
    },
  };
});

import { LOSCellState } from "../types/api";
import type { AnalysisRadarBeam, AnalysisSnapshot, LOSResponse } from "../types/api";
import { mergeResults, useAnalysisStore } from "../store/analysisStore";
import type { DeployedRadar } from "../store/analysisStore";
import { assessInterference } from "../utils/interference";
import type {
  InterferenceAssessment, InterferenceLevel, InterferencePair, InterferenceRadarInput,
} from "../utils/interference";
import { formatInterferenceDistance, interferenceLevelCsv, interferenceLevelLabel } from "../utils/interferenceText";
import { generateCSVBlob } from "../services/exportEngine";
import { reportFixture1, reportFixture2, reportFixture3 } from "./fixtures";
import { buildReportModel } from "./reportModel";
import type { ReportInputs } from "./reportModel";
import { generateManagementReportPdf } from "./reportPdf";
import type { ReportInterference, ReportModel, ReportRaster } from "./types";

const ROWS = 20;
const COLS = 20;
const RES = 10;
const SIZE = ROWS * COLS;
const RIGHT_EDGE_MM = 285;
const BLOCK_X = 200;
const BLOCK_LIMIT_Y = 195;
const FOOTER_LINE_Y = 198;
const TITLE = "Riesgo de interferencia";
const KEY = { terrain_id: "t-b2-report", epoch: 1 };
const NO_OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };

// ─── Mundo sintético: meseta a 100 m con una cresta de 160 m en la columna 10 ───────────────────────────────

function terrainGrid(): number[][] {
  return Array.from({ length: ROWS }, () => Array.from({ length: COLS }, (_, col) => (col === 10 ? 160 : 100)));
}

function beam(band: AnalysisRadarBeam["band"], range: AnalysisRadarBeam["azimuthRangeDeg"] = null): AnalysisRadarBeam {
  return { band, azimuthRangeDeg: range, elevationMinDeg: -90, elevationMaxDeg: 90 };
}

interface Spec { x: number; y: number; beam: AnalysisRadarBeam | undefined; from: number; to: number }

const SPECS: readonly Spec[] = [
  { x: 30, y: 50, beam: beam("X"), from: 0, to: 12 },
  { x: 170, y: 50, beam: beam("X"), from: 8, to: 19 },
  { x: 30, y: 150, beam: beam("X"), from: 0, to: 19 },
  { x: 60, y: 150, beam: beam("X", [100, 170]), from: 0, to: 19 },
  { x: 60, y: 100, beam: beam("X", [0, 10]), from: 0, to: 19 },
  { x: 80, y: 70, beam: beam("X", [0, 10]), from: 0, to: 19 },
  { x: 30, y: 20, beam: beam("Ku"), from: 0, to: 19 },
  { x: 150, y: 120, beam: undefined, from: 0, to: 19 },
];

function cellStatesFor(spec: Spec): Uint8Array {
  const states = new Uint8Array(SIZE).fill(LOSCellState.OUT_OF_RANGE);
  for (let row = 0; row < ROWS; row++) {
    for (let col = spec.from; col <= spec.to; col++) states[row * COLS + col] = LOSCellState.VISIBLE;
  }
  return states;
}

const labelsFor = (count: number): string[] => Array.from({ length: count }, (_, i) => `Radar ${i + 1}`);

function oracleInputs(specs: readonly Spec[]): InterferenceRadarInput[] {
  return specs.map((spec, index) => ({
    key: `a-${index + 1}`, position: { x: spec.x, y: spec.y, z: 106 }, beam: spec.beam ?? null,
    cellStates: cellStatesFor(spec),
  }));
}

function oracle(specs: readonly Spec[]): InterferenceAssessment {
  const terrain = { grid: terrainGrid(), bounds: { min_x: 0, min_y: 0 }, resolution: RES };
  return assessInterference(oracleInputs(specs), terrain, { kind: "all" });
}

function interferenceFor(specs: readonly Spec[]): ReportInterference {
  return { assessment: oracle(specs), labels: labelsFor(specs.length) };
}

// ─── Modelo de informe con n radares y su riesgo ────────────────────────────────────────────────────────────

function modelWith(count: number, withAoi: boolean, specs: readonly Spec[] = SPECS): ReportModel {
  const base = count === 2 ? reportFixture2() : reportFixture3();
  const radars = Array.from({ length: count }, (_, i) => ({
    ...base.radars[i % base.radars.length]!, index: i, label: `Radar ${i + 1}`, analysisId: `a-${i + 1}`,
  }));
  const provenance = { generation: 1, sourceAnalysisIds: radars.map((radar) => radar.analysisId) };
  return {
    ...base, radars, aoi: withAoi ? base.aoi : null, provenance,
    interference: interferenceFor(specs.slice(0, count)),
  };
}

const stubRaster = (): ReportRaster => ({
  width: 4, height: 3, rgba: new Uint8ClampedArray(48).fill(190),
  worldToPx: (x, y) => ({ px: x / 65, py: 2 - y / 72.5 }),
  metersPerPx: 65, legend: [{ label: "Calidad baja", color: "#ff0000" }],
});

const strip = (raw: string): string => raw.replace(/\/CreationDate \([^)]*\)/, "").replace(/\/ID \[[^\]]*\]/, "");

async function pdfString(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let result = "";
  for (let i = 0; i < bytes.length; i += 32768) result += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return result;
}

function renderPdf(model: ReportModel, opts: Parameters<typeof generateManagementReportPdf>[1] = {}): Drawn[] {
  control.drawn.length = 0;
  generateManagementReportPdf(model, opts);
  return [...control.drawn];
}

const pageOf = (drawn: readonly Drawn[], heading: string): number =>
  drawn.find((item) => item.size === 19 && item.text.startsWith(heading))!.page;

interface Block { title: Drawn; pairLines: Drawn[]; tail: Drawn[]; all: Drawn[]; others: Drawn[] }

/** El bloque de la página «Cobertura consolidada»: título, líneas de pares y lo que sigue (resumen). */
function blockOf(drawn: readonly Drawn[]): Block {
  const page = pageOf(drawn, "Cobertura consolidada");
  const onPage = drawn.filter((item) => item.page === page);
  const title = onPage.find((item) => item.text === TITLE)!;
  const all = onPage.filter((item) => item.x === BLOCK_X && item.y >= title.y);
  const pairLines = all.filter((item) => /^.+ – .+: /.test(item.text));
  const tail = all.filter((item) => item !== title && !pairLines.includes(item));
  const others = onPage.filter((item) => !all.includes(item));
  return { title, pairLines, tail, all, others };
}

const LEVEL_PATTERN = /(\d+) (?:de )?(riesgo alto|riesgo medio|riesgo bajo|sin riesgo identificado|sin datos)/g;
const LEVEL_BY_TEXT: Record<string, InterferenceLevel> = {
  "riesgo alto": "alto", "riesgo medio": "medio", "riesgo bajo": "bajo", "sin riesgo identificado": "sin-riesgo",
  "sin datos": "sin-datos",
};

function countedByLevel(tail: readonly Drawn[]): Record<InterferenceLevel, number> {
  const counts: Record<InterferenceLevel, number> = { alto: 0, medio: 0, bajo: 0, "sin-riesgo": 0, "sin-datos": 0 };
  const text = tail.map((item) => item.text).join(" ");
  for (const match of text.matchAll(LEVEL_PATTERN)) counts[LEVEL_BY_TEXT[match[2]!]!] += Number(match[1]);
  return counts;
}

function expectedByLevel(pairs: InterferenceAssessment["pairs"]): Record<InterferenceLevel, number> {
  const counts: Record<InterferenceLevel, number> = { alto: 0, medio: 0, bajo: 0, "sin-riesgo": 0, "sin-datos": 0 };
  for (const pair of pairs) counts[pair.level]++;
  return counts;
}

const pairLineText = (labels: readonly string[], pair: InterferenceAssessment["pairs"][number]): string =>
  `${labels[pair.a]} – ${labels[pair.b]}: ${interferenceLevelLabel(pair.level)} · ` +
  formatInterferenceDistance(pair.distanceM);

/** Que el bloque quepa y no pise nada: dentro del margen, sobre el pie, bajo todo lo demás de la columna. */
function expectBlockFits(block: Block): void {
  expect(block.all.length).toBeGreaterThanOrEqual(2);
  for (const item of block.all) {
    expect(item.size).toBeGreaterThanOrEqual(8);
    expect(item.x + item.width).toBeLessThanOrEqual(RIGHT_EDGE_MM);
    expect(item.y).toBeLessThanOrEqual(BLOCK_LIMIT_Y);
    expect(item.y).toBeLessThan(FOOTER_LINE_Y);
  }
  const rightColumn = block.others.filter((item) => item.x >= BLOCK_X - 1 && item.y < 198);
  const lowest = Math.max(...rightColumn.map((item) => item.y));
  expect(block.title.y - 3).toBeGreaterThan(lowest);
  const ys = block.all.map((item) => item.y);
  ys.slice(1).forEach((y, i) => expect(y - ys[i]!).toBeGreaterThanOrEqual(3.5));
}

beforeEach(() => { control.drawn.length = 0; control.assessCalls.length = 0; });
afterEach(() => { vi.restoreAllMocks(); });

// ─── 1. PDF ─────────────────────────────────────────────────────────────────────────────────────────────────

describe("PDF · ocho radares", () => {
  const model = modelWith(8, true);
  const total = model.interference!.assessment.pairs.length;

  it("sigue en 13 páginas y el bloque cabe sin pisar el pie ni el margen derecho", async () => {
    const raw = await pdfString(generateManagementReportPdf(model));
    expect(raw).toContain("/Count 13");
    const block = blockOf(renderPdf(model));
    expectBlockFits(block);
  });

  it("pares impresos más pares contados = 28, y el resumen cuenta por nivel lo omitido", () => {
    const { pairs } = model.interference!.assessment;
    expect(total).toBe(28);
    const block = blockOf(renderPdf(model));
    const printed = block.pairLines.length;
    expect(printed).toBeGreaterThanOrEqual(1);
    expect(block.tail.length).toBeGreaterThanOrEqual(1);
    const counted = countedByLevel(block.tail);
    const countedTotal = Object.values(counted).reduce((sum, n) => sum + n, 0);
    expect(printed + countedTotal).toBe(total);
    expect(counted).toEqual(expectedByLevel(pairs.slice(printed)));
    const summary = block.tail.map((item) => item.text).join(" ");
    expect(summary).toContain(`y ${total - printed} pares más:`);
  });

  it("imprime los primeros pares en el orden del cálculo, con nivel y distancia", () => {
    const { pairs, } = model.interference!.assessment;
    const block = blockOf(renderPdf(model));
    block.pairLines.forEach((line, i) => expect(line.text).toBe(pairLineText(model.interference!.labels, pairs[i]!)));
  });

  it("nunca baja de 8 pt en ninguna página", async () => {
    const raw = await pdfString(generateManagementReportPdf(model));
    const sizes = [...raw.matchAll(/\/(?:F\d+)\s+([\d.]+)\s+Tf/g)].map((m) => Number(m[1]));
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(8);
  });

  it("el nivel de cada par es el mismo en el PDF, en el CSV y en assessInterference", async () => {
    const { pairs } = model.interference!.assessment;
    const labels = model.interference!.labels;
    const block = blockOf(renderPdf(model));
    const snapshot: AnalysisSnapshot = {
      terrainKey: KEY, analysisId: null, sourceAnalysisIds: [...model.provenance.sourceAnalysisIds], generation: 1,
      radars: labels.map((_, i) => ({
        radarId: `radar-${i + 1}`, radarModelId: "m", position: { x: 0, y: i, z: 0 }, overrides: NO_OVERRIDES,
      })),
    };
    const result = { grid_rows: 1, grid_cols: 1, resolution: 1, cell_states: new Uint8Array(1), shadow_zones: [] } as
      unknown as LOSResponse;
    const csv = await generateCSVBlob(snapshot, result, undefined, undefined, {
      generation: 1, sourceAnalysisIds: snapshot.sourceAnalysisIds, assessment: model.interference!.assessment, labels,
    }).text();
    const csvRows = csv.split("\n").filter((line) => line.startsWith("# Interferencia par,"));
    expect(csvRows).toHaveLength(total);
    block.pairLines.forEach((line, i) => {
      const pair = pairs[i]!;
      const cells = csvRows[i]!.split(",");
      expect(cells[2]).toBe(labels[pair.a]);
      expect(cells[3]).toBe(labels[pair.b]);
      expect(cells[4]).toBe(interferenceLevelCsv(pair.level));
      expect(line.text).toContain(`: ${interferenceLevelLabel(pair.level)} ·`);
    });
  });
});

describe("PDF · dos radares, con y sin área a monitorear", () => {
  it.each([[true], [false]])("con área=%s imprime el par sin resumen y sin pisar nada", (withAoi) => {
    const model = modelWith(2, withAoi, [SPECS[0]!, SPECS[2]!]);
    const block = blockOf(renderPdf(model));
    expectBlockFits(block);
    expect(block.pairLines).toHaveLength(1);
    const { labels, assessment } = model.interference!;
    expect(block.pairLines[0]!.text).toBe(pairLineText(labels, assessment.pairs[0]!));
    expect(block.tail).toHaveLength(0);
  });

  it("el nivel «alto» del par llega al PDF como «Riesgo alto» con su distancia en metros enteros", () => {
    const model = modelWith(2, true, [SPECS[0]!, SPECS[2]!]);
    const block = blockOf(renderPdf(model));
    expect(block.pairLines[0]!.text).toBe("Radar 1 – Radar 2: Riesgo alto · 100 m");
  });

  it("la coma decimal no tiene decimales que mostrar: el bloque no escribe puntos decimales", () => {
    const block = blockOf(renderPdf(modelWith(8, true)));
    for (const item of block.all) expect(item.text).not.toMatch(/\d\.\d/);
  });
});

describe("PDF · anexo", () => {
  const sentence = "Riesgo de interferencia: estimación geométrica por par";

  it("el párrafo de «Limitaciones» no pisa «Procedencia» ni pasa el margen derecho, con 2 y con 8 radares", () => {
    for (const model of [modelWith(2, true, [SPECS[0]!, SPECS[2]!]), modelWith(8, true), modelWith(8, false)]) {
      const drawn = renderPdf(model);
      const annex = drawn.filter((item) => item.page === pageOf(drawn, "Anexo"));
      const limits = annex.filter((item) => item.x === 152 && item.y > 34 && item.y < 105);
      expect(limits.some((item) => item.text.startsWith(sentence))).toBe(true);
      for (const item of limits) {
        expect(item.size).toBeGreaterThanOrEqual(8);
        expect(item.x + item.width).toBeLessThanOrEqual(RIGHT_EDGE_MM);
      }
      const origin = annex.find((item) => item.text === "Procedencia")!;
      expect(Math.max(...limits.map((item) => item.y)) + 4).toBeLessThan(origin.y);
    }
  });

  it("el párrafo dice que no calcula potencia ni probabilidad y termina en la misma columna que «Limitaciones»", () => {
    const drawn = renderPdf(modelWith(8, true));
    const annex = drawn.filter((item) => item.page === pageOf(drawn, "Anexo") && item.x === 152 && item.y < 105);
    const text = annex.map((item) => item.text).join(" ");
    expect(text).toContain("No calcula potencia ni probabilidad.");
  });

  it("sin el riesgo el anexo no cambia: ni título, ni párrafo", async () => {
    const model = { ...modelWith(8, true), interference: undefined };
    const raw = await pdfString(generateManagementReportPdf(model));
    expect(raw).not.toContain(TITLE);
  });
});

describe("PDF · un radar y sin riesgo: los mismos bytes", () => {
  it("con un radar, un riesgo inyectado no cambia ni un byte del documento", async () => {
    const one = reportFixture1();
    const injected: ReportModel = { ...one, interference: interferenceFor(SPECS.slice(0, 2)) };
    const annulled: ReportModel = { ...one, interference: undefined };
    const withBlock = strip(await pdfString(generateManagementReportPdf(injected, { render: stubRaster })));
    const without = strip(await pdfString(generateManagementReportPdf(annulled, { render: stubRaster })));
    expect(withBlock).toBe(without);
    expect(withBlock).not.toContain(TITLE);
  });

  it("con dos radares el bloque sí cambia el documento (el test no es trivial)", async () => {
    const model = modelWith(2, true, [SPECS[0]!, SPECS[2]!]);
    const withBlock = strip(await pdfString(generateManagementReportPdf(model, { render: stubRaster })));
    const annulled = { ...model, interference: undefined };
    const without = strip(await pdfString(generateManagementReportPdf(annulled, { render: stubRaster })));
    expect(withBlock).not.toBe(without);
    expect(withBlock).toContain(TITLE);
  });

  it("un modelo sin la clave se genera igual que con la clave anulada", async () => {
    const model = modelWith(2, true);
    const { interference: _dropped, ...bare } = model;
    const first = strip(await pdfString(generateManagementReportPdf(bare, { render: stubRaster })));
    const annulled = { ...model, interference: undefined };
    const second = strip(await pdfString(generateManagementReportPdf(annulled, { render: stubRaster })));
    expect(first).toBe(second);
  });
});

describe("PDF · casos límite del texto", () => {
  it("una etiqueta larga o con caracteres fuera de WinAnsi no pasa el margen ni escribe bytes basura", () => {
    const model = modelWith(8, true);
    const labels = [...model.interference!.labels];
    labels[0] = `Radar ${"W".repeat(60)}`;
    labels[1] = "Radar 😀 ≥ 2";
    const drawn = renderPdf({ ...model, interference: { ...model.interference!, labels } });
    const block = blockOf(drawn);
    expectBlockFits(block);
    for (const item of block.all) expect(item.text).not.toMatch(/[^\u0000-\u00ff\u2013\u2014\u2026]/u);
  });

  it("con pares «sin datos» sin distancia, el texto dice «Sin datos» y nunca NaN", () => {
    const model = modelWith(2, true, [SPECS[0]!, SPECS[7]!]);
    const pair = model.interference!.assessment.pairs[0]!;
    const broken = { ...pair, distanceM: Number.NaN };
    const interference = { ...model.interference!, assessment: { ...model.interference!.assessment, pairs: [broken] } };
    const block = blockOf(renderPdf({ ...model, interference }));
    expect(block.pairLines[0]!.text).toBe("Radar 1 – Radar 2: Sin datos · Sin datos");
    for (const item of block.all) expect(item.text).not.toMatch(/NaN|Infinity/);
  });

  it("los pares omitidos por misma posición se cuentan en el bloque", () => {
    const model = modelWith(2, true, [SPECS[0]!, SPECS[2]!]);
    const interference = { ...model.interference!, assessment: { pairs: [], omittedSamePosition: 1 } };
    const block = blockOf(renderPdf({ ...model, interference }));
    expect(block.all.map((item) => item.text).join(" ")).toContain("1 en la misma posición");
  });

  it("con 8 radares y pares omitidos por misma posición, la nota descuenta su espacio y todo se cuenta", () => {
    const model = modelWith(8, true);
    const { assessment } = model.interference!;
    const interference = { ...model.interference!, assessment: { ...assessment, omittedSamePosition: 2 } };
    const block = blockOf(renderPdf({ ...model, interference }));
    expectBlockFits(block);
    const text = block.all.map((item) => item.text).join(" ");
    expect(text).toContain("Entre los 8 radares seleccionados (28 pares) · 2 en la misma posición, sin comparar");
    const counted = Object.values(countedByLevel(block.tail)).reduce((sum, n) => sum + n, 0);
    expect(block.pairLines.length + counted).toBe(28);
    expect(block.pairLines.length).toBeGreaterThanOrEqual(1);
  });

  it("con la leyenda cada vez más larga, el bloque se achica contando lo omitido o no se dibuja a medias", () => {
    const model = modelWith(8, true);
    const smallest: number[] = [];
    for (let entries = 0; entries <= 14; entries++) {
      const legend = Array.from({ length: entries }, (_, i) => ({ label: `Nivel ${i}`, color: "#aabbcc" }));
      const drawn = renderPdf(model, { render: () => ({ ...stubRaster(), legend }) });
      const page = pageOf(drawn, "Cobertura consolidada");
      const hasTitle = drawn.some((item) => item.page === page && item.text === TITLE);
      if (!hasTitle) {
        expect(drawn.some((item) => item.page === page && /^.+ – .+: /.test(item.text))).toBe(false);
        continue;
      }
      const block = blockOf(drawn);
      const printed = block.pairLines.length;
      const counted = Object.values(countedByLevel(block.tail)).reduce((sum, n) => sum + n, 0);
      expect(printed + counted).toBe(28);
      for (const item of block.all) expect(item.y).toBeLessThanOrEqual(BLOCK_LIMIT_Y);
      smallest.push(printed);
    }
    expect(Math.min(...smallest)).toBeLessThanOrEqual(2);
    expect(Math.max(...smallest)).toBeGreaterThan(Math.min(...smallest));
  });
});

// ─── 2. Modelo ──────────────────────────────────────────────────────────────────────────────────────────────

function modelInputs(
  count: number,
  withBeam: boolean,
  specs: readonly Spec[] = SPECS.slice(0, count),
): ReportInputs {
  const radars = specs.map((spec, i) => ({
    radarId: `radar-${i + 1}`, radarModelId: "m", position: { x: spec.x, y: spec.y, z: 106 }, overrides: NO_OVERRIDES,
    ...(withBeam && spec.beam ? { beam: spec.beam } : {}),
  }));
  const results: LOSResponse[] = specs.map((spec) => ({
    cell_states: cellStatesFor(spec), grid_rows: ROWS, grid_cols: COLS, resolution: RES, shadow_grid: [],
    coverage_polygon: [], coverage_pct: 50, completeness_pct: 100, visible_area_m2: 100, shadow_zones: [],
    flat_quality_grid: new Float32Array(SIZE).fill(0.5), quality_model: "geometric-v2",
  } as unknown as LOSResponse));
  const snapshot: AnalysisSnapshot = {
    terrainKey: KEY, analysisId: count === 1 ? "a-1" : null, sourceAnalysisIds: specs.map((_, i) => `a-${i + 1}`),
    generation: 1, radars,
  };
  const deployed: DeployedRadar[] = radars.map((radar, i) => ({
    id: radar.radarId, modelId: radar.radarModelId, position: radar.position, color: "#ff4444", result: results[i]!,
  }));
  const bounds = { min_x: 0, max_x: 190, min_y: 0, max_y: 190, min_z: 100, max_z: 160 };
  return {
    snapshot, result: count === 1 ? results[0]! : mergeResults(results), source: { kind: "multi", deployed },
    terrainKey: KEY,
    metadata: { terrain_id: KEY.terrain_id, grid_rows: ROWS, grid_cols: COLS, resolution: RES, bounds },
    grid: terrainGrid(), policy: { mediumMin: 0.3, highMin: 0.7 }, metric: "INCIDENCE", catalog: [], aoi: null,
  };
}

describe("buildReportModel", () => {
  beforeEach(() => { useAnalysisStore.getState().clearHistory(); });

  it("con un radar la clave `interference` no existe y no se llama al cálculo", () => {
    const model = buildReportModel(modelInputs(1, true));
    expect("interference" in model).toBe(false);
    expect(control.assessCalls).toHaveLength(0);
  });

  it("con dos radares calcula con las claves analysisId, la posición y el haz congelado", () => {
    const model = buildReportModel(modelInputs(2, true));
    const calls = [...control.assessCalls];
    expect(model.interference!.assessment).toEqual(oracle(SPECS.slice(0, 2)));
    expect(model.interference!.labels).toEqual(["Radar 1", "Radar 2"]);
    expect(calls).toHaveLength(1);
    const radars = calls[0]![0] as InterferenceRadarInput[];
    expect(radars.map((radar) => radar.key)).toEqual(["a-1", "a-2"]);
    expect(radars.map((radar) => radar.beam)).toEqual(SPECS.slice(0, 2).map((spec) => spec.beam));
    expect(calls[0]![2]).toEqual({ kind: "all" });
  });

  it("con ocho radares calcula los 28 pares con los niveles de assessInterference", () => {
    const model = buildReportModel(modelInputs(8, true));
    expect(model.interference!.assessment.pairs).toHaveLength(28);
    expect(model.interference!.assessment).toEqual(oracle(SPECS));
    expect(model.radars).toHaveLength(8);
  });

  it("E9: pasa una copia de la malla; el cálculo no toca la de la entrada", () => {
    const inputs = modelInputs(2, true);
    const before = JSON.stringify(inputs.grid);
    buildReportModel(inputs);
    const terrain = control.assessCalls[0]![1] as { grid: number[][] };
    expect(terrain.grid).not.toBe(inputs.grid);
    expect(terrain.grid).toEqual(inputs.grid);
    terrain.grid.forEach((row, i) => expect(row).not.toBe(inputs.grid[i]));
    expect(JSON.stringify(inputs.grid)).toBe(before);
  });

  it("un snapshot sin `beam` da pares «sin datos», nunca «sin riesgo»", () => {
    const model = buildReportModel(modelInputs(3, false));
    const pairs = model.interference!.assessment.pairs;
    expect(pairs).toHaveLength(3);
    expect(pairs.every((pair) => pair.level === "sin-datos" && pair.reason.kind === "sin-parametros")).toBe(true);
  });

  it("una malla con un hueco en el rayo entre antenas deja el par «sin datos»", () => {
    const inputs = modelInputs(2, true, [SPECS[0]!, SPECS[2]!]);
    const grid = terrainGrid().map((row) => row.slice());
    const deployed = inputs.source.kind === "multi" ? inputs.source.deployed : [];
    for (const row of [10, 11]) {
      for (const col of [3, 4]) {
        grid[row]![col] = Number.NaN;
        deployed.forEach((radar) => { radar.result!.cell_states[row * COLS + col] = LOSCellState.NODATA; });
      }
    }
    const result = mergeResults(deployed.map((radar) => radar.result!));
    const model = buildReportModel({ ...inputs, grid, result });
    const pair = model.interference!.assessment.pairs[0]!;
    expect(pair.level).toBe("sin-datos");
    expect(pair.reason.kind).toBe("huecos");
  });

  it("la firma del estado no cambia: el modelo se arma solo desde lo capturado", () => {
    const first = buildReportModel(modelInputs(2, true), { now: new Date(0) });
    const second = buildReportModel(modelInputs(2, true), { now: new Date(0) });
    expect(second.interference).toEqual(first.interference);
  });
});

// ─── E14: el resumen se parte solo entre categorías ───────────────────────────────────────────────────────────

describe("E14: el resumen del bloque no parte el nombre de un nivel", () => {
  /** 26 pares con 3 impresos (alto, alto, medio) y 23 contados: 1 medio, 1 bajo, 20 sin riesgo y 1 sin datos. */
  function worstCase(): ReportModel {
    const model = modelWith(8, true);
    const template = model.interference!.assessment.pairs;
    const levels: InterferenceLevel[] = [
      "alto", "alto", "medio", "medio", "bajo",
      ...Array.from({ length: 20 }, (): InterferenceLevel => "sin-riesgo"),
      "sin-datos",
    ];
    const pairs = levels.map((level, index) => ({ ...template[index]!, level }));
    const assessment = { pairs, omittedSamePosition: 2 };
    return { ...model, interference: { ...model.interference!, assessment } };
  }

  /** Los renglones del resumen: lo que queda bajo el último par impreso (la nota va encima de los pares). */
  function summaryOf(block: Block): Drawn[] {
    const lastPair = Math.max(...block.pairLines.map((item) => item.y));
    return block.tail.filter((item) => item.y > lastPair);
  }

  it("peor caso: 8 radares, con área, 2 pares en la misma posición y cuatro categorías", () => {
    const block = blockOf(renderPdf(worstCase()));
    expectBlockFits(block);
    expect(block.pairLines.length).toBe(3);
    expect(summaryOf(block).map((item) => item.text)).toEqual([
      "y 23 pares más: 1 de riesgo medio, 1 de riesgo bajo,",
      "20 sin riesgo identificado, 1 sin datos",
    ]);
    for (const item of block.tail) expect(item.size).toBeGreaterThanOrEqual(8);
  });

  it("cada renglón del resumen contiene categorías enteras, separadas por comas", () => {
    const block = blockOf(renderPdf(worstCase()));
    const category = /^\d+ (de riesgo (alto|medio|bajo)|sin riesgo identificado|sin datos)$/;
    for (const item of summaryOf(block)) {
      const body = item.text.replace(/^y \d+ pares más: /, "").replace(/,$/, "");
      for (const part of body.split(", ")) expect(part).toMatch(category);
    }
  });

  it("si el resumen cabe en un renglón, queda como antes: una sola línea sin coma al final", () => {
    const model = worstCase();
    const pairs = model.interference!.assessment.pairs.map((pair, index): InterferencePair => (
      { ...pair, level: index < 6 ? "alto" : "sin-riesgo" }
    ));
    const assessment = { pairs, omittedSamePosition: 0 };
    const block = blockOf(renderPdf({ ...model, interference: { ...model.interference!, assessment } }));
    const omitted = pairs.length - block.pairLines.length;
    const summary = summaryOf(block);
    expect(summary).toHaveLength(1);
    expect(summary[0]!.text).toBe(`y ${omitted} pares más: ${omitted} sin riesgo identificado`);
  });

  it("ningún renglón pasa el margen derecho", () => {
    const block = blockOf(renderPdf(worstCase()));
    for (const item of block.all) expect(item.x + item.width).toBeLessThanOrEqual(RIGHT_EDGE_MM);
  });

  it("el peor caso sigue en 13 páginas", async () => {
    const raw = await pdfString(generateManagementReportPdf(worstCase()));
    expect(raw).toContain("/Count 13");
  });
});
