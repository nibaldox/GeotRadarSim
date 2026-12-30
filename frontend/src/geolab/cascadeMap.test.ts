import {expect,it} from 'vitest'
import {cascade,BASE} from './cascade'
import {records,surface} from './cascadeMap'
it('integra las huellas fraccionarias de los prismas sin duplicar volumen',()=>{
 for(const width of [3,4,5])for(const mu of [.1,.65])for(const spread of [0,2]){
  const c={...BASE,width,mu,spread,speed:4}
  const blocks=cascade(c,14)
  const {initial,current}=surface(c,blocks,8,false)
  for(const sign of [-1,1])expect(current.reduce((v,h,i)=>v+Math.max(0,sign*(h-initial[i]!)),0)).toBeCloseTo(72*width,8)
  expect(blocks.every(b=>b.phase==='rest')).toBe(true)
 }
})
it('la cobertura de toda la grilla inicial se reproduce sin cambios',()=>{
 const b=cascade(BASE,-18),s=surface(BASE,b,8,true)
 expect(s.mask).toEqual(s.before)
 expect(new Set(s.before)).toEqual(new Set([4,5]))
 expect(records(75,BASE,-18,b,s,'A')).toHaveLength(1840)
 expect(()=>surface(BASE,b,NaN,true)).toThrow()
})
it('distingue sombras nuevas de líneas de visión recuperadas',()=>{
 const b=cascade(BASE,14),s=surface(BASE,b,8,true)
 expect(s.mask.some((x,i)=>x!==s.before[i])).toBe(true)
 expect(s.current.every(Number.isFinite)).toBe(true)
 const t=records(72,BASE,14,b,s,'B')
 expect(t.length).toBe(b.reduce((a,x)=>a+x.path.length,0))
 expect(t[0]).toMatchObject({id:'A',active:'B',k:0,px:0,py:-2,pz:18})
})
