/**
 * Paquete C · máscara de nodos excluidos (`CoarseOptimizationInput.excludedNodes`, DESIGN §5.2) en el
 * optimizador y en su Worker. El campo es opcional: sin él la salida no cambia (las regresiones
 * `regression.*`, `aoi-regression.test.ts`, `optimize.test.ts` y `optimizerWorker.test.ts` siguen
 * intactas). Solo datos sintéticos.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { LOSCellState } from "../../types/api";
import { flattenGridForWasm, loadRadarWasm } from "../../wasm/loader";
import { runOptimizerJob } from "../../workers/optimizerWorker";
import type { OptimizerJobRequest, OptimizerWasm } from "../../workers/optimizerWorker";
import { DEFAULT_QUALITY_POLICY } from "../qualityMetrics";
import type { AoiPolygon } from "../aoi/aoiPolygon";
import { classifyCandidateNodes } from "./candidates";
import { optimizeCoarse } from "./optimize";
import type { CoarseOptimizationInput } from "./optimize";
import type { LosRequest, LosScorer, OptimizerGrid } from "./types";

const ROWS = 20;
const COLS = 51;
const NO_BERMS_FALLBACK =
  "Ninguna berma ni borde se conserva en los períodos siguientes; se usa una grilla regular de nodos que se conservan.";
const ALL_GONE = "Todas las posiciones candidatas se minan o quedan sin datos en los períodos siguientes.";
const AOI_SUFFIX = " y que se conserven en los períodos siguientes";

/** Pit escalonado de candidates.test.ts: meseta c0–9, banco z=20 (c11–18), banco z=10 (c20–27), piso z=0 (c29+). */
function steppedPit(): OptimizerGrid {
  const profile: number[] = [];
  for (let c = 0; c < COLS; c++) {
    if (c <= 9) profile.push(30);
    else if (c === 10) profile.push(25);
    else if (c <= 18) profile.push(20);
    else if (c === 19) profile.push(15);
    else if (c <= 27) profile.push(10);
    else if (c === 28) profile.push(5);
    else profile.push(0);
  }
  return { grid: Array.from({ length: ROWS }, () => [...profile]), bounds: { min_x: 500, min_y: 7000 }, resolution: 1 };
}

/** LOS falsa: visible en un disco de 12 m alrededor del radar, calidad decreciente. */
function diskLos(calls: LosRequest[]): LosScorer {
  return (request) => {
    calls.push(request);
    const { grid, bounds, resolution } = request.grid;
    const rows = grid.length;
    const cols = grid[0]!.length;
    const states = new Uint8Array(rows * cols);
    const quality = new Float32Array(rows * cols).fill(-1);
    const projection = new Float32Array(rows * cols).fill(Number.NaN);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const d = Math.hypot(bounds.min_x + c * resolution - request.position.x, bounds.min_y + r * resolution - request.position.y);
        if (d > 12) {
          states[idx] = LOSCellState.OUT_OF_RANGE;
          continue;
        }
        states[idx] = LOSCellState.VISIBLE;
        quality[idx] = Math.max(0, 1 - d / 12);
        projection[idx] = 0.5;
      }
    }
    return { cell_states: states, flat_quality_grid: quality, flat_projection_grid: projection };
  };
}

function input(extra: Partial<CoarseOptimizationInput> = {}, calls: LosRequest[] = []): CoarseOptimizationInput {
  return { source: steppedPit(), k: 3, policy: DEFAULT_QUALITY_POLICY, los: diskLos(calls), minSeparationM: 6, ...extra };
}

const mask = (fill: (r: number, c: number) => boolean): Uint8Array => {
  const out = new Uint8Array(ROWS * COLS);
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) out[r * COLS + c] = fill(r, c) ? 1 : 0;
  return out;
};
const nodeOf = (candidate: { row: number; col: number }): number => candidate.row * COLS + candidate.col;

/** Nodos de berma, cresta y perímetro del pit (los candidatos «de borde»). */
function edgeMask(): Uint8Array {
  const raw = classifyCandidateNodes(steppedPit());
  const out = new Uint8Array(ROWS * COLS);
  for (const idx of [...raw.berm, ...raw.crest, ...raw.perimeter]) out[idx] = 1;
  return out;
}

