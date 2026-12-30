import {selectModel} from './modelChoice'
import type {Observation} from './forecast'

// Reloj de 5 min. Una observación perdida rompe la continuidad, sin interpolar.
export function recover(rows:readonly Observation[]){
 const last=rows.length-1
 if(rows.some((r,i)=>!Number.isFinite(r.time)||(i>0&&rows[i-1]!.time>=r.time)))throw new RangeError('Tiempo desordenado')
 let start=rows.length
 for(let i=last;i>=0;i--){
   const r=rows[i]!
   if(r.los===null||!Number.isFinite(r.los))break
   if(i<last&&Math.abs(rows[i+1]!.time-r.time-1/12)>1e-8)break
   start=i
 }
 const samples=rows.length-start
 const spanH=samples?rows[last]!.time-rows[start]!.time:0
 const fit=samples>=49&&spanH>=4-1e-8?selectModel(rows.slice(start)).fit:null
 return {startH:rows[start]?.time??null,samples,spanH,failureH:fit?.failureH??null,
  state:samples===0?'offline':samples<49?'collecting':!fit?'rejected':start>0?'recovered':'continuous'}
}
