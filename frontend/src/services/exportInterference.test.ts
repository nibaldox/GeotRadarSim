/**
 * B2 · pares de radares en el CSV. Mallas construidas en el test (sin topografías reales): una meseta a 100 m con una
 * cresta de 160 m en la columna 10. El nivel de cada par sale de `assessInterference`; el CSV solo lo escribe.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spy = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("./exportEngine", async (importOriginal) => {
  const original = await importOriginal<typeof import("./exportEngine")>();
  return {
    ...original,
    generateCSVBlob: (...args: unknown[]): Blob => {
      spy.calls.push(args);
      return (original.generateCSVBlob as (...a: unknown[]) => Blob)(...args);
    },
  };
});

import { useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { LOSCellState } from "../types/api";
import type {
  AnalysisRadarBeam, AnalysisRadarSnapshot, AnalysisSnapshot, DTMMetadata, LOSResponse,
} from "../types/api";
import { assessInterference, worstInterferenceLevel } from "../utils/interference";
import type { InterferenceAssessment, InterferencePair, InterferenceRadarInput } from "../utils/interference";
import { interferenceLevelCsv, interferenceReasonText } from "../utils/interferenceText";
import { exportCSV } from "./api";
import { generateCSVBlob, InterferenceExportContextError } from "./exportEngine";
import type { InterferenceExport } from "./exportEngine";
import { captureInterferenceExport, prepareExport } from "./exportActions";

const ROWS = 20;
const COLS = 20;
const RES = 10;
const RIDGE_COL = 10;
const PAIR_COLUMNS = 13;
const NO_OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const KEY = { terrain_id: "t-b2", epoch: 1 };

function terrainGrid(): number[][] {
  return Array.from({ length: ROWS }, () => Array.from({ length: COLS }, (_, col) => (col === RIDGE_COL ? 160 : 100)));
}

const metadata: DTMMetadata = {
  terrain_id: KEY.terrain_id, grid_rows: ROWS, grid_cols: COLS, resolution: RES,
  bounds: { min_x: 0, min_y: 0, min_z: 100, max_x: (COLS - 1) * RES, max_y: (ROWS - 1) * RES, max_z: 160 },
};

function beam(band: AnalysisRadarBeam["band"], range: AnalysisRadarBeam["azimuthRangeDeg"] = null): AnalysisRadarBeam {
  return { band, azimuthRangeDeg: range, elevationMinDeg: -90, elevationMaxDeg: 90 };
}

interface Spec { x: number; y: number; beam: AnalysisRadarBeam | undefined; from: number; to: number }

/** Ocho radares: alto, medio, bajo (se ven y sin apuntarse), bajo (pared compartida), bandas distintas y sin datos. */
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
  const states = new Uint8Array(ROWS * COLS);
  for (let row = 0; row < ROWS; row++) {
    for (let col = spec.from; col <= spec.to; col++) states[row * COLS + col] = LOSCellState.VISIBLE;
  }
  return states;
}

function resultFor(spec: Spec): LOSResponse {
  return {
    shadow_grid: [], cell_states: cellStatesFor(spec), grid_rows: ROWS, grid_cols: COLS, resolution: RES,
    coverage_polygon: [], coverage_pct: 50, completeness_pct: 100, visible_area_m2: 1, shadow_zones: [],
  };
}

function radarSnapshot(spec: Spec, index: number): AnalysisRadarSnapshot {
  const ground = 100;
  return {
    radarId: `radar-${index + 1}`, radarModelId: "synthetic", position: { x: spec.x, y: spec.y, z: ground + 6 },
    overrides: NO_OVERRIDES, ...(spec.beam ? { beam: spec.beam } : {}),
  };
}

function singleSnapshot(spec: Spec, index: number): AnalysisSnapshot {
  const id = `a-${index + 1}`;
  return {
    terrainKey: KEY, analysisId: id, sourceAnalysisIds: [id], generation: index + 1,
    radars: [radarSnapshot(spec, index)],
  };
}

