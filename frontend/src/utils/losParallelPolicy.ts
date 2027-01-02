import { DEFAULT_LOS_PERFORMANCE_MODE, type LOSPerformanceMode } from "../services/losPerformance";
import type { LOSGridArgs, LOSRadarArgs } from "../workers/losParallel";

/** Shared hardware and mode budget for partitions or independent viewer jobs. */
export function losWorkerBudget(cells: number, mode: LOSPerformanceMode): number {
  const hardware = globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined;
  const logicalThreads = hardware?.hardwareConcurrency;
  const threads = logicalThreads !== undefined && Number.isFinite(logicalThreads) ? Math.floor(logicalThreads) : 1;
  const memoryHint = hardware?.deviceMemory;
  const memoryGiB = memoryHint !== undefined && Number.isFinite(memoryHint) && memoryHint > 0 ? memoryHint : 4;
  if (typeof Worker !== "function" || threads < 3 || memoryGiB < 4) return 1;
  const threadLimit = mode === "max" ? threads - 1 : Math.floor(threads / 2);
  const modeLimit = mode === "eco" ? 2 : 12;

  // deviceMemory is a coarse device RAM hint. Allow 1/32 of it for extra children,
  // conservatively assuming 4 GiB without a hint. Budget two DEM copies (transfer and
  // WASM resident) per child and an allowance for its runtime and small allocations.
  const mib = 1024 ** 2;
  const bytesPerChild = 4 * mib + 2 * Float64Array.BYTES_PER_ELEMENT * cells;
  const memoryLimit = 1 + Math.floor((memoryGiB * 32 * mib) / bytesPerChild);
  return Math.max(1, Math.min(threadLimit, modeLimit, memoryLimit));
}

export function selectLOSPartitionCount(
  [rows, cols, minX, minY, resolution]: LOSGridArgs,
  [rx, ry, , , maxRange, , , azimuthLimited, azimuthStart, azimuthEnd]: LOSRadarArgs,
  mode: LOSPerformanceMode = DEFAULT_LOS_PERFORMANCE_MODE,
): number {
  const cells = rows * cols;
  if (cells < 25_000 || rows < 2 || cols < 2) return 1;
  const budget = losWorkerBudget(cells, mode);
  if (budget === 1) return 1;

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
  return Math.min(budget, workLimit);
}
