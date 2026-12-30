import {it,expect} from 'vitest'
import {recover} from './recovery'
import {scene} from './airScene'
const cfg={time:20,sigma:0,seed:28,length:60,tau:4}
const rows=scene(cfg,8,true,31,false,[12,14]).corrected
it('reinicia en la primera lectura postcorte y no usa muestras previas',()=>{
 expect(recover(rows.slice(0,160)).state).toBe('offline')
 expect(recover(rows.slice(0,216)).state).toBe('collecting')
 expect(recover(rows.slice(0,217)).state).toBe('recovered')
 const r=recover(rows)
 expect(r.samples).toBe(73)
 expect(r.startH).toBe(14)
 expect(r.failureH).toBeCloseTo(24,2)
 expect(recover(rows.map(r=>r.time<12?{...r,los:1000}:r))).toEqual(r)
 expect(recover(rows.filter(r=>r.los!==null))).toEqual(r)
})
it('se abstiene tras otra pérdida y en ausencia de aceleración',()=>{
 expect(recover([...rows,{time:20+1/12,los:null}]).failureH).toBeNull()
 expect(recover(scene(cfg).corrected).state).toBe('rejected')
 expect(()=>recover([rows[1]!,rows[0]!])).toThrow()
})
