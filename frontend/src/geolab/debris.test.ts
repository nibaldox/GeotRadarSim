import {expect,it} from 'vitest'
import {PIT_DEFAULT,zone} from './pitBlock'
import {demoPit,preset} from './pitChange'
import {simulate,DEFAULT_MATERIAL} from './slide'
import {debris,scanTime} from './debris'
const b=demoPit(),z=zone(b,preset(b,'N'),PIT_DEFAULT)
const at=(s:number)=>simulate(z,PIT_DEFAULT,DEFAULT_MATERIAL,'planar',s)
it('adquiere sin anticipar ni interpolar barridos',()=>{
 expect(scanTime(4.999,5)).toBe(0)
 expect(scanTime(5,5)).toBe(5)
 expect(scanTime(9,2)).toBe(8)
 expect(()=>scanTime(0,0)).toThrow()
 expect(()=>scanTime(-1,1)).toThrow()
})
it('conserva masa, registra las salidas y deja intacto el terreno inicial',()=>{
 const before=structuredClone(b.grid)
 expect(debris(b,z,at(0)).grid).toEqual(before)
 for(const motion of [at(5),at(500),{...at(500),x:2000}]){
  const d=debris(b,z,motion)
  expect(d.removed).toBeCloseTo(z.volume,6)
  expect((d.placed+d.exported)*motion.bulkDensity).toBeCloseTo(motion.mass,3)
  expect(d.delta.reduce((a,v)=>a+v*25,0)).toBeCloseTo(d.placed-d.removed,6)
  if(motion.x===2000)expect(d.placed).toBe(0)
 }
 expect(b.grid).toEqual(before)
})
