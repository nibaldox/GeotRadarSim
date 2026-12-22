/**
 * Riesgo de interferencia entre radares (D1–D22). Cálculo puro: importa solo `types/api` y módulos puros de
 * `utils/`, para que un Worker pueda usarlo. Estimación geométrica: sin potencia, sin dB y sin probabilidad.
 *
 * Convenciones del LOS (`workers/losWorker.ts`): el nodo (fila r, columna c) está en x = min_x + c·res,
 * y = min_y + r·res; el azimut es atan2(dx, dy) en grados (horario desde +y/norte); la elevación es
 * atan2(dz, hypot(dx, dy)); el sector [s, e] vale `s ≤ e ? s ≤ az ≤ e : az ≥ s ∨ az ≤ e`.
 */
import { LOSCellState } from "../types/api";
import type { AnalysisRadarBeam, Point3D, RadarBand } from "../types/api";
import { antennaGroundState, traceAntennaRay } from "./terrainRay";
import type { AntennaGroundState, AntennaRayState } from "./terrainRay";

export type InterferenceLevel = "alto" | "medio" | "bajo" | "sin-riesgo" | "sin-datos";

/** Qué radar del par causa la razón: el primero (a), el segundo (b) o los dos. */
export type InterferenceWhich = "a" | "b" | "ambos";

export type InterferenceReason =
  | {
      readonly kind: "geometria";
      readonly lineOfSight: boolean;
      readonly aPointsAtB: boolean;
      readonly bPointsAtA: boolean;
      readonly sharedCells: number | null;
      readonly sharedAreaM2: number | null;
    }
  | { readonly kind: "bandas-distintas"; readonly bandA: RadarBand; readonly bandB: RadarBand }
  | { readonly kind: "banda-sin-especificar"; readonly which: InterferenceWhich }
  | { readonly kind: "banda-otra" }
  | { readonly kind: "sin-parametros" }
  | { readonly kind: "fuera-del-terreno"; readonly which: InterferenceWhich }
  | { readonly kind: "bajo-el-terreno"; readonly which: InterferenceWhich }
  | { readonly kind: "huecos" }
  | { readonly kind: "sin-resultado" };

export interface InterferenceRadarInput {
  /** analysisId (historial) o id del radar desplegado; único en la llamada. */
  readonly key: string;
  readonly position: Readonly<Point3D>;
  readonly beam: AnalysisRadarBeam | null;
  /** LOS individual vigente o null. */
  readonly cellStates: Uint8Array | null;
}

export interface InterferenceGrid {
  readonly grid: number[][];
  readonly bounds: { readonly min_x: number; readonly min_y: number };
  readonly resolution: number;
}

export interface InterferencePair {
  /** Índices en `radars`, a < b. */
  readonly a: number;
  readonly b: number;
  readonly level: InterferenceLevel;
  readonly reason: InterferenceReason;
  /** Distancia 3D entre antenas en m; null si alguna posición no es finita. */
  readonly distanceM: number | null;
  /** Banda congelada del radar a (`beam?.band ?? null`), en todos los niveles. */
  readonly bandA: RadarBand | null;
  readonly bandB: RadarBand | null;
}

export interface InterferenceAssessment {
  /** Ordenados por `compareInterferencePairs`. */
  readonly pairs: readonly InterferencePair[];
  /** Pares omitidos por misma posición horizontal (D22). */
  readonly omittedSamePosition: number;
}

export type InterferenceScope = { readonly kind: "all" } | { readonly kind: "anchor"; readonly index: number };

const RAD_TO_DEG = 180 / Math.PI;
const LEVEL_RANK: Readonly<Record<InterferenceLevel, number>> = {
  alto: 0,
  medio: 1,
  bajo: 2,
  "sin-datos": 3,
  "sin-riesgo": 4,
};

