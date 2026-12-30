import { afterEach, expect, it, vi } from "vitest";
import { LOSCellState, type RadarConfig } from "../types/api";
import type { LOSWorkerInput, LOSWorkerOutput } from "../workers/losWorker";
import { simulateCell } from "./simulate";

const terrain = {
  terrain_id: "geolab-sintetico",
  grid: Array.from({ length: 3 }, () => [0, 0, 0, 10, 10, 10, 0]),
  bounds: { min_x: 0, min_y: 0, max_x: 60, max_y: 20 },
  resolution: 10,
};
const radarConfig: RadarConfig = {
  model_id: "geolab",
  display_name: "Radar sintético",
  manufacturer: "GEOLAB",
  min_range_m: 1,
  max_range_m: 200,
  h_beam_width_deg: 360,
  v_beam_width_deg: 180,
  elevation_min_deg: -90,
  elevation_max_deg: 90,
  scan_pattern: "SAR360",
  azimuth_range_deg: null,
};
const fixtures: {
  id: string;
  position: LOSWorkerInput["radar_position"];
  mask: string;
  shadowIndex: number;
}[] = [
  { id: "A", position: [0, 10, 4], mask: "555544415554445555444", shadowIndex: 11 },
  { id: "B", position: [60, 10, 16], mask: "444555544455514445555", shadowIndex: 8 },
];
const config = {
  profile: "lineal",
  duration_hr: 24,
  step_min: 5,
  final_enu_mm: [10, 0, 0],
} as const;

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each(["ts", "wasm"] as const)("proyecta las máscaras individuales del worker %s y conserva las sombras", async (engine) => {
  vi.resetModules();
  const scope = {
    onmessage: null as ((event: MessageEvent<LOSWorkerInput>) => void | Promise<void>) | null,
    postMessage: vi.fn<(result: LOSWorkerOutput) => void>(),
  };
  vi.stubGlobal("self", scope);
  await import("../workers/losWorker");
  const handler = scope.onmessage;
  if (!handler) throw new Error("El worker LOS no registró su manejador de mensajes");

  const radars = [];
  for (const { id, position, mask } of fixtures) {
    scope.postMessage.mockClear();
    const input: LOSWorkerInput = {
      grid: terrain.grid,
      bounds: terrain.bounds,
      resolution: terrain.resolution,
      radar_position: position,
      radar_config: radarConfig,
      engine,
      engine_explicit: true,
    };
    await handler({ data: input } as MessageEvent<LOSWorkerInput>);
    const coverage = scope.postMessage.mock.calls[0]?.[0];
    if (!coverage) throw new Error(`El worker LOS no respondió para el radar ${id}`);
    expect(coverage.error).toBeUndefined();
    expect(coverage.engine_used).toBe(engine);
    expect(coverage.cell_states.join("")).toBe(mask);
    radars.push({ id, terrain_id: terrain.terrain_id, position, coverage });
  }

  const visible = simulateCell(terrain, radars, 10, config);
  const magnitude = 300 / Math.hypot(30, 6);
  expect(visible).toHaveLength(578);
  expect(visible.slice(0, 2).map(row => row.velocity_mm_hr)).toEqual([null, null]);
  const [west, east] = visible.slice(-2);
  expect(west).toMatchObject({ time_h: 24, radar: "A", state: LOSCellState.VISIBLE });
  expect(east).toMatchObject({ time_h: 24, radar: "B", state: LOSCellState.VISIBLE });
  expect(west?.los_mm).toBeCloseTo(magnitude);
  expect(east?.los_mm).toBeCloseTo(-magnitude);
  expect(west?.velocity_mm_hr).toBeCloseTo(magnitude / 24);
  expect(east?.velocity_mm_hr).toBeCloseTo(-magnitude / 24);

  for (const { id, shadowIndex } of fixtures) {
    const inShadow = simulateCell(terrain, radars, shadowIndex, config).filter(row => row.radar === id);
    expect(inShadow).toHaveLength(289);
    for (const row of inShadow) {
      expect(row).toMatchObject({ state: LOSCellState.SHADOW, los_mm: null, velocity_mm_hr: null });
    }
  }
});
