import {expect,it} from 'vitest'
import {checkTie,summarizeTie} from './checkTie'

it('compara el mismo campo y conserva el signo del desplazamiento',()=>{
 const data=checkTie(.5,4)
 expect(data).toHaveLength(12)
 for(let i=0;i<4;i++){
  const baseline=data[i]!
  for(const r of [data[i+4]!,data[i+8]!]){
   expect(r.seed).toBe(baseline.seed)
   expect(r.motion).toBe(r.speed*12)
   expect(r.radarError!-baseline.radarError!).toBeCloseTo(-r.motion)
   expect(r.correctedError).toBeCloseTo(baseline.correctedError!,7)
   expect(r.gatedError).toBeCloseTo(r.flag?r.correctedError!:r.radarError!)
  }
 }
})
it('una ausencia no cuenta como decisión ni entra en los errores comunes',()=>{
 const a=checkTie(1,1)
 const summary=summarizeTie([{...a[0]!,flag:null,gatedError:null}])
 expect(summary[0]).toMatchObject({available:0,used:0,flagged:0,radar:null,corrected:null,gated:null})
 expect(()=>checkTie(0)).toThrow()
})
