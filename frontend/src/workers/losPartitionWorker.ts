/// <reference lib="webworker" />

import { loadRadarWasm } from "../wasm/loader";
import type { LosTerrain } from "../wasm/pkg/radar_wasm";
import type { LOSGeometryBuffers, LOSPartitionBuffers, LOSPartitionRequest } from "./losParallel";

let terrain: LosTerrain | undefined;

self.onmessage = async ({ data }: MessageEvent<LOSPartitionRequest>) => {
  try {
    if (data.values) {
      const wasm = await loadRadarWasm();
      const previous = terrain;
      terrain = undefined;
      previous?.free();
      terrain = new wasm.LosTerrain(data.values, ...data.grid);
    }
    if (!terrain) throw new Error("LOS partition worker needs a terrain");
    const args: Parameters<LosTerrain["compute_partition"]> = [
      ...data.radar, data.index, data.count, data.expiresAt, data.deadline,
    ];
    if (data.output === "plan") {
      const part: LOSGeometryBuffers = terrain.compute_plan_partition(...args);
      self.postMessage(part, [part.cell_states.buffer, part.quality.buffer, part.projection.buffer]);
    } else {
      const part: LOSPartitionBuffers = terrain.compute_partition(...args);
      self.postMessage(part, [part.cell_states.buffer, part.quality.buffer, part.projection.buffer, part.incidence.buffer]);
    }
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