// Polígono sobre el piso, al este del pit.
const FLOOR_AOI: AoiPolygon = { vertices: [{ x: 538.5, y: 7004.5 }, { x: 547.5, y: 7004.5 }, { x: 547.5, y: 7014.5 }, { x: 538.5, y: 7014.5 }] };
const AOI = { polygon: FLOOR_AOI, profile: { rangeMinM: 0, rangeMaxM: 200, azimuthWidthDeg: 360 } };

describe("excludedNodes · validación (RangeError, antes de cualquier LOS)", () => {
  it.each([
    ["largo distinto de rows·cols", new Uint8Array(ROWS * COLS - 1)],
    ["un arreglo común en vez de Uint8Array", Array.from({ length: ROWS * COLS }, () => 0)],
    ["un Uint16Array", new Uint16Array(ROWS * COLS)],
    ["null", null],
    ["un valor distinto de 0 y 1", (() => { const m = new Uint8Array(ROWS * COLS); m[7] = 2; return m; })()],
    ["255", (() => { const m = new Uint8Array(ROWS * COLS); m[ROWS * COLS - 1] = 255; return m; })()],
  ])("rechaza %s", (_label, bad) => {
    const calls: LosRequest[] = [];
    expect(() => optimizeCoarse(input({ excludedNodes: bad as unknown as Uint8Array }, calls))).toThrow(RangeError);
    expect(calls).toHaveLength(0);
  });

  it("acepta undefined y una máscara válida", () => {
    expect(() => optimizeCoarse(input({ excludedNodes: undefined }))).not.toThrow();
    expect(() => optimizeCoarse(input({ excludedNodes: new Uint8Array(ROWS * COLS) }))).not.toThrow();
  });
});

describe("excludedNodes · sin máscara o con máscara vacía, la salida no cambia", () => {
  it("la clave presente con undefined da el mismo JSON que sin la clave", () => {
    expect(JSON.stringify(optimizeCoarse(input({ excludedNodes: undefined })))).toBe(JSON.stringify(optimizeCoarse(input())));
  });

  it("una máscara de ceros elige exactamente los mismos candidatos, valores y selección", () => {
    const base = optimizeCoarse(input());
    const zeros = optimizeCoarse(input({ excludedNodes: new Uint8Array(ROWS * COLS) }));
    expect(zeros.status).toBe(base.status);
    expect(zeros.candidates).toEqual(base.candidates);
    expect(zeros.candidateValues).toEqual(base.candidateValues);
    expect(zeros.greedy).toEqual(base.greedy);
    expect(zeros.candidateGeneration.candidateSetUsed).toBe(base.candidateGeneration.candidateSetUsed);
    expect(zeros.candidateGeneration.fallbackReason).toBe(base.candidateGeneration.fallbackReason);
  });
});

describe("excludedNodes · el filtro descarta nodos antes del adelgazamiento", () => {
  it("ningún candidato ni posición elegida cae en un nodo excluido, y la máscara sí cambia el resultado", () => {
    const base = optimizeCoarse(input());
    expect(base.candidates.some((c) => c.col >= 12 && c.col <= 17)).toBe(true); // el banco superior era candidato
    const excluded = mask((_r, c) => c >= 11 && c <= 19);
    const result = optimizeCoarse(input({ excludedNodes: excluded }));
    expect(result.status).toBe("OK");
    expect(result.candidates.length).toBeGreaterThan(0);
    for (const candidate of result.candidates) expect(excluded[nodeOf(candidate)]).toBe(0);
    for (const index of result.greedy!.selected) expect(excluded[nodeOf(result.candidates[index]!)]).toBe(0);
    expect(result.candidates.map(nodeOf)).not.toEqual(base.candidates.map(nodeOf));
  });

  it("también con el conjunto regular_grid", () => {
    const excluded = mask((r) => r < 10);
    const result = optimizeCoarse(input({ candidateSet: "regular_grid", excludedNodes: excluded }));
    expect(result.candidates.length).toBeGreaterThan(0);
    for (const candidate of result.candidates) expect(candidate.row).toBeGreaterThanOrEqual(10);
    expect(result.candidateGeneration.fallbackReason).toBeNull();
  });

  it("sin AOI no se activa el terreno abierto (openGround solo va con AOI)", () => {
    const result = optimizeCoarse(input({ excludedNodes: mask((_r, c) => c >= 11 && c <= 19) }));
    expect(result.candidateGeneration.openGroundQuota).toBeUndefined();
    expect(result.candidates.some((c) => c.kind === "OPEN_GROUND")).toBe(false);
    expect(result.aoi).toBeUndefined();
  });

  it("no cambia el LOS por candidato: solo hay menos candidatos", () => {
    const calls: LosRequest[] = [];
    const result = optimizeCoarse(input({ excludedNodes: mask((_r, c) => c >= 11 && c <= 19) }, calls));
    expect(calls).toHaveLength(result.candidates.length);
  });
});

