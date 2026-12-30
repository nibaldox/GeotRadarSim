import { describe, expect, it } from 'vitest'
import { compensate } from './compensate'
import type { Observation } from './forecast'

function series(...values: (number | null)[]): Observation[] {
  return values.map((los, time) => ({ time, los }))
}

describe('compensación sintética LOS', () => {
  it('estima el componente común con una referencia contaminada', () => {
    const target = series(14, -20)
    const refs = [series(3, -6), series(4, -5), series(5, -4), series(4, -5), series(900, -900)]

    expect(compensate(target, refs)).toEqual([
      { time: 0, los: 10, air: 4, mad: 1, n: 5 },
      { time: 1, los: -15, air: -5, mad: 1, n: 5 },
    ])
  })

  it('conserva huecos del objetivo y exige tres referencias finitas disponibles', () => {
    const target = series(null, 12, 20)
    const refs = [series(2, 3, 1), series(3, null, 2), series(4, 4, 5), series(null, NaN, 8)]

    expect(compensate(target, refs)).toEqual([
      { time: 0, los: null, air: 3, mad: 1, n: 3 },
      { time: 1, los: null, air: null, mad: null, n: 2 },
      { time: 2, los: 16.5, air: 3.5, mad: 2, n: 4 },
    ])
  })

  it('produce el mismo resultado para un prefijo al agregar observaciones futuras', () => {
    const target = series(10, 20, 1000)
    const refs = [series(1, 2, 300), series(2, null, 400), series(3, 4, 500)]
    const prefix = compensate(target.slice(0, 2), refs.map(rows => rows.slice(0, 2)))
    expect(compensate(target, refs).slice(0, 2)).toEqual(prefix)
  })

  it('rechaza grillas distintas, tiempos duplicados y tiempos desordenados o no finitos', () => {
    const target = series(10, 20)
    expect(() => compensate(target, [series(1)])).toThrow(RangeError)
    expect(() => compensate(target, [[{ time: 0, los: 1 }, { time: 2, los: 2 }]])).toThrow(RangeError)
    expect(() => compensate(target, [[target[0]!, target[0]!]])).toThrow(RangeError)
    expect(() => compensate([target[0]!, target[0]!], [])).toThrow(RangeError)
    expect(() => compensate([target[1]!, target[0]!], [])).toThrow(RangeError)
    expect(() => compensate([{ time: Infinity, los: 1 }], [])).toThrow(RangeError)
  })
})