function historyEntry(spec: Spec, index: number): HistoryEntry {
  return {
    position: { x: spec.x, y: spec.y, z: 106 }, coveragePct: 50, timestamp: "2026-12-22T00:00:00.000Z",
    result: resultFor(spec), radarId: `radar-${index + 1}`, selected: true, terrain_id: KEY.terrain_id,
    terrain_epoch: KEY.epoch, snapshot: singleSnapshot(spec, index),
  };
}

function activeSnapshotFor(specs: readonly Spec[]): AnalysisSnapshot {
  return {
    terrainKey: KEY, analysisId: null, sourceAnalysisIds: specs.map((_, i) => `a-${i + 1}`), generation: 9,
    radars: specs.map(radarSnapshot),
  };
}

function publish(specs: readonly Spec[]): { snapshot: AnalysisSnapshot; result: LOSResponse } {
  const analysis = useAnalysisStore.getState();
  analysis.clearHistory();
  const history = specs.map(historyEntry);
  const snapshot = activeSnapshotFor(specs);
  const result = resultFor(specs[0]!);
  useAnalysisStore.setState({
    history, losResult: result, activeSnapshot: snapshot, terrainKey: KEY, terrainTransitioning: false,
    unifiedLos: null, deployedRadars: [],
  });
  useTerrainStore.setState({ metadata, grid: terrainGrid(), terrainKey: KEY, loading: false });
  return { snapshot, result };
}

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

// Máquina de estados RFC 4180: comas, comillas y saltos de línea dentro de comillas son datos.
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let closed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== "\"") cell += c;
      else if (text[i + 1] === "\"") { cell += "\""; i++; } else { quoted = false; closed = true; }
    } else if (c === "\"") {
      if (cell !== "" || closed) throw new Error("comilla inesperada");
      quoted = true;
    } else if (c === "," || c === "\n" || c === "\r") {
      row.push(cell); cell = ""; closed = false;
      if (c !== ",") { rows.push(row); row = []; if (c === "\r" && text[i + 1] === "\n") i++; }
    } else {
      if (closed) throw new Error("carácter tras comillas");
      cell += c;
    }
  }
  if (quoted) throw new Error("comillas sin cerrar");
  if (cell !== "" || row.length > 0 || closed) { row.push(cell); rows.push(row); }
  return rows;
}

const pairRows = (csv: string): string[][] => parseCsv(csv).filter((row) => row[0] === "# Interferencia par");
const textOf = async (blob: Blob): Promise<string> => blob.text();
const bytesOf = async (blob: Blob): Promise<string> => Array.from(new Uint8Array(await blob.arrayBuffer())).join(",");

function fixedExport(specs: readonly Spec[], labels?: readonly string[]): InterferenceExport {
  const snapshot = activeSnapshotFor(specs);
  return {
    generation: snapshot.generation, sourceAnalysisIds: [...snapshot.sourceAnalysisIds], assessment: oracle(specs),
    labels: labels ?? specs.map((_, i) => `Radar ${i + 1}`),
  };
}

beforeEach(() => {
  vi.spyOn(Date.prototype, "toLocaleString").mockReturnValue("hora fija");
  useAnalysisStore.getState().clearHistory();
  useVectorStore.setState({ visualizationMode: "QUALITY" });
  useQualityPolicyStore.getState().resetPolicy();
  spy.calls.length = 0;
});
afterEach(() => { vi.restoreAllMocks(); });

