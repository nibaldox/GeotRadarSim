import { describe, expect, it } from 'vitest'
import { network, networkStep, type NetworkState } from './network'

const cfg = { seed: 25, sigma: 0, length: 60, tau: 4, time: 20 }

describe('red de referencias · separación persistente', () => {
  it.each([2, 3])('bloquea tras tres muestras con %i referencias móviles', mobiles => {
    const { rows, truth } = network(cfg, mobiles)
    const last = rows[rows.length - 1]!
    expect(rows[96]!.median).toBeCloseTo(4 * (8 / 20) ** 2)
    expect(rows[120]!.gap).toBe(1)
    expect(rows[120]!.split).toBe(false)
    expect(rows[122]!.split).toBe(false)
    expect(rows[123]!.split).toBe(true)
    expect(last.raw! - truth[truth.length - 1]!).toBeCloseTo(4)
    expect(last).toMatchObject({ gap: 6, sector: null, idw: null, low: null, high: null })
    expect(last.median).toBe(mobiles === 2 ? 4 : 10)
    expect(last.sectors).toEqual(mobiles === 2 ? [10, 4, 4] : [10, 10, 4])
    expect(last.groups).toBe(mobiles === 2 ? 'R3,R4,R5 | R1,R2' : 'R4,R5 | R1,R2,R3')
  })

  it.each([0, 1, 4, 5])('con %i móviles no hay dos referencias a cada lado de la brecha', mobiles => {
    const { rows } = network(cfg, mobiles)
    expect(rows.every(row => !row.split)).toBe(true)
    if (mobiles === 5) expect(rows[rows.length - 1]!.idw).toBeCloseTo(10)
  })

  it('detecta un movimiento LOS negativo con cuatro referencias visibles', () => {
    const { rows } = network(cfg, 2, 0b10111, -.5)
    expect(rows[rows.length - 1]).toMatchObject({
      median: 1, split: true, gap: 6, sectors: [-2, 4, 4], groups: 'R1,R2 | R3,R5',
    })
  })

  it('reinicia el seguimiento tras una ausencia o un empate en el umbral', () => {
    const state: NetworkState = new Map()
    const separated = [0, 0, 3, 3, null]
    const sequence = [separated, separated, [0, null, 3, 3, null], separated, separated,
      [0, 0, 1, 1, null], separated, separated, separated, [0, 0, 0, 0, null]]
    const rows = sequence.map((values, index) => networkStep(index / 12, 0, values, state))
    expect(rows.map(row => row.split)).toEqual([false, false, false, false, false, false, false, false, true, false])
    expect(rows[2]!.gap).toBeNull()
    expect(rows[5]!.gap).toBe(1)
  })

  it('usa las IDs de cada grupo y sigue brechas que dejan de ser la mayor', () => {
    const state: NetworkState = new Map()
    const first = networkStep(0, 0, [0, 0, 1.25, 4, 4], state)
    const second = networkStep(1 / 12, 0, [0, 0, 3, 4.25, 4.25], state)
    const third = networkStep(2 / 12, 0, [2, 2, 0, 0, 0], state)
    expect(first).toMatchObject({ gap: 2.75, groups: 'R1,R2,R3 | R4,R5', split: false })
    expect(second).toMatchObject({ gap: 3, groups: 'R1,R2 | R3,R4,R5', split: false })
    expect(third).toMatchObject({ gap: 2, groups: 'R3,R4,R5 | R1,R2', split: true })
  })

  it('no acumula tres muestras con particiones distintas', () => {
    const state: NetworkState = new Map()
    expect(networkStep(0, 0, [0, 0, 3, 3, 3], state).split).toBe(false)
    expect(networkStep(1 / 12, 0, [0, 3, 0, 3, 3], state).split).toBe(false)
    expect(networkStep(2 / 12, 0, [0, 3, 3, 0, 3], state).split).toBe(false)
  })
})

describe('red de referencias · estimaciones espaciales', () => {
  it('da igual peso a sectores y aplica 1/d² dentro de cada sector', () => {
    const row = networkStep(0, 42, [0, 2, 5, 6, 18])
    // R4 y R5 están a 20 m y 20√2 m. El IDW de su sector es (2·6 + 18)/3 = 10 mm.
    expect(row).toMatchObject({ raw: 42, median: 5, sectors: [1, 5, 12], sector: 5, low: 3, high: 7.5 })
    expect(row.idw).toBeCloseTo((1 + 5 + 10) / 3, 12)
  })

  it('usa solo referencias disponibles, incluidas las series con una por sector', () => {
    const row = networkStep(0, null, [2, null, 4, null, 8])
    expect(row).toMatchObject({ raw: null, median: 4, gap: null, groups: '', sectors: [2, 4, 8], sector: 4, low: 3, high: 6 })
    expect(row.idw).toBeCloseTo(14 / 3, 12)
  })

  it('requiere tres referencias para la mediana y tres sectores para las estimaciones sectoriales', () => {
    const twoRefs = network(cfg, 0, 0b01001).rows
    const twoSectors = network(cfg, 0, 0b11011).rows
    expect(twoRefs[twoRefs.length - 1]).toMatchObject({
      median: null, split: false, gap: null, sectors: [4, null, 4], sector: null, idw: null, low: null, high: null,
    })
    expect(twoSectors[twoSectors.length - 1]).toMatchObject({
      median: 4, split: false, gap: 0, sectors: [4, null, 4], sector: null, idw: null, low: null, high: null,
    })
  })

  it('conserva una atmósfera uniforme y una envolvente de ancho cero', () => {
    const row = networkStep(0, -1, [3, 3, 3, 3, 3])
    expect(row).toMatchObject({ median: 3, sectors: [3, 3, 3], sector: 3 })
    expect(row.idw).toBeCloseTo(3, 12)
    expect(row.low).toBeCloseTo(row.high!, 12)
  })
})
