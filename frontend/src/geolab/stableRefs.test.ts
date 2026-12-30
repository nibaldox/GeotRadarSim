import { describe, expect, it } from 'vitest'
import type { Observation } from './forecast'
import { stableRefs } from './stableRefs'

function series(count: number, los: (index: number) => number | null): Observation[] {
  return Array.from({ length: count }, (_, index) => ({ time: index / 12, los: los(index) }))
}

describe('selección causal de referencias', () => {
  it('conserva dimensiones y usa 12 muestras como mínimo', () => {
    const refs = [series(20, index => index / 5), series(20, index => index / 5), series(20, index => index / 5)]
    const { filtered, scores } = stableRefs(refs)
    expect(filtered).toEqual(refs.map(rows => rows.map((row, index) => ({ ...row, los: index < 11 ? null : row.los }))))
    expect(scores).toEqual(refs.map(() => ({ available: 1, deviation: 0, selected: true })))
    expect(stableRefs([])).toEqual({ filtered: [], scores: [] })
    expect(stableRefs([[]])).toEqual({ filtered: [[]], scores: [{ available: 0, deviation: null, selected: false }] })
  })

  it('usa las últimas 24 muestras, exige dato actual y descarta instantes sin tres lecturas válidas', () => {
    const fixed = series(36, () => 0)
    const sparse = series(36, index => index < 12 || [13, 14, 15, 16, 35].includes(index) ? null : 0)
    const atCut = stableRefs([fixed, fixed, fixed, sparse].map(rows => rows.slice(0, 35)))
    expect(atCut.scores[3]).toEqual({ available: 19 / 24, deviation: 0, selected: false })
    const { filtered, scores } = stableRefs([fixed, fixed, fixed, sparse])
    expect(scores[3]).toEqual({ available: 19 / 24, deviation: 0, selected: false })
    expect(filtered[3]![34]!.los).toBeNull()

    const withinLimit = series(36, index => [13, 14, 15, 35].includes(index) ? null : 0)
    const accepted = stableRefs([fixed, fixed, fixed, withinLimit].map(rows => rows.slice(0, 35)))
    expect(accepted.scores[3]).toEqual({ available: 21 / 24, deviation: 0, selected: true })
    expect(stableRefs([fixed, fixed, fixed, withinLimit]).scores[3]).toEqual({
      available: 20 / 24, deviation: 0, selected: false,
    })
    expect(stableRefs([fixed, fixed, series(36, () => NaN)]).scores[0]).toEqual({
      available: 0, deviation: null, selected: false,
    })
  })

  it('incluye el límite de desviación y calcula RMS con los residuos de cada instante', () => {
    const fixed = series(24, () => 0)
    const atLimit = series(24, () => 0.75)
    const aboveLimit = series(24, index => index < 12 ? 0 : 1.2)
    expect(stableRefs([fixed, fixed, fixed, atLimit]).scores[3]).toEqual({
      available: 1, deviation: 0.75, selected: true,
    })
    const boundary = series(24, index => index < 2 ? null : 0.75)
    expect(stableRefs([fixed, fixed, fixed, boundary]).scores[3]).toEqual({
      available: 22 / 24, deviation: 0.75, selected: true,
    })
    const score = stableRefs([fixed, fixed, fixed, aboveLimit]).scores[3]!
    expect(score.deviation).toBeCloseTo(Math.sqrt(0.72))
    expect(score.selected).toBe(false)
  })

  it('aísla una deriva minoritaria y conserva el sesgo de una mayoría con deriva común', () => {
    const fixed = series(36, index => index / 5)
    const drifting = series(36, index => index / 5 + index / 4)
    const minority = stableRefs([fixed, fixed, fixed, drifting])
    expect(minority.scores.map(score => score.selected)).toEqual([true, true, true, false])
    const majority = stableRefs([fixed, drifting, drifting])
    expect(majority.scores.map(score => score.selected)).toEqual([false, true, true])
  })

  it('mantiene resultados por prefijo y bajo permutación de referencias', () => {
    const refs = [series(32, index => index / 2), series(32, index => index / 2 + 0.1),
      series(32, index => index / 2 - 0.1), series(32, index => index < 16 ? 0 : null)]
    const full = stableRefs(refs)
    const cut = stableRefs(refs.map(rows => rows.slice(0, 18)))
    expect(full.filtered.map(rows => rows.slice(0, 18))).toEqual(cut.filtered)
    const order = [3, 1, 0, 2]
    const permuted = stableRefs(order.map(index => refs[index]!))
    expect(permuted.filtered).toEqual(order.map(index => full.filtered[index]!))
    expect(permuted.scores).toEqual(order.map(index => full.scores[index]!))
  })

  it('rechaza longitud dispar, reloj desalineado y tiempos no finitos o repetidos', () => {
    const fixed = series(2, () => 0)
    expect(() => stableRefs([fixed, fixed.slice(1)])).toThrow(RangeError)
    expect(() => stableRefs([fixed, [{ time: -1, los: 0 }, fixed[1]!]])).toThrow(RangeError)
    expect(() => stableRefs([[{ time: NaN, los: 0 }]])).toThrow(RangeError)
    expect(() => stableRefs([[fixed[0]!, fixed[0]!]])).toThrow(RangeError)
  })
})
