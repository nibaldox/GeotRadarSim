import {expect,it} from 'vitest'
import {demoBench} from './bench'
import {physical,type Config} from './dynamic'
import {readings} from './dynamicRead'
import type {Station} from './benchCompare'

const b=demoBench(), stations:Station[]=[{id:'P1',kind:'P',index:3420},{id:'G1',kind:'G',index:6491}]
const c:Config={time:24,angle:.3,azimuth:45,dip:30,mode:'wedge'}
it('conserva muestras por nodo aunque cambie el orden de instalación',()=>{
 const coords=physical(b,c)
 const rows=readings(b,stations,c,coords,54,.5,true)
 expect(readings(b,[...stations].reverse(),c,coords,54,.5,true).reverse()).toEqual(rows)
 expect(rows[0]!.prism_mm).not.toBe(rows[0]!.prism_ideal_mm)
 expect(rows[1]!.gnss_u_mm).not.toBe(rows[1]!.u_mm)
 expect(rows[1]!.prism_mm).toBeNull()
 expect(rows[0]!.gnss_e_mm).toBeNull()
 const clean=readings(b,stations,c,coords,54,0,false)
 expect(clean[0]!.radar_mm).toBe(clean[0]!.los_mm)
 expect(clean[0]!.prism_mm).toBe(clean[0]!.prism_ideal_mm)
 expect(clean[1]!.gnss_u_mm).toBe(clean[1]!.u_mm)
})
it('la atmósfera no crea lecturas de radar fuera de cobertura',()=>{
 const other=demoBench()
 other.coverage.cell_states[3420]=2
 const [r]=readings(other,stations,c,physical(other,c),54,.5,true)
 expect(r).toMatchObject({state:2,radar_mm:null,los_mm:null,noise_mm:null,atmosphere_mm:null})
 expect(r!.prism_mm).toBeTypeOf('number')
})
it('no admite semillas que se repetirían al reducir a 32 bits',()=>{
 expect(()=>readings(b,stations,c,physical(b,c),2**32+54,.5,true)).toThrow(RangeError)
})
it('cambiar semilla no reproduce la permutación XOR de índices',()=>{
 const xyz=physical(b,c)
 const [a]=readings(b,stations,c,xyz,54,.5,true)
 const [z]=readings(b,[{index:3420^54^82,id:'P2',kind:'P'}],c,xyz,82,.5,true)
 expect(a!.prism_mm!-a!.prism_ideal_mm!).not.toBeCloseTo(z!.prism_mm!-z!.prism_ideal_mm!,10)
})
