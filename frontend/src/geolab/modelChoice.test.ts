import {expect,it} from 'vitest'
import {failureCase} from './failureCases'
import {selectModel} from './modelChoice'
import {fitVoight} from './voight'
it('prefiere parsimonia y se abstiene en controles y huecos',()=>{
 const clean=failureCase('clean').observed.slice(0,241)
 expect(selectModel(clean).chosen).toBe('fixed')
 for(const hour of [14,23])expect(selectModel(failureCase('clean').observed.slice(0,hour*12+1)).chosen).toBe('fixed')
 expect(selectModel(failureCase('linear').observed).chosen).toBeNull()
 expect(selectModel([...clean,{time:241/12,los:null}]).chosen).toBeNull()
})
it('evalúa la reserva con ajuste previo y reestima solo al corte',()=>{
 const rows=failureCase('slow').observed.slice(0,241)
 const result=selectModel(rows)
 expect(result.chosen).toBe('free')
 expect(result.training).toBe(192)
 const initial=fitVoight(rows.slice(0,192))!
 expect(result.free).toBeCloseTo(Math.sqrt(rows.slice(192).reduce((s,r)=>s+(r.los!-initial.at(r.time))**2,0)/49),10)
 expect(result.fit?.failureH).toBe(fitVoight(rows)?.failureH)
})