describe("captureInterferenceExport", () => {
  it("devuelve undefined con menos de dos radares", () => {
    const { snapshot, result } = publish([SPECS[0]!]);
    expect(captureInterferenceExport(snapshot, result)).toBeUndefined();
  });

  it("copia generación e ids y calcula con el mismo assessInterference y las mismas entradas", () => {
    const { snapshot, result } = publish(SPECS);
    const captured = captureInterferenceExport(snapshot, result)!;
    expect(captured.generation).toBe(snapshot.generation);
    expect(captured.sourceAnalysisIds).toEqual(snapshot.sourceAnalysisIds);
    expect(captured.sourceAnalysisIds).not.toBe(snapshot.sourceAnalysisIds);
    expect(captured.labels).toEqual(SPECS.map((_, i) => `Radar ${i + 1}`));
    expect(captured.assessment).toEqual(oracle(SPECS));
    expect(captured.assessment.pairs).toHaveLength(28);
  });

  it("usa los niveles esperados de la geometría construida", () => {
    const { snapshot, result } = publish(SPECS);
    const { pairs } = captureInterferenceExport(snapshot, result)!.assessment;
    const level = (a: number, b: number): string => pairs.find((pair) => pair.a === a && pair.b === b)!.level;
    expect(level(0, 2)).toBe("alto");
    expect(level(2, 3)).toBe("medio");
    expect(level(4, 5)).toBe("bajo");
    expect(level(0, 1)).toBe("bajo");
    expect(level(0, 6)).toBe("sin-riesgo");
    expect(level(0, 7)).toBe("sin-datos");
  });

  it("sin el terreno vigente, todos los pares quedan «sin datos» y nunca «sin riesgo»", () => {
    const { snapshot, result } = publish(SPECS);
    useTerrainStore.setState({ terrainKey: { terrain_id: "otro", epoch: 1 } });
    const captured = captureInterferenceExport(snapshot, result)!;
    expect(captured.assessment.pairs).toHaveLength(28);
    expect(captured.assessment.pairs.every((pair) => pair.level === "sin-datos")).toBe(true);
    expect(worstInterferenceLevel(captured.assessment.pairs)).toBe("sin-datos");
  });

  it("sin malla en el store, tampoco calcula: pares «sin datos»", () => {
    const { snapshot, result } = publish(SPECS);
    useTerrainStore.setState({ grid: null });
    const captured = captureInterferenceExport(snapshot, result)!;
    expect(captured.assessment.pairs.every((pair) => pair.level === "sin-datos")).toBe(true);
  });

  it("un resultado de otra grilla se trata como ausente: el par bloqueado queda «sin datos»", () => {
    const { snapshot, result } = publish(SPECS);
    const history = useAnalysisStore.getState().history.map((entry, index) =>
      index === 1 ? { ...entry, result: { ...entry.result, cell_states: new Uint8Array(4) } } : entry);
    useAnalysisStore.setState({ history });
    const pair = captureInterferenceExport(snapshot, result)!.assessment.pairs.find((p) => p.a === 0 && p.b === 1)!;
    expect(pair.level).toBe("sin-datos");
    expect(pair.reason.kind).toBe("sin-resultado");
  });

  it("un resultado de otra resolución, aunque tenga el mismo largo, se trata como ausente", () => {
    const { snapshot, result } = publish(SPECS);
    const history = useAnalysisStore.getState().history.map((entry, index) =>
      index === 1 ? { ...entry, result: { ...entry.result, resolution: RES / 2 } } : entry);
    useAnalysisStore.setState({ history });
    const pair = captureInterferenceExport(snapshot, result)!.assessment.pairs.find((p) => p.a === 0 && p.b === 1)!;
    expect(pair.reason.kind).toBe("sin-resultado");
  });

  it("una malla de otro tamaño que sus metadatos deja todos los pares «sin datos»", () => {
    const { snapshot, result } = publish(SPECS);
    useTerrainStore.setState({ grid: terrainGrid().slice(1) });
    const captured = captureInterferenceExport(snapshot, result)!;
    expect(captured.assessment.pairs.every((pair) => pair.level === "sin-datos")).toBe(true);
  });

  it("metadatos de otro terreno dejan todos los pares «sin datos»", () => {
    const { snapshot, result } = publish(SPECS);
    useTerrainStore.setState({ metadata: { ...metadata, terrain_id: "otro" } });
    const captured = captureInterferenceExport(snapshot, result)!;
    expect(captured.assessment.pairs.every((pair) => pair.level === "sin-datos")).toBe(true);
  });

  it("un resultado del historial de otro terreno se trata como ausente", () => {
    const { snapshot, result } = publish(SPECS);
    const history = useAnalysisStore.getState().history.map((entry, index) =>
      index === 1 ? { ...entry, terrain_epoch: 2 } : entry);
    useAnalysisStore.setState({ history });
    const pair = captureInterferenceExport(snapshot, result)!.assessment.pairs.find((p) => p.a === 0 && p.b === 1)!;
    expect(pair.reason.kind).toBe("sin-resultado");
  });
});

