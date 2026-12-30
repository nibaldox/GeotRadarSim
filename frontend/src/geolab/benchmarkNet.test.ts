import {expect,it} from 'vitest'
import {benchmarkNet,netSummary} from './benchmarkNet'
it('detecta dos bloques pero no el sesgo uniforme ni una estación aislada',()=>{
 const rows=benchmarkNet(0,60,3)
 expect(rows).toHaveLength(18)
 const g=netSummary(rows)
 expect(g.map(x=>x.used)).toEqual([3,3,0,0,3,3])
 expect(g[0]!.inside).toBe(3)
 expect(g[2]!.median).toBeNull()
 expect(g[5]!.idw).toBeCloseTo(6)
 expect(g[5]!.inside).toBe(0)
 expect(g[1]!.idw).toBeCloseTo(1)
 expect(g[1]!.sector).toBeCloseTo(0)
 expect(rows[5]!.idw_mm).toBeCloseTo(-6)
})
it('mantiene la realización al cambiar el número de móviles',()=>{
 const rows=benchmarkNet(.5,60,10)
 expect(rows).toEqual(benchmarkNet(.5,60,10))
 for(let i=0;i<60;i+=6) expect(rows[i+5]!.median_mm!).toBeCloseTo(rows[i]!.median_mm!-6)
 expect(()=>benchmarkNet(1,30,0)).toThrow()
})
