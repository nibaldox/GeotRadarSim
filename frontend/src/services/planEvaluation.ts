import type { LOSResponse } from "../types/api";
import type {
  Plan, PlanPeriod, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanRadarId,
} from "../types/plan";
import type { QualityMetric, QualityPolicy } from "../utils/qualityMetrics";
import { planAzimuthInputs, planEvaluationKey, planPeriodResult, planRadarStatus } from "../utils/planCalc";
import { losResponseFromWasm } from "../utils/planLos";
import { mergeResults } from "../utils/losMerge";
import { flattenGridForWasm } from "../wasm/loader";
import { normalizeAzimuthRange } from "./api";
import { createModuleWorker } from "./moduleWorker";
import workerUrl from "../workers/planWorker.ts?worker&url";
import type { PlanWorkerMessage, PlanWorkerRequest } from "../workers/planWorker";

// En sincronía con LOS_RUNTIME_DEADLINE_MS de losWorker; evita importarlo en este canal.
const PLAN_WATCHDOG_MS = 120_000 + 30_000;

export const PLAN_RETAINED_LOS_BYTES = 128 * 1024 * 1024;

type LosByRadar = ReadonlyMap<PlanRadarId, LOSResponse>;
type Entry = {
  key: string;
  los: LosByRadar;
  union: LOSResponse | null;
  bytes: number;
};
type Job = PlanWorkerRequest["jobs"][number];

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
  set(periodId: PlanPeriodId, key: string, los: LosByRadar, union: LOSResponse | null): void {
    this.delete(periodId);
    const unique = new Set<ArrayBufferLike>();
    for (const item of [...los.values(), ...(union ? [union] : [])]) {
      for (const array of [item.cell_states, item.flat_quality_grid, item.flat_projection_grid]) {
        if (array) unique.add(array.buffer);
      }
    }
    const bytes = [...unique].reduce((sum, buffer) => sum + buffer.byteLength, 0);
    if (bytes > this.limit) return;
    this.entries.set(periodId, { key, los, union, bytes });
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

/** Retiene el LOS de cada equipo y la unión de la red (en el orden de los números de equipo) bajo la clave. */
function retain(plan: Plan, periodId: PlanPeriodId, key: string, los: LosByRadar): void {
  const ordered = [...plan.radars].sort((a, b) => a.number - b.number)
    .map((radar) => los.get(radar.id))
    .filter((response): response is LOSResponse => !!response);
  const union = ordered.length ? mergeResults(ordered) : null;
  retainedPlanLos.set(periodId, key, los, union);
}

/** El resultado solo se construye y se publica tras recibir todos los LOS y verificar la clave capturada. */
export function evaluatePlanPeriod(input: PlanEvaluationInput): Promise<PlanEvaluationOutput | null> {
  cancelPlanEvaluation();
  const { plan, periodId, terrain, policy, metric } = input;
  const period = plan.periods.find((item) => item.id === periodId);
  if (!period) return Promise.reject(new RangeError("Período inexistente."));
  const key = planEvaluationKey(plan, periodId, terrain, policy, metric);
  const runId = `plan-run-${++sequence}`;
  const jobs = buildJobs(plan, period, terrain);
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = input.workerFactory?.() ?? createModuleWorker(workerUrl);
    } catch (error) {
      reject(error);
      return;
    }
    const los = new Map<PlanRadarId, LOSResponse>();
    let timer: ReturnType<typeof setTimeout>;
    let settled = false;
    const stop = (): void => {
      clearTimeout(timer);
      worker.terminate();
      if (active?.cancel === cancel) active = null;
    };
    const cancel = (): void => {
      if (settled) return;
      settled = true;
      stop();
      resolve(null);
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      stop();
      reject(error);
    };
    const arm = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => fail(new Error("El cálculo del plan no respondió a tiempo.")), PLAN_WATCHDOG_MS);
    };
    const receiveLos = (message: Extract<PlanWorkerMessage, { type: "los" }>): void => {
      if (!jobs.some((job) => job.radarId === message.radarId) || los.has(message.radarId)) {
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
      if (input.currentKey() !== key) {
        cancel();
        return;
      }
      try {
        const result = planPeriodResult(plan, periodId, new Map([[periodId, terrain]]), los, new Map(), policy, metric);
        retain(plan, periodId, key, los);
        settled = true;
        stop();
        resolve({ result, los });
      } catch (error) {
        fail(error instanceof Error ? error : new Error("No se pudo calcular el plan."));
      }
    };
    const handleMessage = (message: PlanWorkerMessage): void => {
      if (message.type === "error") fail(new Error(message.message));
      else if (message.type === "progress") input.onProgress?.(message.done, message.total);
      else if (message.type === "los") receiveLos(message);
      else if (message.type === "done") finish();
    };
    active = { cancel };
    worker.onerror = () => fail(new Error("No se pudo calcular el plan."));
    worker.onmessage = (event: MessageEvent<PlanWorkerMessage>) => {
      const message = event.data;
      if (settled || message.runId !== runId) return;
      arm();
      handleMessage(message);
    };
    const values = flattenGridForWasm(terrain.grid);
    const { rows, cols, bounds, resolution } = terrain.ref;
    const request: PlanWorkerRequest = {
      type: "evaluate", runId, values, rows, cols, min_x: bounds.min_x, min_y: bounds.min_y, resolution, jobs,
    };
    try {
      arm();
      worker.postMessage(request, [values.buffer]);
    } catch (error) {
      fail(error instanceof Error ? error : new Error("No se pudo iniciar el cálculo del plan."));
    }
  });
}