describe("filas del CSV", () => {
  it("escribe todos los pares (28 con 8 radares) después del escaneo y antes de la visibilidad", async () => {
    const { snapshot, result } = publish(SPECS);
    const interference = captureInterferenceExport(snapshot, result)!;
    const csv = await textOf(generateCSVBlob(snapshot, result, undefined, undefined, interference));
    const rows = parseCsv(csv);
    expect(pairRows(csv)).toHaveLength(28);
    const keys = rows.map((row) => row[0]);
    const first = keys.indexOf("# Riesgo de interferencia");
    expect(first).toBeGreaterThan(keys.indexOf("# Radar 8 Position Z"));
    expect(first).toBeLessThan(keys.indexOf("# Visibilidad (candidatos) %"));
    expect(rows[first]).toEqual(["# Riesgo de interferencia", "estimación geométrica; sin potencia ni probabilidad"]);
    expect(rows.find((row) => row[0] === "# Interferencia pares evaluados")?.[1]).toBe("28");
    expect(rows.find((row) => row[0] === "# Interferencia pares omitidos por misma posición")?.[1]).toBe("0");
    expect(rows.find((row) => row[0] === "# Interferencia peor nivel")?.[1]).toBe("alto");
  });

  it("todas las filas de pares tienen las mismas 13 columnas, igual que la cabecera", async () => {
    const { snapshot, result } = publish(SPECS);
    const interference = captureInterferenceExport(snapshot, result)!;
    const rows = parseCsv(await textOf(generateCSVBlob(snapshot, result, undefined, undefined, interference)));
    const interferenceRows = rows.filter((row) => row[0]?.startsWith("# Interferencia ") && row.length > 2);
    expect(interferenceRows.length).toBe(29);
    for (const row of interferenceRows) expect(row).toHaveLength(PAIR_COLUMNS);
    expect(interferenceRows[0]![0]).toBe("# Interferencia columnas");
  });

  it("el nivel, la distancia y el motivo de cada fila salen del cálculo", async () => {
    const { snapshot, result } = publish(SPECS);
    const interference = captureInterferenceExport(snapshot, result)!;
    const rows = pairRows(await textOf(generateCSVBlob(snapshot, result, undefined, undefined, interference)));
    interference.assessment.pairs.forEach((pair: InterferencePair, index: number) => {
      const row = rows[index]!;
      const labelA = interference.labels[pair.a]!;
      const labelB = interference.labels[pair.b]!;
      expect(row.slice(1, 5)).toEqual([String(index + 1), labelA, labelB, interferenceLevelCsv(pair.level)]);
      expect(row[5]).toBe(pair.distanceM === null ? "Sin datos" : pair.distanceM.toFixed(1));
      expect(row[12]).toBe(interferenceReasonText(pair, labelA, labelB, "."));
    });
  });

  it("un par alto lleva todas sus columnas; uno de bandas distintas deja la geometría en «Sin datos»", async () => {
    const { snapshot, result } = publish(SPECS);
    const interference = captureInterferenceExport(snapshot, result)!;
    const rows = pairRows(await textOf(generateCSVBlob(snapshot, result, undefined, undefined, interference)));
    const high = rows.find((row) => row[2] === "Radar 1" && row[3] === "Radar 3")!;
    expect(high.slice(4, 12)).toEqual(["alto", "100.0", "X", "X", "sí", "sí", "sí", "2.6000"]);
    expect(high[12]).toBe("Misma banda (X); se ven entre sí y cada uno está en el sector del otro");
    const bands = rows.find((row) => row[2] === "Radar 1" && row[3] === "Radar 7")!;
    expect(bands.slice(4, 12)).toEqual(
      ["sin riesgo identificado", "30.0", "X", "Ku", "Sin datos", "Sin datos", "Sin datos", "Sin datos"],
    );
    expect(bands[12]).toBe("Bandas distintas (X y Ku)");
  });

  it("un par sin parámetros del haz dice «Sin datos» en banda y geometría, nunca «sin riesgo»", async () => {
    const { snapshot, result } = publish(SPECS);
    const interference = captureInterferenceExport(snapshot, result)!;
    const rows = pairRows(await textOf(generateCSVBlob(snapshot, result, undefined, undefined, interference)));
    const legacy = rows.filter((row) => row[2] === "Radar 8" || row[3] === "Radar 8");
    expect(legacy).toHaveLength(7);
    for (const row of legacy) {
      expect(row[4]).toBe("sin datos");
      expect(row.slice(8, 12)).toEqual(["Sin datos", "Sin datos", "Sin datos", "Sin datos"]);
      expect(row[12]).toBe("Análisis anterior a esta versión: vuelve a calcularlo");
    }
  });

  it("pared compartida con 4 decimales: una celda de 1 m² no se ve como 0", async () => {
    const specs = SPECS.slice(0, 2);
    const base = fixedExport(specs);
    const pair = base.assessment.pairs[0]!;
    if (pair.reason.kind !== "geometria") throw new Error("se esperaba geometría");
    const tiny: InterferencePair = { ...pair, reason: { ...pair.reason, sharedCells: 1, sharedAreaM2: 1 } };
    const interference = { ...base, assessment: { ...base.assessment, pairs: [tiny] } };
    const { snapshot, result } = publish(specs);
    const row = pairRows(await textOf(generateCSVBlob(snapshot, result, undefined, undefined, interference)))[0]!;
    expect(row[11]).toBe("0.0001");
    expect(row[12]).toContain("menos de 0.01 ha");
  });

  it("una etiqueta con aspecto de fórmula y otra con comas no cambian el número de columnas", async () => {
    const { snapshot, result } = publish(SPECS);
    const labels = SPECS.map((_, i) => `Radar ${i + 1}`);
    labels[0] = "=HYPERLINK(\"http://x\",\"y\")";
    labels[1] = "-1+2";
    labels[2] = "@suma";
    labels[3] = "Norte, \"sur\"\nlínea";
    const interference = { ...fixedExport(SPECS, labels) };
    const csv = await textOf(generateCSVBlob(snapshot, result, undefined, undefined, interference));
    const rows = pairRows(csv);
    expect(rows).toHaveLength(28);
    for (const row of rows) expect(row).toHaveLength(PAIR_COLUMNS);
    const cells = rows.flatMap((row) => [row[2]!, row[3]!]);
    expect(cells).toContain("'=HYPERLINK(\"http://x\",\"y\")");
    expect(cells).toContain("Norte, \"sur\"\nlínea");
    expect(cells).toContain("'-1+2");
    expect(cells).toContain("'@suma");
    const reasons = rows.map((row) => row[12]!);
    expect(reasons.some((reason) => reason.includes("Norte, \"sur\"\nlínea"))).toBe(true);
    for (const row of rows) for (const cell of row.slice(1)) expect(/^[=+@\t\r]/.test(cell)).toBe(false);
  });

  it("sin pares evaluados, el peor nivel dice «Sin datos» y los omitidos se cuentan", async () => {
    const { snapshot, result } = publish(SPECS.slice(0, 2));
    const interference: InterferenceExport = {
      ...fixedExport(SPECS.slice(0, 2)), assessment: { pairs: [], omittedSamePosition: 1 },
    };
    const rows = parseCsv(await textOf(generateCSVBlob(snapshot, result, undefined, undefined, interference)));
    expect(rows.find((row) => row[0] === "# Interferencia pares evaluados")?.[1]).toBe("0");
    expect(rows.find((row) => row[0] === "# Interferencia pares omitidos por misma posición")?.[1]).toBe("1");
    expect(rows.find((row) => row[0] === "# Interferencia peor nivel")?.[1]).toBe("Sin datos");
  });

  it("no escribe NaN ni Infinity aunque el par traiga valores no finitos", async () => {
    const specs = SPECS.slice(0, 2);
    const base = fixedExport(specs);
    const pair = base.assessment.pairs[0]!;
    if (pair.reason.kind !== "geometria") throw new Error("se esperaba geometría");
    const broken: InterferencePair = {
      ...pair, distanceM: Number.NaN,
      reason: { ...pair.reason, sharedCells: 3, sharedAreaM2: Number.POSITIVE_INFINITY },
    };
    const interference = { ...base, assessment: { ...base.assessment, pairs: [broken] } };
    const { snapshot, result } = publish(specs);
    const csv = await textOf(generateCSVBlob(snapshot, result, undefined, undefined, interference));
    const row = pairRows(csv)[0]!;
    expect(row[5]).toBe("Sin datos");
    expect(row[11]).toBe("Sin datos");
    expect(csv).not.toMatch(/NaN|Infinity/);
  });
});

