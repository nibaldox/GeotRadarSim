import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisRadarBeam, Point3D, RadarBand } from "../types/api";
import {
  assessInterference,
  compareInterferencePairs,
  pointsAt,
  resetInterferenceCacheForTests,
  worstInterferenceLevel,
} from "./interference";
import type {
  InterferenceGrid,
  InterferenceLevel,
  InterferencePair,
  InterferenceRadarInput,
  InterferenceReason,
} from "./interference";
import { traceAntennaRay } from "./terrainRay";

vi.mock("./terrainRay", async (importOriginal) => {
  const real = await importOriginal<typeof import("./terrainRay")>();
  return { ...real, traceAntennaRay: vi.fn(real.traceAntennaRay) };
});

const NODES = 40;
const RESOLUTION = 2;
const BOUNDS = { min_x: 100, min_y: -50 };
const VISIBLE = 5;
const SHADOW = 4;

/** Posición en coordenadas de malla (gx, gy) a cota z. Este (+x) es azimut 90°. */
function at(gx: number, gy: number, z = 5): Point3D {
  return { x: BOUNDS.min_x + gx * RESOLUTION, y: BOUNDS.min_y + gy * RESOLUTION, z };
}

function buildGrid(height: (row: number, col: number) => number): number[][] {
  const grid: number[][] = [];
  for (let row = 0; row < NODES; row++) {
    const values: number[] = [];
    for (let col = 0; col < NODES; col++) values.push(height(row, col));
    grid.push(values);
  }
  return grid;
}

function terrainOf(grid: number[][]): InterferenceGrid {
  return { grid, bounds: BOUNDS, resolution: RESOLUTION };
}

function flatTerrain(): InterferenceGrid {
  return terrainOf(buildGrid(() => 0));
}

function wallTerrain(): InterferenceGrid {
  return terrainOf(buildGrid((_row, col) => (col === 20 ? 50 : 0)));
}

function holesTerrain(): InterferenceGrid {
  return terrainOf(buildGrid((row, col) => (row >= 9 && row <= 11 && col >= 19 && col <= 21 ? Number.NaN : 0)));
}

function beam(
  band: RadarBand | null,
  azimuthRangeDeg: readonly [number, number] | null,
  elevationMinDeg = -30,
  elevationMaxDeg = 30,
): AnalysisRadarBeam {
  return { band, azimuthRangeDeg, elevationMinDeg, elevationMaxDeg };
}

const FACING_EAST = beam("X", [45, 135]);
const FACING_WEST = beam("X", [-135, -45]);
const FACING_NORTH = beam("X", [-30, 30]);

function radar(
  key: string,
  position: Point3D,
  radarBeam: AnalysisRadarBeam | null,
  cellStates: Uint8Array | null = null,
): InterferenceRadarInput {
  return { key, position, beam: radarBeam, cellStates };
}

function states(visibleFrom: number, visibleTo: number): Uint8Array {
  const result = new Uint8Array(NODES * NODES).fill(SHADOW);
  for (let index = visibleFrom; index < visibleTo; index++) result[index] = VISIBLE;
  return result;
}

function onlyPair(
  radars: readonly InterferenceRadarInput[],
  terrain: InterferenceGrid,
): InterferencePair {
  const assessment = assessInterference(radars, terrain, { kind: "all" });
  expect(assessment.pairs).toHaveLength(1);
  return assessment.pairs[0]!;
}

function geometry(pair: InterferencePair): Extract<InterferenceReason, { kind: "geometria" }> {
  expect(pair.reason.kind).toBe("geometria");
  return pair.reason as Extract<InterferenceReason, { kind: "geometria" }>;
}

function pairWith(level: InterferenceLevel, a: number, b: number, distanceM: number | null, shared?: number | null) {
  const reason: InterferenceReason =
    shared === undefined
      ? { kind: "sin-resultado" }
      : { kind: "geometria", lineOfSight: false, aPointsAtB: false, bPointsAtA: false, sharedCells: shared,
          sharedAreaM2: shared === null ? null : shared * 4 };
  return { a, b, level, reason, distanceM, bandA: null, bandB: null } as InterferencePair;
}

beforeEach(() => {
  resetInterferenceCacheForTests();
  vi.mocked(traceAntennaRay).mockClear();
});

describe("pointsAt: sector de azimut y elevación", () => {
  const origin = at(10, 10);

  it("sin sector (null) apunta en 360°", () => {
    const open = beam("Ku", null);
    for (const target of [at(30, 10), at(10, 30), at(-5, 10), at(10, -5)]) {
      expect(pointsAt(open, origin, target)).toBe(true);
    }
  });

  it("usa el azimut horario desde el norte: 0° norte, 90° este, 180° sur, −90° oeste", () => {
    expect(pointsAt(beam("X", [-10, 10]), origin, at(10, 30))).toBe(true);
    expect(pointsAt(beam("X", [-10, 10]), origin, at(30, 10))).toBe(false);
    expect(pointsAt(beam("X", [80, 100]), origin, at(30, 10))).toBe(true);
    expect(pointsAt(beam("X", [170, 180]), origin, at(10, -10))).toBe(true);
    expect(pointsAt(beam("X", [-100, -80]), origin, at(-10, 10))).toBe(true);
  });

  it("los bordes del sector son inclusivos, como en el LOS", () => {
    expect(pointsAt(beam("X", [90, 120]), origin, at(30, 10))).toBe(true);
    expect(pointsAt(beam("X", [60, 90]), origin, at(30, 10))).toBe(true);
    expect(pointsAt(beam("X", [90.0001, 120]), origin, at(30, 10))).toBe(false);
    expect(pointsAt(beam("X", [60, 89.9999]), origin, at(30, 10))).toBe(false);
  });

  it("un sector que cruza ±180° incluye el sur y excluye el norte", () => {
    const crossing = beam("X", [150, -150]);
    expect(pointsAt(crossing, origin, at(10, -10))).toBe(true);
    expect(pointsAt(crossing, origin, at(10, 30))).toBe(false);
    expect(pointsAt(crossing, origin, { x: origin.x - 2, y: origin.y - 40, z: 5 })).toBe(true);
    expect(pointsAt(crossing, origin, { x: origin.x + 2, y: origin.y - 40, z: 5 })).toBe(true);
    expect(pointsAt(crossing, origin, at(30, 10))).toBe(false);
  });

  it("la elevación es inclusiva en el límite, como el LOS", () => {
    const horizontal = 20;
    const target: Point3D = { x: origin.x + horizontal, y: origin.y, z: origin.z + horizontal };
    const exact = Math.atan2(horizontal, horizontal) * (180 / Math.PI);
    expect(pointsAt(beam("Ku", null, -10, exact), origin, target)).toBe(true);
    expect(pointsAt(beam("Ku", null, exact, 80), origin, target)).toBe(true);
    expect(pointsAt(beam("Ku", null, -10, exact - 1e-9), origin, target)).toBe(false);
    expect(pointsAt(beam("Ku", null, exact + 1e-9, 80), origin, target)).toBe(false);
  });

  it("falla fuera de los límites de elevación aunque el azimut esté dentro", () => {
    const steepUp: Point3D = { x: origin.x + 10, y: origin.y, z: origin.z + 200 };
    expect(pointsAt(beam("X", [45, 135], -30, 30), origin, steepUp)).toBe(false);
    const steepDown: Point3D = { x: origin.x + 10, y: origin.y, z: origin.z - 200 };
    expect(pointsAt(beam("X", [45, 135], -30, 30), origin, steepDown)).toBe(false);
  });

  it("devuelve false con posiciones no finitas", () => {
    const open = beam("Ku", null);
    expect(pointsAt(open, origin, { x: Number.NaN, y: 0, z: 0 })).toBe(false);
    expect(pointsAt(open, origin, { x: 0, y: Infinity, z: 0 })).toBe(false);
    expect(pointsAt(open, { x: 0, y: 0, z: Number.NaN }, origin)).toBe(false);
  });
});

