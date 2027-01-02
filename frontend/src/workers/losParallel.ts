import { createModuleWorker, revokeModuleWorkerBootstrap } from "../services/moduleWorker";
import { DEFAULT_LOS_PERFORMANCE_MODE, type LOSPerformanceMode } from "../services/losPerformance";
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

export class LOSPartitionUnavailableError extends Error {}

// These children belong to the coordinator and live as long as its resident DEM.
const partitionWorkers: Worker[] = [];

export function discardLOSPartitionWorkers(): void {
  trimLOSPartitionWorkers(0);
}

function trimLOSPartitionWorkers(children: number): void {
  for (const worker of partitionWorkers.splice(children)) {
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
    revokeModuleWorkerBootstrap(worker);
  }
}

export function losTimeNow(): number {
  return performance.timeOrigin + performance.now();
}

export function selectLOSPartitionCount(
  [rows, cols, minX, minY, resolution]: LOSGridArgs,
  [rx, ry, , , maxRange, , , azimuthLimited, azimuthStart, azimuthEnd]: LOSRadarArgs,
  mode: LOSPerformanceMode = DEFAULT_LOS_PERFORMANCE_MODE,
): number {
  const hardware = globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined;
  const logicalThreads = hardware?.hardwareConcurrency;
  const threads = logicalThreads !== undefined && Number.isFinite(logicalThreads) ? Math.floor(logicalThreads) : 1;
  const memoryHint = hardware?.deviceMemory;
  const memoryGiB = memoryHint !== undefined && Number.isFinite(memoryHint) && memoryHint > 0 ? memoryHint : 4;
  const cells = rows * cols;
  if (typeof Worker !== "function" || threads < 3 || memoryGiB < 4 || cells < 25_000 || rows < 2 || cols < 2) return 1;

  // A cost estimate only controls dispatch. Aim to avoid startup and DEM copies for short
  // ranges or narrow sectors while keeping the same monotonic deadline for all inputs.
  const ranger = maxRange / resolution;
  const overlap = (start: number, length: number) => Math.max(
    0, Math.min(length - 1, start + ranger) - Math.max(0, start - ranger) + 1,
  );
  const possibleTargets = overlap((rx - minX) / resolution, cols) * overlap((ry - minY) / resolution, rows);
  const sector = azimuthLimited && Number.isFinite(azimuthStart) && Number.isFinite(azimuthEnd)
    ? Math.min(1, (azimuthStart <= azimuthEnd ? azimuthEnd - azimuthStart : 360 + azimuthEnd - azimuthStart) / 360)
    : 1;
  const estimatedWork = possibleTargets * Math.min(ranger, rows + cols) * sector;
  if (!(estimatedWork >= 8_000_000)) return 1;
  const workLimit = Math.floor(estimatedWork / 4_000_000);
  const threadLimit = mode === "max" ? threads - 1 : Math.floor(threads / 2);
  const modeLimit = mode === "eco" ? 2 : 12;

  // deviceMemory is a coarse device RAM hint. Allow 1/32 of it for extra children,
  // conservatively assuming 4 GiB without a hint. Budget two DEM copies (transfer and
  // WASM resident) per child and an allowance for its runtime and small allocations.
  const mib = 1024 ** 2;
  const bytesPerChild = 4 * mib + 2 * Float64Array.BYTES_PER_ELEMENT * cells;
  const memoryLimit = 1 + Math.floor((memoryGiB * 32 * mib) / bytesPerChild);
  return Math.max(1, Math.min(threadLimit, modeLimit, workLimit, memoryLimit));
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

export async function computeLOSPartitions(
  handle: LosTerrain,
  newValues: Float64Array | undefined,
  grid: LOSGridArgs,
  radar: LOSRadarArgs,
  count: number,
  expiresAt: number,
  deadline: number,
  timeoutError: () => Error,
): Promise<LOSPartitionBuffers> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const childCount = count - 1;
    trimLOSPartitionWorkers(childCount);
    const existingChildren = partitionWorkers.length;
    const addedChildren = childCount - existingChildren;
    const copies: Float64Array[] = [];
    if (addedChildren > 0) {
      try {
        // Allocate all DEMs before posting anything so an allocation failure can retry serially.
        const values = newValues ?? handle.copy_elevations();
        for (let index = 1; index < addedChildren; index++) copies.push(values.slice());
        copies.push(values);
        for (let index = 0; index < addedChildren; index++) {
          partitionWorkers.push(createModuleWorker(losPartitionWorkerUrl, import.meta.url));
        }
      } catch (error) {
        throw new LOSPartitionUnavailableError(String(error));
      }
    }
    const pending = partitionWorkers.map((worker, index) => postPartition(worker, {
      values: copies[index - existingChildren], grid, radar, index: index + 1, count, expiresAt, deadline,
    }));
    const local = Promise.resolve().then(() =>
      handle.compute_partition(...radar, 0, count, expiresAt, deadline) as LOSPartitionBuffers,
    );
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(timeoutError()), Math.max(0, expiresAt - losTimeNow()));
    });
    const partitions = await Promise.race([Promise.all([local, ...pending]), timeout]);
    if (losTimeNow() > expiresAt) throw timeoutError();
    for (const worker of partitionWorkers) {
      worker.onmessage = null;
      worker.onerror = (event) => { event.preventDefault(); discardLOSPartitionWorkers(); };
      worker.onmessageerror = discardLOSPartitionWorkers;
    }
    return mergeLOSPartitions(partitions, grid[0] * grid[1]);
  } catch (error) {
    discardLOSPartitionWorkers();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function mergeLOSPartitions(partitions: LOSPartitionBuffers[], cells: number): LOSPartitionBuffers {
  const cellStates = new Uint8Array(cells);
  const quality = new Float32Array(cells);
  const projection = new Float32Array(cells);
  const incidence = new Float64Array(cells);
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
      incidence[target] = part.incidence[source]!;
    }
  });
  return { cell_states: cellStates, quality, projection, incidence };
}
