import { describe, expect, it } from "vitest";
import { useTerrainStore } from "./terrainStore";
import { useAnalysisStore } from "./analysisStore";
import type { HistoryEntry } from "./analysisStore";

const input = { grid: [[10, 10], [10, 10]], metadata: { resolution: 1, grid_rows: 2, grid_cols: 2,
  bounds: { min_x: 0, min_y: 0, max_x: 1, max_y: 1, min_z: 10, max_z: 10 } } };

describe("activación de un período del plan", () => {
  it("comparte la grilla y borra el historial como una carga normal", async () => {
    useAnalysisStore.setState({ history: [{ selected: false } as HistoryEntry] });
    const outcome = await useTerrainStore.getState().activatePlanPeriodTerrain(input);
    expect(outcome.outcome).toBe("activated");
    expect(outcome.terrainKey).toEqual(useTerrainStore.getState().terrainKey);
    expect(useTerrainStore.getState().grid).toBe(input.grid);
    expect(useAnalysisStore.getState().history).toEqual([]);
  });
  it("informa superseded cuando otra activación gana", async () => {
    const first = useTerrainStore.getState().activatePlanPeriodTerrain(input);
    const second = useTerrainStore.getState().activatePlanPeriodTerrain(input);
    expect((await first).outcome).toBe("superseded");
    expect((await second).outcome).toBe("activated");
  });
  it("informa failed sin cambiar el terreno activo cuando la activación falla", async () => {
    const before = useTerrainStore.getState().terrainKey;
    expect(before).not.toBeNull();
    const broken = new Proxy({}, { ownKeys() { throw new Error("metadatos ilegibles"); } }) as typeof input.metadata;
    const outcome = await useTerrainStore.getState().activatePlanPeriodTerrain({ grid: input.grid, metadata: broken });
    expect(outcome).toEqual({ outcome: "failed", terrainKey: null });
    expect(useTerrainStore.getState().terrainKey).toBe(before);
    expect(useTerrainStore.getState().loading).toBe(false);
    expect(useTerrainStore.getState().error).toBe("metadatos ilegibles");
  });
});
