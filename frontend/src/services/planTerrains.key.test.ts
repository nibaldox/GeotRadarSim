import { afterEach, expect, it, vi } from "vitest";
import { loadPlanSampleTerrain } from "./planTerrains";

vi.mock("./sampleTerrain", async (importOriginal) => {
  const real = await importOriginal<typeof import("./sampleTerrain")>();
  return { ...real, SAMPLE_QUINQUENNIUM_ASSETS: [...real.SAMPLE_QUINQUENNIUM_ASSETS].reverse() };
});

afterEach(() => vi.unstubAllGlobals());

it("resuelve cada clave por su identidad aunque cambie el orden del registro", async () => {
  const fsName = "node:fs";
  const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string): Uint8Array };
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  vi.stubGlobal("fetch", async (url: string) => {
    const bytes = new Uint8Array(fs.readFileSync(`${cwd}/public/samples/${url.split("/").pop()!}`));
    return { ok: true, json: async () => JSON.parse(new TextDecoder().decode(bytes)), arrayBuffer: async () => bytes.buffer };
  });
  for (const [index, key] of (["t1", "t2", "t3", "a1", "a2", "a3", "a4", "a5"] as const).entries()) {
    const manifest = JSON.parse(new TextDecoder().decode(fs.readFileSync(`${cwd}/public/samples/rajo-sintetico-${key}-2m.json`)));
    const terrain = await loadPlanSampleTerrain(key, 2, 1, `P${index + 1}`);
    expect(terrain.ref.sampleAsset).toBe(key);
    expect(terrain.ref.fileSha256).toBe(manifest.data.sha256);
  }
  await expect(loadPlanSampleTerrain("desconocido" as "t1", 2, 1, "P1")).rejects.toThrow("Terreno de ejemplo desconocido.");
}, 60_000);