describe("assessInterference: algoritmo por par, un test por fila", () => {
  const a = at(10, 10);
  const b = at(30, 10);

  it("1. posición no finita: sin-datos / fuera-del-terreno, nombra la antena y distanceM es null", () => {
    const cases: [Point3D, Point3D, string][] = [
      [{ ...a, x: Number.NaN }, b, "a"],
      [a, { ...b, z: Infinity }, "b"],
      [{ ...a, y: -Infinity }, { ...b, x: Number.NaN }, "ambos"],
    ];
    for (const [first, second, which] of cases) {
      const pair = onlyPair([radar("a", first, FACING_EAST), radar("b", second, FACING_WEST)], flatTerrain());
      expect(pair.level).toBe("sin-datos");
      expect(pair.reason).toEqual({ kind: "fuera-del-terreno", which });
      expect(pair.distanceM).toBeNull();
    }
  });

  it("1. gana sobre la falta de beam y de banda, y sobre misma posición con NaN", () => {
    const pair = onlyPair([radar("a", { ...a, x: Number.NaN }, null), radar("b", b, null)], flatTerrain());
    expect(pair.reason).toEqual({ kind: "fuera-del-terreno", which: "a" });
    const nanSame = assessInterference(
      [radar("a", { ...a, x: Number.NaN }, FACING_EAST), radar("b", { ...a, x: Number.NaN }, FACING_WEST)],
      flatTerrain(),
      { kind: "all" },
    );
    expect(nanSame.omittedSamePosition).toBe(0);
    expect(nanSame.pairs).toHaveLength(1);
  });

  it("2. misma x e y exactas: se omite y se cuenta, aunque la cota difiera", () => {
    const same = assessInterference([radar("a", a, FACING_EAST), radar("b", { ...a }, FACING_WEST)], flatTerrain(),
      { kind: "all" });
    expect(same.pairs).toEqual([]);
    expect(same.omittedSamePosition).toBe(1);
    const otherZ = assessInterference([radar("a", a, FACING_EAST), radar("b", { ...a, z: 40 }, FACING_WEST)],
      flatTerrain(), { kind: "all" });
    expect(otherZ.pairs).toEqual([]);
    expect(otherZ.omittedSamePosition).toBe(1);
  });

  it("2. a un centímetro ya es un par (igualdad exacta, sin umbral)", () => {
    const nearby = { ...a, x: a.x + 0.01 };
    const near = onlyPair([radar("a", a, FACING_EAST), radar("b", nearby, FACING_WEST)], flatTerrain());
    expect(near.distanceM).toBeCloseTo(0.01, 12);
  });

  it("2. gana sobre la falta de beam (un par omitido no es «sin parámetros»)", () => {
    const same = assessInterference([radar("a", a, null), radar("b", { ...a }, null)], flatTerrain(), { kind: "all" });
    expect(same.pairs).toEqual([]);
    expect(same.omittedSamePosition).toBe(1);
  });

  it("3. beam ausente en alguna: sin-datos / sin-parametros, con la banda del otro", () => {
    for (const [beamA, beamB] of [[null, FACING_WEST], [FACING_EAST, null], [null, null]] as const) {
      const pair = onlyPair([radar("a", a, beamA), radar("b", b, beamB)], flatTerrain());
      expect(pair.level).toBe("sin-datos");
      expect(pair.reason).toEqual({ kind: "sin-parametros" });
      expect(pair.bandA).toBe(beamA?.band ?? null);
      expect(pair.bandB).toBe(beamB?.band ?? null);
    }
  });

  it("3. gana sobre la banda sin especificar", () => {
    const pair = onlyPair([radar("a", a, null), radar("b", b, beam(null, null))], flatTerrain());
    expect(pair.reason).toEqual({ kind: "sin-parametros" });
  });

  it("4. banda null en alguna: sin-datos / banda-sin-especificar con which a, b o ambos", () => {
    const cases: [RadarBand | null, RadarBand | null, string][] = [
      [null, "X", "a"], [null, "otra", "a"], ["Ku", null, "b"], [null, null, "ambos"],
    ];
    for (const [bandA, bandB, which] of cases) {
      const pair = onlyPair([radar("a", a, beam(bandA, null)), radar("b", b, beam(bandB, null))], flatTerrain());
      expect(pair.level).toBe("sin-datos");
      expect(pair.reason).toEqual({ kind: "banda-sin-especificar", which });
      expect(pair.bandA).toBe(bandA);
      expect(pair.bandB).toBe(bandB);
    }
  });

  it("4. otra frente a otra: sin-datos / banda-otra (no se sabe si coinciden)", () => {
    const pair = onlyPair([radar("a", a, beam("otra", null)), radar("b", b, beam("otra", null))], flatTerrain());
    expect(pair.level).toBe("sin-datos");
    expect(pair.reason).toEqual({ kind: "banda-otra" });
  });

  it("4. bandas distintas (incluida otra frente a X o Ku): sin-riesgo / bandas-distintas con las bandas", () => {
    const combos: [RadarBand, RadarBand][] = [["X", "Ku"], ["Ku", "X"], ["otra", "X"], ["Ku", "otra"]];
    for (const [bandA, bandB] of combos) {
      const pair = onlyPair([radar("a", a, beam(bandA, null)), radar("b", b, beam(bandB, null))], wallTerrain());
      expect(pair.level).toBe("sin-riesgo");
      expect(pair.reason).toEqual({ kind: "bandas-distintas", bandA, bandB });
      expect(pair.bandA).toBe(bandA);
      expect(pair.bandB).toBe(bandB);
      expect(pair.distanceM).toBe(40);
    }
    expect(vi.mocked(traceAntennaRay)).not.toHaveBeenCalled();
  });

  it("5. rayo fuera de la malla: sin-datos / fuera-del-terreno, nombra la antena afuera", () => {
    const outside = at(100, 10);
    const first = onlyPair([radar("a", a, FACING_EAST), radar("b", outside, FACING_WEST)], flatTerrain());
    expect(first.level).toBe("sin-datos");
    expect(first.reason).toEqual({ kind: "fuera-del-terreno", which: "b" });
    const second = onlyPair([radar("a", outside, FACING_EAST), radar("b", b, FACING_WEST)], flatTerrain());
    expect(second.reason).toEqual({ kind: "fuera-del-terreno", which: "a" });
    const both = onlyPair([radar("a", outside, FACING_EAST), radar("b", at(-50, 3), FACING_WEST)], flatTerrain());
    expect(both.reason).toEqual({ kind: "fuera-del-terreno", which: "ambos" });
  });

  it("5. antena sobre un hueco NaN cuenta como fuera del terreno", () => {
    const onHole = at(20, 10);
    const pair = onlyPair([radar("a", a, FACING_EAST), radar("b", onHole, FACING_WEST)], holesTerrain());
    expect(pair.reason).toEqual({ kind: "fuera-del-terreno", which: "b" });
  });

  it("5. antena bajo el terreno: sin-datos / bajo-el-terreno, nombra la antena", () => {
    const underground = at(30, 10, -1);
    const first = onlyPair([radar("a", a, FACING_EAST), radar("b", underground, FACING_WEST)], flatTerrain());
    expect(first.level).toBe("sin-datos");
    expect(first.reason).toEqual({ kind: "bajo-el-terreno", which: "b" });
    const second = onlyPair([radar("a", at(10, 10, -1), FACING_EAST), radar("b", b, FACING_WEST)], flatTerrain());
    expect(second.reason).toEqual({ kind: "bajo-el-terreno", which: "a" });
    const both = onlyPair([radar("a", at(10, 10, -1), FACING_EAST), radar("b", underground, FACING_WEST)],
      flatTerrain());
    expect(both.reason).toEqual({ kind: "bajo-el-terreno", which: "ambos" });
  });

  it("5. caso mixto (E2): una fuera y otra bajo el terreno gana fuera-del-terreno y nombra solo a la de fuera", () => {
    const outside = at(100, 10);
    const underground = at(10, 10, -1);
    const aOutside = onlyPair([radar("a", outside, FACING_EAST), radar("b", underground, FACING_WEST)], flatTerrain());
    expect(aOutside.reason).toEqual({ kind: "fuera-del-terreno", which: "a" });
    const bOutside = onlyPair([radar("a", underground, FACING_EAST), radar("b", outside, FACING_WEST)], flatTerrain());
    expect(bOutside.reason).toEqual({ kind: "fuera-del-terreno", which: "b" });
  });

  it("5. con z igual al suelo se traza (no es bajo el terreno)", () => {
    const pair = onlyPair([radar("a", at(10, 10, 0), FACING_EAST), radar("b", at(30, 10, 0), FACING_WEST)],
      flatTerrain());
    expect(pair.level).toBe("alto");
  });

  it("5. rayo por huecos sin bloqueo: sin-datos / huecos", () => {
    const pair = onlyPair([radar("a", a, FACING_EAST), radar("b", b, FACING_WEST)], holesTerrain());
    expect(pair.level).toBe("sin-datos");
    expect(pair.reason).toEqual({ kind: "huecos" });
  });

  it("5. un rayo bloqueado que además cruza huecos cuenta como bloqueado (conflicto 1)", () => {
    const grid = buildGrid((row, col) => {
      if (row >= 9 && row <= 11 && col >= 14 && col <= 16) return Number.NaN;
      return col === 22 ? 50 : 0;
    });
    const pair = onlyPair(
      [radar("a", a, FACING_EAST, states(0, 100)), radar("b", b, FACING_WEST, states(0, 100))],
      terrainOf(grid),
    );
    expect(pair.level).toBe("bajo");
    expect(geometry(pair).lineOfSight).toBe(false);
  });

  it("6. aPointsAtB y bPointsAtA salen de pointsAt de cada haz", () => {
    const onlyA = geometry(onlyPair([radar("a", a, FACING_EAST), radar("b", b, FACING_NORTH)], flatTerrain()));
    expect([onlyA.aPointsAtB, onlyA.bPointsAtA]).toEqual([true, false]);
    const onlyB = geometry(onlyPair([radar("a", a, FACING_NORTH), radar("b", b, FACING_WEST)], flatTerrain()));
    expect([onlyB.aPointsAtB, onlyB.bPointsAtA]).toEqual([false, true]);
    const none = geometry(onlyPair([radar("a", a, FACING_NORTH), radar("b", b, FACING_NORTH)], flatTerrain()));
    expect([none.aPointsAtB, none.bPointsAtA]).toEqual([false, false]);
  });

  it("7. sharedCells cuenta las celdas VISIBLE en ambos y sharedAreaM2 = celdas · res²", () => {
    const pair = onlyPair(
      [radar("a", a, FACING_EAST, states(0, 300)), radar("b", b, FACING_WEST, states(100, 400))],
      flatTerrain(),
    );
    const reason = geometry(pair);
    expect(reason.sharedCells).toBe(200);
    expect(reason.sharedAreaM2).toBe(200 * RESOLUTION * RESOLUTION);
  });

  it("7. sin cellStates o con largo distinto a filas·columnas: null, nunca 0", () => {
    const wrong = new Uint8Array(10).fill(VISIBLE);
    const cases: [Uint8Array | null, Uint8Array | null][] = [
      [null, null], [states(0, 100), null], [null, states(0, 100)], [wrong, states(0, 100)], [states(0, 100), wrong],
      [new Uint8Array(NODES * NODES + 1).fill(VISIBLE), states(0, 100)],
    ];
    for (const [first, second] of cases) {
      const pair = onlyPair([radar("a", a, FACING_EAST, first), radar("b", b, FACING_WEST, second)], flatTerrain());
      expect(pair.level).toBe("alto");
      expect(geometry(pair).sharedCells).toBeNull();
      expect(geometry(pair).sharedAreaM2).toBeNull();
    }
  });

  it("8. visible y ambos apuntan: alto (D4)", () => {
    const pair = onlyPair([radar("a", a, FACING_EAST), radar("b", b, FACING_WEST)], flatTerrain());
    expect(pair.level).toBe("alto");
    expect(geometry(pair)).toMatchObject({ lineOfSight: true, aPointsAtB: true, bPointsAtA: true });
  });

  it("8. visible y solo uno apunta: medio, sea a o b (D5)", () => {
    expect(onlyPair([radar("a", a, FACING_EAST), radar("b", b, FACING_NORTH)], flatTerrain()).level).toBe("medio");
    expect(onlyPair([radar("a", a, FACING_NORTH), radar("b", b, FACING_WEST)], flatTerrain()).level).toBe("medio");
  });

  it("8. visible y ninguno apunta: bajo (D7), con o sin pared compartida", () => {
    const withoutStates = onlyPair([radar("a", a, FACING_NORTH), radar("b", b, FACING_NORTH)], flatTerrain());
    expect(withoutStates.level).toBe("bajo");
    const noShared = onlyPair(
      [radar("a", a, FACING_NORTH, states(0, 50)), radar("b", b, FACING_NORTH, states(100, 150))],
      flatTerrain(),
    );
    expect(noShared.level).toBe("bajo");
    expect(geometry(noShared)).toMatchObject({ lineOfSight: true, sharedCells: 0, sharedAreaM2: 0 });
  });

  it("8. bloqueado con pared compartida (≥ 1 celda): bajo (D6/D19)", () => {
    const one = onlyPair(
      [radar("a", a, FACING_EAST, states(7, 8)), radar("b", b, FACING_WEST, states(7, 8))],
      wallTerrain(),
    );
    expect(one.level).toBe("bajo");
    expect(geometry(one)).toMatchObject({ lineOfSight: false, sharedCells: 1, sharedAreaM2: 4 });
  });

  it("8. bloqueado y sin celdas en común: sin-riesgo con razón geometria", () => {
    const pair = onlyPair(
      [radar("a", a, FACING_EAST, states(0, 100)), radar("b", b, FACING_WEST, states(100, 200))],
      wallTerrain(),
    );
    expect(pair.level).toBe("sin-riesgo");
    expect(geometry(pair)).toMatchObject({ lineOfSight: false, sharedCells: 0, sharedAreaM2: 0 });
  });

  it("8. bloqueado y sin resultado (null o largo erróneo): sin-datos / sin-resultado", () => {
    const cases: [Uint8Array | null, Uint8Array | null][] = [
      [null, null], [states(0, 100), null], [new Uint8Array(3), states(0, 100)],
    ];
    for (const [first, second] of cases) {
      const pair = onlyPair([radar("a", a, FACING_EAST, first), radar("b", b, FACING_WEST, second)], wallTerrain());
      expect(pair.level).toBe("sin-datos");
      expect(pair.reason).toEqual({ kind: "sin-resultado" });
    }
  });

  it("9. distanceM es la distancia 3D entre antenas", () => {
    const pair = onlyPair([radar("a", at(10, 10, 5), FACING_EAST), radar("b", at(30, 25, 29), FACING_WEST)],
      flatTerrain());
    expect(pair.distanceM).toBeCloseTo(Math.hypot(40, 30, 24), 12);
  });

  it("E1. la banda va en el par en todos los niveles: alto, medio, bajo, sin-riesgo y sin-datos", () => {
    const high = onlyPair([radar("a", a, FACING_EAST), radar("b", b, FACING_WEST)], flatTerrain());
    expect([high.level, high.bandA, high.bandB]).toEqual(["alto", "X", "X"]);
    const kuMedium = onlyPair([radar("a", a, beam("Ku", [45, 135])), radar("b", b, beam("Ku", [-30, 30]))],
      flatTerrain());
    expect([kuMedium.level, kuMedium.bandA, kuMedium.bandB]).toEqual(["medio", "Ku", "Ku"]);
    const low = onlyPair([radar("a", a, beam("Ku", [-30, 30])), radar("b", b, beam("Ku", [-30, 30]))], flatTerrain());
    expect([low.level, low.bandA, low.bandB]).toEqual(["bajo", "Ku", "Ku"]);
    const none = onlyPair([radar("a", a, FACING_EAST), radar("b", b, beam("Ku", [-135, -45]))], flatTerrain());
    expect([none.level, none.bandA, none.bandB]).toEqual(["sin-riesgo", "X", "Ku"]);
    const unknown = onlyPair([radar("a", a, beam("X", null)), radar("b", b, beam(null, null))], flatTerrain());
    expect([unknown.level, unknown.bandA, unknown.bandB]).toEqual(["sin-datos", "X", null]);
  });
});

