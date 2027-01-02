import { revokeModuleWorkerBootstrap } from "./moduleWorker";

const LOS_WORKER_IDLE_MS = 30_000;

// Keep at most one idle coordinator and its children. WASM linear memory can stay
// at its high-water mark, so release the group after inactivity or a terrain or engine change.
let idle: { worker: Worker; expiresAt: number; timer: ReturnType<typeof setTimeout> } | undefined;
let terrainId: string | undefined;
let generation = 0;
// Reserve the child-worker budget until this coordinator is terminated, including its idle time.
let parallelCoordinator: Worker | undefined;

export function claimLOSParallelCoordinator(worker: Worker): boolean {
  if (parallelCoordinator && parallelCoordinator !== worker) return false;
  parallelCoordinator = worker;
  return true;
}

export function terminateLOSWorker(worker: Worker): void {
  if (parallelCoordinator === worker) parallelCoordinator = undefined;
  worker.onmessage = null;
  worker.onerror = null;
  worker.onmessageerror = null;
  try {
    worker.terminate();
  } catch {
    // The worker has already been removed from the active job or idle slot.
  } finally {
    revokeModuleWorkerBootstrap(worker);
  }
}

function takeIdleSlot(): typeof idle {
  const slot = idle;
  idle = undefined;
  if (slot) clearTimeout(slot.timer);
  return slot;
}

/** Invalidate the slot and prevent any older active job from refilling it. */
export function resetLOSWorkerReuse(onlyTerrainId?: string): void {
  if (onlyTerrainId !== undefined && terrainId !== onlyTerrainId) return;
  generation++;
  terrainId = undefined;
  const slot = takeIdleSlot();
  if (slot) terminateLOSWorker(slot.worker);
}

export function acquireReusableLOSWorker(id: string): { generation: number; worker?: Worker } {
  if (terrainId !== id) {
    resetLOSWorkerReuse();
    terrainId = id;
  }

  const slot = takeIdleSlot();
  if (!slot) return { generation };
  // Background tabs can delay timers past their deadline.
  if (performance.now() >= slot.expiresAt) {
    terminateLOSWorker(slot.worker);
    return { generation };
  }
  return { generation, worker: slot.worker };
}

export function keepLOSWorkerIdle(worker: Worker, jobGeneration: number): boolean {
  if (idle || jobGeneration !== generation) return false;

  const discard = () => {
    if (idle !== slot) return;
    takeIdleSlot();
    terminateLOSWorker(worker);
  };
  const slot = {
    worker,
    expiresAt: performance.now() + LOS_WORKER_IDLE_MS,
    timer: setTimeout(discard, LOS_WORKER_IDLE_MS),
  };
  idle = slot;
  worker.onmessage = null;
  worker.onerror = discard;
  worker.onmessageerror = discard;
  return true;
}
