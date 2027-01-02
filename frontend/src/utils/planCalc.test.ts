import { describe, expect, it } from "vitest";
import { planGroundZ, planRadarStatus, planExclusionMask, planCoverage, planUnionCoverage, unusableFromPeriodId, usefulLossPts, planPeriodResult, createPlanPeriodTerrain, planRadarViews, planEvaluationKey } from "./planCalc";
import { DEFAULT_QUALITY_POLICY, computeQualitySummary } from "./qualityMetrics";
import { computeAoiCoverage } from "./aoi/aoiCoverage";
import { aoiMaskForGrid } from "./aoi/aoiMask";
import { mergeResults } from "./losMerge";
import { loadRadarWasm, flattenGridForWasm } from "../wasm/loader";
import { losResponseFromWasm } from "./planLos";
import { LOSCellState } from "../types/api";
import type { LOSResponse } from "../types/api";
import { sampleTerrainAtCoordinates } from "./terrainSample";
import type { Plan, PlanPeriodTerrain, PlanPlacement } from "../types/plan";
import { planAzimuthInputs, planNetworkLos } from "./planCalc";
import type { AnalysisRadarOverrides } from "../types/api";
import { normalizeAzimuthRange } from "../services/api";
import { parsePlanDocument, serializePlanDocument } from "../services/planDocument";
import { storeLos } from "./planLosCache";
import { planAreaCache, PlanAreaCache } from "./planAreaCache";

