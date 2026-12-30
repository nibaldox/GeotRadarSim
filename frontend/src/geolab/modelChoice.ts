import {fitVoight} from './voight'
import type {Observation} from './forecast'

// Reserva cronológica. Se evalúa la distancia LOS futura dentro del prefijo conocido.
export function selectModel(rows:readonly Observation[]){
 const n = Math.floor(rows.length*.8)
 const training=rows.slice(0,n), reserve=rows.slice(n)
 function candidate(fixed:boolean){
   if(reserve.length<3)return null
   const preliminary=fitVoight(training,fixed)
   if(!preliminary)return null
   let sum=0
   for(const r of reserve){
     if(r.los===null)return null
     const residual=preliminary.at(r.time)-r.los
     if(!Number.isFinite(residual))return null
     sum+=residual*residual
   }
   const fit=fitVoight(rows,fixed)
   if(!fit||!Number.isFinite(sum))return null
   return {rmse:Math.sqrt(sum/reserve.length),fit}
 }
 const fixed=candidate(true), free=candidate(false)
 const chosen=free&&(!fixed||free.rmse+1e-5<.90*fixed.rmse)?'free' as const:fixed?'fixed' as const:null
 return {chosen,fit:chosen==='free'?free!.fit:chosen==='fixed'?fixed!.fit:null,training:n,validation:reserve.length,fixed:fixed?.rmse??null,free:free?.rmse??null}
}
