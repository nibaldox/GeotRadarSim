import {expect,it} from 'vitest'
import {scene} from './airScene'
import {discriminate} from './discriminate'
const cfg={seed:25,length:60,time:20,tau:4,sigma:0}
it('separa deriva común ideal de aceleración persistente',()=>{
 const linear=scene(cfg,8,false)
 const accelerating=scene(cfg,8,true)
 expect(discriminate(linear.target,linear.corrected).outcome).toBe('common')
 expect(discriminate(accelerating.target,accelerating.corrected).adjusted).toBeCloseTo(24,2)
 const few=scene(cfg,8,false,1)
 expect(discriminate(few.target,few.corrected).outcome).toBe('insufficient')
})
it('requiere dos ventanas comparables',()=>{
 const r=scene(cfg,8,true)
 expect(discriminate(r.target.map((v,i)=>i===1?{...v,los:null}:v),r.corrected).outcome).toBe('insufficient')
})