describe("contexto del export", () => {
  const specs = SPECS.slice(0, 3);
  const make = (): { snapshot: AnalysisSnapshot; result: LOSResponse; good: InterferenceExport } => {
    const { snapshot, result } = publish(specs);
    return { snapshot, result, good: fixedExport(specs) };
  };

  it("acepta el contexto del mismo análisis", () => {
    const { snapshot, result, good } = make();
    expect(() => generateCSVBlob(snapshot, result, undefined, undefined, good)).not.toThrow();
  });

  it.each([
    ["otra generación", (good: InterferenceExport) => ({ ...good, generation: good.generation + 1 })],
    ["otros ids", (good: InterferenceExport) => ({ ...good, sourceAnalysisIds: ["a-1", "a-2", "x"] })],
    ["ids en otro orden", (good: InterferenceExport) => ({ ...good, sourceAnalysisIds: ["a-2", "a-1", "a-3"] })],
    ["menos ids", (good: InterferenceExport) => ({ ...good, sourceAnalysisIds: ["a-1", "a-2"] })],
    ["menos etiquetas", (good: InterferenceExport) => ({ ...good, labels: good.labels.slice(0, 2) })],
    ["más etiquetas", (good: InterferenceExport) => ({ ...good, labels: [...good.labels, "Radar 4"] })],
  ])("rechaza %s con InterferenceExportContextError", (_name, mutate) => {
    const { snapshot, result, good } = make();
    expect(() => generateCSVBlob(snapshot, result, undefined, undefined, mutate(good)))
      .toThrow(InterferenceExportContextError);
  });

  it("rechaza un par con índices fuera de los radares del análisis", () => {
    const { snapshot, result, good } = make();
    const pair = { ...good.assessment.pairs[0]!, b: 9 };
    const bad = { ...good, assessment: { ...good.assessment, pairs: [pair] } };
    expect(() => generateCSVBlob(snapshot, result, undefined, undefined, bad)).toThrow(InterferenceExportContextError);
  });
});