// Caché de módulo (D20). Solo guarda el conteo de celdas VISIBLE comunes y el estado del rayo: nunca niveles,
// motivos ni textos, así que una política o un perfil nuevos no dejan una cifra vieja. Un resultado del LOS
// y la malla del terreno no se mutan: su identidad los identifica.
let sharedCellsCache = new WeakMap<Uint8Array, WeakMap<Uint8Array, number>>();
let rayStateCache = new WeakMap<number[][], Map<string, AntennaRayState>>();

export function resetInterferenceCacheForTests(): void {
  sharedCellsCache = new WeakMap();
  rayStateCache = new WeakMap();
}

function isInsideAzimuthRange(range: readonly [number, number] | null, azimuthDeg: number): boolean {
  if (range === null) return true;
  const start = range[0];
  const end = range[1];
  return start <= end ? azimuthDeg >= start && azimuthDeg <= end : azimuthDeg >= start || azimuthDeg <= end;
}

/**
 * ¿El haz de `beam`, en `from`, apunta a `to`? Sector de azimut efectivo (null = 360°) y límites de elevación,
 * ambos inclusivos como en el LOS. No usa el alcance (D12). Una entrada no finita da false.
 */
export function pointsAt(beam: AnalysisRadarBeam, from: Readonly<Point3D>, to: Readonly<Point3D>): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) return false;
  const elevationDeg = Math.atan2(dz, Math.hypot(dx, dy)) * RAD_TO_DEG;
  if (!Number.isFinite(elevationDeg)) return false;
  if (elevationDeg < beam.elevationMinDeg || elevationDeg > beam.elevationMaxDeg) return false;
  const azimuthDeg = Math.atan2(dx, dy) * RAD_TO_DEG;
  if (!Number.isFinite(azimuthDeg)) return false;
  return isInsideAzimuthRange(beam.azimuthRangeDeg, azimuthDeg);
}

function isFinitePosition(position: Readonly<Point3D>): boolean {
  return Number.isFinite(position.x) && Number.isFinite(position.y) && Number.isFinite(position.z);
}

function isSameHorizontalPosition(first: Readonly<Point3D>, second: Readonly<Point3D>): boolean {
  return first.x === second.x && first.y === second.y;
}

function comparePositions(first: Readonly<Point3D>, second: Readonly<Point3D>): number {
  if (first.x !== second.x) return first.x < second.x ? -1 : 1;
  if (first.y !== second.y) return first.y < second.y ? -1 : 1;
  if (first.z !== second.z) return first.z < second.z ? -1 : 1;
  return 0;
}

function whichMatches(
  stateA: AntennaGroundState,
  stateB: AntennaGroundState,
  wanted: AntennaGroundState,
): InterferenceWhich {
  if (stateA === wanted && stateB !== wanted) return "a";
  if (stateB === wanted && stateA !== wanted) return "b";
  return "ambos";
}

function groundWhich(
  terrain: InterferenceGrid,
  positionA: Readonly<Point3D>,
  positionB: Readonly<Point3D>,
  wanted: AntennaGroundState,
): InterferenceWhich {
  const stateA = antennaGroundState(terrain.grid, terrain.bounds, terrain.resolution, positionA);
  const stateB = antennaGroundState(terrain.grid, terrain.bounds, terrain.resolution, positionB);
  return whichMatches(stateA, stateB, wanted);
}

function bandWhich(bandA: RadarBand | null, bandB: RadarBand | null): InterferenceWhich {
  if (bandA === null && bandB !== null) return "a";
  if (bandB === null && bandA !== null) return "b";
  return "ambos";
}

function rayCacheKey(terrain: InterferenceGrid, first: Readonly<Point3D>, second: Readonly<Point3D>): string {
  const origin = `${String(terrain.bounds.min_x)}|${String(terrain.bounds.min_y)}|${String(terrain.resolution)}`;
  const start = `${String(first.x)}|${String(first.y)}|${String(first.z)}`;
  const end = `${String(second.x)}|${String(second.y)}|${String(second.z)}`;
  return `${origin}|${start}|${end}`;
}

