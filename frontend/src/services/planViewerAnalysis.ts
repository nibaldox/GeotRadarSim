/**
 * «Analizar en el visor» (DESIGN §14, D18): corre el análisis normal (`runAnalysisAndWait`) de cada equipo operativo del
 * período visto, deja una entrada por equipo en el historial y al final las selecciona, de modo que el visor, Resultados y
 * la barra de cifras muestran su unión. Sin React. Solo usa acciones públicas existentes: no toca `analysisStore`,
 * `terrainStore`, `analysisIdentity` ni los componentes del visor.
 *
 * Orden: los equipos se corren de número DESCENDENTE; el historial pone lo más nuevo primero, así que al terminar queda
 * Equipo 1, Equipo 2, … de arriba hacia abajo y la unión del historial se acumula en el mismo orden que el canal del plan
 * (§14.7). La corrida toma el candado compartido de la sugerencia (`acquirePlacementRunLock("plan-viewer")`) y lo suelta en
 * un `finally` en toda salida. La selección final ocurre solo en `published`.
 */
import { create } from "zustand";
import type { StoreApi, UseBoundStore } from "zustand";
import {
  PLAN_VIEWER_BUSY_MESSAGE, SUGGESTION_BUSY_MESSAGE, acquirePlacementRunLock, effectiveRadar, placementRunOwner,
} from "../placement/suggestPositions";
import { useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry, TerrainKey } from "../store/analysisStore";
import { planEvaluationKey, planViewedPeriod, usePlanStore } from "../store/planStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import type { AnalysisRadarScan } from "../types/api";
import type { PlanPeriodId, PlanPlacement, PlanRadar, PlanRadarId, PlanRadarStatus } from "../types/plan";
import { HISTORY_LIMIT, entryIdentity } from "../utils/analysisIdentity";
import { planAzimuthInputs, planRadarStatus } from "../utils/planCalc";
import { metricForVisualizationMode } from "../utils/qualityReport";
import { freezeRadarScan } from "../utils/scanTime";
import { normalizeAzimuthRange, resolveRadar } from "./api";

export type PlanViewerRunStatus = "published" | "already_shown" | "cancelled" | "superseded" | "busy" | "failed";
export interface PlanViewerRunEntry { radarId: PlanRadarId; analysisId: string }
export interface PlanViewerRun {
  periodId: PlanPeriodId;
  /** Clave activa con la que se corrió. */
  terrainKey: TerrainKey;
  /** `planEvaluationKey(periodId)` al empezar. */
  evaluationKey: string;
  /** En orden de número de equipo ascendente. */
  entries: readonly PlanViewerRunEntry[];
  /** false si quedó a mitad (§14.5). */
  complete: boolean;
}
export interface PlanViewerOutcome {
  status: PlanViewerRunStatus;
  message: string | null;
  run: PlanViewerRun | null;
  leftInHistory: readonly PlanViewerRunEntry[];
}

type Overrides = { rangeMin: number | null; rangeMax: number | null; elMin: number | null; elMax: number | null; azCenter: number | null; azWidth: number | null };
export interface PlanViewerTeam {
  radarId: PlanRadarId;
  number: number;
  params: PlanRadar["params"];
  /** Las 6 overrides explícitas, con el centro de azimut efectivo de la colocación (§14.3). */
  overrides: Overrides;
  /** Escaneo que se fija en el Radar: el tiempo congelado si fue modificado, si no null. */
  scanOverride: number | null;
  position: { x: number; y: number; z: number };
}
export interface PlanViewerSkipped { radarId: PlanRadarId; number: number; status: PlanRadarStatus; text: string }
export interface PlanViewerPreflight {
  periodId: PlanPeriodId;
  periodName: string;
  terrainKey: TerrainKey;
  evaluationKey: string;
  /** Equipos a correr, en número ascendente. */
  teams: readonly PlanViewerTeam[];
  skipped: readonly PlanViewerSkipped[];
  /** Entradas antiguas del terreno activo que se descartarían (§14.2.6). */
  discard: number;
  /** §14.2.8: todos los equipos ya tienen su entrada, en orden ascendente. */
  alreadyShown: boolean;
  /** Ids de esas entradas en el orden del historial; null si no está mostrado. */
  shownIds: readonly string[] | null;
}
export type PlanViewerPreflightCode = "view" | "none" | "los" | "lock" | "profile";