describe("un solo radar: los mismos bytes", () => {
  it("el CSV con un radar no cambia con ni sin el quinto argumento, y no nombra la interferencia", async () => {
    const { snapshot, result } = publish([SPECS[0]!]);
    expect(captureInterferenceExport(snapshot, result)).toBeUndefined();
    const plain = await bytesOf(generateCSVBlob(snapshot, result));
    const withUndefined = await bytesOf(generateCSVBlob(snapshot, result, undefined, undefined, undefined));
    expect(withUndefined).toBe(plain);
    expect(await textOf(generateCSVBlob(snapshot, result))).not.toMatch(/nterferencia/);
  });

  it("aunque llegue un contexto, con un radar no hay filas nuevas", async () => {
    const { snapshot, result } = publish([SPECS[0]!]);
    const interference: InterferenceExport = {
      generation: snapshot.generation, sourceAnalysisIds: [...snapshot.sourceAnalysisIds],
      assessment: { pairs: [], omittedSamePosition: 0 }, labels: ["Radar 1"],
    };
    const plain = await bytesOf(generateCSVBlob(snapshot, result));
    expect(await bytesOf(generateCSVBlob(snapshot, result, undefined, undefined, interference))).toBe(plain);
  });

  it("prepareExport con un radar llama a generateCSVBlob con tres argumentos, como antes", async () => {
    publish([SPECS[0]!]);
    await prepareExport("csv");
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0]!.length).toBe(3);
  });
});