describe("assessInterference: simetría, alcance y entradas", () => {
  const a = at(10, 10);
  const b = at(30, 10);

  function mirrored(pair: InterferencePair): InterferencePair {
    const reason = pair.reason;
    if (reason.kind === "geometria") {
      return { ...pair, bandA: pair.bandB, bandB: pair.bandA,
        reason: { ...reason, aPointsAtB: reason.bPointsAtA, bPointsAtA: reason.aPointsAtB } };
    }
    if (reason.kind === "bandas-distintas") {
      return { ...pair, bandA: pair.bandB, bandB: pair.bandA,
        reason: { kind: "bandas-distintas", bandA: reason.bandB, bandB: reason.bandA } };
    }
    if ("which" in reason && reason.which !== "ambos") {
      const which = reason.which === "a" ? "b" : "a";
      return { ...pair, bandA: pair.bandB, bandB: pair.bandA, reason: { ...reason, which } };
    }
    return { ...pair, bandA: pair.bandB, bandB: pair.bandA };
  }

  it("A→B y B→A dan el mismo nivel, distancia y celdas, con los campos de a y b intercambiados", () => {
    const scenarios: [InterferenceRadarInput, InterferenceRadarInput, InterferenceGrid][] = [
      [radar("a", a, FACING_EAST, states(0, 300)), radar("b", b, FACING_WEST, states(100, 400)), flatTerrain()],
      [radar("a", a, FACING_EAST, states(0, 300)), radar("b", b, FACING_NORTH, states(100, 400)), wallTerrain()],
      [radar("a", a, FACING_NORTH), radar("b", b, FACING_WEST), flatTerrain()],
      [radar("a", a, beam("X", null)), radar("b", b, beam("Ku", null)), flatTerrain()],
      [radar("a", a, FACING_EAST), radar("b", at(100, 10), FACING_WEST), flatTerrain()],
      [radar("a", a, FACING_EAST), radar("b", b, FACING_WEST), holesTerrain()],
    ];
    for (const [first, second, terrain] of scenarios) {
      const forward = assessInterference([first, second], terrain, { kind: "all" }).pairs[0]!;
      const backward = assessInterference([second, first], terrain, { kind: "all" }).pairs[0]!;
      expect(backward).toEqual(mirrored(forward));
    }
  });

  it("scope all evalúa todos los pares y scope anchor solo los del radar ancla, con a < b", () => {
    const radars = [
      radar("r0", at(5, 5), FACING_EAST),
      radar("r1", at(15, 5), FACING_WEST),
      radar("r2", at(25, 5), FACING_EAST),
      radar("r3", at(35, 5), FACING_WEST),
    ];
    const all = assessInterference(radars, flatTerrain(), { kind: "all" });
    expect(all.pairs).toHaveLength(6);
    const anchored = assessInterference(radars, flatTerrain(), { kind: "anchor", index: 2 });
    expect(anchored.pairs.map((pair) => [pair.a, pair.b])).toHaveLength(3);
    for (const pair of anchored.pairs) {
      expect(pair.a).toBeLessThan(pair.b);
      expect([pair.a, pair.b]).toContain(2);
      expect(all.pairs).toContainEqual(pair);
    }
  });

  it("scope anchor con índice inválido o un solo radar no devuelve pares", () => {
    const radars = [radar("r0", at(5, 5), FACING_EAST), radar("r1", at(15, 5), FACING_WEST)];
    for (const index of [-1, 2, 0.5, Number.NaN]) {
      expect(assessInterference(radars, flatTerrain(), { kind: "anchor", index })).toEqual({
        pairs: [],
        omittedSamePosition: 0,
      });
    }
    expect(assessInterference([radars[0]!], flatTerrain(), { kind: "all" }).pairs).toEqual([]);
    expect(assessInterference([], flatTerrain(), { kind: "all" }).pairs).toEqual([]);
  });

  it("cuenta las omisiones por misma posición solo de los pares evaluados", () => {
    const radars = [radar("r0", at(5, 5), FACING_EAST), radar("r1", at(5, 5, 9), FACING_WEST),
      radar("r2", at(25, 5), FACING_EAST)];
    const all = assessInterference(radars, flatTerrain(), { kind: "all" });
    expect(all.omittedSamePosition).toBe(1);
    expect(all.pairs).toHaveLength(2);
    const anchorOnTwo = assessInterference(radars, flatTerrain(), { kind: "anchor", index: 2 });
    expect(anchorOnTwo.omittedSamePosition).toBe(0);
    expect(anchorOnTwo.pairs).toHaveLength(2);
    const anchorOnOne = assessInterference(radars, flatTerrain(), { kind: "anchor", index: 1 });
    expect(anchorOnOne.omittedSamePosition).toBe(1);
  });

  it("devuelve los pares ordenados por compareInterferencePairs", () => {
    const radars = [
      radar("r0", at(5, 5), FACING_EAST),
      radar("r1", at(35, 5), FACING_WEST),
      radar("r2", at(15, 5), FACING_WEST),
      radar("r3", at(25, 30), beam("Ku", null)),
      radar("r4", at(25, 35, -9), FACING_EAST),
    ];
    const { pairs } = assessInterference(radars, flatTerrain(), { kind: "all" });
    const sorted = [...pairs].sort(compareInterferencePairs);
    expect(pairs).toEqual(sorted);
    expect(new Set(pairs.map((pair) => pair.level)).size).toBeGreaterThan(2);
  });

  it("con malla vacía o resolución no válida, los pares de la misma banda quedan sin-datos / fuera (ambos)", () => {
    const radars = [radar("a", a, FACING_EAST), radar("b", b, FACING_WEST)];
    const invalid: InterferenceGrid[] = [
      { grid: [], bounds: BOUNDS, resolution: RESOLUTION },
      { grid: [[]], bounds: BOUNDS, resolution: RESOLUTION },
      { grid: buildGrid(() => 0), bounds: BOUNDS, resolution: 0 },
      { grid: buildGrid(() => 0), bounds: BOUNDS, resolution: -2 },
      { grid: buildGrid(() => 0), bounds: BOUNDS, resolution: Number.NaN },
    ];
    for (const terrain of invalid) {
      const pair = onlyPair(radars, terrain);
      expect(pair.level).toBe("sin-datos");
      expect(pair.reason).toEqual({ kind: "fuera-del-terreno", which: "ambos" });
    }
  });

  it("nunca devuelve NaN en distanceM ni en sharedAreaM2, con posiciones no finitas o resultados raros", () => {
    const bad = [Number.NaN, Infinity, -Infinity];
    const radars: InterferenceRadarInput[] = [radar("r0", a, FACING_EAST, states(0, 50))];
    for (const [index, value] of bad.entries()) {
      radars.push(radar(`x${index}`, { x: value, y: 10, z: 5 }, FACING_WEST, states(0, 50)));
      radars.push(radar(`z${index}`, { x: 120 + index, y: 10, z: value }, FACING_WEST, states(0, 50)));
    }
    const { pairs } = assessInterference(radars, flatTerrain(), { kind: "all" });
    expect(pairs).toHaveLength((radars.length * (radars.length - 1)) / 2);
    for (const pair of pairs) {
      expect(Number.isNaN(pair.distanceM)).toBe(false);
      if (pair.reason.kind === "geometria") expect(Number.isNaN(pair.reason.sharedAreaM2)).toBe(false);
    }
  });

  it("no escribe en la malla, en los radares ni en los cellStates", () => {
    const grid = buildGrid((_row, col) => (col === 20 ? 50 : 0));
    for (const row of grid) Object.freeze(row);
    Object.freeze(grid);
    const first = radar("a", a, FACING_EAST, states(0, 100));
    const second = radar("b", b, FACING_WEST, states(0, 100));
    const radars = Object.freeze([Object.freeze(first), Object.freeze(second)]);
    const before = [Array.from(first.cellStates!), Array.from(second.cellStates!)];
    expect(() => assessInterference(radars, terrainOf(grid), { kind: "all" })).not.toThrow();
    expect([Array.from(first.cellStates!), Array.from(second.cellStates!)]).toEqual(before);
  });

  it("caso de humo: 8 radares con muro y hueco, 28 pares, con conteos literales por nivel y por motivo", () => {
    const grid = buildGrid((row, col) => {
      if (row >= 9 && row <= 11 && col >= 19 && col <= 21) return Number.NaN;
      return col === 14 ? 50 : row * 0.1;
    });
    const terrain = terrainOf(grid);
    const northOnly = [-90, 90] as const;
    const scene: [RadarBand, number, number, readonly [number, number] | null][] = [
      ["X", 4, 6, null], ["Ku", 16, 10, northOnly], ["X", 12, 20, null], ["Ku", 10, 27, northOnly],
      ["X", 20, 9, null], ["Ku", 28, 10, northOnly], ["X", 24, 23, null], ["Ku", 32, 30, northOnly],
    ];
    const radars = scene.map(([band, gx, gy, sector], index) => {
      return radar(`r${index}`, at(gx, gy), beam(band, sector), states(0, 400 + index));
    });
    const { pairs, omittedSamePosition } = assessInterference(radars, terrain, { kind: "all" });
    expect(pairs).toHaveLength(28);
    expect(omittedSamePosition).toBe(0);
    const byLevel: Record<string, number> = {};
    const byReason: Record<string, number> = {};
    for (const pair of pairs) {
      byLevel[pair.level] = (byLevel[pair.level] ?? 0) + 1;
      byReason[pair.reason.kind] = (byReason[pair.reason.kind] ?? 0) + 1;
    }
    // Escena leída a mano: X–X (0,2) alto; (0,6) y (2,6) cruzan el muro: bajo; (0,4), (2,4) y (4,6) tocan la antena
    // sobre el hueco: fuera. Ku–Ku (1,7) y (5,7): medio; (1,3), (3,5) y (3,7) cruzan el muro: bajo; (1,5) cruza el
    // hueco: huecos. Las 16 combinaciones X–Ku: bandas distintas.
    expect(byLevel).toEqual({ alto: 1, medio: 2, bajo: 5, "sin-datos": 4, "sin-riesgo": 16 });
    expect(byReason).toEqual({ geometria: 8, "fuera-del-terreno": 3, huecos: 1, "bandas-distintas": 16 });
    const outside = pairs.filter((pair) => pair.reason.kind === "fuera-del-terreno");
    expect(outside.map((pair) => [pair.a, pair.b, (pair.reason as { which: string }).which])).toEqual([
      [0, 4, "b"], [2, 4, "b"], [4, 6, "a"],
    ]);
    expect(pairs.filter((pair) => pair.reason.kind === "huecos").map((pair) => [pair.a, pair.b])).toEqual([[1, 5]]);
    for (const pair of pairs) {
      const ray = traceAntennaRay(terrain.grid, terrain.bounds, terrain.resolution,
        radars[pair.a]!.position, radars[pair.b]!.position);
      if (pair.bandA !== pair.bandB) expect(pair.level).toBe("sin-riesgo");
      else if (ray === "outside") expect(pair.reason.kind).toBe("fuera-del-terreno");
      else if (ray === "holes") expect(pair.reason.kind).toBe("huecos");
      else expect(geometry(pair).lineOfSight).toBe(ray === "visible");
    }
  });
});

