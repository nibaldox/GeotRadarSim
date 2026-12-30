import {expect,it} from 'vitest'
import {pollution} from './pollution'
const cfg={seed:25,sigma:0,length:60,tau:4,time:20}
it('identifica el límite de la estimación por mayoría',()=>{
 const minority=pollution(cfg,2,.5,false)
 const majority=pollution(cfg,3,.5,false)
 expect(minority.included).toBe(0)
 expect(minority.mask).toBe('00111')
 expect(majority.mask).toBe('11100')
 expect(majority.included).toBe(3)
 expect(majority.error).toBeCloseTo(-6,2)
 expect(majority.mad).toBe(0)
})
it('no atribuye movimiento futuro a las referencias',()=>{
 const early={...cfg,time:8}
 expect(pollution(early,5,.5,true).included).toBe(0)
 expect(pollution(early,5,.5,true).error).toBe(pollution(early,0,.5,true).error)
})
