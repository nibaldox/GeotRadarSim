import {advanceForecast} from './asymmetric'
import type {AdverseRow} from './adverse'
export const strategies=['raw','fixed','adaptive','adjusted'] as const
export function evaluateGroup(rows:AdverseRow[],advanceH:number){
 const data=rows.map(r=>({...r,adjusted:advanceForecast(r.adaptive,advanceH,20)}))
 const failures=data.filter(r=>r.truth!==null)
 const controls=data.filter(r=>r.truth===null)
 const common=failures.filter(r=>strategies.every(s=>r[s]!==null))
 const methods=strategies.map(key=>{
   const errors=failures.flatMap(r=>r[key]===null?[]:[60*(r[key]!-r.truth!)])
   const paired=common.map(r=>60*(r[key]!-r.truth!))
   return {key,emitted:errors.length,fp:controls.filter(r=>r[key]!==null).length,
    late:errors.filter(e=>e>1).length,pairedLate:paired.filter(e=>e>1).length,
    pairedMae:paired.length?paired.reduce((s,e)=>s+Math.abs(e),0)/paired.length:null,
    mae:errors.length?errors.reduce((s,e)=>s+Math.abs(e),0)/errors.length:null}
 })
 return {methods,failures:failures.length,controls:controls.length,common:common.length,
  lost:failures.filter(r=>r.fixed!==null&&r.adaptive===null).length,
  gained:failures.filter(r=>r.fixed===null&&r.adaptive!==null).length}
}
