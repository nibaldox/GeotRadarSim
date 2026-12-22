import { describe, expect, it } from "vitest";
import type { Point3D } from "../types/api";
import { LOSCellState } from "../types/api";
import {
  antennaGroundState,
  traceAntennaRay,
  traceTerrainRay,
  type AntennaRayState,
} from "./terrainRay";
import { sampleTerrainAtCoordinates } from "./terrainSample";

interface Bounds {
  min_x: number;
  min_y: number;
}

interface TestTerrain {
  name: string;
  grid: number[][];
  bounds: Bounds;
  resolution: number;
}

interface OracleResult {
  state: "visible" | "blocked" | "holes";
  margin: number;
  holes: number;
}

const NO_DEADLINE = { check(): void {} };
const GRID_NODES = 20;
const OUTSIDE_STATES: readonly AntennaRayState[] = ["outside", "below-ground"];
const RESOLUTIONS = [2, 1, 0.5, 0.1];
const ORIGINS: readonly Bounds[] = [
  { min_x: 1234.5, min_y: 6789.25 },
  { min_x: -1234.5, min_y: -6789.25 },
];
const HEIGHTS_ABOVE_GROUND = [2, 1, 0.5, 0.1, 0];

function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return function next(): number {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function buildGrid(resolution: number, height: (row: number, col: number) => number): number[][] {
  const grid: number[][] = [];
  for (let row = 0; row < GRID_NODES; row++) {
    const values: number[] = [];
    for (let col = 0; col < GRID_NODES; col++) values.push(height(row, col) * resolution);
    grid.push(values);
  }
  return grid;
}

function planeHeight(row: number, col: number): number {
  return 0.3 * col + 0.1 * row;
}

function crestHeight(row: number, col: number): number {
  const wall = col === 9 || col === 10 ? 5 : 0;
  const diagonal = row - col === 3 ? 3 : 0;
  return 0.2 * row - 0.1 * col + wall + diagonal;
}

function holesHeight(row: number, col: number): number {
  const block = row >= 8 && row <= 10 && col >= 8 && col <= 10;
  const edge = (row === 0 && (col === 12 || col === 13)) || (col === GRID_NODES - 1 && (row === 5 || row === 6));
  const corner = (row === 0 && col === 0) || (row === GRID_NODES - 1 && col === GRID_NODES - 1);
  return block || edge || corner ? Number.NaN : planeHeight(row, col);
}

function buildTerrains(resolution: number, bounds: Bounds): TestTerrain[] {
  return [
    { name: "plano inclinado", grid: buildGrid(resolution, planeHeight), bounds, resolution },
    { name: "cresta", grid: buildGrid(resolution, crestHeight), bounds, resolution },
    { name: "huecos NaN", grid: buildGrid(resolution, holesHeight), bounds, resolution },
  ];
}

function groundAt(terrain: TestTerrain, x: number, y: number): number | null {
  return sampleTerrainAtCoordinates(terrain.grid, terrain.bounds, terrain.resolution, x, y);
}

function randomAntenna(terrain: TestTerrain, random: () => number, heightAbove: number): Point3D | null {
  const span = GRID_NODES - 1;
  const x = terrain.bounds.min_x + (0.2 + random() * (span - 0.4)) * terrain.resolution;
  const y = terrain.bounds.min_y + (0.2 + random() * (span - 0.4)) * terrain.resolution;
  const ground = groundAt(terrain, x, y);
  return ground === null ? null : { x, y, z: ground + heightAbove };
}

/** Parámetros t ∈ [0, 1] en que el segmento cruza las líneas x = k, y = k y x + y = k de la malla. */
function exactCrossingParameters(terrain: TestTerrain, a: Point3D, b: Point3D): number[] {
  const startX = (a.x - terrain.bounds.min_x) / terrain.resolution;
  const startY = (a.y - terrain.bounds.min_y) / terrain.resolution;
  const deltaX = (b.x - terrain.bounds.min_x) / terrain.resolution - startX;
  const deltaY = (b.y - terrain.bounds.min_y) / terrain.resolution - startY;
  const families: [number, number][] = [[startX, deltaX], [startY, deltaY], [startX + startY, deltaX + deltaY]];
  const parameters: number[] = [];
  for (const [start, delta] of families) {
    if (delta === 0) continue;
    const low = Math.min(start, start + delta);
    const high = Math.max(start, start + delta);
    for (let line = Math.ceil(low); line <= Math.floor(high); line++) {
      const t = (line - start) / delta;
      if (t >= 0 && t <= 1) parameters.push(t);
    }
  }
  return parameters;
}

/**
 * Oráculo de D21: muestreo uniforme denso (0,02 celdas) del segmento con el muestreador de utils, más el margen
 * en los cruces exactos con x = k, y = k y x + y = k. El margen terreno − rayo es lineal entre cruces, así que su
 * máximo está en un cruce: el muestreo denso solo no ve un bloqueo de filo más corto que su paso.
 */
function oracle(terrain: TestTerrain, a: Point3D, b: Point3D, withCrossings = true): OracleResult {
  const cells = Math.hypot(b.x - a.x, b.y - a.y) / terrain.resolution;
  const steps = Math.max(2, Math.ceil(cells / 0.02));
  const parameters = withCrossings ? exactCrossingParameters(terrain, a, b) : [];
  for (let i = 0; i <= steps; i++) parameters.push(i / steps);
  let margin = -Infinity;
  let holes = 0;
  for (const t of parameters) {
    const ground = groundAt(terrain, a.x + t * (b.x - a.x), a.y + t * (b.y - a.y));
    if (ground === null) {
      holes++;
      continue;
    }
    margin = Math.max(margin, ground - (t === 1 ? b.z : a.z + t * (b.z - a.z)));
  }
  const state = margin > 0 ? "blocked" : holes > 0 ? "holes" : "visible";
  return { state, margin, holes };
}

function trace(terrain: TestTerrain, a: Point3D, b: Point3D): AntennaRayState {
  return traceAntennaRay(terrain.grid, terrain.bounds, terrain.resolution, a, b);
}

function deepFreeze(grid: number[][]): number[][] {
  for (const row of grid) Object.freeze(row);
  Object.freeze(grid);
  return grid;
}

interface Tally {
  total: number;
  agree: number;
  grazing: number;
  maxGrazingMargin: number;
  hard: string[];
  states: Record<AntennaRayState, number>;
}

function newTally(): Tally {
  const states = { visible: 0, blocked: 0, holes: 0, outside: 0, "below-ground": 0 };
  return { total: 0, agree: 0, grazing: 0, maxGrazingMargin: 0, hard: [], states };
}

function compareWithOracle(terrain: TestTerrain, a: Point3D, b: Point3D, label: string, tally: Tally): void {
  const expected = oracle(terrain, a, b);
  const actual = trace(terrain, a, b);
  tally.total++;
  tally.states[actual]++;
  if (actual === expected.state) {
    tally.agree++;
  } else if (Math.abs(expected.margin) < 0.05) {
    tally.grazing++;
    tally.maxGrazingMargin = Math.max(tally.maxGrazingMargin, Math.abs(expected.margin));
  } else {
    tally.hard.push(`${label}: rayo=${actual} oráculo=${expected.state} margen=${expected.margin}`);
  }
}

function collectPairs(terrain: TestTerrain, seed: number, count: number, heightAbove: number): [Point3D, Point3D][] {
  const random = makeRandom(seed);
  const pairs: [Point3D, Point3D][] = [];
  let attempts = 0;
  while (pairs.length < count && attempts < count * 20) {
    attempts++;
    const a = randomAntenna(terrain, random, heightAbove);
    const b = randomAntenna(terrain, random, heightAbove);
    if (a && b && (a.x !== b.x || a.y !== b.y)) pairs.push([a, b]);
  }
  return pairs;
}

describe("traceAntennaRay frente al oráculo de muestreo denso (D21)", () => {
  it("no tiene desacuerdos en plano, cresta y huecos, con orígenes ± y resoluciones 2, 1, 0,5 y 0,1", () => {
    const tally = newTally();
    let seed = 1;
    for (const resolution of RESOLUTIONS) {
      for (const bounds of ORIGINS) {
        for (const terrain of buildTerrains(resolution, bounds)) {
          for (const heightAbove of HEIGHTS_ABOVE_GROUND) {
            for (const [a, b] of collectPairs(terrain, seed++, 30, heightAbove)) {
              const label = `${terrain.name} res=${resolution} origen=${bounds.min_x} h=${heightAbove}`;
              compareWithOracle(terrain, a, b, label, tally);
            }
          }
        }
      }
    }
    expect(tally.hard).toEqual([]);
    expect(tally.total).toBeGreaterThan(2500);
    expect(tally.agree + tally.grazing).toBe(tally.total);
    expect(tally.states.visible).toBeGreaterThan(100);
    expect(tally.states.blocked).toBeGreaterThan(100);
    expect(tally.states.holes).toBeGreaterThan(20);
    // Rasantes: antenas sobre la superficie o crestas exactas; el margen es ruido de redondeo de float64.
    expect(tally.grazing).toBeLessThan(tally.total * 0.05);
    expect(tally.maxGrazingMargin).toBeLessThan(1e-9);
  });

  it("clasifica una cresta plana a la misma cota de las dos antenas como visible (rasante exacto)", () => {
    const grid = buildGrid(1, (_row, col) => (col >= 4 && col <= 6 ? 5 : 0));
    const terrain: TestTerrain = { name: "meseta", grid, bounds: { min_x: -10, min_y: 20 }, resolution: 1 };
    const a: Point3D = { x: -10 + 5, y: 20 + 2.5, z: 5 };
    const b: Point3D = { x: -10 + 5, y: 20 + 12.5, z: 5 };
    expect(oracle(terrain, a, b).margin).toBe(0);
    expect(trace(terrain, a, b)).toBe("visible");
    expect(trace(terrain, { ...a, z: 4.999 }, b)).toBe("below-ground");
    const low: Point3D = { x: -10 + 2, y: 20 + 5, z: 5 };
    const far: Point3D = { x: -10 + 8, y: 20 + 5, z: 4.9 };
    expect(trace(terrain, low, far)).toBe("blocked");
  });

  it("ve un bloqueo de filo de 0,31 mm que el muestreo denso solo no ve (alfa-2)", () => {
    const bounds: Bounds = { min_x: -1234.5, min_y: -6789.25 };
    const terrain = buildTerrains(0.1, bounds)[1]!;
    expect(terrain.name).toBe("cresta");
    const a: Point3D = { x: -1233.9405552928988, y: -6788.30982592735, z: 0.310424465123424 };
    const b: Point3D = { x: -1233.6326353944467, y: -6787.680854717144, z: 0.5639156237826001 };
    const denseOnly = oracle(terrain, a, b, false);
    expect(denseOnly.state).toBe("visible");
    const exact = oracle(terrain, a, b);
    expect(exact.state).toBe("blocked");
    expect(exact.margin).toBeGreaterThan(3.1e-4);
    expect(exact.margin).toBeLessThan(3.2e-4);
    expect(trace(terrain, a, b)).toBe("blocked");
    const tally = newTally();
    compareWithOracle(terrain, a, b, "filo de 0,31 mm", tally);
    expect([tally.agree, tally.grazing, tally.hard]).toEqual([1, 0, []]);
  });

  it("coincide en el rajo sintético (caso de humo, antenas a +2 m)", async () => {
    const fsName = "node:fs";
    const fs = (await import(/* @vite-ignore */ fsName)) as { readFileSync(path: string): Uint8Array };
    const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
    const base = `${cwd}/public/samples/rajo-sintetico-2m`;
    const meta = JSON.parse(new TextDecoder().decode(fs.readFileSync(`${base}.json`)));
    const bytes = fs.readFileSync(`${base}.bin`);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const grid: number[][] = [];
    for (let row = 0; row < meta.ny; row++) {
      const values: number[] = [];
      for (let col = 0; col < meta.nx; col++) {
        const quantized = view.getUint16((row * meta.nx + col) * 2, true);
        values.push(quantized === 65535 ? Number.NaN : meta.z0 + quantized * meta.scale);
      }
      grid.push(values);
    }
    const terrain: TestTerrain = {
      name: "rajo",
      grid,
      bounds: { min_x: meta.bounds.min_x, min_y: meta.bounds.min_y },
      resolution: meta.resolution,
    };
    const random = makeRandom(77);
    const tally = newTally();
    for (let i = 0; i < 40; i++) {
      const centerX = terrain.bounds.min_x + (0.2 + 0.6 * random()) * (meta.nx - 1) * meta.resolution;
      const centerY = terrain.bounds.min_y + (0.2 + 0.6 * random()) * (meta.ny - 1) * meta.resolution;
      const reach = i % 2 === 0 ? 150 : 600;
      const aGround = groundAt(terrain, centerX, centerY);
      const bx = centerX + (random() - 0.5) * reach;
      const by = centerY + (random() - 0.5) * reach;
      const bGround = groundAt(terrain, bx, by);
      if (aGround === null || bGround === null) continue;
      const a: Point3D = { x: centerX, y: centerY, z: aGround + 2 };
      const b: Point3D = { x: bx, y: by, z: bGround + 2 };
      compareWithOracle(terrain, a, b, `rajo par ${i}`, tally);
    }
    expect(tally.hard).toEqual([]);
    expect(tally.total).toBeGreaterThan(20);
    expect(tally.agree + tally.grazing).toBe(tally.total);
  });
});

describe("traceAntennaRay: simetría y orden canónico (D21.1)", () => {
  it("A→B y B→A dan lo mismo en todas las mallas, resoluciones y alturas", () => {
    let compared = 0;
    let seed = 500;
    for (const resolution of RESOLUTIONS) {
      for (const bounds of ORIGINS) {
        for (const terrain of buildTerrains(resolution, bounds)) {
          for (const heightAbove of HEIGHTS_ABOVE_GROUND) {
            for (const [a, b] of collectPairs(terrain, seed++, 15, heightAbove)) {
              expect(trace(terrain, b, a), `${terrain.name} res=${resolution}`).toBe(trace(terrain, a, b));
              compared++;
            }
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(1000);
  });

  it("es igual al trazador crudo desde la antena canónica (x, luego y, luego z), pedido en cualquier orden", () => {
    const terrain = buildTerrains(1, { min_x: 0, min_y: 0 })[1]!;
    // Cada par va escrito con la antena canónica primero; el tercero tiene el menor por x como mayor por y.
    const pairs: [Point3D, Point3D][] = [
      [{ x: 3.5, y: 4.5, z: 30 }, { x: 15.5, y: 9.25, z: 12 }],
      [{ x: 8.5, y: 4.5, z: 12 }, { x: 8.5, y: 12.5, z: 30 }],
      [{ x: 2, y: 12, z: 9 }, { x: 8, y: 4, z: 9 }],
      [{ x: 2.25, y: 6, z: 9 }, { x: 15, y: 6, z: 9 }],
      [{ x: 2, y: 12, z: 30 }, { x: 8, y: 4, z: 7 }],
      [{ x: 6.5, y: 3, z: 8 }, { x: 6.5, y: 3.25, z: 30 }],
    ];
    for (const [canonical, other] of pairs) {
      const raw = traceTerrainRay(
        terrain.grid, terrain.bounds.min_x, terrain.bounds.min_y, terrain.resolution,
        canonical.x, canonical.y, canonical.z, (other.y - terrain.bounds.min_y) / terrain.resolution,
        (other.x - terrain.bounds.min_x) / terrain.resolution, other.z, NO_DEADLINE,
      );
      const expected = raw === LOSCellState.VISIBLE ? "visible" : raw === LOSCellState.SHADOW ? "blocked" : "holes";
      expect(trace(terrain, canonical, other)).toBe(expected);
      expect(trace(terrain, other, canonical)).toBe(expected);
    }
  });

  it("con la misma x, desempata por y y luego por z", () => {
    const terrain = buildTerrains(2, { min_x: -50, min_y: -50 })[0]!;
    const low: Point3D = { x: 0, y: -10, z: 30 };
    const high: Point3D = { x: 0, y: 12, z: 3 };
    expect(trace(terrain, low, high)).toBe(trace(terrain, high, low));
    const lowZ: Point3D = { x: 0, y: -10, z: 28 };
    expect(trace(terrain, low, lowZ)).toBe(trace(terrain, lowZ, low));
  });
});

describe("traceAntennaRay: estados previos y contrato (D21.2–5, E2, E3)", () => {
  const bounds: Bounds = { min_x: 100, min_y: 200 };
  const flat = buildGrid(1, () => 10);
  const inside: Point3D = { x: 105.5, y: 205.5, z: 12 };

  it("devuelve outside con una antena fuera de la malla, en cualquiera de las dos posiciones", () => {
    const beyond: Point3D = { x: 100 + GRID_NODES, y: 205.5, z: 12 };
    expect(traceAntennaRay(flat, bounds, 1, inside, beyond)).toBe("outside");
    expect(traceAntennaRay(flat, bounds, 1, beyond, inside)).toBe("outside");
    expect(traceAntennaRay(flat, bounds, 1, inside, { x: 99.99, y: 205.5, z: 12 })).toBe("outside");
  });

  it("devuelve outside sobre un hueco NaN y con coordenadas no finitas", () => {
    const holey = buildGrid(1, holesHeight);
    const onHole: Point3D = { x: 100 + 9, y: 200 + 9, z: 99 };
    expect(traceAntennaRay(holey, bounds, 1, inside, onHole)).toBe("outside");
    for (const bad of [Number.NaN, Infinity, -Infinity]) {
      expect(traceAntennaRay(flat, bounds, 1, inside, { x: bad, y: 205.5, z: 12 })).toBe("outside");
      expect(traceAntennaRay(flat, bounds, 1, inside, { x: 108.5, y: 205.5, z: bad })).toBe("outside");
    }
  });

  it("devuelve below-ground con z bajo el suelo y traza con z igual al suelo", () => {
    const other: Point3D = { x: 112.5, y: 208.5, z: 12 };
    expect(traceAntennaRay(flat, bounds, 1, { ...inside, z: 9.999 }, other)).toBe("below-ground");
    expect(traceAntennaRay(flat, bounds, 1, other, { ...inside, z: 9.999 })).toBe("below-ground");
    expect(traceAntennaRay(flat, bounds, 1, { ...inside, z: 10 }, { ...other, z: 10 })).toBe("visible");
  });

  it("outside gana sobre below-ground cuando una antena falla de cada forma", () => {
    const underground: Point3D = { ...inside, z: 0 };
    const beyond: Point3D = { x: 500, y: 500, z: 12 };
    expect(traceAntennaRay(flat, bounds, 1, underground, beyond)).toBe("outside");
    expect(traceAntennaRay(flat, bounds, 1, beyond, underground)).toBe("outside");
  });

  it("devuelve blocked, visible y holes con las comparaciones estrictas del LOS (sin tolerancia)", () => {
    const wall = buildGrid(1, (_row, col) => (col === 10 ? 20 : 10));
    const west: Point3D = { x: 102.5, y: 205.5, z: 22 };
    const east: Point3D = { x: 117.5, y: 205.5, z: 22 };
    expect(traceAntennaRay(wall, bounds, 1, west, east)).toBe("visible");
    expect(traceAntennaRay(wall, bounds, 1, { ...west, z: 19.999999 }, { ...east, z: 19.999999 })).toBe("blocked");
    expect(traceAntennaRay(wall, bounds, 1, { ...west, z: 20 }, { ...east, z: 20 })).toBe("visible");
    const holey = buildGrid(1, holesHeight);
    const left: Point3D = { x: 100 + 4.5, y: 200 + 9.25, z: 30 };
    const right: Point3D = { x: 100 + 14.5, y: 200 + 9.25, z: 30 };
    expect(traceAntennaRay(holey, bounds, 1, left, right)).toBe("holes");
  });

  it("un rayo bloqueado que además cruza huecos cuenta como blocked (conflicto 1)", () => {
    const holey = buildGrid(1, (row, col) => {
      if (row >= 8 && row <= 10 && col >= 8 && col <= 10) return Number.NaN;
      return col === 15 ? 40 : 10;
    });
    const left: Point3D = { x: 100 + 4.5, y: 200 + 9.25, z: 12 };
    const right: Point3D = { x: 100 + 17.5, y: 200 + 9.25, z: 12 };
    expect(traceAntennaRay(holey, bounds, 1, left, right)).toBe("blocked");
  });

  it("devuelve outside con malla vacía, de una fila, irregular o resolución no válida", () => {
    const other: Point3D = { x: 108.5, y: 205.5, z: 12 };
    expect(traceAntennaRay([], bounds, 1, inside, other)).toBe("outside");
    expect(traceAntennaRay([[1, 2, 3]], bounds, 1, inside, other)).toBe("outside");
    expect(traceAntennaRay([[1, 2], [1]], bounds, 1, inside, other)).toBe("outside");
    for (const resolution of [0, -1, Number.NaN, Infinity]) {
      expect(traceAntennaRay(flat, bounds, resolution, inside, other)).toBe("outside");
    }
    expect(traceAntennaRay(flat, { min_x: Number.NaN, min_y: 200 }, 1, inside, other)).toBe("outside");
  });

  it("no escribe en la malla ni en las posiciones (mallas y puntos congelados)", () => {
    const frozenGrid = deepFreeze(buildGrid(1, crestHeight));
    const a: Readonly<Point3D> = Object.freeze({ x: 102.5, y: 205.5, z: 30 });
    const b: Readonly<Point3D> = Object.freeze({ x: 117.5, y: 207.5, z: 30 });
    expect(() => traceAntennaRay(frozenGrid, bounds, 1, a, b)).not.toThrow();
    expect(() => antennaGroundState(frozenGrid, bounds, 1, a)).not.toThrow();
  });
});

describe("antennaGroundState (E2)", () => {
  const bounds: Bounds = { min_x: 0, min_y: 0 };
  const grid = buildGrid(1, planeHeight);

  it("distingue ok, outside y below-ground", () => {
    const ground = sampleTerrainAtCoordinates(grid, bounds, 1, 5.5, 6.25)!;
    expect(antennaGroundState(grid, bounds, 1, { x: 5.5, y: 6.25, z: ground })).toBe("ok");
    expect(antennaGroundState(grid, bounds, 1, { x: 5.5, y: 6.25, z: ground + 3 })).toBe("ok");
    expect(antennaGroundState(grid, bounds, 1, { x: 5.5, y: 6.25, z: ground - 1e-9 })).toBe("below-ground");
    expect(antennaGroundState(grid, bounds, 1, { x: -0.1, y: 6.25, z: 100 })).toBe("outside");
    expect(antennaGroundState(grid, bounds, 1, { x: 5.5, y: GRID_NODES - 0.9, z: 100 })).toBe("outside");
  });

  it("cuenta como outside una posición no finita, un hueco, una malla vacía y una resolución no válida", () => {
    expect(antennaGroundState(grid, bounds, 1, { x: Number.NaN, y: 5, z: 100 })).toBe("outside");
    expect(antennaGroundState(grid, bounds, 1, { x: 5, y: Infinity, z: 100 })).toBe("outside");
    expect(antennaGroundState(grid, bounds, 1, { x: 5, y: 5, z: Number.NaN })).toBe("outside");
    expect(antennaGroundState(buildGrid(1, holesHeight), bounds, 1, { x: 9, y: 9, z: 100 })).toBe("outside");
    expect(antennaGroundState([], bounds, 1, { x: 5, y: 5, z: 100 })).toBe("outside");
    expect(antennaGroundState(grid, bounds, 0, { x: 5, y: 5, z: 100 })).toBe("outside");
    expect(antennaGroundState(grid, bounds, -2, { x: 5, y: 5, z: 100 })).toBe("outside");
    expect(antennaGroundState(grid, bounds, Number.NaN, { x: 5, y: 5, z: 100 })).toBe("outside");
  });

  it("concuerda con traceAntennaRay: un estado previo distinto de ok es el que devuelve el rayo", () => {
    const good: Point3D = { x: 3.5, y: 3.5, z: 50 };
    const candidates: Point3D[] = [
      { x: -1, y: 3, z: 50 }, { x: 4, y: 4, z: -50 }, { x: Number.NaN, y: 4, z: 0 }, { x: 8.5, y: 2.5, z: 80 },
    ];
    for (const candidate of candidates) {
      const state = antennaGroundState(grid, bounds, 1, candidate);
      const ray = traceAntennaRay(grid, bounds, 1, good, candidate);
      if (state === "ok") expect(OUTSIDE_STATES).not.toContain(ray);
      else expect(ray).toBe(state);
    }
  });
});
