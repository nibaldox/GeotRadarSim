import type { LOSResponse } from "../types/api";
import type {
  Plan, PlanPeriod, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanRadarId,
} from "../types/plan";
import type { QualityMetric, QualityPolicy } from "../utils/qualityMetrics";
import { planAzimuthInputs, planEvaluationKey, planNetworkLos, planPeriodResult, planRadarStatus } from "../utils/planCalc";
import { selectLOSPartitionCount } from "../utils/losParallelPolicy";
import { losResponseFromWasm, planRadarArgs } from "../utils/planLos";
import { flattenGridForWasm } from "../wasm/loader";
import { normalizeAzimuthRange } from "./api";
import { getLOSPerformanceMode } from "./losPerformance";
import { createModuleWorker, revokeModuleWorkerBootstrap } from "./moduleWorker";
import workerUrl from "../workers/planWorker.ts?worker&url";
import type { PlanWorkerMessage, PlanWorkerRequest } from "../workers/planWorker";
import type { LOSGridArgs } from "../workers/losParallel";

// En sincronía con LOS_RUNTIME_DEADLINE_MS de losWorker; evita importarlo en este canal.
const PLAN_WATCHDOG_MS = 120_000 + 30_000;

export const PLAN_RETAINED_LOS_BYTES = 128 * 1024 * 1024;

type LosByRadar = ReadonlyMap<PlanRadarId, LOSResponse>;
type Geometry = {
  terrainKey: string;
  radarKeys: ReadonlyMap<PlanRadarId, string>;
  unionKey: string;
};
type Entry = {
  key: string | null;
  los: LosByRadar;
  union: LOSResponse | null;
  bytes: number;
  geometry?: Geometry;
};
type Job = PlanWorkerRequest["jobs"][number];

function terminateWorker(worker: Worker): void {
  worker.terminate();
  revokeModuleWorkerBootstrap(worker);
}

/** Captura el modo de la corrida y permite reutilizar el coordinador mientras avanza su cola. */
export class PlanEvaluationBatch {
  readonly performanceMode = getLOSPerformanceMode();
  private worker?: Worker;

  coordinator(grid: LOSGridArgs, jobs: readonly Job[], createWorker: () => Worker): Worker | undefined {
    if (!this.worker && jobs.some((job) => selectLOSPartitionCount(grid, planRadarArgs(job), this.performanceMode) > 1)) {
      this.worker = createWorker();
    }
    return this.worker;
  }

  dispose(): void {
    if (!this.worker) return;
    const worker = this.worker;
    this.worker = undefined;
    terminateWorker(worker);
  }
}

function losBuffers(los: LOSResponse): ArrayBufferLike[] {
  const buffers: ArrayBufferLike[] = [los.cell_states.buffer];
  if (los.flat_quality_grid) buffers.push(los.flat_quality_grid.buffer);
  if (los.flat_projection_grid) buffers.push(los.flat_projection_grid.buffer);
  return buffers;
}

export class RetainedPlanLos {
  private readonly entries = new Map<PlanPeriodId, Entry>();
  private total = 0;
  constructor(private readonly limit = PLAN_RETAINED_LOS_BYTES) {}
  get(periodId: PlanPeriodId, key: string): Entry | null {
    const entry = this.entries.get(periodId);
    if (!entry || entry.key !== key) return null;
    this.entries.delete(periodId);
    this.entries.set(periodId, entry);
    return entry;
  }
  getGeometry(periodId: PlanPeriodId, terrainKey: string): Entry | null {
    const entry = this.entries.get(periodId);
    return entry?.geometry?.terrainKey === terrainKey ? entry : null;
  }
  set(periodId: PlanPeriodId, key: string, los: LosByRadar, union: LOSResponse | null, geometry?: Geometry): void {
    this.delete(periodId);
    const buffers = new Set<ArrayBufferLike>();
    let bytes = 0;
    const add = (response: LOSResponse): boolean => {
      const next = new Set(losBuffers(response).filter((buffer) => !buffers.has(buffer)));
      let extra = 0;
      for (const buffer of next) extra += buffer.byteLength;
      if (bytes + extra > this.limit) return false;
      for (const buffer of next) buffers.add(buffer);
      bytes += extra;
      return true;
    };
    const retained = new Map<PlanRadarId, LOSResponse>();
    for (const [id, response] of los) {
      if (add(response)) retained.set(id, response);
    }
    const complete = retained.size === los.size && (!union || add(union));
    if (!complete && (!geometry || retained.size === 0)) return;
    this.entries.set(periodId, {
      key: complete ? key : null, los: retained, union: complete ? union : null, bytes, geometry,
    });
    this.total += bytes;
    while (this.total > this.limit) this.delete(this.entries.keys().next().value!);
  }
  delete(id: PlanPeriodId): void {
    const old = this.entries.get(id);
    if (!old) return;
    this.total -= old.bytes;
    this.entries.delete(id);
  }
  clear(): void {
    this.entries.clear();
    this.total = 0;
  }
}
export const retainedPlanLos = new RetainedPlanLos();
let sequence = 0;
let active: { cancel: () => void } | null = null;
export function cancelPlanEvaluation(): void {
  active?.cancel();
}