function cachedAntennaRay(
  terrain: InterferenceGrid,
  positionA: Readonly<Point3D>,
  positionB: Readonly<Point3D>,
): AntennaRayState {
  const swap = comparePositions(positionB, positionA) < 0;
  const first = swap ? positionB : positionA;
  const second = swap ? positionA : positionB;
  const key = rayCacheKey(terrain, first, second);
  let byKey = rayStateCache.get(terrain.grid);
  const hit = byKey?.get(key);
  if (hit !== undefined) return hit;
  const state = traceAntennaRay(terrain.grid, terrain.bounds, terrain.resolution, first, second);
  if (byKey === undefined) {
    byKey = new Map<string, AntennaRayState>();
    rayStateCache.set(terrain.grid, byKey);
  }
  byKey.set(key, state);
  return state;
}

function countSharedVisible(first: Uint8Array, second: Uint8Array): number {
  let shared = 0;
  for (let index = 0; index < first.length; index++) {
    if (first[index] === LOSCellState.VISIBLE && second[index] === LOSCellState.VISIBLE) shared++;
  }
  return shared;
}

function terrainCellCount(terrain: InterferenceGrid): number {
  return terrain.grid.length * (terrain.grid[0]?.length ?? 0);
}

/** Celdas VISIBLE en ambos LOS; null si falta un resultado o su largo no es filas · columnas (nunca 0). */
function cachedSharedCells(
  radarA: InterferenceRadarInput,
  radarB: InterferenceRadarInput,
  terrain: InterferenceGrid,
): number | null {
  const statesA = radarA.cellStates;
  const statesB = radarB.cellStates;
  if (statesA === null || statesB === null) return null;
  const cellCount = terrainCellCount(terrain);
  if (cellCount === 0 || statesA.length !== cellCount || statesB.length !== cellCount) return null;
  const aFirst = radarA.key <= radarB.key;
  const outer = aFirst ? statesA : statesB;
  const inner = aFirst ? statesB : statesA;
  let byInner = sharedCellsCache.get(outer);
  const hit = byInner?.get(inner);
  if (hit !== undefined) return hit;
  const shared = countSharedVisible(outer, inner);
  if (byInner === undefined) {
    byInner = new WeakMap<Uint8Array, number>();
    sharedCellsCache.set(outer, byInner);
  }
  byInner.set(inner, shared);
  return shared;
}

function distanceBetween(first: Readonly<Point3D>, second: Readonly<Point3D>): number | null {
  if (!isFinitePosition(first) || !isFinitePosition(second)) return null;
  const distance = Math.hypot(second.x - first.x, second.y - first.y, second.z - first.z);
  return Number.isFinite(distance) ? distance : null;
}

interface PairContext {
  readonly a: number;
  readonly b: number;
  readonly bandA: RadarBand | null;
  readonly bandB: RadarBand | null;
  readonly distanceM: number | null;
}

function noData(context: PairContext, reason: InterferenceReason): InterferencePair {
  return { ...context, level: "sin-datos", reason };
}

function geometryReason(
  lineOfSight: boolean,
  aPointsAtB: boolean,
  bPointsAtA: boolean,
  sharedCells: number | null,
  resolution: number,
): InterferenceReason {
  const sharedAreaM2 = sharedCells === null ? null : sharedCells * resolution * resolution;
  return {
    kind: "geometria",
    lineOfSight,
    aPointsAtB,
    bPointsAtA,
    sharedCells,
    sharedAreaM2: sharedAreaM2 !== null && Number.isFinite(sharedAreaM2) ? sharedAreaM2 : null,
  };
}

