import {it,expect} from 'vitest'
import {demoBench} from './bench'
import {comparePair,track} from './benchCompare'
it('un giro cambia los vectores y preserva la longitud entre dos puntos',()=>{
 const b=demoBench()
 for(const mode of ['rotation','combined','translation'] as const){
  const r=comparePair(b,0,120,24,mode,.3)
  expect(r.change_mm).toBeCloseTo(0,8)
  expect(r.relative_mm).toBeCloseTo(mode==='translation'?0:2*240000*Math.sin(.00015),7)
 }
 expect(()=>comparePair(b,1,1,0,'local',0)).toThrow()
})
it('conserva el corte y la ausencia de radar sin fabricar otro instrumento',()=>{
 const b=demoBench()
 b.coverage.cell_states[12]=4
 const rows=track(b,{kind:'G',id:'G1',index:12},8,'combined',-.2)
 expect(rows).toHaveLength(17)
 expect(rows[16]).toMatchObject({time_h:8,radar_mm:null,prism_mm:null,state:4})
 expect(rows[16]!.east_mm).toBeTypeOf('number')
})
