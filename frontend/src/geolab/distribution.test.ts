import { expect, it } from 'vitest'
import { distribution } from './distribution'
it('excluye ausencias y calcula percentiles de magnitud sin cambiar la media firmada', () => {
  const values = Float64Array.of(-4, -2, 0, 1, NaN, Infinity)
  const stats = distribution(values, 4)
  expect(stats).toMatchObject({ valid: 4, missing: 2, counts: [2, 1, 1], max: 4, mean: -1.25 })
  expect(stats.p90).toBeCloseTo(3.4)
  expect(stats.p95).toBeCloseTo(3.7)
  expect(values[0]).toBe(-4)
})
it('distingue cero de ausencia total', () => {
  expect(distribution(Float64Array.of(NaN), 1)).toMatchObject({mean:null, p95:null, max:null})
  expect(distribution(Float64Array.of(0), 1)).toMatchObject({mean:0,p95:0,max:0})
})