describe("exportCSV y prepareExport", () => {
  it("exportCSV reenvía el quinto argumento solo si está definido", async () => {
    const { snapshot, result } = publish(SPECS.slice(0, 2));
    const interference = fixedExport(SPECS.slice(0, 2));
    await exportCSV(snapshot, result);
    await exportCSV(snapshot, result, undefined, undefined);
    await exportCSV(snapshot, result, undefined, undefined, undefined);
    await exportCSV(snapshot, result, undefined, undefined, interference);
    expect(spy.calls.map((call) => call.length)).toEqual([3, 3, 3, 5]);
    expect(spy.calls[3]![4]).toBe(interference);
  });

  it("exportCSV conserva los cuatro argumentos con escaneo y sin interferencia", async () => {
    const { snapshot, result } = publish(SPECS.slice(0, 2));
    const scan = { generation: snapshot.generation, sourceAnalysisIds: [...snapshot.sourceAnalysisIds], summary: {
      status: "ok" as const, networkSeconds: 1, slowestIndex: 0, scope: "visible" as const,
      radars: snapshot.radars.map(() => (
        { status: "ok" as const, timeMin: 1, factorySweepDeg: 360, arcDeg: 1, wallSeconds: 1 }
      )),
    } };
    await exportCSV(snapshot, result, undefined, scan);
    expect(spy.calls[0]!.length).toBe(4);
  });

  it("prepareExport('csv') con 8 radares incluye los 28 pares y reenvía el contexto capturado", async () => {
    publish(SPECS);
    const prepared = await prepareExport("csv");
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0]!.length).toBe(5);
    const csv = await textOf(prepared.blob);
    expect(pairRows(csv)).toHaveLength(28);
    expect(csv).toContain("# Interferencia peor nivel,alto");
  });

  it("prepareExport('pdf') no cambia: el informe técnico no lleva el bloque", async () => {
    publish(SPECS);
    const api = await import("./api");
    const pdf = vi.spyOn(api, "exportPDF").mockResolvedValue(new Blob(["pdf"]));
    await prepareExport("pdf");
    expect(pdf.mock.calls[0]!.length).toBe(4);
  });
});

// ─── Cierre de la lente gamma: E13 (hectáreas pequeñas), G2 (sentido de «apunta») y G9 (orden de filas) ────────────

interface Published { snapshot: AnalysisSnapshot; result: LOSResponse; interference: InterferenceExport }

function geometryPair(specs: readonly Spec[]): Published {
  const { snapshot, result } = publish(specs);
  return { snapshot, result, interference: captureInterferenceExport(snapshot, result)! };
}

describe("E13: hectáreas pequeñas en el CSV", () => {
  async function hectaresFor(areaM2: number): Promise<string> {
    const specs = SPECS.slice(0, 2);
    const base = fixedExport(specs);
    const pair = base.assessment.pairs[0]!;
    if (pair.reason.kind !== "geometria") throw new Error("se esperaba geometría");
    const sized: InterferencePair = { ...pair, reason: { ...pair.reason, sharedCells: 1, sharedAreaM2: areaM2 } };
    const interference = { ...base, assessment: { ...base.assessment, pairs: [sized] } };
    const { snapshot, result } = publish(specs);
    const csv = await textOf(generateCSVBlob(snapshot, result, undefined, undefined, interference));
    return pairRows(csv)[0]![11]!;
  }

  it("una celda de 0,5 m (0,25 m²) sale con 6 decimales: 0.000025", async () => {
    expect(await hectaresFor(0.25)).toBe("0.000025");
  });

  it("con 1 m² o más los bytes son los de siempre (4 decimales)", async () => {
    expect(await hectaresFor(1)).toBe("0.0001");
    expect(await hectaresFor(10_000)).toBe("1.0000");
    expect(await hectaresFor(32_544)).toBe("3.2544");
  });

  it("el límite: lo que con 4 decimales ya no da 0.0000 conserva los 4", async () => {
    expect(await hectaresFor(0.5)).toBe("0.0001");
    expect(await hectaresFor(0.4)).toBe("0.000040");
  });

  it("el área exactamente 0 sigue como 0.0000", async () => {
    expect(await hectaresFor(0)).toBe("0.0000");
  });

  it("de punta a punta: una sola celda compartida en una malla de 0,5 m no se ve como 0", async () => {
    const rows = 40;
    const cols = 40;
    const res = 0.5;
    const ridge = Array.from({ length: rows }, () => Array.from({ length: cols }, (_, col) => (col === 20 ? 100 : 0)));
    const states = (cells: Array<[number, number]>): Uint8Array => {
      const out = new Uint8Array(rows * cols).fill(LOSCellState.OUT_OF_RANGE);
      for (const [row, col] of cells) out[row * cols + col] = LOSCellState.VISIBLE;
      return out;
    };
    const flat = { band: "X" as const, azimuthRangeDeg: null, elevationMinDeg: -60, elevationMaxDeg: 60 };
    const first = {
      key: "a-1", position: { x: 2.5, y: 10, z: 2 }, beam: flat, cellStates: states([[20, 10], [0, 5]]),
    };
    const second = {
      key: "a-2", position: { x: 17.5, y: 10, z: 2 }, beam: flat, cellStates: states([[20, 10], [0, 30]]),
    };
    const terrain = { grid: ridge, bounds: { min_x: 0, min_y: 0 }, resolution: res };
    const assessment = assessInterference([first, second], terrain, { kind: "all" });
    const pair = assessment.pairs[0]!;
    expect(pair.level).toBe("bajo");
    expect(pair.reason.kind === "geometria" && pair.reason.sharedCells).toBe(1);
    const { snapshot, result } = publish(SPECS.slice(0, 2));
    const interference = { ...fixedExport(SPECS.slice(0, 2)), assessment };
    const csv = await textOf(generateCSVBlob(snapshot, result, undefined, undefined, interference));
    const row = pairRows(csv)[0]!;
    expect(row[4]).toBe("bajo");
    expect(row[11]).toBe("0.000025");
    expect(row[12]).toContain("menos de 0.01 ha");
  });
});

