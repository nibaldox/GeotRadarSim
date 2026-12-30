import { expect, it } from 'vitest'
import { observationLines, reserved, score, slopes } from './evaluation'

const samples = Array.from({ length: 13 }, (_, i) => ({
  radar: 'R1', time_h: i / 12, los_mm: -i / 6, velocity_mm_hr: i ? -2 : null,
}))
it('usa regresiones causales, descarta huecos y no entrega resultados futuros', () => {
  expect(slopes(samples, 60)[12]).toBeCloseTo(-2)
  const gap = samples.map((r, i) => i === 4 ? {...r, los_mm:null} : r)
  expect(slopes(gap, 60)[12]).toBeNull()
  expect(slopes(gap, 15)[7]).toBeNull()
  expect(slopes(gap, 15)[8]).toBeCloseTo(-2)
  expect(slopes(gap, 0)[2]).toBeCloseTo(-2)
  expect(() => score(samples, gap.slice(1), 1)).toThrow()
})
it('diferencia anticipación, retardo y episodios falsos', () => {
  const ref = samples.map((r, i) => i < 6 ? { ...r, velocity_mm_hr:0 } : r)
  expect(score(ref, samples, 1)[0]).toMatchObject({ leadMin:20, falseEpisodes:0 })
  expect(score(samples, samples, 1)[0]).toMatchObject({ leadMin:-5, falseEpisodes:0 })
  expect(score(ref.map(r => ({...r, velocity_mm_hr:0})), samples, 1)[0]).toMatchObject({ leadMin:null, falseEpisodes:1 })
  expect(score(ref, samples.map(r => ({...r, los_mm:null})), 1)[0]).toMatchObject({n:0, rmse:null, undetermined:7})
})
it('repite los casos reservados y solo exporta variables observadas', () => {
  for (const i of [0,1,2]) {
    const rows = reserved(i).measured
    expect(rows).toEqual(reserved(i).measured)
    const lines = observationLines(rows).trim().split('\n')
    expect(lines).toHaveLength(289)
    expect(Object.keys(JSON.parse(lines[0]!))).toEqual(['time_h','radar','status','los_mm','velocity_mm_hr'])
    expect(rows[84]?.los_mm).toBeNull()
  }
})
