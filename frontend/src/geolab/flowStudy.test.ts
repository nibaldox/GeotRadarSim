import {it,expect} from 'vitest'
import {summarizeFlow,ensemble} from './flowStudy'
import {demoPit,preset} from './pitChange'
import {PIT_DEFAULT,zone} from './pitBlock'
import {FLOW_DEFAULT,runFlow} from './pitFlow'
const b=demoPit(),z=zone(b,preset(b,'N'),PIT_DEFAULT)
it('solo registra una ocupación por ensayo y celda después del primer contacto',()=>{
 const origin=runFlow(b,z,FLOW_DEFAULT).frames[0]!.items[0]!
 const r={...origin,id:0,x:10,y:20,hits:0,state:'flight' as const}
 const step={...r,x:13,y:24,hits:1}
 const a=summarizeFlow(b,{frames:[r,step,step,{...step,x:14,state:'out' as const}].map((item,time)=>({time,items:[item]}))})
 expect([...a.seen]).toEqual([5*121+3])
 expect(a.reach).toBeCloseTo(Math.sqrt(32),10)
})
it('calcula percentiles por orden, incluye la semilla base y conserva el denominador',()=>{
 const p={...FLOW_DEFAULT,count:12}
 const a=ensemble(b,z,p,10)
 const sorted=[...a.reaches].sort((x,y)=>x-y)
 expect(a.p50).toBe(sorted[4])
 expect(a.p90).toBe(sorted[8])
 expect(a.seeds).toEqual(Array.from({length:10},(_,i)=>p.seed+i))
 expect(a.reaches[0]).toBe(summarizeFlow(b,runFlow(b,z,p)).reach)
 expect(a.probability.every((v,i)=>v>=0&&v<=1&&v===a.counts[i]!/10)).toBe(true)
 expect(()=>ensemble(b,z,p,0)).toThrow()
},30000)

import {rangeChange} from './flowStudy'
it('distingue rango constante, alejamiento y ausencia de observación',()=>{
 const i=5*121+60
 expect(rangeChange(b,i,0,-1,5,5)).toBe(1000)
 expect(rangeChange(b,i,0,1,5,5)).toBe(-1000)
 expect(rangeChange(b,i,0,0,5,5)).toBe(0)
 expect(rangeChange(b,i,0,1,4,5)).toBeNull()
 expect(rangeChange(b,i,0,1,5,4)).toBeNull()
 expect(rangeChange(b,i,NaN,1,5,5)).toBeNull()
})
