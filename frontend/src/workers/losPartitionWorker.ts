/// <reference lib="webworker" />

import { loadRadarWasm } from "../wasm/loader";
import type { LosTerrain } from "../wasm/pkg/radar_wasm";
import type { LOSPartitionBuffers, LOSPartitionRequest } from "./losParallel";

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
    const part = terrain.compute_partition(
      ...data.radar, data.index, data.count, data.expiresAt, data.deadline,
    ) as LOSPartitionBuffers;
    self.postMessage(part, [part.cell_states.buffer, part.quality.buffer, part.projection.buffer, part.incidence.buffer]);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
