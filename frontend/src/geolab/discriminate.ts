import {selectModel} from './modelChoice'
import type {Observation} from './forecast'

// Comparación de dos secuencias al mismo corte. No se acepta la verdad del escenario.
export function discriminate(raw:readonly Observation[],corrected:readonly Observation[]){
 if(raw.length!==corrected.length||raw.some((r,i)=>r.time!==corrected[i]!.time))throw RangeError('Series desalineadas')
 const original=selectModel(raw).fit?.failureH??null
 const adjusted=selectModel(corrected).fit?.failureH??null
 const missing=[raw,corrected].some(series=>series.some((r,i)=>!Number.isFinite(r.time)||!Number.isFinite(r.los)||(i>0&&Math.abs(r.time-series[i-1]!.time-1/12)>1e-8)))
 const outcome=missing||raw.length<13?'insufficient':original!==null?
   adjusted!==null?'persists':'common':adjusted!==null?'emerges':'none'
 return {original,adjusted,outcome} as const
}
