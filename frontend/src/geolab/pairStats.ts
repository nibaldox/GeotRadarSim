import type {PairedCase,PairedCohort} from './paired'
export function pairStats(all:PairedCase[],cohort:PairedCohort){
 const rows=all.filter(r=>r.cohort===cohort)
 const failures=rows.filter(r=>r.truth!==null)
 const controls=rows.filter(r=>r.truth===null)
 const stats=(k:'raw'|'final')=>{
  const errors=failures.flatMap(r=>r[k]===null?[]:[(r[k]!-r.truth!)*60])
  const emitted=errors.length
  return {fp:controls.filter(r=>r[k]!==null).length,emitted,mae:emitted?errors.reduce((s,e)=>s+Math.abs(e),0)/emitted:null,
          late:errors.filter(e=>e>1).length}
 }
 const common=failures.filter(r=>r.raw!==null&&r.final!==null)
 const commonError=(key:'raw'|'final')=>common.length?common.reduce((sum,r)=>sum+60*Math.abs(r[key]!-r.truth!),0)/common.length:null
 return {raw:stats('raw'),final:stats('final'),failures:failures.length,controls:controls.length,
  lost:failures.filter(r=>r.raw!==null&&r.final===null).length,gained:failures.filter(r=>r.raw===null&&r.final!==null).length,
  shared:common.length,rawError:commonError('raw'),finalError:commonError('final'),
  gaps:rows.filter(r=>r.group==='interruption').length,resumed:rows.filter(r=>r.group==='interruption'&&r.final!==null).length}
}
