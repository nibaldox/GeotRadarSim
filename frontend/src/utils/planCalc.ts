import type { LOSResponse } from "../types/api";
import type { Plan, PlanArea, PlanCoverage, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanPlacement, PlanRadarId, PlanRadarStatus } from "../types/plan";
import { sampleTerrainAtCoordinates } from "./terrainSample";
import { computeQualitySummary } from "./qualityMetrics";
import type { QualityMetric, QualityPolicy } from "./qualityMetrics";
import { aoiMaskForGrid } from "./aoi/aoiMask";
import { AoiError } from "./aoi/aoiPolygon";
import { computeAoiCoverage } from "./aoi/aoiCoverage";
import { mergeResults } from "../store/analysisStore";

export interface PlanExclusion {
  readonly mask: Uint8Array;
  readonly terrainKey: Readonly<{ terrain_id: string; epoch: number }>;
  readonly hash: string;
  readonly count: number;
}
export type PlanGround = { kind: "ok"; z: number } | { kind: "outside" } | { kind: "no_data" };
function checkThreshold(thresholdM: number): void {
  if (!Number.isFinite(thresholdM) || thresholdM < 0.1 || thresholdM > 50) throw new RangeError("El umbral debe estar entre 0,1 y 50 m.");
}
export function planGroundZ(terrain: PlanPeriodTerrain, x: number, y: number): PlanGround {
  const {grid,ref} = terrain, {min_x,min_y} = ref.bounds, res=ref.resolution;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < min_x || y < min_y || x > min_x+(ref.cols-1)*res || y > min_y+(ref.rows-1)*res) return {kind:"outside"};
  const z=sampleTerrainAtCoordinates(grid as number[][],ref.bounds,res,x,y);
  return z === null || !Number.isFinite(z) ? {kind:"no_data"} : {kind:"ok",z};
}
export function planRadarStatus(placement: PlanPlacement, terrain: PlanPeriodTerrain | null, thresholdM: number): {status: PlanRadarStatus; groundZ: number | null; deltaZ: number | null} {
  checkThreshold(thresholdM);
  if (placement.kind === "not_installed") return {status:"NOT_INSTALLED",groundZ:null,deltaZ:null};
  if (!terrain) return {status:"NO_DATA",groundZ:null,deltaZ:null};
  const ground=planGroundZ(terrain,placement.x,placement.y);
  if (ground.kind !== "ok") return {status:ground.kind === "outside"?"OUTSIDE":"NO_DATA",groundZ:null,deltaZ:null};
  const delta=ground.z-placement.installGroundZ;
  if (!Number.isFinite(delta)) return {status:"NO_DATA",groundZ:null,deltaZ:null};
  return {status:delta < -thresholdM?"MINED":delta > thresholdM?"FILLED":"OPERATIONAL",groundZ:ground.z,deltaZ:delta};
}
export function unusableFromPeriodId(placement: PlanPlacement, later: readonly {id: PlanPeriodId; terrain: PlanPeriodTerrain | null}[], thresholdM: number): PlanPeriodId | null {
  checkThreshold(thresholdM);
  if (placement.kind === "not_installed") return null;
  for (const p of later) if (p.terrain && planRadarStatus(placement,p.terrain,thresholdM).status !== "OPERATIONAL") return p.id;
  return null;
}
// Copia textual de terrainSample.ts:12-16: mantiene el mismo redondeo privado.
function snapGridCoordinate(coordinate: number): number {
  const nearestInteger = Math.round(coordinate);
  const roundingTolerance = Number.EPSILON * Math.max(1, Math.abs(nearestInteger));
  return Math.abs(coordinate - nearestInteger) <= roundingTolerance ? nearestInteger : coordinate;
}
function nodeSample(t: PlanPeriodTerrain,r: number,c: number,x: number,y: number): number | null {
  const {grid,ref}=t, {min_x,min_y}=ref.bounds, res=ref.resolution;
  if (snapGridCoordinate((x-min_x)/res)!==c || snapGridCoordinate((y-min_y)/res)!==r) return sampleTerrainAtCoordinates(grid as number[][],ref.bounds,res,x,y);
  const z=grid[r]?.[c];
  if (!Number.isFinite(z)) return null;
  for (let rr=Math.max(0,r-1);rr<=Math.min(r,ref.rows-2);rr++) for(let cc=Math.max(0,c-1);cc<=Math.min(c,ref.cols-2);cc++) {
    if ([grid[rr]?.[cc],grid[rr]?.[cc+1],grid[rr+1]?.[cc],grid[rr+1]?.[cc+1]].every(Number.isFinite)) return z!;
  }
  return null;
}
export function planExclusionMask(period: PlanPeriodTerrain, later: readonly PlanPeriodTerrain[], thresholdM: number): Uint8Array {
  checkThreshold(thresholdM);
  const {ref,grid}=period, mask=new Uint8Array(ref.rows*ref.cols);
  for(let r=0;r<ref.rows;r++) for(let c=0;c<ref.cols;c++) {
    if (!Number.isFinite(grid[r]?.[c])) continue;
    const x=ref.bounds.min_x+c*ref.resolution, y=ref.bounds.min_y+r*ref.resolution;
    const initial=nodeSample(period,r,c,x,y), idx=r*ref.cols+c;
    if (initial === null || !Number.isFinite(initial)) { mask[idx]=1; continue; }
    for (const t of later) {
      const same=t.ref.rows===ref.rows && t.ref.cols===ref.cols && t.ref.resolution===ref.resolution && t.ref.bounds.min_x===ref.bounds.min_x && t.ref.bounds.min_y===ref.bounds.min_y;
      const z=same?nodeSample(t,r,c,x,y):null;
      if (same) { if (z===null || !Number.isFinite(z) || !Number.isFinite(z-initial) || Math.abs(z-initial)>thresholdM) {mask[idx]=1;break;} }
      else { const g=planGroundZ(t,x,y); if(g.kind!=="ok" || !Number.isFinite(g.z-initial) || Math.abs(g.z-initial)>thresholdM) {mask[idx]=1;break;} }
    }
  }
  return mask;
}
function finite(v: number | null | undefined): number | null {return typeof v === "number" && Number.isFinite(v)?v:null;}
export function planCoverage(los: LOSResponse, terrain: PlanPeriodTerrain, policy: QualityPolicy, metric: QualityMetric, area: PlanArea | null): PlanCoverage {
  const snapshot={terrainKey:terrain.key,analysisId:null,sourceAnalysisIds:[],generation:0,radars:[]};
  const ctx={metric,terrainGrid:terrain.grid,terrainResolution:terrain.ref.resolution,terrainKey:terrain.key,snapshot};
  const summary=computeQualitySummary({...ctx,policy,losResult:los});
  let areaUsefulPct: number | null=null;
  if (area) {
    try { const mask=aoiMaskForGrid({grid:terrain.grid,bounds:terrain.ref.bounds,resolution:terrain.ref.resolution},{vertices:area.vertices}); areaUsefulPct=finite(computeAoiCoverage(los,mask,policy,ctx)?.usefulPct); }
    catch(e) { if (!(e instanceof AoiError) || (e.code!=="AOI_NO_VALID_CELLS" && e.code!=="AOI_OUTSIDE_TERRAIN")) throw e; }
  }
  return {visiblePct:finite(los.coverage_pct),usefulPct:finite(summary?.usefulCoveragePct),usefulAreaM2:finite(summary?.usefulAreaM2),areaUsefulPct};
}
export function planUnionCoverage(results: readonly {number: number; result: LOSResponse}[],terrain: PlanPeriodTerrain,policy: QualityPolicy,metric: QualityMetric,area: PlanArea | null): PlanCoverage | null {
  if (!results.length) return null;
  const sorted=[...results].sort((a,b)=>a.number-b.number).map(x=>x.result);
  return planCoverage(mergeResults(sorted),terrain,policy,metric,area);
}
export function usefulLossPts(current: PlanCoverage | null, installation: PlanCoverage | null): number | null {
  if (current?.usefulPct == null || installation?.usefulPct == null) return null;
  return finite(current.usefulPct-installation.usefulPct);
}
export function planPeriodResult(plan: Plan, periodId: PlanPeriodId, terrains: ReadonlyMap<PlanPeriodId,PlanPeriodTerrain>, los: ReadonlyMap<PlanRadarId,LOSResponse>, previous: ReadonlyMap<PlanPeriodId,PlanPeriodResult>, policy: QualityPolicy, metric: QualityMetric): PlanPeriodResult {
  const index=plan.periods.findIndex(p=>p.id===periodId), terrain=terrains.get(periodId);
  if(index<0 || !terrain) throw new RangeError("Falta el terreno del período.");
  const period=plan.periods[index]!, operational: {number:number;result:LOSResponse}[]=[];
  let operationalCount=0;
  const radars=plan.radars.map((radar,i)=>{
    const entry=period.placements[i];if(!entry || entry.radarId!==radar.id)throw new RangeError("Colocaciones incompatibles.");
    const p=entry.placement, geometry=planRadarStatus(p,terrain,plan.minedThresholdM);
    const next=unusableFromPeriodId(p,plan.periods.slice(index+1).map(x=>({id:x.id,terrain:terrains.get(x.id)??null})),plan.minedThresholdM);
    let coverage:PlanCoverage|null=null,loss:number|null=null;
    if(geometry.status==="OPERATIONAL") {
      operationalCount++;
      const response=los.get(radar.id);
      if(response){operational.push({number:radar.number,result:response});coverage=planCoverage(response,terrain,policy,metric,period.areas[0]??null);}
      if(p.kind==="installed" && coverage){
        if(p.installedInPeriodId===periodId) loss=usefulLossPts(coverage,coverage);
        else {const old=previous.get(p.installedInPeriodId), oldTerrain=terrains.get(p.installedInPeriodId);if(old && oldTerrain && old.evaluationKey===planEvaluationKey(plan,p.installedInPeriodId,oldTerrain,policy,metric))loss=usefulLossPts(coverage,old.radars.find(x=>x.radarId===radar.id)?.coverage??null);}
      }
    }
    return Object.freeze({radarId:radar.id,periodId,...geometry,unusableFromPeriodId:next,coverage:coverage?Object.freeze(coverage):null,usefulLossPts:loss});
  });
  const union=operationalCount>0 && operational.length===operationalCount?planUnionCoverage(operational,terrain,policy,metric,period.areas[0]??null):null;
  return Object.freeze({periodId,evaluationKey:planEvaluationKey(plan,periodId,terrain,policy,metric),radars:Object.freeze(radars),union:union?Object.freeze(union):null,operationalCount});
}
function fnv1a(text: string): string {let hash=0x811c9dc5; for(let i=0;i<text.length;i++) hash=Math.imul(hash^text.charCodeAt(i),0x01000193)>>>0; return hash.toString(16).padStart(8,"0");}
export function planEvaluationKey(plan: Plan, periodId: PlanPeriodId, terrain: PlanPeriodTerrain, policy: QualityPolicy, metric: QualityMetric): string {
  const period=plan.periods.find(p=>p.id===periodId); if(!period) throw new RangeError("Período inexistente.");
  return JSON.stringify([terrain.key.terrain_id,terrain.key.epoch,terrain.ref.gridSha256,policy.mediumMin,policy.highMin,metric,plan.minedThresholdM,period.areas[0]?fnv1a(JSON.stringify(period.areas[0].vertices)):null,plan.radars.map((radar,i)=>{const p=period.placements[i]?.placement;if(!p) throw new RangeError("Falta una colocación.");return [radar.id,radar.params.effective,p.kind==="installed"?(p.azCenterDeg??radar.params.overrides.azCenter):radar.params.overrides.azCenter,p.kind==="installed"?[p.x,p.y,p.installGroundZ,p.heightAboveGroundM,p.installedInPeriodId]:"not_installed"];})]);
}
