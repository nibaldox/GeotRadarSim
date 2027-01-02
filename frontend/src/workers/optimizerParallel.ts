import type { LOSPerformanceMode } from "../services/losPerformance";
import { createModuleWorker, revokeModuleWorkerBootstrap } from "../services/moduleWorker";
import { losWorkerBudget } from "../utils/losParallelPolicy";
import type { CoverageScore } from "../utils/optimizer/objective";
import optimizerCandidateWorkerUrl from "./optimizerCandidateWorker.ts?worker&url";
import {
  optimizerNow, OptimizerTimeout, type OptimizerBatch, type OptimizerReply, type OptimizerTask, type OptimizerTerrain,
} from "./optimizerScoring";

/** Include the coordinator in the hardware budget and amortize startup over several million ray steps. */
export function optimizerWorkerCount(
  grid: { rows: number; cols: number; resolution: number; targets?: number },
  jobs: number, maxRangeM: number, widthDeg: number, mode: LOSPerformanceMode,
): number {
  const { rows, cols, resolution } = grid;
  const cells = rows * cols;
  const radius = maxRangeM / resolution;
  // With an AOI the beam points towards the targets, so do not apply the sector fraction a second time.
  const targets = grid.targets ?? Math.min(cells, (2 * radius + 1) ** 2) * Math.min(1, widthDeg / 360);
  const steps = jobs * targets * Math.min(radius, rows + cols);
  if (!(steps >= 8_000_000)) return 1;
  return Math.min(jobs, losWorkerBudget(cells, mode), Math.floor(steps / 4_000_000));
}

function validScore(score: CoverageScore, terrain: OptimizerTerrain, aoiKey: string | undefined): boolean {
  const size = terrain.targets?.length ?? terrain.values.length;
  const words = Math.ceil(size / 32);
  return score?.size === size && score.objective === terrain.objective &&
    score.policy?.highMin === terrain.policy.highMin && score.policy.mediumMin === terrain.policy.mediumMin &&
    score.aoi?.key === aoiKey && score.aoi?.cellCount === terrain.targets?.length &&
    Number.isInteger(score.value) && score.value >= 0 && score.value <= size &&
    score.mask instanceof Uint32Array && score.mask.length === words &&
    score.visible instanceof Uint32Array && score.visible.length === words &&
    score.nodata instanceof Uint32Array && score.nodata.length === words &&
    (terrain.objective === "USEFUL_PROJECTION"
      ? score.projection instanceof Float32Array && score.projection.length === size
      : score.projection === null);
}

interface ParallelPass {
  terrain: OptimizerTerrain;
  tasks: OptimizerTask[];
  workers: number;
  aoiKey?: string;
  evaluate: (task: OptimizerTask) => void;
  accept: (index: number, score: CoverageScore) => void;
}

/**
 * Scatter interleaved positions to distribute nearby candidates across independent engines.
 * Each child receives exactly one transferable DEM and returns scores in its own task order.
 * On a worker/startup/transport fault retry only the unfinished tail on the coordinator.
 */
export async function scoreParallel({ terrain, tasks, workers, aoiKey, evaluate, accept }: ParallelPass): Promise<number> {
  const batches = Array.from({ length: workers }, (): OptimizerTask[] => []);
  tasks.forEach((task, i) => batches[i % workers]!.push(task));
  const children = new Set<Worker>();
  function release(worker: Worker) {
    if (!children.delete(worker)) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
    revokeModuleWorkerBootstrap(worker);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let used = 1;
  function postBatch(batch: OptimizerTask[]): Promise<void> {
    return new Promise((resolve, reject) => {
      let next = 0;
      let worker: Worker | undefined;
      const retry = () => {
        if (worker) release(worker);
        try {
          for (; next < batch.length; next++) evaluate(batch[next]!);
          resolve();
        } catch (error) {
          reject(error);
        }
      };
      try {
        worker = createModuleWorker(optimizerCandidateWorkerUrl, import.meta.url);
        children.add(worker);
        worker.onerror = (event) => { event.preventDefault(); retry(); };
        worker.onmessageerror = retry;
        worker.onmessage = ({ data }: MessageEvent<OptimizerReply>) => {
          if (!data || typeof data !== "object") return retry();
          if ("error" in data) return data.error === "deadline" ? reject(new OptimizerTimeout()) : retry();
          if (data.index !== batch[next]?.index || !validScore(data.score, terrain, aoiKey)) return retry();
          try {
            accept(data.index, data.score);
            if (next++ === 0) used++;
            if (next === batch.length) {
              release(worker!);
              resolve();
            }
          } catch (error) {
            reject(error);
          }
        };
        const values = terrain.values.slice();
        worker.postMessage({ terrain: { ...terrain, values }, tasks: batch } satisfies OptimizerBatch, [values.buffer]);
      } catch {
        retry();
      }
    });
  }
  try {
    const pending = batches.slice(1).map(postBatch);
    const local = Promise.resolve().then(() => batches[0]!.forEach(evaluate));
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new OptimizerTimeout()), Math.max(0, terrain.expiresAt - optimizerNow()));
    });
    await Promise.race([Promise.all([...pending, local]), timeout]);
    return used;
  } finally {
    clearTimeout(timer);
    for (const worker of children) release(worker);
  }
}
