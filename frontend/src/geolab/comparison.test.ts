import {expect,it} from 'vitest'
import {compareModels} from './comparison'
import {failureCase} from './failureCases'
it('contrasta el mismo prefijo sin consultar la referencia',()=>{
 const [a,b,c]=compareModels(failureCase('slow').observed.slice(0,241))
 expect(a!.failureH).toBeGreaterThan(24)
 expect(b!.failureH).toBeGreaterThan(24)
 expect(c!.failureH).toBeCloseTo(24,0)
 expect(c!.rmse!).toBeLessThan(b!.rmse!)
 expect(compareModels(failureCase('stable').observed).every(m=>m.failureH===null)).toBe(true)
})