function terrain(grid: number[][], min_x = 0, min_y = 0, resolution = 1): PlanPeriodTerrain {
  return { grid, key: { terrain_id: "t", epoch: 1 }, ref: { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), gridSha256: "b".repeat(64), fileBytes: 1, rows: grid.length, cols: grid[0]!.length, resolution, bounds: { min_x, min_y, min_z: 0, max_z: 1000, max_x: min_x + (grid[0]!.length - 1) * resolution, max_y: min_y + (grid.length - 1) * resolution } } };
}
const placed: PlanPlacement = { kind: "installed", x: 0, y: 0, installGroundZ: 10, heightAboveGroundM: 2, installedInPeriodId: "P1", azCenterDeg: null, source: "manual" };
describe("cálculo geométrico del plan", () => {
  it("rechaza grillas irregulares, dimensiones incoherentes y límites invertidos", () => {
    const t = terrain([[10, 10], [10, 10]]);
    expect(() => createPlanPeriodTerrain([[10, 10], [10, 10, 10]], t.ref, t.key)).toThrow(RangeError);
    expect(() => createPlanPeriodTerrain([[10, 10], [10, 10]], { ...t.ref, cols: 3 }, t.key)).toThrow(RangeError);
    const inverted = { ...t.ref, bounds: { ...t.ref.bounds, min_x: 1e8, max_x: 1e8 - 1 } };
    expect(() => createPlanPeriodTerrain(t.grid, inverted, t.key)).toThrow(RangeError);
    const shifted = { ...t.ref, bounds: { ...t.ref.bounds, min_x: 1e8, max_x: 1e8 + 2 } };
    expect(() => createPlanPeriodTerrain(t.grid, shifted, t.key)).toThrow(RangeError);
    expect(Object.isFrozen(createPlanPeriodTerrain(t.grid, t.ref, t.key))).toBe(true);
  });
  it("clasifica desconocimiento antes de un período sin terreno", () => {
    const later = [{ id: "P2" as const, terrain: terrain([[10, 10], [10, 10]]) },
      { id: "P3" as const, terrain: null }];
    expect(unusableFromPeriodId(placed, later, 2)).toEqual({ kind: "unknown", missingPeriodId: "P3" });
  });
  it("expone vistas calculadas con vigencia del llamador", () => {
    const plan: Plan = { name: "P", minedThresholdM: 2, nextPeriodNumber: 2, nextRadarNumber: 1, radars: [],
      periods: [{ id: "P1", name: "P1", date: null, terrainRef: null, areas: [], placements: [] }] };
    expect(planRadarViews(plan, "P1", new Map(), new Map(), new Map())).toEqual([]);
  });
  it("clave: cada dato de cálculo invalida y datos descriptivos no invalidan", () => {
    const t = terrain([[10,10],[10,10]]);
    const radar = {id:"R1",number:1,color:"#ff4444",params:{modelId:"m",modelName:"M",scan:null,
      overrides:{rangeMin:null,rangeMax:null,elMin:null,elMax:null,azCenter:null,azWidth:null},
      effective:{min_range_m:0,max_range_m:100,elevation_min_deg:-90,elevation_max_deg:90,
        h_beam_width_deg:360,scan_pattern:"SAR360",azimuth_range_deg:null}}};
    const base = {name:"P",minedThresholdM:2,nextPeriodNumber:3,nextRadarNumber:2,radars:[radar],periods:[
      {id:"P1",name:"Inicial",date:null,terrainRef:t.ref,areas:[],placements:[{radarId:"R1",placement:placed}]},
      {id:"P2",name:"Otro",date:null,terrainRef:t.ref,areas:[],placements:[{radarId:"R1",placement:placed}]}]};
    const k=(p:Plan, tr=t, policy=DEFAULT_QUALITY_POLICY, metric:"INCIDENCE"|"PROJECTION"="INCIDENCE") =>
      planEvaluationKey(p,"P1",tr,policy,metric);
    const baseline=k(base as Plan);
    const changed: [string, (p:any)=>void][] = [
      ["x",p=>p.periods[0].placements[0].placement.x=0.5],
      ["y",p=>p.periods[0].placements[0].placement.y=0.5],
      ["cota",p=>p.periods[0].placements[0].placement.installGroundZ=11],
      ["altura",p=>p.periods[0].placements[0].placement.heightAboveGroundM=3],
      ["instalación",p=>p.periods[0].placements[0].placement.installedInPeriodId="P2"],
      ["azimut",p=>p.periods[0].placements[0].placement.azCenterDeg=30],
      ["efectivo",p=>p.radars[0].params.effective.max_range_m=99],
      ["identidad",p=>p.radars[0].id="R2"], ["umbral",p=>p.minedThresholdM=3],
      ["área",p=>p.periods[0].areas=[{name:"Área a monitorear",vertices:[{x:0,y:0},{x:1,y:0},{x:0,y:1}]}]],
    ];
    for (const [name, modify] of changed) { const p=JSON.parse(JSON.stringify(base));modify(p);expect(k(p),name).not.toBe(baseline); }
    const stable: [string,(p:any)=>void][] = [
      ["nombre plan",p=>p.name="Otro"], ["nombre período",p=>p.periods[0].name="Nuevo"],
      ["fecha",p=>p.periods[0].date="2026-12-04"], ["otro período",p=>p.periods[1].name="Futuro"],
      ["origen",p=>p.periods[0].placements[0].placement.source="copied"], ["color",p=>p.radars[0].color="azul"],
      ["modelo",p=>p.radars[0].params.modelName="Nuevo"],
    ];
    for (const [name, modify] of stable) {const p=JSON.parse(JSON.stringify(base));modify(p);expect(k(p),name).toBe(baseline);}
    const withArea:any=JSON.parse(JSON.stringify(base));
    withArea.periods[0].areas=[{name:"Área a monitorear",vertices:[{x:0,y:0},{x:1,y:0},{x:0,y:1}]}];
    const rotated=JSON.parse(JSON.stringify(withArea));
    rotated.periods[0].areas[0].vertices.reverse();
    expect(k(rotated)).toBe(k(withArea));
    rotated.periods[0].areas[0].vertices[0].x+=0.1;
    expect(k(rotated)).not.toBe(k(withArea));
    expect(k(base as Plan)).toBe(baseline);
    expect(k(base as Plan,{...t,key:{...t.key,epoch:2}})).not.toBe(baseline);
    expect(k(base as Plan,{...t,key:{...t.key,terrain_id:"u"}})).not.toBe(baseline);
    expect(k(base as Plan,{...t,ref:{...t.ref,gridSha256:"c".repeat(64)}})).not.toBe(baseline);
    expect(k(base as Plan,t,{...DEFAULT_QUALITY_POLICY,mediumMin:0.31})).not.toBe(baseline);
    expect(k(base as Plan,t,{...DEFAULT_QUALITY_POLICY,highMin:0.71})).not.toBe(baseline);
    expect(k(base as Plan,t,DEFAULT_QUALITY_POLICY,"PROJECTION")).not.toBe(baseline);
  });
  it("distingue todos los estados, incluidos los límites estrictos", () => {
    const flat=(z:number)=>terrain([[z,z],[z,z]]);
    const cases: [PlanPlacement, PlanPeriodTerrain | null, string][] = [
      [{kind:"not_installed"},flat(10),"NOT_INSTALLED"], [placed,null,"NO_DATA"],
      [placed,flat(10),"OPERATIONAL"], [placed,flat(8),"OPERATIONAL"], [placed,flat(12),"OPERATIONAL"],
      [placed,flat(7.99),"MINED"], [placed,flat(12.01),"FILLED"],
      [placed,terrain([[10,10],[10,10]],1,1),"OUTSIDE"],
    ];
    for (const [p,t,status] of cases) expect(planRadarStatus(p,t,2).status).toBe(status);
    expect(planRadarStatus({...placed,installGroundZ:-1e308},flat(1e308),2))
      .toEqual({status:"NO_DATA",groundZ:null,deltaZ:null});
    expect(unusableFromPeriodId(placed,[{id:"P2",terrain:flat(13)},{id:"P3",terrain:flat(7)}],2))
      .toEqual({kind:"from",periodId:"P2"});
    expect(unusableFromPeriodId(placed,[{id:"P2",terrain:terrain([[10,10],[10,10]],1,1)}],2))
      .toEqual({kind:"from",periodId:"P2"});
    expect(unusableFromPeriodId(placed,[{id:"P2",terrain:flat(10)}],2)).toEqual({kind:"never"});
  });
  it("rechaza LOS incompatible sin publicar cobertura parcial", () => {
    const los:LOSResponse={cell_states:new Uint8Array([5]),grid_rows:1,grid_cols:1,resolution:1,
      coverage_pct:100,completeness_pct:100,visible_area_m2:1,coverage_polygon:[],shadow_zones:[],shadow_grid:[]};
    expect(()=>planCoverage(los,terrain([[10,10],[10,10]]),DEFAULT_QUALITY_POLICY,"INCIDENCE",null))
      .toThrow("El resultado LOS no corresponde al terreno del período.");
  });
  it("acepta el comportamiento del muestreador en el borde decimal", () => {
    const t=terrain([[1,1,1],[1,1,1]],1021.3394775390625,1000,0.1);
    expect(planGroundZ(t,t.ref.bounds.min_x+2*0.1,1000)).toEqual({kind:"no_data"});
  });
  it("paridad con resúmenes y área para LOS WASM real y unión en ambas métricas", async () => {
    const wasm=await loadRadarWasm();
    const grid=Array.from({length:8},(_,r)=>Array.from({length:11},(_,c)=>(r-4)**2+(c-5)**2));
    const t=terrain(grid);
    const mk=(x:number,y:number)=>losResponseFromWasm(wasm.compute_los_analysis(
      flattenGridForWasm(grid),8,11,0,0,1,x,y,20,0,100,-90,90,false,NaN,NaN,120000),8,11,1);
    const a=mk(2,2),b=mk(8,5);
    const radars = [{ number: 2, result: b }, { number: 1, result: a }];
    const full = mergeResults([a, b]);
    const compact = planNetworkLos(radars)!;
    for (const key of ["cell_states", "flat_quality_grid", "flat_projection_grid"] as const) {
      const bytes = ({ buffer, byteOffset, byteLength }: Uint8Array | Float32Array) =>
        new Uint8Array(buffer, byteOffset, byteLength);
      expect(bytes(compact[key]!)).toEqual(bytes(full[key]!));
    }
    expect(compact).toMatchObject({ shadow_grid: [], shadow_zones: [], coverage_polygon: [] });
    expect(compact.quality_grid).toBeUndefined();
    const area={name:"Área a monitorear" as const,vertices:[{x:1,y:1},{x:8,y:1},{x:8,y:6},{x:1,y:6}]};
    const outside={...area,vertices:[{x:30,y:30},{x:32,y:30},{x:30,y:32}]};
    const snapshot={terrainKey:t.key,analysisId:null,sourceAnalysisIds:[],generation:0,radars:[]};
    for(const metric of ["INCIDENCE","PROJECTION"] as const) for(const polygon of [null,area,outside]) {
      for(const [response,items] of [[a,[{number:1,result:a}]], [full,radars]] as const) {
        const ctx={metric,terrainGrid:t.grid,terrainResolution:1,terrainKey:t.key,snapshot};
        const summary=computeQualitySummary({...ctx,policy:DEFAULT_QUALITY_POLICY,losResult:response});
        const expectedArea=polygon===area ? computeAoiCoverage(response,aoiMaskForGrid(
          {grid,bounds:t.ref.bounds,resolution:1},{vertices:area.vertices}),DEFAULT_QUALITY_POLICY,ctx)?.usefulPct : null;
        const expected={visiblePct:response.coverage_pct,usefulPct:summary?.usefulCoveragePct??null,
          usefulAreaM2:summary?.usefulAreaM2??null,areaUsefulPct:expectedArea??null};
        const actual=items.length===1 ? planCoverage(response,t,DEFAULT_QUALITY_POLICY,metric,polygon) :
          planUnionCoverage(items,t,DEFAULT_QUALITY_POLICY,metric,polygon)!;
        expect(actual).toEqual(expected);
      }
    }
  });
  it("conserva prioridades de estados, métricas y proyección RMS en la unión del plan", () => {
    const { VISIBLE, UNKNOWN_RAY, SHADOW, OUTSIDE_FOV, OUT_OF_RANGE, NODATA } = LOSCellState;
    const a = losResponseFromWasm({
      cell_states: new Uint8Array([VISIBLE, UNKNOWN_RAY, SHADOW, OUTSIDE_FOV, OUT_OF_RANGE, VISIBLE]),
      quality: new Float32Array([0.7, -1, -1, -1, -1, 0.2]),
      projection: new Float32Array([0.6, NaN, NaN, NaN, NaN, 0.2]),
      visible_count: 2, shadow_count: 1, unknown_ray_count: 1,
    }, 2, 3, 2);
    const b = losResponseFromWasm({
      cell_states: new Uint8Array([NODATA, SHADOW, OUTSIDE_FOV, OUT_OF_RANGE, OUT_OF_RANGE, VISIBLE]),
      quality: new Float32Array([-1, -1, -1, -1, -1, 0.8]),
      projection: new Float32Array([NaN, NaN, NaN, NaN, NaN, 0.8]),
      visible_count: 1, shadow_count: 1, unknown_ray_count: 0,
    }, 2, 3, 2);
    const union = planNetworkLos([{ number: 1, result: a }, { number: 2, result: b }])!;
    expect(union.cell_states).toEqual(new Uint8Array([NODATA, UNKNOWN_RAY, SHADOW, OUTSIDE_FOV, OUT_OF_RANGE, VISIBLE]));
    expect(union.flat_quality_grid).toEqual(new Float32Array([-1, -1, -1, -1, -1, 0.8]));
    expect(union.flat_projection_grid?.[5]).toBeCloseTo(Math.sqrt((0.2 ** 2 + 0.8 ** 2) / 2));
    expect(union).toMatchObject({ coverage_pct: 33.33, completeness_pct: 66.67, visible_area_m2: 4 });
  });
  it("resume una unión compactada con el AOI vigente aunque cambien los huecos", () => {
    const { VISIBLE, OUT_OF_RANGE, NODATA } = LOSCellState;
    const grid = [[10, NaN, 10], [10, 10, 10]];
    const t = terrain(grid);
    const area = { name: "Área a monitorear" as const, vertices: [
      { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 },
    ] };
    const make = (states: number[], quality: number[], projection: number[]) => losResponseFromWasm({
      cell_states: Uint8Array.from(states), quality: Float32Array.from(quality),
      projection: Float32Array.from(projection), visible_count: states.filter((s) => s === VISIBLE).length,
      shadow_count: 0, unknown_ray_count: 0,
    }, 2, 3, 1);
    function union() {
      const filled = Number.isFinite(grid[0]![1]);
      const a = make([VISIBLE, filled ? VISIBLE : NODATA, OUT_OF_RANGE, OUT_OF_RANGE, OUT_OF_RANGE, OUT_OF_RANGE],
        [0.3, filled ? 0.1 : -1, -1, -1, -1, -1], [0.2, filled ? 0.8 : NaN, NaN, NaN, NaN, NaN]);
      const b = make([OUT_OF_RANGE, filled ? OUT_OF_RANGE : NODATA, OUT_OF_RANGE, OUT_OF_RANGE, VISIBLE, OUT_OF_RANGE],
        [-1, -1, -1, -1, 0.8, -1], [NaN, NaN, NaN, NaN, 0.7, NaN]);
      return storeLos(planNetworkLos([{ number: 2, result: b }, { number: 1, result: a }])!);
    }
    const packed = union();
    expect("indices" in packed).toBe(true);
    expect(planCoverage(packed, t, DEFAULT_QUALITY_POLICY, "INCIDENCE", area).areaUsefulPct).toBe(2 / 3 * 100);
    expect(planCoverage(packed, t, DEFAULT_QUALITY_POLICY, "PROJECTION", area).areaUsefulPct).toBe(1 / 3 * 100);

    grid[0]![1] = 10;
    expect(planCoverage(packed, t, DEFAULT_QUALITY_POLICY, "INCIDENCE", area).areaUsefulPct).toBeNull();
    const refreshed = union();
    expect(planCoverage(refreshed, t, DEFAULT_QUALITY_POLICY, "INCIDENCE", area).areaUsefulPct).toBe(50);
    expect(planCoverage(refreshed, t, DEFAULT_QUALITY_POLICY, "PROJECTION", area).areaUsefulPct).toBe(50);
    planAreaCache.clear();
  });
  it("identifica el anillo canónico y acota la memoria de las huellas", () => {
    const t = terrain([[10, 10, 10], [10, 10, 10]]);
    const area = { vertices: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] };
    const cache = new PlanAreaCache(12);
    const original = cache.footprint(t, area);
    expect(original).toEqual(Uint8Array.of(1, 1, 0, 1, 1, 0));
    expect(cache.footprint(t, { vertices: [...area.vertices].reverse() })).toBe(original);
    const nextTerrain = { ...t, key: { ...t.key, epoch: 2 } };
    const replacement = cache.footprint(nextTerrain, area);
    expect(replacement).toEqual(original);
    expect(replacement).not.toBe(original);
    expect(cache.footprint(t, area)).toBe(original);
    area.vertices[1]!.x = 2;
    const edited = cache.footprint(t, area);
    expect(edited).toEqual(Uint8Array.of(1, 1, 1, 1, 1, 0));
    expect(cache.retainedBytes).toBe(12);
    area.vertices[1]!.x = 1;
    expect(cache.footprint(t, area)).toBe(original);
    expect(cache.footprint(nextTerrain, area)).not.toBe(replacement);

    cache.clear();
    expect(cache.retainedBytes).toBe(0);
    expect(cache.footprint(t, area)).not.toBe(original);
    expect(cache.footprint(terrain([[10, 10, 10], [10, 10, 10]], 5, 5), area)).toBeNull();
  });
  it("usa ejes correctos y la extensión cerrada", () => {
    const grid = Array.from({length: 536}, (_, r) => Array.from({length: 680}, (_, c) => r * 1000 + c));
    const t = terrain(grid, 10, 20, 2);
    expect(createPlanPeriodTerrain(grid, t.ref, t.key).grid).toBe(grid);
    const sampleOrigin=terrain(grid,1021.3394775390625,1000,2);
    expect(createPlanPeriodTerrain(grid,sampleOrigin.ref,sampleOrigin.key).grid).toBe(grid);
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
    expect(unusableFromPeriodId(placed,[{id:"P2",terrain:null},{id:"P3",terrain:terrain([[8,8],[8,8]])},{id:"P4",terrain:terrain([[7,7],[7,7]])}],2)).toEqual({kind:"unknown",missingPeriodId:"P2"});
    expect(unusableFromPeriodId({kind:"not_installed"},[{id:"P2",terrain:terrain([[0,0],[0,0]])}],2)).toEqual({kind:"never"});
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
    const second=planPeriodResult(plan,"P2",terrains,new Map([["R1",result([1,0,0,0])]]),new Map([["P1",first]]),DEFAULT_QUALITY_POLICY,"INCIDENCE");
    const keys = new Map([["P1" as const, first.evaluationKey], ["P2" as const, second.evaluationKey]]);
    const results = new Map([["P1" as const, first], ["P2" as const, second]]);
    const firstView = planRadarViews(plan, "P1", terrains, results, keys)[0]!;
    const secondView = planRadarViews(plan, "P2", terrains, results, keys)[0]!;
    expect(firstView.unusable).toEqual({kind: "from", periodId: "P3"});
    expect(firstView.coverage!.areaUsefulPct).toBe(100); expect(first.union!.usefulPct).toBe(100);
    expect(secondView.groundZ).toBe(10); expect(secondView.usefulLossPts).toBe(-75);
    expect(second.union!.usefulPct).toBe(25);
    expect(planRadarViews(plan, "P2", terrains, results, new Map([["P2", second.evaluationKey]]))[0]!.usefulLossPts).toBeNull();
    expect(planRadarViews(plan, "P2", terrains, results, new Map())[0]!.coverage).toBeNull();
    expect(firstView.usefulLossPts).toBe(0);
    expect(planRadarViews(plan, "P2", terrains, results, new Map([["P1","caducada"],["P2",second.evaluationKey]]))[0]!.usefulLossPts).toBeNull();
    const two = {...plan,radars:[plan.radars[0]!,{...radar,id:"R2" as const,number:2}],periods:plan.periods.map(p=>({
      ...p,placements:[...p.placements,{radarId:"R2" as const,placement:placed}]}))};
    const partial=planPeriodResult(two,"P1",terrains,new Map([["R1",result([1,1,1,1])]]),new Map(),DEFAULT_QUALITY_POLICY,"INCIDENCE");
    expect(partial.union).toBeNull();
    const otherCoverage={visiblePct:100,usefulPct:25,usefulAreaM2:1,areaUsefulPct:null};
    const reference={...first,radars:[{...first.radars[0]!,radarId:"R2" as const,coverage:otherCoverage},first.radars[0]!]};
    const completeSecond={...second,radars:[...second.radars,{...second.radars[0]!,radarId:"R2" as const,coverage:otherCoverage}]};
    const views=planRadarViews(two,"P2",terrains,new Map([["P1",reference],["P2",completeSecond]]),
      new Map([["P1",reference.evaluationKey],["P2",completeSecond.evaluationKey]]));
    expect(views[0]!.usefulLossPts).toBe(-75);
    expect(views[1]!.usefulLossPts).toBe(0);
    const p4={...plan.periods[2]!,id:"P4" as const};
    const extended={...plan,periods:[...plan.periods,p4]};
    const futureTerrains=new Map([...terrains,["P3" as const,terrain([[13,13],[13,13]])],
      ["P4" as const,terrain([[7,7],[7,7]])]]);
    expect(planRadarViews(extended,"P2",futureTerrains,new Map(),new Map())[0]!.unusable)
      .toEqual({kind:"from",periodId:"P3"});
    const currentMined=new Map([["P2" as const,terrain([[7,7],[7,7]])],["P3" as const,t]]);
    expect(planRadarViews(plan,"P2",currentMined,new Map(),new Map())[0]!.unusable).toEqual({kind:"never"});
    const narrow={...plan,minedThresholdM:1};
    const moved=terrain([[8.5,8.5],[8.5,8.5]]);
    const narrowed=planPeriodResult(narrow,"P1",new Map([["P1",moved]]),new Map(),new Map(),DEFAULT_QUALITY_POLICY,"INCIDENCE");
    expect(narrowed.radars[0]!.status).toBe("MINED");
    const wrong={...plan,periods:plan.periods.map((p,i)=>i===0?{...p,placements:[{...p.placements[0]!,radarId:"R2" as const}]}:p)};
    expect(()=>planPeriodResult(wrong,"P1",terrains,new Map(),new Map(),DEFAULT_QUALITY_POLICY,"INCIDENCE")).toThrow(RangeError);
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
  it("vía general conserva igualdad exacta ±umbral y rechaza umbrales inválidos", () => {
    const current=terrain([[10,10,10],[10,10,10],[10,10,10]]);
    for(const z of [8,12]) {
      const future=terrain([[z,z],[z,z]],1,1);
      const mask=planExclusionMask(current,[future],2);
      expect(mask[4]).toBe(0);
    }
    for(const threshold of [NaN,0,51]) expect(()=>planExclusionMask(current,[],threshold)).toThrow(RangeError);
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

describe("clave de evaluación y entradas del canal", () => {
  const t = terrain([[10, 10], [10, 10]]);
  const overrides: AnalysisRadarOverrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
  const radar = { id: "R1" as const, number: 1, color: "#ff4444", params: { modelId: "m", modelName: "M", scan: null, overrides,
    effective: { min_range_m: 0, max_range_m: 100, elevation_min_deg: -90, elevation_max_deg: 90,
      h_beam_width_deg: 150, scan_pattern: "RAR" as const, azimuth_range_deg: [-75, 75] as readonly [number, number] | null } } };
  const base: Plan = { name: "P", minedThresholdM: 2, nextPeriodNumber: 2, nextRadarNumber: 2, radars: [radar],
    periods: [{ id: "P1", name: "Actual", date: null, terrainRef: t.ref, areas: [],
      placements: [{ radarId: "R1", placement: { ...placed, azCenterDeg: 10 } }] }] };
  const key = (p: Plan) => planEvaluationKey(p, "P1", t, DEFAULT_QUALITY_POLICY, "INCIDENCE");
  const edit = (modify: (p: any) => void): Plan => { const p = JSON.parse(JSON.stringify(base)); modify(p); return p; };

  it("planAzimuthInputs devuelve el centro y el ancho que usa el canal, o null", () => {
    const inst = (azCenterDeg: number | null): PlanPlacement => ({ ...placed, azCenterDeg });
    const withOv = (o: Partial<AnalysisRadarOverrides>) => ({ ...radar, params: { ...radar.params, overrides: { ...overrides, ...o } } });
    expect(planAzimuthInputs(radar, inst(null))).toBeNull();
    expect(planAzimuthInputs(withOv({ azWidth: 40 }), inst(null))).toBeNull();
    expect(planAzimuthInputs(radar, inst(10))).toEqual({ centerDeg: 10, widthDeg: 150 });
    expect(planAzimuthInputs(withOv({ azCenter: 20 }), inst(null))).toEqual({ centerDeg: 20, widthDeg: 150 });
    expect(planAzimuthInputs(withOv({ azCenter: 20, azWidth: 40 }), inst(10))).toEqual({ centerDeg: 10, widthDeg: 40 });
    expect(planAzimuthInputs(withOv({ azCenter: 20, azWidth: 40 }), { kind: "not_installed" })).toEqual({ centerDeg: 20, widthDeg: 40 });
    expect(planAzimuthInputs(radar, { kind: "not_installed" })).toBeNull();
  });
  it("regresión: dos documentos que solo difieren en azWidth con centro de colocación dan claves distintas", () => {
    const withWidth = (azWidth: number): Plan => ({ ...base, radars: [{ ...radar, params: { ...radar.params,
      overrides: { ...overrides, azWidth }, effective: { ...radar.params.effective } } }] });
    const a = parsePlanDocument(serializePlanDocument(withWidth(30), "2026-12-04T10:00:00"));
    const b = parsePlanDocument(serializePlanDocument(withWidth(60), "2026-12-04T10:00:00"));
    expect(normalizeAzimuthRange(10, 30)).not.toEqual(normalizeAzimuthRange(10, 60));
    expect(planEvaluationKey(a, "P1", t, DEFAULT_QUALITY_POLICY, "INCIDENCE"))
      .not.toBe(planEvaluationKey(b, "P1", t, DEFAULT_QUALITY_POLICY, "INCIDENCE"));
  });
  it("azWidth y azCenter propios cambian la clave según se usen", () => {
    expect(key(edit((p) => { p.radars[0].params.overrides.azWidth = 40; })))
      .not.toBe(key(edit((p) => { p.radars[0].params.overrides.azWidth = 41; })));
    // Colocación sin centro propio: el centro sale de overrides.azCenter.
    const fromOverride = (azCenter: number, azWidth: number) => edit((p) => {
      p.periods[0].placements[0].placement.azCenterDeg = null;
      p.radars[0].params.overrides.azCenter = azCenter; p.radars[0].params.overrides.azWidth = azWidth;
    });
    expect(key(fromOverride(20, 40))).not.toBe(key(fromOverride(21, 40)));
    expect(key(fromOverride(20, 40))).not.toBe(key(fromOverride(20, 41)));
    // Con centro propio, overrides.azCenter no se usa en el LOS, pero su cambio no debe reutilizar cifras ajenas.
    const own = (azCenter: number) => edit((p) => { p.radars[0].params.overrides.azCenter = azCenter; });
    expect(key(own(5))).toBe(key(own(6)));
    // Sin centro, el ancho no se usa: el sector sale de `effective`.
    const noCenter = (azWidth: number) => edit((p) => {
      p.periods[0].placements[0].placement.azCenterDeg = null; p.radars[0].params.overrides.azWidth = azWidth;
    });
    expect(key(noCenter(30))).toBe(key(noCenter(60)));
  });
  it("cada campo del radar efectivo del trabajo y del puesto entra a la clave", () => {
    const fields: [string, (e: any) => void][] = [
      ["rango mínimo", (e) => { e.min_range_m = 1; }], ["rango máximo", (e) => { e.max_range_m = 101; }],
      ["elevación mínima", (e) => { e.elevation_min_deg = -80; }], ["elevación máxima", (e) => { e.elevation_max_deg = 80; }],
      ["haz horizontal", (e) => { e.h_beam_width_deg = 151; }], ["patrón", (e) => { e.scan_pattern = "SAR360"; }],
      ["rango de azimut", (e) => { e.azimuth_range_deg = [-70, 70]; }],
    ];
    const baseline = key(base);
    for (const [name, modify] of fields) expect(key(edit((p) => modify(p.radars[0].params.effective))), name).not.toBe(baseline);
    expect(key(edit((p) => { p.periods[0].placements[0].placement.x = 0.25; })), "x").not.toBe(baseline);
    expect(key(edit((p) => { p.periods[0].placements[0].placement.y = 0.25; })), "y").not.toBe(baseline);
    expect(key(edit((p) => { p.periods[0].placements[0].placement.installGroundZ = 12; })), "cota").not.toBe(baseline);
    expect(key(edit((p) => { p.periods[0].placements[0].placement.heightAboveGroundM = 4; })), "altura").not.toBe(baseline);
    expect(key(edit((p) => { p.periods[0].placements[0].placement = { kind: "not_installed" }; })), "colocación").not.toBe(baseline);
  });
});
