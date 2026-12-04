import { describe, expect, it } from "vitest";
import { planGroundZ, planRadarStatus, planExclusionMask, planCoverage, planUnionCoverage, unusableFromPeriodId, usefulLossPts, planPeriodResult } from "./planCalc";
import { DEFAULT_QUALITY_POLICY } from "./qualityMetrics";
import { LOSCellState } from "../types/api";
import type { LOSResponse } from "../types/api";
import { sampleTerrainAtCoordinates } from "./terrainSample";
import type { Plan, PlanPeriodTerrain, PlanPlacement } from "../types/plan";

function terrain(grid: number[][], min_x = 0, min_y = 0, resolution = 1): PlanPeriodTerrain {
  return { grid, key: { terrain_id: "t", epoch: 1 }, ref: { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), gridSha256: "b".repeat(64), fileBytes: 1, rows: grid.length, cols: grid[0]!.length, resolution, bounds: { min_x, min_y, min_z: 0, max_z: 1000, max_x: min_x + (grid[0]!.length - 1) * resolution, max_y: min_y + (grid.length - 1) * resolution } } };
}
const placed: PlanPlacement = { kind: "installed", x: 0, y: 0, installGroundZ: 10, heightAboveGroundM: 2, installedInPeriodId: "P1", azCenterDeg: null, source: "manual" };
describe("cálculo geométrico del plan", () => {
  it("usa ejes correctos y la extensión cerrada", () => {
    const grid = Array.from({length: 536}, (_, r) => Array.from({length: 680}, (_, c) => r * 1000 + c));
    const t = terrain(grid, 10, 20, 2);
    expect(planGroundZ(t, 10 + 679 * 2, 20 + 535 * 2)).toEqual({kind: "ok", z: 535679});
    const maxX=10+679*2;
    const view=new DataView(new ArrayBuffer(8)); view.setFloat64(0,maxX); view.setBigUint64(0,view.getBigUint64(0)+1n); const next=view.getFloat64(0);
    expect(planGroundZ(t, next, 20)).toEqual({kind: "outside"});
  });
  it("clasifica cambios estrictos y valida umbrales", () => {
    for (const [z, status] of [[8, "OPERATIONAL"], [12, "OPERATIONAL"], [7.99, "MINED"], [12.01, "FILLED"]] as const)
      expect(planRadarStatus(placed, terrain([[z,z],[z,z]]), 2).status).toBe(status);
    expect(planRadarStatus(placed, null, 2).status).toBe("NO_DATA");
    expect(() => planRadarStatus(placed, null, NaN)).toThrow(RangeError);
  });
  it.each([[1021.3394775390625,1000,2],[1021.3394775390625,1000,1],[1021.3394775390625,1000,0.5],[1021.3394775390625,1000,0.1],[-1234.567,-987.654,0.1]])("iguala el muestreador en todos los nodos (%s,%s,%s)", (minX, minY, res) => {
    const rows = 8, cols = 13;
    const a = Array.from({length: rows}, (_, r) => Array.from({length: cols}, (_, c) => r * 20 + c * 10));
    const b = a.map((row,r) => row.map((v,c) => v + ((r+c)%3-1)*2));
    for (const [r,c] of [[0,0],[0,6],[0,12],[3,0],[7,0],[7,7],[7,12],[3,12],[3,5],[4,5],[3,6],[4,6]] as const) b[r]![c] = NaN;
    const fast = planExclusionMask(terrain(a,minX,minY,res), [terrain(b,minX,minY,res)], 2);
    let fallback = 0;
    const snap = (v: number) => { const n=Math.round(v); return Math.abs(v-n)<=Number.EPSILON*Math.max(1,Math.abs(n))?n:v; };
    for (let r=0;r<rows;r++) for(let c=0;c<cols;c++) {
      const x=minX+c*res, y=minY+r*res;
      if (snap((x-minX)/res)!==c || snap((y-minY)/res)!==r) fallback++;
      const az=sampleTerrainAtCoordinates(a,{min_x:minX,min_y:minY},res,x,y);
      const bz=sampleTerrainAtCoordinates(b,{min_x:minX,min_y:minY},res,x,y);
      expect(fast[r*cols+c], `fila ${r}, columna ${c}`).toBe(az === null || bz === null || Math.abs(bz-az)>2 ? 1 : 0);
    }
    console.info(`plan oracle origen=${minX},${minY} res=${res} fallback=${fallback}/${rows*cols}`);
  });
  it("conserva la comparación estricta cuando las coordenadas no vuelven al nodo", () => {
    const a=terrain([[100,100,100],[100,100,100]],1021.3394775390625,1000,0.1);
    const b=terrain([[2,102,202],[2,102,202]],1021.3394775390625,1000,0.1);
    expect(planExclusionMask(a,[b],2)[1]).toBe(1);
  });
  it("busca la primera pérdida de posición con la cota original", () => {
    expect(unusableFromPeriodId(placed,[{id:"P2",terrain:null},{id:"P3",terrain:terrain([[8,8],[8,8]])},{id:"P4",terrain:terrain([[7,7],[7,7]])}],2)).toBe("P4");
    expect(unusableFromPeriodId({kind:"not_installed"},[{id:"P2",terrain:terrain([[0,0],[0,0]])}],2)).toBeNull();
    for(const threshold of [0.1,50]) expect(planRadarStatus(placed,terrain([[10,10],[10,10]]),threshold).status).toBe("OPERATIONAL");
    expect(planRadarStatus(placed,terrain([[10,NaN],[10,10]]),2).status).toBe("NO_DATA");
  });
  it("arma un resultado congelado con unión ausente para cero equipos", () => {
    const plan={name:"Plan",minedThresholdM:2,nextPeriodNumber:2,nextRadarNumber:1,radars:[],periods:[{id:"P1" as const,name:"Actual",date:null,terrainRef:null,areas:[],placements:[]}]};
    const t=terrain([[0,0],[0,0]]);
    const result=planPeriodResult(plan,"P1",new Map([["P1",t]]),new Map(),new Map(),DEFAULT_QUALITY_POLICY,"INCIDENCE");
    expect(result.operationalCount).toBe(0);expect(result.union).toBeNull();expect(result.radars).toEqual([]);
  });
  it("calcula cambios, área, unión y cota copiada entre períodos", () => {
    const grid=[[10,10],[10,10]], t=terrain(grid);
    const radar={id:"R1" as const,number:1,color:"#ff4444",params:{modelId:"m",modelName:"M",scan:null,overrides:{rangeMin:null,rangeMax:null,elMin:null,elMax:null,azCenter:null,azWidth:null},effective:{min_range_m:0,max_range_m:100,elevation_min_deg:-90,elevation_max_deg:90,h_beam_width_deg:360,scan_pattern:"SAR360" as const,azimuth_range_deg:null}}};
    const area={name:"Área a monitorear" as const,vertices:[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}]};
    const plan:Plan={name:"Plan",minedThresholdM:2,nextPeriodNumber:4,nextRadarNumber:2,radars:[radar],periods:[{id:"P1",name:"Inicial",date:null,terrainRef:t.ref,areas:[area],placements:[{radarId:"R1",placement:placed}]},{id:"P2",name:"Copia",date:null,terrainRef:t.ref,areas:[area],placements:[{radarId:"R1",placement:{...(placed as Extract<PlanPlacement,{kind:"installed"}>),source:"copied"}}]},{id:"P3",name:"Minado",date:null,terrainRef:t.ref,areas:[],placements:[{radarId:"R1",placement:{kind:"not_installed"}}]}]};
    const result=(quality:number[]):LOSResponse=>({cell_states:new Uint8Array([5,5,5,5]),grid_rows:2,grid_cols:2,resolution:1,coverage_pct:100,completeness_pct:100,visible_area_m2:4,flat_quality_grid:new Float32Array(quality),flat_projection_grid:new Float32Array(quality),quality_model:"geometric-v2",coverage_polygon:[],shadow_zones:[],shadow_grid:[]});
    const terrains=new Map([["P1" as const,t],["P2" as const,t],["P3" as const,terrain([[7,7],[7,7]])]]);
    const first=planPeriodResult(plan,"P1",terrains,new Map([["R1",result([1,1,1,1])]]),new Map(),DEFAULT_QUALITY_POLICY,"INCIDENCE");
    expect(first.radars[0]!.unusableFromPeriodId).toBe("P3");expect(first.radars[0]!.coverage!.areaUsefulPct).toBe(100);expect(first.union!.usefulPct).toBe(100);
    const second=planPeriodResult(plan,"P2",terrains,new Map([["R1",result([1,0,0,0])]]),new Map([["P1",first]]),DEFAULT_QUALITY_POLICY,"INCIDENCE");
    expect(second.radars[0]!.groundZ).toBe(10);expect(second.radars[0]!.usefulLossPts).toBe(-75);expect(second.union!.usefulPct).toBe(25);
    const missing=planPeriodResult(plan,"P2",terrains,new Map(),new Map(),DEFAULT_QUALITY_POLICY,"INCIDENCE");expect(missing.union).toBeNull();expect(missing.radars[0]!.coverage).toBeNull();
  });
  it("mantiene índices NaN separados, sin unión para cero equipos ni cifras no finitas", () => {
    const t=terrain([[1,1],[1,1]]);
    const los:LOSResponse={cell_states:new Uint8Array([LOSCellState.VISIBLE,LOSCellState.VISIBLE,LOSCellState.SHADOW,LOSCellState.SHADOW]),grid_rows:2,grid_cols:2,resolution:1,coverage_pct:50,completeness_pct:100,visible_area_m2:2,flat_quality_grid:new Float32Array([NaN,0.5,-1,-1]),flat_projection_grid:new Float32Array([NaN,0.5,NaN,NaN]),quality_model:"geometric-v2",coverage_polygon:[],shadow_zones:[],shadow_grid:[]};
    const coverage=planCoverage(los,t,DEFAULT_QUALITY_POLICY,"INCIDENCE",null);
    expect(coverage).toEqual({visiblePct:50,usefulPct:25,usefulAreaM2:1,areaUsefulPct:null});
    expect(planUnionCoverage([],t,DEFAULT_QUALITY_POLICY,"INCIDENCE",null)).toBeNull();
    expect(usefulLossPts(coverage,{...coverage,usefulPct:50})).toBe(-25);
    expect(usefulLossPts(coverage,null)).toBeNull();
    expect(planCoverage({...los,coverage_pct:Infinity},t,DEFAULT_QUALITY_POLICY,"INCIDENCE",null).visiblePct).toBeNull();
  });
  it("la vía general detecta fuera de extensión y conserva nodos NaN no candidatos", () => {
    const current=terrain([[NaN,10,10],[10,10,10],[10,10,10]]);
    const shifted=terrain([[10,10],[10,10]],1,1);
    const mask=planExclusionMask(current,[shifted],2);
    expect(mask[0]).toBe(0);expect(mask[1]).toBe(1);expect(mask[8]).toBe(0);
  });
  it("excluye nodos finitos sin cuadrilátero renderizable", () => {
    const current = terrain([[10,10],[10,10]]), future = terrain([[10,NaN],[10,10]]);
    expect(Array.from(planExclusionMask(current, [future], 2))).toEqual([1,1,1,1]);
  });
});
