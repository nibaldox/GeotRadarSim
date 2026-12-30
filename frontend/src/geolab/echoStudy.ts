import type {EchoRow} from './echo'

export type Score={valid:number,total:number,mae:number|null,rmse:number|null,aliased:number}
export function scoreEcho(rows:EchoRow[]):Score{
 let valid=0,total=0,absolute=0,squares=0,aliased=0
 for(const r of rows){
  if(r.scan===0)continue
  total++
  if(r.status!=='ok'||r.measuredMm===null||r.trueStep===null||!Number.isFinite(r.measuredMm)||!Number.isFinite(r.trueStep))continue
  const error=r.measuredMm-r.trueStep
  valid++
  absolute+=Math.abs(error)
  squares+=error*error
  if(r.cycles!==null&&r.cycles!==0)aliased++
 }
 return {valid,total,mae:valid?absolute/valid:null,rmse:valid?Math.sqrt(squares/valid):null,aliased}
}

// Lista explícita para impedir que futuros campos privados pasen a observaciones.
export function observation(r:EchoRow){
 return {id:r.id,scan:r.scan,sector:r.sector,time_s:r.time,i:r.i,q:r.q,phase_rad:r.phase,
  coherence:r.coherence,increment_mm:r.measuredMm,velocity_mm_hr:r.velocity,status:r.status==='out'?'shadow':r.status}
}
export function label(r:EchoRow){
 return {id:r.id,scan:r.scan,sector:r.sector,time_s:r.time,x_m:r.x,y_m:r.y,z_m:r.z,
  truth_mm:r.truthMm,true_step_mm:r.trueStep,cycles:r.cycles,visible:r.visible,
  stage:r.time<30?'precursor':'collapse',outside:r.status==='out'}
}
