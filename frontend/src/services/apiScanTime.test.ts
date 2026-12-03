import { expect, it, vi } from "vitest";
import { cancelLOSAnalysis, generateSynthetic, getBuiltinRadars, releaseTerrain, runLOSAnalysis } from "./api";
import { clearLocalTerrainCache } from "./localDataStore";
it("catálogo fija los tiempos por perfil", () => {
  expect(getBuiltinRadars().map(r => r.scan_time_min)).toEqual([4, 4, 4, 2]);
});

it("no envía scan_time_min al Worker", async () => {
  const messages: unknown[] = [];
  class WorkerCapture {
    onmessage = null; onerror = null;
    postMessage(message: unknown) { messages.push(message); }
    terminate() {} addEventListener() {} removeEventListener() {}
  }
  vi.stubGlobal("Worker", WorkerCapture);
  clearLocalTerrainCache();
  try {
    const terrain = await generateSynthetic({ size_x: 20, size_y: 20, depth: 1, resolution: 1 });
    const job = await runLOSAnalysis({ terrain_id: terrain.terrain_id, radar_position: { x: 10, y: 10, z: 5 }, radar_model_id: "groundprobe-ssr-fx" });
    expect((messages[0] as { radar_config: object }).radar_config).not.toHaveProperty("scan_time_min");
    cancelLOSAnalysis(job.job_id); releaseTerrain(terrain.terrain_id);
  } finally { vi.unstubAllGlobals(); }
});