describe("G2: «A apunta a B» y «B apunta a A» en un par «medio»", () => {
  it("el radar A (sin sector) apunta a B y B (sector hacia otro lado) no: «sí» y «no»", async () => {
    const { snapshot, result, interference } = geometryPair([SPECS[2]!, SPECS[3]!]);
    const row = pairRows(await textOf(generateCSVBlob(snapshot, result, undefined, undefined, interference)))[0]!;
    expect(row[4]).toBe("medio");
    expect(row.slice(8, 11)).toEqual(["sí", "sí", "no"]);
    expect(row[12]).toBe("Misma banda (X); se ven entre sí y solo Radar 1 apunta a Radar 2");
  });

  it("en el otro sentido (B apunta a A y A no): «no» y «sí»", async () => {
    const { snapshot, result, interference } = geometryPair([SPECS[3]!, SPECS[2]!]);
    const row = pairRows(await textOf(generateCSVBlob(snapshot, result, undefined, undefined, interference)))[0]!;
    expect(row[4]).toBe("medio");
    expect(row.slice(8, 11)).toEqual(["sí", "no", "sí"]);
    expect(row[12]).toBe("Misma banda (X); se ven entre sí y solo Radar 2 apunta a Radar 1");
  });
});

describe("G9: el bloque va después de todo el resumen de escaneo", () => {
  it("con un contexto de escaneo, el bloque queda después de «Escaneo de la red s»", async () => {
    const specs = SPECS.slice(0, 3);
    const { snapshot, result, interference } = geometryPair(specs);
    const scan = {
      generation: snapshot.generation, sourceAnalysisIds: [...snapshot.sourceAnalysisIds],
      summary: {
        status: "ok" as const, networkSeconds: 42, slowestIndex: 0, scope: "visible" as const,
        radars: specs.map(() => (
          { status: "ok" as const, timeMin: 4, factorySweepDeg: 360, arcDeg: 90, wallSeconds: 42 }
        )),
      },
    };
    const csv = await textOf(generateCSVBlob(snapshot, result, undefined, scan, interference));
    const keys = parseCsv(csv).map((cells) => cells[0]);
    const block = keys.indexOf("# Riesgo de interferencia");
    expect(keys.indexOf("# Escaneo de la pared alcance")).toBeGreaterThan(-1);
    expect(keys.indexOf("# Escaneo de la red s")).toBeGreaterThan(-1);
    expect(block).toBeGreaterThan(keys.lastIndexOf("# Radar 3 Escaneo de la pared s"));
    expect(block).toBeGreaterThan(keys.indexOf("# Escaneo de la pared alcance"));
    expect(block).toBeGreaterThan(keys.indexOf("# Escaneo de la red s"));
    expect(block).toBeLessThan(keys.indexOf("# Visibilidad (candidatos) %"));
  });
});