describe("compareInterferencePairs y worstInterferenceLevel", () => {
  it("ordena alto, medio, bajo, sin-datos, sin-riesgo", () => {
    const pairs = [
      pairWith("sin-riesgo", 0, 1, 10), pairWith("sin-datos", 0, 2, null), pairWith("bajo", 0, 3, 10, 5),
      pairWith("medio", 0, 4, 10, 1), pairWith("alto", 0, 5, 10, 1),
    ];
    pairs.sort(compareInterferencePairs);
    expect(pairs.map((pair) => pair.level)).toEqual(["alto", "medio", "bajo", "sin-datos", "sin-riesgo"]);
  });

  it("dentro de alto y medio, distancia ascendente; empate por (a, b)", () => {
    for (const level of ["alto", "medio"] as const) {
      const pairs = [pairWith(level, 2, 3, 50), pairWith(level, 1, 2, 80), pairWith(level, 0, 3, 50),
        pairWith(level, 0, 2, 20)];
      pairs.sort(compareInterferencePairs);
      expect(pairs.map((pair) => [pair.a, pair.b])).toEqual([[0, 2], [0, 3], [2, 3], [1, 2]]);
    }
  });

  it("dentro de bajo, más celdas compartidas primero (D19); sin celdas al final; empate por (a, b)", () => {
    const pairs = [pairWith("bajo", 0, 1, 5, 10), pairWith("bajo", 0, 2, 5, null), pairWith("bajo", 1, 2, 5, 900),
      pairWith("bajo", 0, 3, 5, 10), pairWith("bajo", 0, 4, 5, 0)];
    pairs.sort(compareInterferencePairs);
    expect(pairs.map((pair) => [pair.a, pair.b])).toEqual([[1, 2], [0, 1], [0, 3], [0, 4], [0, 2]]);
  });

  it("dentro de sin-datos y sin-riesgo ordena por (a, b)", () => {
    const pairs = [pairWith("sin-riesgo", 1, 2, 3), pairWith("sin-riesgo", 0, 3, 99), pairWith("sin-riesgo", 0, 2, 1)];
    pairs.sort(compareInterferencePairs);
    expect(pairs.map((pair) => [pair.a, pair.b])).toEqual([[0, 2], [0, 3], [1, 2]]);
    expect(compareInterferencePairs(pairWith("sin-datos", 0, 1, null), pairWith("sin-datos", 0, 1, null))).toBe(0);
  });

  it("worstInterferenceLevel: null sin pares y el nivel más grave en el orden de compareInterferencePairs", () => {
    expect(worstInterferenceLevel([])).toBeNull();
    expect(worstInterferenceLevel([pairWith("sin-riesgo", 0, 1, 1)])).toBe("sin-riesgo");
    const noRiskAndNoData = [pairWith("sin-riesgo", 0, 1, 1), pairWith("sin-datos", 0, 2, null)];
    expect(worstInterferenceLevel(noRiskAndNoData)).toBe("sin-datos");
    expect(worstInterferenceLevel([pairWith("sin-datos", 0, 2, null), pairWith("bajo", 0, 1, 1, 1)])).toBe("bajo");
    expect(worstInterferenceLevel([pairWith("bajo", 0, 1, 1, 1), pairWith("medio", 0, 2, 1, 1),
      pairWith("alto", 1, 2, 1, 1)])).toBe("alto");
  });
});