function rayFailurePair(
  context: PairContext,
  state: AntennaRayState,
  positionA: Readonly<Point3D>,
  positionB: Readonly<Point3D>,
  terrain: InterferenceGrid,
): InterferencePair | null {
  if (state === "outside") {
    return noData(context, { kind: "fuera-del-terreno", which: groundWhich(terrain, positionA, positionB, "outside") });
  }
  if (state === "below-ground") {
    const which = groundWhich(terrain, positionA, positionB, "below-ground");
    return noData(context, { kind: "bajo-el-terreno", which });
  }
  if (state === "holes") return noData(context, { kind: "huecos" });
  return null;
}

function levelFromGeometry(
  context: PairContext,
  lineOfSight: boolean,
  aPointsAtB: boolean,
  bPointsAtA: boolean,
  sharedCells: number | null,
  resolution: number,
): InterferencePair {
  const reason = geometryReason(lineOfSight, aPointsAtB, bPointsAtA, sharedCells, resolution);
  if (lineOfSight) {
    if (aPointsAtB && bPointsAtA) return { ...context, level: "alto", reason };
    if (aPointsAtB || bPointsAtA) return { ...context, level: "medio", reason };
    return { ...context, level: "bajo", reason };
  }
  if (sharedCells === null) return noData(context, { kind: "sin-resultado" });
  return { ...context, level: sharedCells >= 1 ? "bajo" : "sin-riesgo", reason };
}

/** Comparación literal con las tres bandas del tipo; cualquier otro valor cuenta como sin especificar. */
function normalizedBand(radarBeam: AnalysisRadarBeam | null | undefined): RadarBand | null {
  const band = radarBeam?.band;
  return band === "X" || band === "Ku" || band === "otra" ? band : null;
}

function isFiniteSector(range: AnalysisRadarBeam["azimuthRangeDeg"]): boolean {
  if (range === null) return true;
  return Array.isArray(range) && range.length === 2 && Number.isFinite(range[0]) && Number.isFinite(range[1]);
}

/** Elevación finita y ordenada; sector null (360°) o con los dos extremos finitos (inicio > fin vale). */
function isUsableBeam(radarBeam: AnalysisRadarBeam): boolean {
  const { elevationMinDeg, elevationMaxDeg } = radarBeam;
  if (!Number.isFinite(elevationMinDeg) || !Number.isFinite(elevationMaxDeg)) return false;
  return elevationMinDeg <= elevationMaxDeg && isFiniteSector(radarBeam.azimuthRangeDeg);
}

/** Algoritmo por par; null cuando el par se omite por misma posición horizontal (D22). */
function assessPair(
  radars: readonly InterferenceRadarInput[],
  a: number,
  b: number,
  terrain: InterferenceGrid,
): InterferencePair | null {
  const radarA = radars[a]!;
  const radarB = radars[b]!;
  const beamA = radarA.beam;
  const beamB = radarB.beam;
  const bandA = normalizedBand(beamA);
  const bandB = normalizedBand(beamB);
  const positionA = radarA.position;
  const positionB = radarB.position;
  const context: PairContext = { a, b, bandA, bandB, distanceM: distanceBetween(positionA, positionB) };

  // 1. Posición no finita.
  if (!isFinitePosition(positionA) || !isFinitePosition(positionB)) {
    const which = groundWhich(terrain, positionA, positionB, "outside");
    return noData(context, { kind: "fuera-del-terreno", which });
  }
  // 2. Misma posición horizontal: no es un par (D22).
  if (isSameHorizontalPosition(positionA, positionB)) return null;
  // 3. Sin parámetros del haz, o con un haz que no se puede evaluar (ni apuntar ni descartar).
  if (beamA == null || beamB == null) return noData(context, { kind: "sin-parametros" });
  if (!isUsableBeam(beamA) || !isUsableBeam(beamB)) return noData(context, { kind: "sin-parametros" });
  // 4. Bandas.
  if (bandA === null || bandB === null) {
    return noData(context, { kind: "banda-sin-especificar", which: bandWhich(bandA, bandB) });
  }
  if (bandA === "otra" && bandB === "otra") return noData(context, { kind: "banda-otra" });
  if (bandA !== bandB) {
    return { ...context, level: "sin-riesgo", reason: { kind: "bandas-distintas", bandA, bandB } };
  }
  // 5. Misma banda: rayo entre antenas.
  const rayState = cachedAntennaRay(terrain, positionA, positionB);
  const failure = rayFailurePair(context, rayState, positionA, positionB, terrain);
  if (failure !== null) return failure;
  // 6–8. Sectores, pared compartida y nivel.
  const aPointsAtB = pointsAt(beamA, positionA, positionB);
  const bPointsAtA = pointsAt(beamB, positionB, positionA);
  const sharedCells = cachedSharedCells(radarA, radarB, terrain);
  return levelFromGeometry(context, rayState === "visible", aPointsAtB, bPointsAtA, sharedCells, terrain.resolution);
}