export interface PlanEvaluationInput {
  plan: Plan;
  periodId: PlanPeriodId;
  terrain: PlanPeriodTerrain;
  policy: QualityPolicy;
  metric: QualityMetric;
  currentKey: () => string | null;
  onProgress?: (done: number, total: number) => void;
  workerFactory?: () => Worker;
  batch?: PlanEvaluationBatch;
}
export interface PlanEvaluationOutput {
  result: PlanPeriodResult;
  los: LosByRadar;
}

/** Un trabajo del Worker por cada equipo operativo del período, con su sector azimutal efectivo. */
function buildJobs(plan: Plan, period: PlanPeriod, terrain: PlanPeriodTerrain): Job[] {
  const jobs: Job[] = [];
  for (let i = 0; i < plan.radars.length; i++) {
    const radar = plan.radars[i]!;
    const placement = period.placements[i]?.placement;
    if (!placement || placement.kind !== "installed") continue;
    if (planRadarStatus(placement, terrain, plan.minedThresholdM).status !== "OPERATIONAL") continue;
    const azimuth = planAzimuthInputs(radar, placement);
    const effective = radar.params.effective;
    const effectiveRadar = azimuth === null ? effective : {
      ...effective,
      scan_pattern: "RAR" as const,
      azimuth_range_deg: normalizeAzimuthRange(azimuth.centerDeg, azimuth.widthDeg),
    };
    jobs.push({
      radarId: radar.id, x: placement.x, y: placement.y,
      z: placement.installGroundZ + placement.heightAboveGroundM, radar: effectiveRadar,
    });
  }
  return jobs;
}

/** Identifica las entradas numéricas que consume el motor para este equipo. */
function radarGeometryKey({ x, y, z, radar }: Job): string {
  return JSON.stringify([x, y, z, radar.min_range_m, radar.max_range_m, radar.elevation_min_deg,
    radar.elevation_max_deg, radar.scan_pattern === "SAR360" ? null : radar.azimuth_range_deg]);
}

