import { PLAN_MAX_PERIODS, type PlanPeriodTerrain } from "../types/plan";
import { aoiGridShape, rasterizeAoi } from "./aoi/aoiMask";
import { AoiError, validateAoiPolygon, type AoiPolygon } from "./aoi/aoiPolygon";
import { MAX_TERRAIN_GRID_CELLS } from "./terrainLimits";

const MAX_MASK_BYTES = PLAN_MAX_PERIODS * MAX_TERRAIN_GRID_CELLS;

/** Holds geometric membership. The LOS summary filters missing terrain against the live grid. */
export class PlanAreaCache {
  private readonly entries = new Map<string, Uint8Array | null>();
  private bytes = 0;

  constructor(private readonly limit = MAX_MASK_BYTES) {}

  get retainedBytes(): number { return this.bytes; }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }

  footprint(terrain: PlanPeriodTerrain, polygon: AoiPolygon): Uint8Array | null {
    const validated = validateAoiPolygon(polygon);
    const { key, ref: { bounds, resolution, gridSha256 }, grid } = terrain;
    const source = { grid, bounds, resolution };
    const shape = aoiGridShape(source);
    const identity = JSON.stringify([
      key?.terrain_id, key?.epoch, gridSha256, shape, bounds.min_x, bounds.min_y, resolution, validated.vertices,
    ]);
    const previous = this.entries.get(identity);
    if (previous !== undefined) {
      this.entries.delete(identity);
      this.entries.set(identity, previous);
      return previous;
    }

    let mask: Uint8Array | null = null;
    try {
      mask = rasterizeAoi(source, validated, shape, true);
    } catch (error) {
      if (!(error instanceof AoiError) ||
          (error.code !== "AOI_NO_VALID_CELLS" && error.code !== "AOI_OUTSIDE_TERRAIN")) throw error;
    }
    const bytes = mask?.byteLength ?? 0;
    if (bytes > this.limit) return mask;
    for (const [id, entry] of this.entries) {
      if (this.entries.size < PLAN_MAX_PERIODS && this.bytes + bytes <= this.limit) break;
      this.entries.delete(id);
      this.bytes -= entry?.byteLength ?? 0;
    }
    this.entries.set(identity, mask);
    this.bytes += bytes;
    return mask;
  }
}

export const planAreaCache = new PlanAreaCache();
