import type { LOSResponse } from "../types/api";
export interface PlanWasmLos {
  readonly cell_states: Uint8Array;
  readonly quality: Float32Array;
  readonly projection: Float32Array;
  readonly visible_count: number;
  readonly shadow_count: number;
  readonly unknown_ray_count: number;
}
/** Mismas fórmulas que losWorker.ts:477-488; no se materializan las capas del visor. */
export function losResponseFromWasm(out: PlanWasmLos, rows: number, cols: number, resolution: number): LOSResponse {
  const total=out.visible_count+out.shadow_count+out.unknown_ray_count;
  return {cell_states:out.cell_states,flat_quality_grid:out.quality,flat_projection_grid:out.projection,
    quality_model:"geometric-v2",grid_rows:rows,grid_cols:cols,resolution,
    coverage_pct:total>0?Number(((out.visible_count/total)*100).toFixed(2)):null,
    completeness_pct:total>0?Number((((out.visible_count+out.shadow_count)/total)*100).toFixed(2)):null,
    visible_area_m2:out.visible_count*(resolution*resolution),coverage_polygon:[],shadow_zones:[],shadow_grid:[]};
}