describe("caché por par (D20)", () => {
  const a = at(10, 10);
  const b = at(30, 10);

  it("repetir la llamada da lo mismo y el rayo se traza una sola vez, también con A y B intercambiados", () => {
    const terrain = flatTerrain();
    const radars = [radar("a", a, FACING_EAST, states(0, 300)), radar("b", b, FACING_WEST, states(100, 400))];
    const first = assessInterference(radars, terrain, { kind: "all" });
    expect(vi.mocked(traceAntennaRay)).toHaveBeenCalledTimes(1);
    expect(assessInterference(radars, terrain, { kind: "all" })).toEqual(first);
    const swapped = assessInterference([radars[1]!, radars[0]!], terrain, { kind: "all" });
    expect(swapped.pairs[0]!.distanceM).toBe(first.pairs[0]!.distanceM);
    expect(vi.mocked(traceAntennaRay)).toHaveBeenCalledTimes(1);
  });

  it("con otro cell_states el conteo cambia; repetir lo mismo da lo mismo", () => {
    const terrain = flatTerrain();
    const first = radar("a", a, FACING_EAST, states(0, 300));
    const second = radar("b", b, FACING_WEST, states(100, 400));
    const otherSecond = radar("b", b, FACING_WEST, states(250, 400));
    expect(geometry(onlyPair([first, second], terrain)).sharedCells).toBe(200);
    expect(geometry(onlyPair([first, otherSecond], terrain)).sharedCells).toBe(50);
    expect(geometry(onlyPair([first, second], terrain)).sharedCells).toBe(200);
    expect(geometry(onlyPair([first, otherSecond], terrain)).sharedCells).toBe(50);
    expect(geometry(onlyPair([second, first], terrain)).sharedCells).toBe(200);
  });

  it("el conteo cacheado depende de la identidad del arreglo; resetInterferenceCacheForTests lo limpia", () => {
    const terrain = flatTerrain();
    const statesA = states(0, 300);
    const first = radar("a", a, FACING_EAST, statesA);
    const second = radar("b", b, FACING_WEST, states(100, 400));
    expect(geometry(onlyPair([first, second], terrain)).sharedCells).toBe(200);
    statesA.fill(SHADOW);
    expect(geometry(onlyPair([first, second], terrain)).sharedCells).toBe(200);
    resetInterferenceCacheForTests();
    expect(geometry(onlyPair([first, second], terrain)).sharedCells).toBe(0);
  });

  it("con otra malla (otro objeto) el estado del rayo cambia", () => {
    const radars = [radar("a", a, FACING_EAST, states(0, 300)), radar("b", b, FACING_WEST, states(100, 400))];
    expect(onlyPair(radars, flatTerrain()).level).toBe("alto");
    expect(onlyPair(radars, wallTerrain()).level).toBe("bajo");
    expect(onlyPair(radars, holesTerrain()).level).toBe("sin-datos");
    expect(onlyPair(radars, flatTerrain()).level).toBe("alto");
  });

  it("con otros límites o resolución de la misma malla, el estado del rayo cambia", () => {
    const grid = buildGrid((_row, col) => (col === 20 ? 50 : 0));
    const radars = [radar("a", a, FACING_EAST, states(0, 100)), radar("b", b, FACING_WEST, states(0, 100))];
    expect(onlyPair(radars, { grid, bounds: BOUNDS, resolution: RESOLUTION }).reason.kind).toBe("geometria");
    const shifted = onlyPair(radars, { grid, bounds: { min_x: 5000, min_y: BOUNDS.min_y }, resolution: RESOLUTION });
    expect(shifted.reason).toEqual({ kind: "fuera-del-terreno", which: "ambos" });
    const finer = onlyPair(radars, { grid, bounds: BOUNDS, resolution: 1 });
    expect(finer.reason).toEqual({ kind: "fuera-del-terreno", which: "b" });
  });

  it("con otra posición el estado del rayo cambia", () => {
    const terrain = wallTerrain();
    const south = states(0, 100);
    const north = states(0, 100);
    function pairAt(second: Point3D, first: Point3D = a): InterferencePair {
      return onlyPair([radar("a", first, FACING_EAST, south), radar("b", second, FACING_WEST, north)], terrain);
    }
    expect(geometry(pairAt(at(18, 10))).lineOfSight).toBe(true);
    expect(geometry(pairAt(at(22, 10))).lineOfSight).toBe(false);
    expect(geometry(pairAt(at(18, 10))).lineOfSight).toBe(true);
    expect(geometry(pairAt(at(22, 10, 60), at(10, 10, 60))).lineOfSight).toBe(true);
  });

  it("no guarda niveles ni motivos: un haz distinto con los mismos resultados cambia el nivel sin reiniciar", () => {
    const terrain = flatTerrain();
    const statesA = states(0, 300);
    const statesB = states(100, 400);
    const both = onlyPair([radar("a", a, FACING_EAST, statesA), radar("b", b, FACING_WEST, statesB)], terrain);
    const onlyOne = onlyPair([radar("a", a, FACING_EAST, statesA), radar("b", b, FACING_NORTH, statesB)], terrain);
    const neither = onlyPair([radar("a", a, FACING_NORTH, statesA), radar("b", b, FACING_NORTH, statesB)], terrain);
    const kuWest = beam("Ku", [-135, -45]);
    const differentBands = onlyPair([radar("a", a, FACING_EAST, statesA), radar("b", b, kuWest, statesB)], terrain);
    expect([both.level, onlyOne.level, neither.level, differentBands.level]).toEqual([
      "alto", "medio", "bajo", "sin-riesgo",
    ]);
    expect(vi.mocked(traceAntennaRay)).toHaveBeenCalledTimes(1);
  });
});

