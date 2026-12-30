import {expect,it} from 'vitest'
import {DEFAULT as c,rupture} from './rupture'
import {cuts,events,profile,reach,samples,signal} from './ruptureStudy'
it('separa pérdida instrumental de la longitud de visual',()=>{
 const air=rupture(c,18,.6)
 const d=signal(c,air,[35,8],.02,.5)
 expect(d.delta).toBeLessThan(0)
 expect(d.reading).toBeNull()
 expect(d.travel).toBeCloseTo(Math.hypot(.06,9.81*.59*.02),10)
 expect(signal(c,air,[35,8],.02,d.gamma).reading).toBe(d.delta)
 expect(signal(c,rupture(c,18,3),[35,8],.02,.5).gamma).toBe(1)
})
it('cruza la liberación con unidades correctas',()=>{
 const d=signal(c,rupture(c,18,.01),[35,8],.02,.5)
 expect(d.travel).toBeCloseTo(Math.hypot(.03,.5*9.81*.01**2),9)
})
it('conserva volumen descontando el aire bajo la envolvente',()=>{
 for(const h of [0,13,17,18])for(const t of h===18?[0,.6,3]:[0]){
  const s=rupture(c,h,t),parts=profile(c,s)
  expect(parts.every(r=>r.right>r.left)).toBe(true)
  expect(parts.reduce((a,r)=>a+(r.right-r.left)*(r.after-r.before-r.voidHeight),0)).toBeCloseTo(0,9)
 }
})
it('separa alcance del frente y traslación de la cara posterior',()=>{
 for(const r of reach(c))expect(r.front).toBeCloseTo(r.speed*Math.sqrt(30/9.81)+4)
})
it('no anticipa impacto ni rellena muestras',()=>{
 const s=rupture(c,18,1.5)
 expect(samples(c,s,[35,8],.02,.5,1).map(r=>r.t)).toEqual([0,1])
 expect(events(c,s)).toHaveLength(3)
 expect(events(c,rupture(c,18,s.flight))).toHaveLength(4)
 expect(samples(c,rupture(c,17,0),[35,8],.02,.5,1)).toEqual([])
 expect(()=>samples(c,s,[35,8],.02,.5,0)).toThrow()
})
it('mantiene el instante y el modelo completo en los once CSV',()=>{
 for(let n=55;n<=65;n++){
  const data=cuts(n,c,rupture(c,18,3),[35,8],.02,.5,.25)
  expect(data.length).toBe([1,1,1,1,3,1,1,3,3,13,4][n-55])
  expect(data[0]).toMatchObject({stage:n,sec:3,H:15})
 }
})
it('rechaza rangos no finitos y coordenadas incompletas',()=>{
 for(const r of [[Number.MAX_VALUE,Number.MAX_VALUE],[35],[]]){
  expect(()=>signal(c,rupture(c,18,1),r as [number,number],.02,.5)).toThrow()
 }
})