export const PLAN_VIEWER_TEXT = {
  view: "Primero ve este período en el visor.",
  none: "No hay equipos operativos en este período.",
  los: "Espera a que termine el cálculo en curso.",
  already: "Ya está en el visor.",
  superseded: "El plan, el período o el radar cambiaron durante el análisis; no se mostró la unión.",
  cancelled: "Análisis del período cancelado.",
} as const;
const profileText = (n: number): string => `El perfil del Equipo ${n} cambió o no está instalado; reemplázalo con el radar actual.`;
const failedText = (n: number): string => `El análisis del Equipo ${n} falló.`;
const teamName = (n: number): string => `Equipo ${n}`;
const STATUS_TEXT: Record<PlanRadarStatus, string> = {
  OPERATIONAL: "Operativa", MINED: "Minada: reubicar", FILLED: "Cubierta por relleno: reubicar", NO_DATA: "Sin datos: reubicar",
  OUTSIDE: "Fuera del terreno: reubicar", NOT_INSTALLED: "Sin instalar",
};
/** «Equipo 3», «Equipo 3 y Equipo 2», «Equipo 3, Equipo 2 y Equipo 1». */
function joinNames(numbers: readonly number[]): string {
  const names = numbers.map(teamName);
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} y ${names[names.length - 1]}`;
}
export const partialText = (numbers: readonly number[]): string =>
  `Quedaron en el historial los análisis de ${joinNames(numbers)}; el análisis del período quedó incompleto.`;

// ---- Estado de la corrida (lo lee el panel) ----
export const usePlanViewerRun: UseBoundStore<StoreApi<{
  run: PlanViewerRun | null; running: boolean; done: number; total: number; currentNumber: number | null;
}>> = create(() => ({ run: null as PlanViewerRun | null, running: false, done: 0, total: 0, currentNumber: null as number | null }));

// ---- Lecturas ----
const sameKey = (a: TerrainKey | null | undefined, b: TerrainKey | null | undefined): boolean =>
  !!a && !!b && a.terrain_id === b.terrain_id && a.epoch === b.epoch;
const historyFor = (key: TerrainKey): HistoryEntry[] =>
  useAnalysisStore.getState().history.filter((e) => e.terrain_id === key.terrain_id && e.terrain_epoch === key.epoch);
const idOf = (entry: HistoryEntry): string | null => entry.snapshot?.analysisId ?? null;

type Effective = PlanRadar["params"]["effective"];
function sameEffective(a: Effective, b: Effective): boolean {
  const ra = a.azimuth_range_deg;
  const rb = b.azimuth_range_deg;
  return a.min_range_m === b.min_range_m && a.max_range_m === b.max_range_m && a.elevation_min_deg === b.elevation_min_deg &&
    a.elevation_max_deg === b.elevation_max_deg && a.h_beam_width_deg === b.h_beam_width_deg && a.scan_pattern === b.scan_pattern &&
    (ra === null ? rb === null : rb !== null && ra[0] === rb[0] && ra[1] === rb[1]);
}

/**
 * El escaneo congelado del plan frente al del perfil vivo, campo a campo y con `Object.is` (arbitraje B-04);
 * `null` solo iguala a `null`. `factorySweepDeg` sale del sector de fábrica del perfil, que `sameEffective` no ve
 * cuando el equipo tiene `azWidth` anulado (anexo F2).
 */
function sameScan(live: AnalysisRadarScan | null, frozen: AnalysisRadarScan | null): boolean {
  if (live === null || frozen === null) return live === frozen;
  return Object.is(live.timeMin, frozen.timeMin) && Object.is(live.overridden, frozen.overridden) &&
    Object.is(live.factorySweepDeg, frozen.factorySweepDeg);
}

/**
 * ¿Venció la confirmación que se mostró? (arbitraje A-01). Compara el preflight mostrado con el nuevo: la lista
 * ordenada de equipos que se corren, la de omitidos con su estado, el descarte y «ya mostrado» con su conjunto.
 */
export function planViewerConfirmationChanged(shown: PlanViewerPreflight, now: PlanViewerPreflight): boolean {
  const teams = (plan: PlanViewerPreflight): string => JSON.stringify(plan.teams.map((t) => [t.radarId, t.number]));
  const skipped = (plan: PlanViewerPreflight): string =>
    JSON.stringify(plan.skipped.map((s) => [s.radarId, s.number, s.status]));
  return teams(shown) !== teams(now) || skipped(shown) !== skipped(now) || shown.discard !== now.discard ||
    shown.alreadyShown !== now.alreadyShown || JSON.stringify(shown.shownIds) !== JSON.stringify(now.shownIds);
}

/**
 * Firma de vigencia (§14.4): se compara antes de cada cambio del store, después de cada `await` y antes de seleccionar.
 *
 * Dos de sus partes son redundantes por construcción y se conservan como defensa (arbitraje A-05; no se quita ninguna):
 * - La política de calidad (`mediumMin`, `highMin`) ya está dentro de `planEvaluationKey`, que es la primera parte.
 * - La época del terreno visto: recargarlo anula `viewed` (`planStore`), y sin vista la firma pierde la clave del plan,
 *   el período y las dos claves del terreno visto.
 * `planViewerAnalysis.f3.test.ts` prueba ambos casos por la vía pública (cambio durante un `await` → `superseded`).
 */
function liveSignature(): string {
  const plan = usePlanStore.getState();
  const viewed = planViewedPeriod(plan);
  const terrain = useTerrainStore.getState();
  const { policy } = useQualityPolicyStore.getState();
  const metric = metricForVisualizationMode(useVectorStore.getState().visualizationMode);
  return JSON.stringify([
    viewed ? planEvaluationKey(viewed.periodId) : null, viewed?.periodId ?? null, viewed?.terrainKey.terrain_id ?? null,
    viewed?.terrainKey.epoch ?? null, terrain.terrainKey?.terrain_id ?? null, terrain.terrainKey?.epoch ?? null, terrain.loading,
    useAnalysisStore.getState().terrainTransitioning, policy.mediumMin, policy.highMin, metric,
  ]);
}

/** ¿La entrada del historial es el análisis normal de este equipo con exactamente esta configuración? (§14.2.8) */
export function entryMatches(entry: HistoryEntry, team: PlanViewerTeam): boolean {
  const snapshot = entry.snapshot;
  if (!snapshot || !snapshot.analysisId || snapshot.radars.length !== 1) return false;
  const radar = snapshot.radars[0]!;
  const o = radar.overrides;
  const t = team.overrides;
  if (radar.radarModelId !== team.params.modelId || o.rangeMin !== t.rangeMin || o.rangeMax !== t.rangeMax || o.elMin !== t.elMin ||
      o.elMax !== t.elMax || o.azCenter !== t.azCenter || o.azWidth !== t.azWidth) return false;
  const profile = resolveRadar(team.params.modelId);
  const scan = profile ? freezeRadarScan(profile, team.scanOverride) : null;
  // Los tres campos del escaneo (`timeMin`, `overridden` y `factorySweepDeg`), como en el preflight (arbitraje A-02).
  if (!sameScan(scan, radar.scan ?? null)) return false;
  const p = team.position;
  return radar.position.x === p.x && radar.position.y === p.y && radar.position.z === p.z &&
    entry.position.x === p.x && entry.position.y === p.y && entry.position.z === p.z;
}

/** Entradas ya existentes de los equipos (en número ascendente) con índices del historial estrictamente crecientes. */
function shownEntries(teams: readonly PlanViewerTeam[], key: TerrainKey): string[] | null {
  const history = historyFor(key);
  const ids: string[] = [];
  let from = 0;
  for (const team of teams) {
    let found = -1;
    for (let i = from; i < history.length; i++) {
      if (entryMatches(history[i]!, team)) { found = i; break; }
    }
    if (found < 0) return null;
    ids.push(idOf(history[found]!)!);
    from = found + 1;
  }
  return ids;
}

type Preflight = { ok: true; plan: PlanViewerPreflight } | { ok: false; message: string; code: PlanViewerPreflightCode };
const refuse = (code: PlanViewerPreflightCode, message: string): Preflight => ({ ok: false, code, message });

/** §14.2: todas las precondiciones, sin cambiar nada. */
export function planViewerPreflight(): Preflight {
  const planState = usePlanStore.getState();
  const viewed = planViewedPeriod(planState);
  const terrain = useTerrainStore.getState();
  const analysis = useAnalysisStore.getState();
  const { plan } = planState;
  const period = viewed ? plan?.periods.find((p) => p.id === viewed.periodId) : undefined;
  const planTerrain = viewed ? planState.terrains.get(viewed.periodId) : undefined;
  // 1. Vista vigente y coherente con los dos stores, sin transición.
  if (!plan || !viewed || !period || !planTerrain || !sameKey(viewed.terrainKey, terrain.terrainKey) ||
      !sameKey(viewed.terrainKey, analysis.terrainKey) || terrain.loading || analysis.terrainTransitioning) return refuse("view", PLAN_VIEWER_TEXT.view);
  // 2. Al menos un equipo operativo; los demás se omiten y se listan.
  const operational: { radar: PlanRadar; placement: Extract<PlanPlacement, { kind: "installed" }> }[] = [];
  const skipped: PlanViewerSkipped[] = [];
  for (const radar of [...plan.radars].sort((a, b) => a.number - b.number)) {
    const placement = period.placements.find((entry) => entry.radarId === radar.id)?.placement;
    const status = placement ? planRadarStatus(placement, planTerrain, plan.minedThresholdM).status : "NOT_INSTALLED";
    if (placement && placement.kind === "installed" && status === "OPERATIONAL") operational.push({ radar, placement });
    else skipped.push({ radarId: radar.id, number: radar.number, status, text: STATUS_TEXT[status] });
  }
  if (operational.length === 0) return refuse("none", PLAN_VIEWER_TEXT.none);
  // 3. Sin LOS en vuelo.
  if (analysis.loading || analysis.multiLoading) return refuse("los", PLAN_VIEWER_TEXT.los);
  // 4. Candado libre.
  const owner = placementRunOwner();
  if (owner !== null) return refuse("lock", owner === "plan-viewer" ? PLAN_VIEWER_BUSY_MESSAGE : SUGGESTION_BUSY_MESSAGE);
  // 5. Perfiles: el análisis normal debe correr con exactamente los parámetros planificados.
  const teams: PlanViewerTeam[] = [];
  for (const { radar, placement } of operational) {
    const profile = resolveRadar(radar.params.modelId);
    const base = radar.params.overrides;
    const overrides: Overrides = {
      rangeMin: base.rangeMin ?? null, rangeMax: base.rangeMax ?? null, elMin: base.elMin ?? null, elMax: base.elMax ?? null,
      azCenter: placement.azCenterDeg ?? base.azCenter ?? null, azWidth: base.azWidth ?? null,
    };
    if (!profile) return refuse("profile", profileText(radar.number));
    // Lo que usa el canal del plan (planEvaluation.ts) frente a lo que armará `runLOSAnalysis` con el perfil de hoy.
    const azimuth = planAzimuthInputs(radar, placement);
    const channel: Effective = azimuth === null ? radar.params.effective
      : { ...radar.params.effective, scan_pattern: "RAR", azimuth_range_deg: normalizeAzimuthRange(azimuth.centerDeg, azimuth.widthDeg) };
    let live: Effective;
    let frozen: Effective;
    try {
      live = effectiveRadar(profile, overrides);
      frozen = effectiveRadar(profile, { ...base, rangeMin: overrides.rangeMin, rangeMax: overrides.rangeMax, elMin: overrides.elMin,
        elMax: overrides.elMax, azCenter: base.azCenter ?? null, azWidth: overrides.azWidth });
    } catch {
      return refuse("profile", profileText(radar.number));
    }
    if (!sameEffective(live, channel) || !sameEffective(frozen, radar.params.effective)) return refuse("profile", profileText(radar.number));
    // El tiempo de escaneo también es un parámetro del plan (B-04): el perfil de hoy debe congelar el mismo.
    const scanOverride = radar.params.scan?.overridden ? radar.params.scan.timeMin : null;
    const liveScan = freezeRadarScan(profile, scanOverride);
    if (!sameScan(liveScan, radar.params.scan)) return refuse("profile", profileText(radar.number));
    teams.push({
      radarId: radar.id, number: radar.number, params: radar.params, overrides, scanOverride,
      position: { x: placement.x, y: placement.y, z: placement.installGroundZ + placement.heightAboveGroundM },
    });
  }
  // 6. Historial: cuántas entradas antiguas se descartarían.
  const key = viewed.terrainKey;
  const discard = Math.max(0, historyFor(key).length + teams.length - HISTORY_LIMIT);
  // 8. «Ya mostrado».
  const shown = shownEntries(teams, key);
  const order = useAnalysisStore.getState().history.map(idOf);
  return {
    ok: true,
    plan: {
      periodId: viewed.periodId, periodName: period.name, terrainKey: { ...key }, evaluationKey: planEvaluationKey(viewed.periodId)!,
      teams, skipped, discard, alreadyShown: shown !== null,
      shownIds: shown ? [...shown].sort((a, b) => order.indexOf(a) - order.indexOf(b)) : null,
    },
  };
}

// ---- Relación «Equipo n» ↔ «R n» (§14.6): solo lectura de la identidad del historial ----
export interface PlanViewerRelation { radarId: PlanRadarId; number: number; shown: boolean }

/** Mientras la corrida esté completa, vigente y sus entradas sigan en el historial: el «R n» de cada equipo y si está seleccionada. */
export function planViewerRelations(): readonly PlanViewerRelation[] {
  const { run } = usePlanViewerRun.getState();
  if (!run || !run.complete) return [];
  const viewed = planViewedPeriod();
  const active = useTerrainStore.getState().terrainKey;
  if (!viewed || viewed.periodId !== run.periodId || !sameKey(run.terrainKey, active) || !sameKey(run.terrainKey, viewed.terrainKey) ||
      !sameKey(run.terrainKey, useAnalysisStore.getState().terrainKey) || planEvaluationKey(run.periodId) !== run.evaluationKey) return [];
  const history = historyFor(run.terrainKey);
  const relations: PlanViewerRelation[] = [];
  for (const item of run.entries) {
    const entry = history.find((e) => idOf(e) === item.analysisId);
    const identity = entryIdentity(entry);
    if (!entry || !identity) return [];
    relations.push({ radarId: item.radarId, number: identity.number, shown: entry.selected === true });
  }
  return relations;
}

// ---- La corrida ----
/**
 * Lista cerrada de textos del store que el aviso `failed` puede repetir (arbitraje B-01/B-02, R12).
 * Son mensajes fijos en español, sin identificadores, nombres de archivo ni rutas.
 * Origen de cada uno, en `frontend/src`: `store/analysisStore.ts` (líneas 388, 400, 537 y 551),
 * `services/api.ts` (169, 172, 192, 197, 447, 458, 462, 602 y 87-89) y `workers/losWorker.ts` (91-94 y 745).
 * Cualquier otro texto, incluido «No se encontró el terreno '…'», no agrega nada.
 */
export const PLAN_VIEWER_PASSTHROUGH: readonly (string | RegExp)[] = [
  "La posición y los ajustes del radar deben ser números finitos.",
  "Elige un modelo de radar y ubícalo antes de calcular.",
  "Error al consultar el estado del trabajo.",
  "Error desconocido.",
  "No hay terreno cargado.",
  "No se encontró el modelo de radar.",
  "No se encontró el trabajo.",
  "Las dimensiones de la malla del terreno no coinciden con los metadatos.",
  "Los límites de rango LOS deben ser finitos, no negativos y estar en orden.",
  "Los límites de elevación LOS deben ser finitos, estar entre -90 y 90, y estar en orden.",
  "El centro del azimut debe ser un número finito.",
  "La apertura del azimut debe ser un número finito mayor que 0.",
  "El motor WebAssembly se quedó sin memoria o falló internamente. Vuelva a intentarlo con un terreno más pequeño.",
  // Presupuesto de tiempo de la línea de visión: el mensaje que pide aumentar el tamaño de celda (m).
  new RegExp("^El análisis LOS superó el tiempo máximo de \\d{1,4} segundos y fue cancelado\\. " +
    "Aumente el tamaño de celda \\(m\\), reduzca el área o disminuya el alcance del radar " +
    "e intente nuevamente\\.$", "u"),
  new RegExp("^El cálculo de visibilidad LOS excedió el tiempo máximo de ejecución \\(\\d{1,4} segundos\\)\\. " +
    "Reduzca el área del terreno, aumente la resolución o disminuya el alcance del radar " +
    "y vuelva a intentarlo\\.$", "u"),
];
const isPassthroughText = (text: string): boolean =>
  PLAN_VIEWER_PASSTHROUGH.some((item) => (typeof item === "string" ? item === text : item.test(text)));
/** Texto genérico del store para un fallo: solo si está en la lista cerrada; si no, nada. */
function genericStoreText(): string {
  const text = useAnalysisStore.getState().error;
  return typeof text === "string" && isPassthroughText(text) ? ` ${text}` : "";
}

export async function analyzeViewedPeriod(opts: {
  signal: AbortSignal; onProgress?: (done: number, total: number) => void;
}): Promise<PlanViewerOutcome> {
  const { signal, onProgress } = opts;
  const reply = (status: PlanViewerRunStatus, message: string | null): PlanViewerOutcome => ({ status, message, run: null, leftInHistory: [] });
  const pre = planViewerPreflight();
  if (!pre.ok) return reply(pre.code === "los" || pre.code === "lock" ? "busy" : "failed", pre.message);
  if (signal.aborted) return reply("cancelled", PLAN_VIEWER_TEXT.cancelled);
  const release = acquirePlacementRunLock("plan-viewer");
  if (!release) {
    return reply("busy", placementRunOwner() === "suggestion" ? SUGGESTION_BUSY_MESSAGE : PLAN_VIEWER_BUSY_MESSAGE);
  }
  const plan = pre.plan;
  const key = plan.terrainKey;
  const signature = liveSignature();
  const total = plan.teams.length;
  const left: PlanViewerRunEntry[] = [];
  const numbers = new Map<PlanRadarId, number>(plan.teams.map((t) => [t.radarId, t.number]));
  const runOf = (complete: boolean, entries: readonly PlanViewerRunEntry[]): PlanViewerRun => ({
    periodId: plan.periodId, terrainKey: { ...key }, evaluationKey: plan.evaluationKey, complete,
    entries: [...entries].sort((a, b) => numbers.get(a.radarId)! - numbers.get(b.radarId)!),
  });
  const shownLeft = (): PlanViewerRunEntry[] => {
    const alive = new Set(historyFor(key).map(idOf));
    return left.filter((e) => alive.has(e.analysisId));
  };
  /** Salida a mitad (§14.5): las entradas insertadas quedan en el historial y se informan; no se toca la selección. */
  const stop = (status: PlanViewerRunStatus, text: string): PlanViewerOutcome => {
    const entries = shownLeft();
    const run = entries.length > 0 ? runOf(false, entries) : null;
    usePlanViewerRun.setState({ run });
    const partial = entries.length > 0 ? ` ${partialText(entries.map((e) => numbers.get(e.radarId)!))}` : "";
    return { status, message: `${text}${partial}`, run, leftInHistory: entries };
  };
  const superseded = (): PlanViewerOutcome => stop("superseded", PLAN_VIEWER_TEXT.superseded);
  const idsPresent = (): boolean => {
    const alive = new Set(historyFor(key).map(idOf));
    return left.every((e) => alive.has(e.analysisId));
  };
  /** Selecciona las entradas dadas (en el orden del historial) y comprueba que la unión activa es exactamente la suya. */
  const select = (ids: readonly string[]): boolean => {
    if (liveSignature() !== signature) return false;
    const order = useAnalysisStore.getState().history.map(idOf);
    if (!useAnalysisStore.getState().setHistorySelection([...ids].sort((a, b) => order.indexOf(a) - order.indexOf(b)))) return false;
    const after = useAnalysisStore.getState();
    const sources = after.activeSnapshot?.sourceAnalysisIds ?? [];
    return after.losResult !== null && sources.length === ids.length && ids.every((id) => sources.includes(id));
  };

  usePlanViewerRun.setState({ run: null, running: true, done: 0, total, currentNumber: null });
  try {
    if (plan.alreadyShown && plan.shownIds) {
      if (!select(plan.shownIds)) return superseded();
      const entries = plan.teams.map((t, i) => ({ radarId: t.radarId, analysisId: plan.shownIds![i]! }));
      const run = runOf(true, entries);
      usePlanViewerRun.setState({ run });
      return { status: "already_shown", message: PLAN_VIEWER_TEXT.already, run, leftInHistory: [] };
    }

    let done = 0;
    for (const team of [...plan.teams].reverse()) {
      if (signal.aborted) return stop("cancelled", PLAN_VIEWER_TEXT.cancelled);
      if (liveSignature() !== signature) return superseded();
      usePlanViewerRun.setState({ done, currentNumber: team.number });
      onProgress?.(done, total);
      // 1–4: el Radar con la configuración del equipo; `selectRadar` resetea overrides y escaneo, por eso va primero.
      useAnalysisStore.getState().selectRadar(team.params.modelId);
      useAnalysisStore.getState().setOverrides({ ...team.overrides });
      useAnalysisStore.getState().setScanTimeOverride(team.scanOverride);
      useAnalysisStore.getState().setRadarPosition({ ...team.position });
      // 5: el estado vivo es el fijado, y la firma y las entradas de la corrida siguen vigentes.
      const live = useAnalysisStore.getState();
      const o = team.overrides;
      const p = team.position;
      if (live.selectedRadarId !== team.params.modelId || live.rangeMinOverride !== o.rangeMin || live.rangeMaxOverride !== o.rangeMax ||
          live.elMinOverride !== o.elMin || live.elMaxOverride !== o.elMax || live.azCenterOverride !== o.azCenter ||
          live.azWidthOverride !== o.azWidth || live.scanTimeOverride !== team.scanOverride || !live.radarPosition ||
          live.radarPosition.x !== p.x || live.radarPosition.y !== p.y || live.radarPosition.z !== p.z ||
          liveSignature() !== signature || !idsPresent()) return superseded();
      // 6–7: correr y encontrar la entrada insertada ANTES de mirar el resultado (R8C-2).
      const idsBefore = new Set(historyFor(key).map(idOf));
      const outcome = await useAnalysisStore.getState().runAnalysisAndWait(key.terrain_id, { signal });
      const insertedId = outcome.status === "published" && outcome.epoch === key.epoch ? outcome.analysisId
        : historyFor(key).find((e) => e.origin === "agent" && idOf(e) !== null && !idsBefore.has(idOf(e)) &&
          e.position.x === p.x && e.position.y === p.y && e.position.z === p.z)?.snapshot?.analysisId ?? null;
      if (insertedId && historyFor(key).some((e) => idOf(e) === insertedId)) left.push({ radarId: team.radarId, analysisId: insertedId });
      // 8: un resultado distinto de published sale a mitad.
      if (outcome.status === "cancelled") return stop("cancelled", PLAN_VIEWER_TEXT.cancelled);
      if (outcome.status === "superseded") return superseded();
      if (outcome.status === "failed") return stop("failed", `${failedText(team.number)}${genericStoreText()}`);
      if (!insertedId || !left.some((e) => e.analysisId === insertedId) || liveSignature() !== signature || !idsPresent()) return superseded();
      done++;
    }
    onProgress?.(total, total);
    usePlanViewerRun.setState({ done: total, currentNumber: null });
    if (!idsPresent() || !select(left.map((e) => e.analysisId))) return superseded();
    const run = runOf(true, left);
    usePlanViewerRun.setState({ run });
    return { status: "published", message: null, run, leftInHistory: [...left] };
  } catch {
    // Una excepción de un store no deja la corrida colgada ni el candado tomado.
    return stop("failed", "No se pudo completar el análisis del período.");
  } finally {
    release();
    usePlanViewerRun.setState({ running: false, currentNumber: null });
  }
}