describe("haz o banda no válidos: sin datos, nunca un nivel falso (revisión de A1: beta-1, beta-2, beta-5)", () => {
  const a = at(10, 10);
  const b = at(30, 10);

  function malformed(radarBeam: Partial<AnalysisRadarBeam>): AnalysisRadarBeam {
    return { ...beam("X", null), ...radarBeam };
  }

  it("beta-1: límites de elevación no finitos o mín > máx dan sin-datos / sin-parametros, no alto", () => {
    const invalid = [
      malformed({ elevationMinDeg: Number.NaN, elevationMaxDeg: Number.NaN }),
      malformed({ elevationMinDeg: Number.NaN }),
      malformed({ elevationMaxDeg: Number.NaN }),
      malformed({ elevationMinDeg: -Infinity }),
      malformed({ elevationMaxDeg: Infinity }),
      malformed({ elevationMinDeg: 30, elevationMaxDeg: -30 }),
    ];
    for (const bad of invalid) {
      for (const [beamA, beamB] of [[bad, bad], [bad, FACING_WEST], [FACING_EAST, bad]] as const) {
        const pair = onlyPair([radar("a", a, beamA), radar("b", b, beamB)], flatTerrain());
        expect(pair.level, JSON.stringify(bad)).toBe("sin-datos");
        expect(pair.reason).toEqual({ kind: "sin-parametros" });
      }
    }
  });

  it("beta-1: un extremo del sector no finito (o un sector que no es un par) da sin-datos / sin-parametros", () => {
    const sectors: unknown[] = [
      [Number.NaN, Number.NaN], [Number.NaN, 100], [100, Number.NaN], [-Infinity, 100], [100, Infinity],
      [Infinity, -Infinity], undefined, 90,
    ];
    for (const sector of sectors) {
      const bad = malformed({ azimuthRangeDeg: sector as AnalysisRadarBeam["azimuthRangeDeg"] });
      const pair = onlyPair([radar("a", a, bad), radar("b", b, FACING_WEST)], flatTerrain());
      expect(pair.level, JSON.stringify(sector)).toBe("sin-datos");
      expect(pair.reason).toEqual({ kind: "sin-parametros" });
      const mirrored = onlyPair([radar("a", a, FACING_EAST), radar("b", b, bad)], flatTerrain());
      expect(mirrored.reason).toEqual({ kind: "sin-parametros" });
    }
  });

  it("beta-1: un haz con límites válidos no se rechaza: sector que cruza ±180°, mín = máx y sin sector", () => {
    const crossing = malformed({ azimuthRangeDeg: [150, -150] });
    expect(onlyPair([radar("a", a, crossing), radar("b", b, crossing)], flatTerrain()).level).toBe("bajo");
    const flatBeam = malformed({ elevationMinDeg: 0, elevationMaxDeg: 0 });
    expect(onlyPair([radar("a", a, flatBeam), radar("b", b, flatBeam)], flatTerrain()).level).toBe("alto");
    expect(onlyPair([radar("a", a, beam("X", null)), radar("b", b, beam("X", null))], flatTerrain()).level)
      .toBe("alto");
  });

  it("beta-1: el haz no válido va después de «sin haz» y de la posición, y antes de la banda", () => {
    const bad = malformed({ elevationMinDeg: Number.NaN, band: "Ku" });
    const nanA = { ...a, x: Number.NaN };
    const nanPosition = onlyPair([radar("a", nanA, bad), radar("b", b, FACING_WEST)], flatTerrain());
    expect(nanPosition.reason).toEqual({ kind: "fuera-del-terreno", which: "a" });
    const bothBad = onlyPair([radar("a", a, bad), radar("b", b, null)], flatTerrain());
    expect(bothBad.reason).toEqual({ kind: "sin-parametros" });
    const otherBand = onlyPair([radar("a", a, bad), radar("b", b, FACING_WEST)], flatTerrain());
    expect(otherBand.reason).toEqual({ kind: "sin-parametros" });
    expect(otherBand.bandA).toBe("Ku");
    expect(otherBand.bandB).toBe("X");
  });

  it("beta-2: una banda fuera del tipo cuenta como sin especificar, también en bandA y bandB del par", () => {
    for (const value of ["", "x", "KU", "ku", " X", "S", "__proto__", "constructor", 0, true]) {
      const odd = beam(value as unknown as RadarBand, [-135, -45]);
      const first = onlyPair([radar("a", a, FACING_EAST), radar("b", b, odd)], flatTerrain());
      expect(first.level, JSON.stringify(value)).toBe("sin-datos");
      expect(first.reason).toEqual({ kind: "banda-sin-especificar", which: "b" });
      expect([first.bandA, first.bandB]).toEqual(["X", null]);
      const second = onlyPair([radar("a", a, odd), radar("b", b, FACING_WEST)], flatTerrain());
      expect(second.reason).toEqual({ kind: "banda-sin-especificar", which: "a" });
      expect([second.bandA, second.bandB]).toEqual([null, "X"]);
    }
  });

  it("beta-2: dos bandas iguales fuera del tipo no son «misma banda»: sin-datos con ambos, nunca alto", () => {
    const odd = beam("" as unknown as RadarBand, null);
    const pair = onlyPair([radar("a", a, odd), radar("b", b, odd)], flatTerrain());
    expect(pair.level).toBe("sin-datos");
    expect(pair.reason).toEqual({ kind: "banda-sin-especificar", which: "ambos" });
    expect([pair.bandA, pair.bandB]).toEqual([null, null]);
  });

  it("beta-2: las tres bandas del tipo, con su comparación literal, siguen igual", () => {
    for (const band of ["X", "Ku", "otra"] as const) {
      const pair = onlyPair([radar("a", a, beam(band, null)), radar("b", b, beam("Ku", null))], flatTerrain());
      expect([pair.bandA, pair.bandB]).toEqual([band, "Ku"]);
    }
  });

  it("beta-2: una banda ausente (undefined) sigue siendo sin especificar", () => {
    const withoutBand = { azimuthRangeDeg: null, elevationMinDeg: -30, elevationMaxDeg: 30 };
    const missing = withoutBand as unknown as AnalysisRadarBeam;
    const pair = onlyPair([radar("a", a, FACING_EAST), radar("b", b, missing)], flatTerrain());
    expect(pair.reason).toEqual({ kind: "banda-sin-especificar", which: "b" });
    expect(pair.bandB).toBeNull();
  });

  it("beta-5: beam undefined (snapshot legado sin «?? null») es sin-parametros, como null", () => {
    const legacy = { key: "a", position: a, beam: undefined, cellStates: null } as unknown as InterferenceRadarInput;
    const first = onlyPair([legacy, radar("b", b, FACING_WEST)], flatTerrain());
    expect(first.level).toBe("sin-datos");
    expect(first.reason).toEqual({ kind: "sin-parametros" });
    const both = onlyPair([legacy, { ...legacy, key: "b", position: b }], flatTerrain());
    expect(both.reason).toEqual({ kind: "sin-parametros" });
    const reversed = onlyPair([radar("a", a, FACING_EAST), { ...legacy, key: "b", position: b }], flatTerrain());
    expect(reversed.reason).toEqual({ kind: "sin-parametros" });
  });
});

