import { describe, expect, it } from 'vitest'
import { adaptAir } from './adaptAir'
import type { Observation } from './forecast'

function series(values: readonly (number | null)[]): Observation[] {
  return values.map((los, time) => ({ time, los }))
}

describe('ponderación adaptativa de atmósfera LOS', () => {
  it('usa la energía de la mediana y la dispersión robusta en una ventana móvil de 12', () => {
    const common = [10, ...Array<number>(12).fill(2)]
    const refs = [-1, 0, 1].map(offset => series(common.map(value => value + offset)))
    const rows = adaptAir(series(common.map(value => value + 7)), refs)
    const noise = 1.4826 ** 2

    expect(rows[0]!.weight).toBeCloseTo(1 - noise / 100, 12)
    expect(rows[11]!.weight).toBeCloseTo(1 - 12 * noise / (100 + 11 * 4), 12)
    const finalWeight = 1 - noise / 4
    expect(rows[12]!.weight).toBeCloseTo(finalWeight, 12)
    expect(rows[12]!.los).toBeCloseTo(9 - 2 * finalWeight, 12)
    expect(rows[12]).toMatchObject({ time: 12, air: 2, mad: 1, n: 3 })
  })

  it('amortigua el ruido y corrige una deriva común con el piso de 0.05 mm', () => {
    const noisy = adaptAir(series([3, 4]), [series([-1, -0.9]), series([0, 0.1]), series([1, 1.1])])
    expect(noisy.map(row => [row.los, row.weight])).toEqual([[3, 0], [4, 0]])

    const drift = series([-2, -4])
    const corrected = adaptAir(series([8, 6]), [drift, drift, drift])
    expect(corrected[0]!.weight).toBeCloseTo(1 - 0.05 ** 2 / 4, 12)
    expect(corrected[0]!.los).toBeCloseTo(9.99875, 12)
    expect(corrected[1]!.los).toBeCloseTo(9.999, 12)
  })

  it('conserva huecos del objetivo y reinicia la ventana al faltar referencias', () => {
    const rows = adaptAir(series([null, 4, 5, 6]), [series([10, 0.1, null, 0.1]), series([10, 0.1, 2, 0.1]), series([10, 0.1, 2, 0.1])])

    expect(rows[0]).toMatchObject({ los: null, air: 10, n: 3 })
    expect(rows[1]!.weight).toBeCloseTo(1 - 0.05 ** 2 / ((100 + 0.01) / 2), 12)
    expect(rows[2]).toEqual({ time: 2, los: null, air: null, mad: null, n: 2, weight: null })
    expect(rows[3]!.weight).toBeCloseTo(0.75, 12)
  })

  it('mantiene el mismo resultado para un prefijo cuando recibe observaciones futuras', () => {
    const target = series([10, 20, 1000])
    const refs = [series([1, 2, 300]), series([2, 3, 400]), series([3, 4, 500])]
    const prefix = adaptAir(target.slice(0, 2), refs.map(rows => rows.slice(0, 2)))
    expect(adaptAir(target, refs).slice(0, 2)).toEqual(prefix)
  })
})