describe("excludedNodes · razones sin AOI", () => {
  it("si se excluyen todas las bermas y bordes, cae a la grilla regular y lo dice con el texto del contrato", () => {
    const result = optimizeCoarse(input({ excludedNodes: edgeMask() }));
    expect(result.status).toBe("OK");
    expect(result.candidateGeneration.candidateSetUsed).toBe("regular_grid");
    expect(result.candidateGeneration.fallbackReason).toBe(NO_BERMS_FALLBACK);
    expect(result.candidates.length).toBeGreaterThan(0);
    for (const candidate of result.candidates) expect(candidate.kind).toBe("REGULAR");
  });

  it("si se excluye todo, NO_CANDIDATES con el texto de «todas se minan», sin LOS", () => {
    const calls: LosRequest[] = [];
    const result = optimizeCoarse(input({ excludedNodes: new Uint8Array(ROWS * COLS).fill(1) }, calls));
    expect(result.status).toBe("NO_CANDIDATES");
    expect(result.candidates).toEqual([]);
    expect(result.greedy).toBeNull();
    expect(result.candidateGeneration.fallbackReason).toBe(ALL_GONE);
    expect(calls).toHaveLength(0);
  });

  it("sin exclusión, la razón de siempre queda igual", () => {
    const result = optimizeCoarse(input());
    expect(result.candidateGeneration.fallbackReason).toBeNull();
    expect(result.candidateGeneration.filteredCounts).toBeUndefined();
  });
});

describe("excludedNodes · con AOI se compone con el filtro del área", () => {
  it("excluidos y del AOI quedan fuera; el terreno abierto sigue activo con AOI", () => {
    const base = optimizeCoarse(input({ aoi: AOI }));
    expect(base.status).not.toBe("NO_CANDIDATES");
    const excluded = mask((_r, c) => c <= 20);
    const result = optimizeCoarse(input({ aoi: AOI, excludedNodes: excluded }));
    expect(result.candidates.length).toBeGreaterThan(0);
    for (const candidate of result.candidates) {
      expect(excluded[nodeOf(candidate)]).toBe(0);
      expect(candidate.x < 538.5 || candidate.x > 547.5 || candidate.y < 7004.5 || candidate.y > 7014.5).toBe(true);
    }
    expect(result.candidateGeneration.openGroundQuota).toBeDefined();
    expect(result.aoi).toBeDefined();
  });

  it("las razones del AOI llevan «y que se conserven en los períodos siguientes» al final de la condición", () => {
    const result = optimizeCoarse(input({ aoi: AOI, excludedNodes: edgeMask() }));
    expect(result.candidateGeneration.fallbackReason).toBe(
      "Ninguna berma ni borde queda fuera del área a monitorear y dentro del alcance del perfil" + AOI_SUFFIX +
      "; se usa una grilla regular de nodos con esa misma condición.",
    );
    const none = optimizeCoarse(input({ aoi: AOI, excludedNodes: new Uint8Array(ROWS * COLS).fill(1) }));
    expect(none.status).toBe("NO_CANDIDATES");
    expect(none.candidateGeneration.fallbackReason).toBe(
      "Ninguna berma, borde ni nodo de terreno abierto queda fuera del área a monitorear y dentro del alcance del perfil" + AOI_SUFFIX + ".",
    );
  });

  it("con AOI y sin exclusión las razones de AOI no cambian", () => {
    const calls: LosRequest[] = [];
    // El alcance mínimo deja fuera a todo lo que no sea el borde lejano del pit: nada queda en rango.
    const none = optimizeCoarse(input({ aoi: { ...AOI, profile: { ...AOI.profile, rangeMinM: 150, rangeMaxM: 160 } } }, calls));
    expect(none.status).toBe("NO_CANDIDATES");
    expect(none.candidateGeneration.fallbackReason).toBe(
      "Ninguna berma, borde ni nodo de terreno abierto queda fuera del área a monitorear y dentro del alcance del perfil.",
    );
  });

  it("si la exclusión deja sin nodos elegibles, el mensaje del AOI dice que es por los períodos siguientes", () => {
    const result = optimizeCoarse(input({ aoi: AOI, excludedNodes: new Uint8Array(ROWS * COLS).fill(1) }));
    expect(result.aoi!.noCandidatesReason).toBe("NO_ELIGIBLE_NODES");
    expect(result.aoi!.message).toBe(ALL_GONE);
  });
});

