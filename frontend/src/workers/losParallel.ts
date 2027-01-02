import { createModuleWorker, revokeModuleWorkerBootstrap } from "../services/moduleWorker";
import type { LosTerrain } from "../wasm/pkg/radar_wasm";
import losPartitionWorkerUrl from "./losPartitionWorker.ts?worker&url";

export type LOSRadarArgs = Parameters<LosTerrain["compute_analysis"]> extends [...infer RadarArgs, number]
  ? RadarArgs
  : never;
export type LOSGridArgs = [rows: number, cols: number, minX: number, minY: number, resolution: number];

export interface LOSGeometryBuffers {
  cell_states: Uint8Array;
  quality: Float32Array;
  projection: Float32Array;
}

export interface LOSPartitionBuffers extends LOSGeometryBuffers {
  incidence: Float64Array;
}

export interface LOSPartitionRequest {
  output: "viewer" | "plan";
  values?: Float64Array;
  grid: LOSGridArgs;
  radar: LOSRadarArgs;
  index: number;
  count: number;
  expiresAt: number;
  deadline: number;
}

interface LOSPartitionJob extends Omit<LOSPartitionRequest, "index"> {
  handle: LosTerrain;
  timeoutError: () => Error;
}

type Partition = LOSGeometryBuffers & { incidence?: Float64Array };
type LOSPartitionReply = Partition | { error: string };

export { selectLOSPartitionCount } from "../utils/losParallelPolicy";
export class LOSPartitionUnavailableError extends Error {}

export function losTimeNow(): number {
  return performance.timeOrigin + performance.now();
}

function postPartition(worker: Worker, request: LOSPartitionRequest): Promise<Partition> {
  return new Promise((resolve, reject) => {
    const fail = (message: string) => reject(new LOSPartitionUnavailableError(message));
    worker.onmessage = ({ data }: MessageEvent<LOSPartitionReply>) => {
      if (data && typeof data === "object" && "error" in data) {
        fail(data.error);
        return;
      }
      const length = Math.ceil((request.grid[0] * request.grid[1] - request.index) / request.count);
      if (data?.cell_states instanceof Uint8Array && data.cell_states.length === length &&
          data.quality instanceof Float32Array && data.quality.length === length &&
          data.projection instanceof Float32Array && data.projection.length === length &&
          (request.output === "plan" ? data.incidence === undefined
            : data.incidence instanceof Float64Array && data.incidence.length === length)) {
        resolve(data);
      } else {
        fail("LOS partition worker returned incomplete buffers");
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      fail(event.message || "LOS partition worker failed");
    };
    worker.onmessageerror = () => fail("Could not receive LOS partition buffers");
    try {
      worker.postMessage(request, request.values ? [request.values.buffer] : []);
    } catch (error) {
      fail(String(error));
    }
  });
}

/** Each coordinator owns its children and installs a DEM for the current handle only. */
export class LOSPartitionPool {
  private readonly workers: Worker[] = [];
  private terrain?: LosTerrain;

  dispose(): void {
    this.trim(0);
    this.terrain = undefined;
  }

  private trim(children: number): void {
    for (const worker of this.workers.splice(children)) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
      revokeModuleWorkerBootstrap(worker);
    }
  }

  compute(job: LOSPartitionJob & { output: "viewer" }): Promise<LOSPartitionBuffers>;
  compute(job: LOSPartitionJob & { output: "plan" }): Promise<LOSGeometryBuffers>;
  async compute({
    handle, values: newValues, grid, radar, count, expiresAt, deadline, timeoutError, output,
  }: LOSPartitionJob): Promise<Partition> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const childCount = count - 1;
      this.trim(childCount);
      const residentChildren = this.terrain === handle ? this.workers.length : 0;
      const copies: Float64Array[] = [];
      try {
        const needed = childCount - residentChildren;
        if (needed > 0) {
          // Allocate all DEMs before posting anything so an allocation failure can retry serially.
          const values = newValues ?? handle.copy_elevations();
          for (let index = 1; index < needed; index++) copies.push(values.slice());
          copies.push(values);
        }
        while (this.workers.length < childCount) {
          this.workers.push(createModuleWorker(losPartitionWorkerUrl, import.meta.url));
        }
      } catch (error) {
        throw new LOSPartitionUnavailableError(String(error));
      }
      // Merge as replies arrive. Pending promises retain no completed partition buffers.
      const cells = grid[0] * grid[1];
      const buffers: Partition = {
        cell_states: new Uint8Array(cells),
        quality: new Float32Array(cells),
        projection: new Float32Array(cells),
      };
      if (output === "viewer") buffers.incidence = new Float64Array(cells);
      const pending = this.workers.map((worker, index) => postPartition(worker, {
        output, values: copies[index - residentChildren], grid, radar, index: index + 1, count, expiresAt, deadline,
      }).then((part) => mergePartition(buffers, part, index + 1, count)));
      const local = Promise.resolve().then(() => {
        const part: Partition = output === "plan"
          ? handle.compute_plan_partition(...radar, 0, count, expiresAt, deadline)
          : handle.compute_partition(...radar, 0, count, expiresAt, deadline);
        mergePartition(buffers, part, 0, count);
      });
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(timeoutError()), Math.max(0, expiresAt - losTimeNow()));
      });
      await Promise.race([Promise.all([local, ...pending]), timeout]);
      if (losTimeNow() > expiresAt) throw timeoutError();
      this.terrain = handle;
      for (const worker of this.workers) {
        worker.onmessage = null;
        worker.onerror = (event) => { event.preventDefault(); this.dispose(); };
        worker.onmessageerror = () => this.dispose();
      }
      return buffers;
    } catch (error) {
      this.dispose();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

const viewerPartitions = new LOSPartitionPool();

export function discardLOSPartitionWorkers(): void {
  viewerPartitions.dispose();
}

export async function computeLOSPartitions(
  handle: LosTerrain, newValues: Float64Array | undefined, grid: LOSGridArgs, radar: LOSRadarArgs,
  count: number, expiresAt: number, deadline: number, timeoutError: () => Error,
): Promise<LOSPartitionBuffers> {
  return viewerPartitions.compute({
    output: "viewer", handle, values: newValues, grid, radar, count, expiresAt, deadline, timeoutError,
  });
}

function mergePartition(buffers: Partition, part: Partition, index: number, count: number): void {
  // Copy the float32 bits directly, including the NaN values used for missing data.
  const qualityBits = new Uint32Array(buffers.quality.buffer);
  const projectionBits = new Uint32Array(buffers.projection.buffer);
  const partQualityBits = new Uint32Array(part.quality.buffer, part.quality.byteOffset, part.quality.length);
  const partProjectionBits = new Uint32Array(part.projection.buffer, part.projection.byteOffset, part.projection.length);
  for (let source = 0, target = index; source < part.cell_states.length; source++, target += count) {
    buffers.cell_states[target] = part.cell_states[source]!;
    qualityBits[target] = partQualityBits[source]!;
    projectionBits[target] = partProjectionBits[source]!;
    if (buffers.incidence && part.incidence) buffers.incidence[target] = part.incidence[source]!;
  }
}
