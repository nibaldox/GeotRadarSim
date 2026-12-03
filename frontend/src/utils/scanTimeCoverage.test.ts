import { expect, it } from "vitest";
import { wallArcDeg, radarScanTime, summarizeScanTimes, individualResultsFor, formatRadarScan, formatScanSummary, formatScanDuration, freezeRadarScan, profileScanTimeMin } from "./scanTime";
import { angularSpreadDeg, bearingDeg } from "./aoi/aoiAzimuth";
import type { AnalysisRadarSnapshot, AnalysisSnapshot, LOSResponse } from "../types/api";
const overrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const g = { rows: 1, cols: 3, resolution: 1, minX: -1, minY: 1 };
const los: LOSResponse = { shadow_grid: [], cell_states: new Uint8Array([5,5,5]), grid_rows: 1, grid_cols: 3, resolution: 1, coverage_polygon: [], coverage_pct: 100, completeness_pct: 100, visible_area_m2: 3, shadow_zones: [] };
const r = (id: string, t: number): AnalysisRadarSnapshot => ({ radarId: id, radarModelId: id, position: { x: 0, y: 0, z: 0 }, overrides, scan: { timeMin: t, overridden: false, factorySweepDeg: 360 } });
const snap: AnalysisSnapshot = { terrainKey: { terrain_id: "t", epoch: 0 }, analysisId: null, generation: 1, sourceAnalysisIds: ["a","b"], radars: [r("a", 1),r("b", 4)] };
it("solo visible y sin nodo radar", () => {
  expect(wallArcDeg(new Uint8Array([5, 5, 4]), { rows: 1, cols: 3, resolution: 1, minX: 0, minY: 0 }, 0, 0, null)).toBe(0);
  expect(wallArcDeg(new Uint8Array([5, 4, 5]), { rows: 1, cols: 3, resolution: 1, minX: -1, minY: 1 }, 0, 0, new Uint8Array([1, 1, 0]))).toBe(0);
});
it("red más lento, falta de datos dominante y alcance", () => {
  expect(summarizeScanTimes(snap,[los,los],g,null)).toMatchObject({ status: "ok", slowestIndex: 1, networkSeconds: 60, scope: "visible" });
  expect(summarizeScanTimes(snap,[los,null],g,new Uint8Array([1,1,1]))).toMatchObject({ status: "unavailable", networkSeconds: null, scope: "aoi" });
});
it("valida filas, resolución, barrido, tiempo y ausencia", () => {
  expect(radarScanTime(r("x",4),{...los,grid_rows: 2},g,null).status).toBe("unavailable");
  expect(radarScanTime(r("x",4),{...los,resolution: 2},g,null).status).toBe("unavailable");
  expect(radarScanTime({...r("x",4),scan: {timeMin:4,overridden:false,factorySweepDeg:361}},los,g,null).status).toBe("unavailable");
  expect(radarScanTime({...r("x",0)},los,g,null).status).toBe("unavailable");
  const legacy = {...r("x",4),scan:undefined};
  expect(radarScanTime(legacy,los,g,null).status).toBe("unavailable");
});
it("formateadores: estados y fronteras", () => {
  const scans = [radarScanTime(r("x",4),los,g,null),radarScanTime(r("x",4),{...los,cell_states:new Uint8Array(3)},g,null),radarScanTime(r("x",4),null,g,null)];
  expect(scans.map(formatRadarScan)).toEqual(["1 min","Sin celdas visibles","Sin datos"]);
  expect([summarizeScanTimes(snap,[los,los],g,null),summarizeScanTimes(snap,[{...los,cell_states:new Uint8Array(3)},{...los,cell_states:new Uint8Array(3)}],g,null),summarizeScanTimes(snap,[los,null],g,null)].map(formatScanSummary)).toEqual(["1 min","Sin celdas visibles","Sin datos"]);
  expect([0.49,0.5,0.7,59.5,3599.5,3630,3690].map(formatScanDuration)).toEqual(["menos de 1 s","1 s","1 s","1 min","1 h","1 h 1 min","1 h 2 min"]);
});
it("resultados individuales respetan identidad, cantidad y caso sencillo", () => {
  const single = {...snap,radars:[snap.radars[0]!]};
  expect(individualResultsFor(single,{losResult:los,unifiedLos:null,history:[],deployedRadars:[]})).toEqual([los]);
  const a = {...single,sourceAnalysisIds:["a"]}, b = {...single,sourceAnalysisIds:["b"]};
  const history = [{ selected:true, result:los, snapshot:b },{ selected:true,result:los,snapshot:a }];
  expect(individualResultsFor(snap,{losResult:los,unifiedLos:null,history,deployedRadars:[]})).toEqual([null,null]);
  expect(individualResultsFor(snap,{losResult:los,unifiedLos:null,history:history.slice(0,1),deployedRadars:[]})).toEqual([null,null]);
  expect(individualResultsFor(snap,{losResult:los,unifiedLos:los,history:[],deployedRadars:[{id:"a",result:los}]})).toEqual([null,null]);
});
it("perfil por defecto y override inválido", () => {
  expect(profileScanTimeMin({scan_time_min: 0})).toBe(4);
  expect(freezeRadarScan({scan_pattern:"SAR360",azimuth_range_deg:null},0)).toBeNull();
});
it("respaldo ordenado detecta hueco interno con bins llenos", () => {
  let seed=42; const rnd=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const size=1201,mid=600,grid={rows:size,cols:size,resolution:1,minX:-mid,minY:-mid};
  for(let attempt=0;attempt<2;attempt++) {
    const states=new Uint8Array(size*size),angles:number[]=[];
    for(let row=0;row<size;row++) for(let col=0;col<size;col++) { const d=Math.hypot(col-mid,row-mid); if(d>=300 && d<600 && rnd()<0.7){states[row*size+col]=5;angles.push(bearingDeg(col-mid,row-mid));} }
    if(attempt===1) expect(wallArcDeg(states,grid,0,0,null)).toBe(angularSpreadDeg(angles));
  }
});
