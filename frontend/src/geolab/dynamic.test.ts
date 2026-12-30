import { describe, expect, it } from 'vitest'
import { LOSCellState } from '../types/api'
import { demoBench, point, sample, type Bench } from './bench'
import { physical, sight, vectorAt, type Config, type DynamicMode } from './dynamic'
import type { Enu } from './temporal'

const bench = demoBench()
const center = 40 * 121 + 60
const config: Config = { mode: 'rigid', azimuth: 45, dip: 30, angle: 0.3, time: 24 }
const { SHADOW, VISIBLE } = LOSCellState

function smallBench(grid: number[][], radar: Enu = [0.25, -1, 3]): Bench {
  const rows = grid.length, cols = grid[0]!.length
  return {
    grid, radar, base: [0, 0, 0], bounds: { min_x: 0, min_y: 0 }, resolution: 1,
    coverage: { grid_rows: rows, grid_cols: cols, cell_states: new Uint8Array(rows * cols).fill(VISIBLE) },
  }
}

describe('Cinemática física', () => {
  it('reproduce exactamente el campo local de referencia', () => {
    for (const index of [60, 3451, center, 53 * 121 + 78, 80 * 121 + 60]) {
      for (const time of [0, 1, 3, 6, 13.5, 24]) {
        const { e, n, u } = sample(bench, index, time, 'local', 0)
        expect(vectorAt(bench, index, { ...config, mode: 'local', time })).toEqual([e, n, u])
      }
    }
  })

  it('gira con la regla de la mano derecha alrededor de un eje Este a la cota de la base', () => {
    const index = 67 * 121 + 36
    const [, north, up] = point(bench, index)
    const relativeN = north - 80, relativeU = up - bench.base[2]
    const angle = 0.00015
    const [de, dn, du] = vectorAt(bench, index, { ...config, azimuth: 90, dip: 0, time: 12 })
    expect(de).toBeCloseTo(6, 10)
    expect(dn).toBeCloseTo((relativeN * Math.cos(angle) - relativeU * Math.sin(angle) - relativeN) * 1000 - 12, 9)
    expect(du).toBeCloseTo((relativeN * Math.sin(angle) + relativeU * Math.cos(angle) - relativeU) * 1000 - 4.5, 9)
  })

  it('preserva distancias rígidas y recupera la traslación sin giro', () => {
    const index = 67 * 121 + 36
    const coords = physical(bench, config)
    const before = point(bench, center), other = point(bench, index)
    const after = coords.slice(center * 3, center * 3 + 3), next = coords.slice(index * 3, index * 3 + 3)
    expect(Math.hypot(...after.map((value, i) => value - next[i]!))).toBeCloseTo(
      Math.hypot(...before.map((value, i) => value - other[i]!)), 12,
    )
    expect(vectorAt(bench, center, { ...config, angle: 0 })).toEqual([12, -24, -9])
  })

  it('recupera el giro combinado original con el eje vertical positivo', () => {
    const index = 67 * 121 + 36
    const reference = sample(bench, index, 24, 'combined', 0.3)
    const [de, dn, du] = vectorAt(bench, index, { ...config, dip: 90 })
    expect(de).toBeCloseTo(reference.e, 10)
    expect(dn).toBeCloseTo(reference.n, 10)
    expect(du).toBe(reference.u)
  })

  it.each<DynamicMode>(['planar', 'wedge', 'topple'])('mantiene la amplitud y el avance temporal local para %s', mode => {
    expect(vectorAt(bench, center, { ...config, mode, time: 3 })).toEqual([0, 0, 0])
    expect(Math.hypot(...vectorAt(bench, center, { ...config, mode, time: 13.5 }))).toBeCloseTo(35 / 4, 10)
    expect(Math.hypot(...vectorAt(bench, center, { ...config, mode }))).toBeCloseTo(35, 10)
  })

  it('orienta el deslizamiento planar, la convergencia de cuña y el volcamiento', () => {
    const [east, north, up] = vectorAt(bench, center, { ...config, mode: 'planar' })
    expect(east).toBe(0)
    expect(north).toBeLessThan(0)
    expect(up / north).toBeCloseTo(0.5, 10)
    expect(vectorAt(bench, center - 20, { ...config, mode: 'wedge' })[0]).toBeGreaterThan(0)
    expect(vectorAt(bench, center + 20, { ...config, mode: 'wedge' })[0]).toBeLessThan(0)
    expect(vectorAt(bench, center - 15 * 121, { ...config, mode: 'topple' })[2]).toBeLessThan(0)
    expect(vectorAt(bench, center + 15 * 121, { ...config, mode: 'topple' })[2]).toBeGreaterThan(0)
  })

  it('mantiene coordenadas ENU absolutas y guarda huecos como NaN', () => {
    const b = smallBench([[3, NaN], [5, 6]])
    b.bounds = { min_x: 123, min_y: -40 }
    const coords = physical(b, { ...config, angle: 0 })
    expect(coords).toBeInstanceOf(Float64Array)
    expect([...coords.slice(0, 3)]).toEqual([123.012, -40.024, 2.991])
    expect(coords.slice(3, 6).every(Number.isNaN)).toBe(true)
    expect(() => vectorAt(b, 1, config)).toThrow(RangeError)
  })
})