/** El resultado solo se construye y se publica tras recibir todos los LOS y verificar la clave capturada. */
export function evaluatePlanPeriod(input: PlanEvaluationInput): Promise<PlanEvaluationOutput | null> {
  cancelPlanEvaluation();
  const { plan, periodId, terrain, policy, metric } = input;
  const period = plan.periods.find((item) => item.id === periodId);
  if (!period) return Promise.reject(new RangeError("Período inexistente."));
  const key = planEvaluationKey(plan, periodId, terrain, policy, metric);
  const jobs = buildJobs(plan, period, terrain);
  const terrainKey = JSON.stringify([terrain.key.terrain_id, terrain.key.epoch, terrain.ref.gridSha256]);
  const orderedRadars = [...plan.radars].sort((a, b) => a.number - b.number);
  const radarKeys = new Map(jobs.map((job) => [job.radarId, radarGeometryKey(job)]));
  const unionKey = JSON.stringify(orderedRadars.filter((radar) => radarKeys.has(radar.id)).map((radar) => radar.id));
  const geometry = { terrainKey, radarKeys, unionKey };
  const cached = retainedPlanLos.getGeometry(periodId, terrainKey);
  const los = new Map<PlanRadarId, LOSResponse>();
  const missing = jobs.filter(({ radarId }) => {
    const response = cached?.los.get(radarId);
    if (!response || cached?.geometry?.radarKeys.get(radarId) !== radarKeys.get(radarId)) return true;
    los.set(radarId, response);
    return false;
  });
  const reused = los.size;
  return new Promise((resolve, reject) => {
    let batch = input.batch;
    let worker: Worker | undefined;
    let coordinator: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const stop = (completed: boolean): void => {
      clearTimeout(timer);
      if (worker && worker !== coordinator) terminateWorker(worker);
      if (!completed || !input.batch) batch?.dispose();
      if (active?.cancel === cancel) active = null;
    };
    const cancel = (): void => {
      if (settled) return;
      settled = true;
      stop(false);
      resolve(null);
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      stop(false);
      reject(error);
    };
    const arm = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => fail(new Error("El cálculo del plan no respondió a tiempo.")), PLAN_WATCHDOG_MS);
    };
    const receiveLos = (message: Extract<PlanWorkerMessage, { type: "los" }>): void => {
      if (!missing.some((job) => job.radarId === message.radarId) || los.has(message.radarId)) {
        fail(new Error("Respuesta inválida del cálculo del plan."));
        return;
      }
      const { rows, cols, resolution } = terrain.ref;
      los.set(message.radarId, losResponseFromWasm(message, rows, cols, resolution));
    };
    const finish = (): void => {
      if (los.size !== jobs.length) {
        fail(new Error("El cálculo del plan quedó incompleto."));
        return;
      }
      try {
        if (input.currentKey() !== key) {
          cancel();
          return;
        }
        const union = (missing.length === 0 && cached?.geometry?.unionKey === unionKey ? cached.union : null) ??
          planNetworkLos(orderedRadars.flatMap(({ id, number }) => {
            const response = los.get(id);
            return response ? [{ number, result: response }] : [];
          }));
        const result = planPeriodResult(plan, periodId, new Map([[periodId, terrain]]), los, new Map(), policy, metric, union);
        if (jobs.length) retainedPlanLos.set(periodId, key, los, union, geometry);
        settled = true;
        stop(true);
        resolve({ result, los });
      } catch (error) {
        fail(error instanceof Error ? error : new Error("No se pudo calcular el plan."));
      }
    };
    const handleMessage = (message: PlanWorkerMessage): void => {
      if (message.type === "error") fail(new Error(message.message));
      else if (message.type === "progress") input.onProgress?.(reused + message.done, jobs.length);
      else if (message.type === "los") receiveLos(message);
      else if (message.type === "done") finish();
    };
    active = { cancel };
    try {
      if (reused > 0) input.onProgress?.(reused, jobs.length);
      if (settled) return;
      // Una tarea por período permite pintar y cancelar entre recálculos consecutivos desde caché.
      if (missing.length === 0) {
        timer = setTimeout(finish, 0);
        return;
      }
      const runId = `plan-run-${++sequence}`;
      const { rows, cols, bounds, resolution } = terrain.ref;
      const grid: LOSGridArgs = [rows, cols, bounds.min_x, bounds.min_y, resolution];
      const createWorker = input.workerFactory ?? (() => createModuleWorker(workerUrl));
      batch ??= new PlanEvaluationBatch();
      coordinator = batch.coordinator(grid, missing, createWorker);
      worker = coordinator ?? createWorker();
      worker.onerror = () => fail(new Error("No se pudo calcular el plan."));
      worker.onmessageerror = () => fail(new Error("No se pudo recibir el cálculo del plan."));
      worker.onmessage = (event: MessageEvent<PlanWorkerMessage>) => {
        const message = event.data;
        if (settled || message.runId !== runId) return;
        arm();
        handleMessage(message);
      };
      const values = flattenGridForWasm(terrain.grid);
      const request: PlanWorkerRequest = {
        type: "evaluate", runId, periodId, values, rows, cols, min_x: bounds.min_x, min_y: bounds.min_y,
        resolution, jobs: missing, performanceMode: coordinator ? batch.performanceMode : undefined,
      };
      arm();
      worker.postMessage(request, [values.buffer]);
    } catch (error) {
      fail(error instanceof Error ? error : new Error("No se pudo iniciar el cálculo del plan."));
    }
  });
}