function candidatePairs(radarCount: number, scope: InterferenceScope): [number, number][] {
  const candidates: [number, number][] = [];
  if (scope.kind === "all") {
    for (let a = 0; a < radarCount; a++) {
      for (let b = a + 1; b < radarCount; b++) candidates.push([a, b]);
    }
    return candidates;
  }
  const anchor = scope.index;
  if (!Number.isInteger(anchor) || anchor < 0 || anchor >= radarCount) return candidates;
  for (let other = 0; other < radarCount; other++) {
    if (other !== anchor) candidates.push([Math.min(other, anchor), Math.max(other, anchor)]);
  }
  return candidates;
}

function sharedCellsOf(pair: InterferencePair): number {
  return pair.reason.kind === "geometria" && pair.reason.sharedCells !== null ? pair.reason.sharedCells : -1;
}

function compareDistances(first: number | null, second: number | null): number {
  if (first === second) return 0;
  if (first === null) return 1;
  if (second === null) return -1;
  return first - second;
}

/** Alto, medio, bajo, sin-datos, sin-riesgo; alto y medio por distancia, bajo por pared compartida (D19). */
export function compareInterferencePairs(x: InterferencePair, y: InterferencePair): number {
  const byLevel = LEVEL_RANK[x.level] - LEVEL_RANK[y.level];
  if (byLevel !== 0) return byLevel;
  if (x.level === "alto" || x.level === "medio") {
    const byDistance = compareDistances(x.distanceM, y.distanceM);
    if (byDistance !== 0) return byDistance;
  } else if (x.level === "bajo") {
    const byShared = sharedCellsOf(y) - sharedCellsOf(x);
    if (byShared !== 0) return byShared;
  }
  return x.a !== y.a ? x.a - y.a : x.b - y.b;
}

/** El nivel más grave entre los pares, en el orden de `compareInterferencePairs`; null sin pares. */
export function worstInterferenceLevel(pairs: readonly InterferencePair[]): InterferenceLevel | null {
  let worst: InterferenceLevel | null = null;
  for (const pair of pairs) {
    if (worst === null || LEVEL_RANK[pair.level] < LEVEL_RANK[worst]) worst = pair.level;
  }
  return worst;
}

/**
 * Riesgo por par. `scope.all`: todos los pares; `scope.anchor`: los pares del radar `index` con cada otro.
 * No muta sus entradas.
 */
export function assessInterference(
  radars: readonly InterferenceRadarInput[],
  terrain: InterferenceGrid,
  scope: InterferenceScope,
): InterferenceAssessment {
  const pairs: InterferencePair[] = [];
  let omittedSamePosition = 0;
  for (const [a, b] of candidatePairs(radars.length, scope)) {
    const pair = assessPair(radars, a, b, terrain);
    if (pair === null) omittedSamePosition++;
    else pairs.push(pair);
  }
  pairs.sort(compareInterferencePairs);
  return { pairs, omittedSamePosition };
}
