import {it, expect} from 'vitest'
import {matrix,matrixCsv} from './matrix'

it('repite ensayos predefinidos y separa emisiones de controles sin colapso',()=>{
  const groups=matrix(60,180)
  expect(groups).toHaveLength(9)
  expect(groups.flatMap(r=>r.runs)).toHaveLength(33)
  expect(groups.find(g=>g.name==='stable')).toMatchObject({issued:0,mae:null,falseCuts:0})
  expect(groups.find(g=>g.name==='linear')).toMatchObject({issued:0,mae:null,falseCuts:0})
  expect(groups.find(g=>g.name==='clean')!.last).toBeCloseTo(24,1)
  expect(groups.find(g=>g.name==='outage')!.last).toBeNull()
  expect(groups.find(g=>g.name==='noise')!.lastCount).toBeGreaterThan(0)
  const csv=matrixCsv(groups,60,180)
  expect(csv.trim().split('\n')).toHaveLength(33*41+1)
  expect(matrixCsv(matrix(60,180),60,180)).toBe(csv)
})
