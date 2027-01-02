import { createModuleWorker, revokeModuleWorkerBootstrap } from "../services/moduleWorker";
import type { LosTerrain } from "../wasm/pkg/radar_wasm";
import losPartitionWorkerUrl from "./losPartitionWorker.ts?worker&url";

export type LOSRadarArgs = Parameters<LosTerrain["compute_analysis"]> extends [...infer RadarArgs, number]
  ? RadarArgs
  : never;
export type LOSGridArgs = [rows: number, cols: number, minX: number, minY: number, resolution: number];

export interface LOSPartitionBuffers {
  cell_states: Uint8Array;
  quality: Float32Array;
  projection: Float32Array;
  incidence: Float64Array;
}

export interface LOSPartitionRequest {
  values?: Float64Array;
  grid: LOSGridArgs;
  radar: LOSRadarArgs;
  index: number;
  count: number;
  expiresAt: number;
  deadline: number;
}

type LOSPartitionReply = LOSPartitionBuffers | { error: string };

export { selectLOSPartitionCount } from "../utils/losParallelPolicy";
export class LOSPartitionUnavailableError extends Error {}

export function losTimeNow(): number {
  return performance.timeOrigin + performance.now();
}

function postPartition(worker: Worker, request: LOSPartitionRequest): Promise<LOSPartitionBuffers> {
  return new Promise((resolve, reject) => {
    const fail = (message: string) => reject(new LOSPartitionUnavailableError(message));
    worker.onmessage = ({ data }: MessageEvent<LOSPartitionReply>) => {
      if (data && "error" in data) {
        fail(data.error);
        return;
      }
      const length = Math.ceil((request.grid[0] * request.grid[1] - request.index) / request.count);
      if (data?.cell_states instanceof Uint8Array && data.cell_states.length === length &&
          data.quality instanceof Float32Array && data.quality.length === length &&
          data.projection instanceof Float32Array && data.projection.length === length &&
          data.incidence instanceof Float64Array && data.incidence.length === length) {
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

  async compute(
    handle: LosTerrain,
    newValues: Float64Array | undefined,
    grid: LOSGridArgs,
    radar: LOSRadarArgs,
    count: number,
    expiresAt: number,
    deadline: number,
    timeoutError: () => Error,
  ): Promise<LOSPartitionBuffers[]> {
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
      const pending = this.workers.map((worker, index) => postPartition(worker, {
        values: copies[index - residentChildren], grid, radar, index: index + 1, count, expiresAt, deadline,
      }));
      const local = Promise.resolve().then(() =>
        handle.compute_partition(...radar, 0, count, expiresAt, deadline) as LOSPartitionBuffers,
      );
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(timeoutError()), Math.max(0, expiresAt - losTimeNow()));
      });
      const partitions = await Promise.race([Promise.all([local, ...pending]), timeout]);
      if (losTimeNow() > expiresAt) throw timeoutError();
      this.terrain = handle;
      for (const worker of this.workers) {
        worker.onmessage = null;
        worker.onerror = (event) => { event.preventDefault(); this.dispose(); };
        worker.onmessageerror = () => this.dispose();
      }
      return partitions;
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
  const partitions = await viewerPartitions.compute(handle, newValues, grid, radar, count, expiresAt, deadline, timeoutError);
  return mergeLOSPartitions(partitions, grid[0] * grid[1]);
}

type LOSGeometryBuffers = Omit<LOSPartitionBuffers, "incidence">;

export function mergeLOSPartitions(partitions: LOSPartitionBuffers[], cells: number): LOSPartitionBuffers;
export function mergeLOSPartitions(partitions: LOSPartitionBuffers[], cells: number, includeIncidence: false): LOSGeometryBuffers;
export function mergeLOSPartitions(
  partitions: LOSPartitionBuffers[], cells: number, includeIncidence = true,
): LOSPartitionBuffers | LOSGeometryBuffers {
  const cellStates = new Uint8Array(cells);
  const quality = new Float32Array(cells);
  const projection = new Float32Array(cells);
  const incidence = includeIncidence ? new Float64Array(cells) : undefined;
  // Copy the float32 bits directly, including the NaN values used for missing data.
  const qualityBits = new Uint32Array(quality.buffer);
  const projectionBits = new Uint32Array(projection.buffer);
  partitions.forEach((part, index) => {
    const partQualityBits = new Uint32Array(part.quality.buffer, part.quality.byteOffset, part.quality.length);
    const partProjectionBits = new Uint32Array(part.projection.buffer, part.projection.byteOffset, part.projection.length);
    for (let source = 0, target = index; source < part.cell_states.length; source++, target += partitions.length) {
      cellStates[target] = part.cell_states[source]!;
      qualityBits[target] = partQualityBits[source]!;
      projectionBits[target] = partProjectionBits[source]!;
      if (incidence) incidence[target] = part.incidence[source]!;
    }
  });
  const buffers = { cell_states: cellStates, quality, projection };
  return incidence ? { ...buffers, incidence } : buffers;
}
