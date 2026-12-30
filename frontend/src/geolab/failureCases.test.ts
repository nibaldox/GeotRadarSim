import { it, expect } from 'vitest'
import { failureCase } from './failureCases'
import { localFactor } from './mechanisms'
import { generateTemporal, failureFactor } from './temporal'
import { predict } from './forecast'
it('termina antes de la singularidad y respeta el vector de cada nodo', () => {
  for (const collapse of [12,18,24,30,36]) {
    const horizon = collapse - 0.5
    const times = generateTemporal({ profile:'falla',duration_hr:horizon,step_min:5,final_enu_mm:[-18,1,2] })
    expect(times[times.length-1]?.displacement_enu_mm).toEqual([-18,1,2])
    expect(localFactor('falla',1,3,horizon)).toBe(0)
    expect(localFactor('falla',horizon,3,horizon)).toBe(1)
    expect(localFactor('falla',5,3,horizon)).toBeCloseTo(failureFactor(2,horizon-3))
    const { observed }=failureCase('clean',collapse)
    expect(observed[observed.length-1]?.time).toBe(horizon)
    const reference = predict(observed.filter(r=>r.time<=collapse-4),60,180)
    expect(Math.abs(reference.failureH! - collapse)).toBeLessThan(0.1)
  }
})
it('los controles no tienen colapso y una interrupción impide extrapolar',()=>{
  for (const name of ['stable','linear','outage'] as const) {
    const sample=failureCase(name)
    expect(predict(sample.observed.slice(0,241),60,180).failureH).toBeNull()
    if(name!=='outage')expect(sample.truth).toBeNull()
  }
})
it('no filtra tiempo de referencia al predictor e incorpora ruido reproducible',()=>{
  const sample = failureCase('noise')
  expect(sample.observed).toEqual(failureCase('noise').observed)
  expect(sample.observed).not.toEqual(failureCase('noise',24,83).observed)
  expect(Object.keys(sample.observed[0]!)).toEqual(['time','los'])
  expect(predict(sample.observed.slice(0,241),60,180).failureH).not.toBeNull()
})