describe('Sombra sobre la geometría física', () => {
  it('recalcula un caso real de borde sintético desde sombra inicial a visible', () => {
    const before = physical(bench, { ...config, time: 0 })
    const after = physical(bench, config)
    for (const index of [5750, 6112]) {
      expect(bench.coverage.cell_states[index]).toBe(SHADOW)
      expect(sight(bench, before, index)).toBe(SHADOW)
      expect(sight(bench, after, index)).toBe(VISIBLE)
    }
  })

  it('detecta un cambio de 4 mm en una cresta y deja pasar la tangencia', () => {
    const b = smallBench([[0, 0], [0.998, 0.998], [0, 0]])
    const coords = physical(b, { ...config, time: 0 })
    expect(sight(b, coords, 4)).toBe(VISIBLE)
    coords[8] = 1
    coords[11] = 1
    expect(sight(b, coords, 4)).toBe(VISIBLE)
    coords[8] = 1.002
    coords[11] = 1.002
    expect(sight(b, coords, 4)).toBe(SHADOW)
  })

  it('usa los vértices EN deformados para la oclusión', () => {
    const b = smallBench([[0, 0], [2, 2], [0, 0]])
    const coords = physical(b, { ...config, time: 0 })
    expect(sight(b, coords, 4)).toBe(SHADOW)
    for (let i = 0; i < 12; i += 3) coords[i] = coords[i]! + 1.5
    expect(sight(b, coords, 4)).toBe(VISIBLE)
  })

  it('respeta huecos sin caras, exclusiones iniciales y el nodo de llegada', () => {
    const b = smallBench([[0, 0], [1.6, NaN], [0, 0]])
    const coords = physical(b, { ...config, time: 0 })
    expect(sight(b, coords, 4)).toBe(VISIBLE)
    expect(sight(b, coords, 3)).toBe(LOSCellState.NODATA)
    for (const state of [0, 1, 2, 3]) {
      b.coverage.cell_states[4] = state
      expect(sight(b, coords, 4)).toBe(state)
    }
    const flat = smallBench([[0, 0], [0, 0]])
    expect(sight(flat, physical(flat, { ...config, time: 0 }), 3)).toBe(VISIBLE)
  })

  it('detecta el rayo que entra bajo una cara antes de llegar al nodo', () => {
    const b = smallBench([[0, 0], [0, 0], [0, 0]], [0.25, -1, -1])
    const coords = physical(b, { ...config, time: 0 })
    expect(sight(b, coords, 4)).toBe(SHADOW)
  })

  it('detecta una perforación transversal de una cara vertical', () => {
    const b = smallBench([[0, 0], [2, 2], [NaN, 0]], [0, -1, 1.5])
    const coords = physical(b, { ...config, time: 0 })
    coords[1] = 1
    coords[4] = 1
    expect(sight(b, coords, 5)).toBe(SHADOW)
  })
})