describe("excludedNodes · el Worker la pasa tal cual a optimizeCoarse", () => {
  let wasm: OptimizerWasm;
  beforeAll(async () => {
    wasm = (await loadRadarWasm()) as unknown as OptimizerWasm;
  });

  const RES = 2;
  const WALL_ROWS = 41;
  const WALL_COLS = 60;
  const wall = Array.from({ length: WALL_ROWS }, () => Array.from({ length: WALL_COLS }, (_, c) => (c === 29 || c === 30 ? 60 : 0)));
  const request = (extra: Partial<OptimizerJobRequest> = {}): OptimizerJobRequest => ({
    values: flattenGridForWasm(wall), rows: WALL_ROWS, cols: WALL_COLS, min_x: 0, min_y: 0, resolution: RES,
    radar: { min_range_m: 1, max_range_m: 2000, elevation_min_deg: -90, elevation_max_deg: 90, h_beam_width_deg: 360, scan_pattern: "SAR360", azimuth_range_deg: null },
    azimuthWidthDeg: 360, fixed: [], k: 1, objective: "VISIBLE_AREA", policy: DEFAULT_QUALITY_POLICY, candidateSet: "regular_grid",
    minSeparationM: 10, heightAboveGroundM: 2, timeBudgetS: 600, ...extra,
  });
  const run = (req: OptimizerJobRequest) => runOptimizerJob(req, { wasm, now: () => 0 });

  it("sin excludedNodes el resultado es el de siempre; con ellos, ninguna posición cae en la zona excluida", () => {
    const base = run(request());
    expect(base.status).toBe("OK");
    const baseNodes = base.coarse!.candidates.map(nodeOfWall);
    const excluded = new Uint8Array(WALL_ROWS * WALL_COLS);
    for (let r = 0; r < WALL_ROWS; r++) for (let c = 0; c < 30; c++) excluded[r * WALL_COLS + c] = 1;
    expect(baseNodes.some((idx) => excluded[idx] === 1)).toBe(true); // la zona excluida sí tenía candidatos
    const withMask = run(request({ excludedNodes: excluded }));
    expect(withMask.status).toBe("OK");
    expect(withMask.coarse!.candidates.length).toBeGreaterThan(0);
    for (const candidate of withMask.coarse!.candidates) expect(excluded[nodeOfWall(candidate)]).toBe(0);
    for (const index of withMask.coarse!.greedy!.selected) expect(excluded[nodeOfWall(withMask.coarse!.candidates[index]!)]).toBe(0);
  });

  it("una máscara inválida termina como RangeError del trabajo (el Worker lo reporta como entrada no válida)", () => {
    expect(() => run(request({ excludedNodes: new Uint8Array(3) }))).toThrow(RangeError);
  });
});

function nodeOfWall(candidate: { row: number; col: number }): number {
  return candidate.row * 60 + candidate.col;
}
