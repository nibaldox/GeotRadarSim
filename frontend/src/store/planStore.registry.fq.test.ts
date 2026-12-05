import { afterEach, expect, it, vi } from "vitest";
import { usePlanStore } from "./planStore";
import { SAMPLE_QUINQUENNIUM_ASSETS } from "../services/sampleTerrain";

vi.mock("../services/sampleTerrain", async (original) => {
  const actual = await original<typeof import("../services/sampleTerrain")>();
  return { ...actual, SAMPLE_QUINQUENNIUM_ASSETS: actual.SAMPLE_QUINQUENNIUM_ASSETS.map((entry, i) => ({ ...entry, label: `Etapa ${i + 1}` })) };
});
afterEach(() => { usePlanStore.getState().clearPlan(); vi.unstubAllGlobals(); });
it("el ejemplo toma nombres y claves del registro", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    const fsName = "node:fs";
    const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string): Uint8Array };
    const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
    const bytes = fs.readFileSync(`${cwd}/public/samples/${url.split("/").pop()!}`);
    return { ok: true, json: async () => JSON.parse(new TextDecoder().decode(bytes)), arrayBuffer: async () => Uint8Array.from(bytes).buffer };
  });
  await usePlanStore.getState().loadExamplePlan();
  const plan = usePlanStore.getState().plan!;
  expect(plan.periods.map((p) => p.name)).toEqual(["Actual", ...SAMPLE_QUINQUENNIUM_ASSETS.map((a) => a.label)]);
  expect(plan.periods.map((p) => p.terrainRef?.sampleAsset)).toEqual(["base", ...SAMPLE_QUINQUENNIUM_ASSETS.map((a) => a.key)]);
}, 120000);