describe("cierre de mutaciones de la revisión de A1 (beta-6)", () => {
  const a = at(10, 10);
  const b = at(30, 10);
  const openX = beam("X", null);
  const openKu = beam("Ku", null);

  it("B1: una posición no finita en B gana sobre bandas distintas y sobre la falta de haz", () => {
    for (const bad of [Number.NaN, Infinity, -Infinity]) {
      const otherBand = onlyPair([radar("a", a, openX), radar("b", { ...b, y: bad }, openKu)], flatTerrain());
      expect(otherBand.level).toBe("sin-datos");
      expect(otherBand.reason).toEqual({ kind: "fuera-del-terreno", which: "b" });
      const noBeam = onlyPair([radar("a", a, openX), radar("b", { ...b, z: bad }, null)], flatTerrain());
      expect(noBeam.reason).toEqual({ kind: "fuera-del-terreno", which: "b" });
      const noBand = onlyPair([radar("a", a, openX), radar("b", { ...b, x: bad }, beam(null, null))], flatTerrain());
      expect(noBand.reason).toEqual({ kind: "fuera-del-terreno", which: "b" });
    }
  });

  it("B2: posiciones finitas cuya resta desborda dan distanceM null, no Infinity", () => {
    const far: Point3D = { x: 1e308, y: 0, z: 0 };
    const opposite: Point3D = { x: -1e308, y: 0, z: 0 };
    const otherBand = onlyPair([radar("a", far, openX), radar("b", opposite, openKu)], flatTerrain());
    expect(otherBand.distanceM).toBeNull();
    const sameBand = onlyPair([radar("a", far, openX), radar("b", opposite, openX)], flatTerrain());
    expect(sameBand.distanceM).toBeNull();
    expect(sameBand.reason).toEqual({ kind: "fuera-del-terreno", which: "ambos" });
  });

  it("B3: en alto y medio, una distancia nula va al final", () => {
    const reason = { kind: "geometria", lineOfSight: true, aPointsAtB: true, bPointsAtA: true, sharedCells: null,
      sharedAreaM2: null } as const;
    for (const level of ["alto", "medio"] as const) {
      const withNull: InterferencePair = { a: 0, b: 1, level, reason, distanceM: null, bandA: "X", bandB: "X" };
      const near: InterferencePair = { a: 2, b: 3, level, reason, distanceM: 10, bandA: "X", bandB: "X" };
      expect([withNull, near].sort(compareInterferencePairs).map((pair) => pair.distanceM)).toEqual([10, null]);
      expect(compareInterferencePairs(withNull, near)).toBeGreaterThan(0);
      expect(compareInterferencePairs(near, withNull)).toBeLessThan(0);
    }
  });

  it("B4: el traslape sale del caché aunque los radares lleguen en el otro orden del arreglo", () => {
    const terrain = wallTerrain();
    const statesA = states(0, 300);
    const statesB = states(100, 400);
    const forward = onlyPair([radar("k1", a, openX, statesA), radar("k2", b, openX, statesB)], terrain);
    expect(geometry(forward).sharedCells).toBe(200);
    statesA.fill(SHADOW);
    const backward = onlyPair([radar("k2", b, openX, statesB), radar("k1", a, openX, statesA)], terrain);
    expect(geometry(backward).sharedCells).toBe(200);
  });

  it("B5: la misma malla con otro min_y no reutiliza el estado del rayo", () => {
    const grid = buildGrid((_row, col) => (col === 20 ? 50 : 0));
    const radars = [radar("a", a, openX, states(0, 9)), radar("b", b, openX, states(0, 9))];
    expect(geometry(onlyPair(radars, { grid, bounds: BOUNDS, resolution: RESOLUTION })).lineOfSight).toBe(false);
    const moved = onlyPair(radars, { grid, bounds: { min_x: BOUNDS.min_x, min_y: 5000 }, resolution: RESOLUTION });
    expect(moved.reason).toEqual({ kind: "fuera-del-terreno", which: "ambos" });
  });

  it("B6 y B7: cambiar la cota de una sola antena no reutiliza el estado del rayo", () => {
    const terrain = wallTerrain();
    const cells = states(0, 9);
    function sight(first: Point3D, second: Point3D): unknown {
      const pair = onlyPair([radar("a", first, openX, cells), radar("b", second, openX, cells)], terrain);
      return pair.reason.kind === "geometria" ? pair.reason.lineOfSight : pair.reason.kind;
    }
    expect(sight(a, b)).toBe(false);
    expect(sight(a, { ...b, z: 200 })).toBe(true);
    expect(sight({ ...a, z: 200 }, b)).toBe(true);
    expect(sight(a, b)).toBe(false);
    expect(sight({ ...a, z: -1 }, b)).toBe("bajo-el-terreno");
    expect(sight(a, { ...b, z: -1 })).toBe("bajo-el-terreno");
  });

  it("B10: dos antenas en la misma posición infinita no se omiten: sin-datos / fuera-del-terreno", () => {
    for (const bad of [Infinity, -Infinity]) {
      const position: Point3D = { x: bad, y: 3, z: 5 };
      const result = assessInterference([radar("a", position, openX), radar("b", { ...position }, openX)],
        flatTerrain(), { kind: "all" });
      expect(result.omittedSamePosition).toBe(0);
      expect(result.pairs).toHaveLength(1);
      expect(result.pairs[0]!.reason).toEqual({ kind: "fuera-del-terreno", which: "ambos" });
    }
  });
});

describe("pureza del módulo (el Worker podría importarlo)", () => {
  async function importsOf(file: string): Promise<string[]> {
    const fsName = "node:fs";
    const fs = (await import(/* @vite-ignore */ fsName)) as { readFileSync(path: string, encoding: string): string };
    const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
    const source = fs.readFileSync(`${cwd}/src/utils/${file}`, "utf8");
    const specifiers: string[] = [];
    for (const match of source.matchAll(/^\s*(?:import|export)\b[^;]*?from\s+"([^"]+)"/gm)) specifiers.push(match[1]!);
    return specifiers;
  }

  it("interference.ts importa solo types/api y módulos puros de utils/", async () => {
    const specifiers = await importsOf("interference.ts");
    expect(specifiers.length).toBeGreaterThan(0);
    const allowed = ["../types/api", "./terrainRay", "./terrainSample"];
    for (const specifier of specifiers) expect(allowed).toContain(specifier);
  });

  it("terrainRay.ts importa solo types/api y terrainSample", async () => {
    const specifiers = await importsOf("terrainRay.ts");
    expect(specifiers.length).toBeGreaterThan(0);
    for (const specifier of specifiers) expect(["../types/api", "./terrainSample"]).toContain(specifier);
  });
});
