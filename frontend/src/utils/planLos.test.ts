import { describe, expect, it, vi } from "vitest";
import { flattenGridForWasm, loadRadarWasm } from "../wasm/loader";
import type { LOSWorkerInput, LOSWorkerOutput } from "../workers/losWorker";
import type { RadarConfig } from "../types/api";
import { decodeSampleTerrain, parseSampleTerrainManifest, SAMPLE_TERRAIN_DATA_FILE, SAMPLE_TERRAIN_MANIFEST_FILE } from "../services/sampleTerrain";
import { losResponseFromWasm } from "./planLos";
describe("respuesta LOS del plan", () => {
  it("coincide con el losWorker real WASM en tres posiciones sintéticas", async () => {
    const wasm=await loadRadarWasm();
    type Handler=(event: MessageEvent<LOSWorkerInput>)=>void|Promise<void>;
    const scope: {onmessage: Handler | null; postMessage: (m: LOSWorkerOutput)=>void}={onmessage:null,postMessage:()=>undefined};
    vi.resetModules(); vi.stubGlobal("self",scope); await import("../workers/losWorker"); const handler=scope.onmessage!; vi.unstubAllGlobals();
    const fsName="node:fs"; const fs=(await import(/* @vite-ignore */ fsName)) as {readFileSync:(p:string)=>Uint8Array};
    const cwd=(globalThis as unknown as {process:{cwd():string}}).process.cwd();
    const read=(name:string)=>new Uint8Array(fs.readFileSync(`${cwd}/public/samples/${name}`));
    const manifest=parseSampleTerrainManifest(JSON.parse(new TextDecoder().decode(read(SAMPLE_TERRAIN_MANIFEST_FILE))));
    const sample=await decodeSampleTerrain(manifest,read(SAMPLE_TERRAIN_DATA_FILE).buffer);
    const grid=sample.grid, rows=manifest.ny,cols=manifest.nx,res=manifest.resolution, minX=manifest.bounds.min_x,minY=manifest.bounds.min_y;
    const radar: RadarConfig={model_id:"s",display_name:"s",manufacturer:"s",min_range_m:0,max_range_m:1000,elevation_min_deg:-90,elevation_max_deg:90,h_beam_width_deg:360,v_beam_width_deg:60,scan_pattern:"SAR360",azimuth_range_deg:null};
    for(const [x,y,z,limited] of [[1400,1300,1050,0],[1700,1500,1050,0],[2200,1200,1050,0],[1700,1500,1050,1]]) {
      const activeRadar: RadarConfig = limited ? {...radar,scan_pattern:"RAR",azimuth_range_deg:[-75,75]} : radar;
      const posted: LOSWorkerOutput[]=[];
      vi.stubGlobal("self",{postMessage:(m:LOSWorkerOutput)=>posted.push(m)});
      try {await handler({data:{grid,bounds:{min_x:minX,min_y:minY,max_x:minX+(cols-1)*res,max_y:minY+(rows-1)*res},resolution:res,radar_position:[x!,y!,z!],radar_config:activeRadar,engine:"wasm",engine_explicit:true}} as MessageEvent<LOSWorkerInput>);} finally {vi.unstubAllGlobals();}
      const app=posted[0]!; expect(app.error).toBeUndefined();expect(app.engine_used).toBe("wasm");
      const out=wasm.compute_los_analysis(flattenGridForWasm(grid),rows,cols,minX,minY,res,x!,y!,z!,0,1000,-90,90,!!limited,limited?-75:NaN,limited?75:NaN,120000);
      const own=losResponseFromWasm(out,rows,cols,res);
      for(const key of ["grid_rows","grid_cols","resolution","coverage_pct","completeness_pct","visible_area_m2","quality_model"] as const) expect(Object.is(own[key],app[key]),key).toBe(true);
      for(const key of ["cell_states","flat_quality_grid","flat_projection_grid"] as const){const a=own[key]!,b=app[key]!;expect(a.length).toBe(b.length); let different=-1; for(let i=0;i<a.length;i++) if(!Object.is(a[i],b[i])) {different=i;break;} expect(different,key).toBe(-1);}
      expect(own.shadow_grid).toEqual([]);expect(own.shadow_zones).toEqual([]);expect(own.coverage_polygon).toEqual([]);
    }
  },120000);
  it("conserva campos y buffers de WASM", () => {
    const quality=new Float32Array([0.5,-1]);
    const projection=new Float32Array([0.8,NaN]);
    const result=losResponseFromWasm({cell_states:new Uint8Array([5,4]),quality,projection,
      visible_count:1,shadow_count:1,unknown_ray_count:0},1,2,1);
    expect(result.grid_rows).toBe(1);expect(result.grid_cols).toBe(2);
    expect(result.flat_quality_grid).toBe(quality);expect(result.flat_projection_grid).toBe(projection);
    expect(result.quality_model).toBe("geometric-v2");
  });
  it("devuelve porcentajes nulos cuando no hay candidatos", () => {
    const result = losResponseFromWasm({cell_states:new Uint8Array([0]),quality:new Float32Array([-1]),
      projection:new Float32Array([NaN]),visible_count:0,shadow_count:0,unknown_ray_count:0},1,1,1);
    expect(result.coverage_pct).toBeNull();
    expect(result.completeness_pct).toBeNull();
  });
  it("calcula los porcentajes como el worker", () => {
    const result = losResponseFromWasm({ cell_states: new Uint8Array([5,4,3]), quality: new Float32Array([1,-1,-1]), projection: new Float32Array([1,NaN,NaN]), visible_count: 1, shadow_count: 1, unknown_ray_count: 1 }, 1, 3, 2);
    expect(result.coverage_pct).toBe(33.33);
    expect(result.completeness_pct).toBe(66.67);
    expect(result.visible_area_m2).toBe(4);
  });
});
