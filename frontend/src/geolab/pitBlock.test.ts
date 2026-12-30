import { describe, expect, it } from 'vitest'
import type { Bench } from './bench'
import { hull, normal, PIT_DEFAULT, zone, type Settings, type XY } from './pitBlock'
import { demoPit, preset } from './pitChange'

const polygon: XY[] = [[100, 200], [108, 200], [108, 208], [100, 208]]
const settings: Settings = { ...PIT_DEFAULT, depth: 10, shape: 'plane' }
const tan = (degrees: number) => Math.tan(degrees * Math.PI / 180)

function bench(height: (east: number, north: number) => number): Bench {
  return {
    grid: Array.from({ length: 5 }, (_, row) =>
      Array.from({ length: 5 }, (_, col) => height(100 + 2 * col, 200 + 2 * row))),
    bounds: { min_x: 100, min_y: 200 },
    resolution: 2,
    radar: [104, 190, 20],
    base: [104, 180, 20],
    coverage: { grid_rows: 5, grid_cols: 5, cell_states: new Uint8Array(25) },
  }
}

describe('Bloque sintético del rajo', () => {
  it('construye la envolvente convexa, ordenada y sin repeticiones', () => {
    expect(hull([[104, 204], polygon[2]!, polygon[0]!, polygon[3]!, polygon[1]!, polygon[2]!])).toEqual(polygon)
    expect(hull([[0, 0], [1, 1], [2, 2]])).toEqual([])
    expect(hull([[0, 0], [1, 1], [Number.NaN, 2]])).toEqual([])
  })

  it('ajusta el talud en ENU absoluto y excluye NoData y bordes exteriores', () => {
    const b = bench((east, north) => 40 + 2 * (east - 104) + north - 204)
    b.grid[1]![1] = Number.NaN
    const result = zone(b, polygon, settings)
    expect(result.cells.map(cell => cell.i)).toEqual([7, 8, 11, 12, 13, 16, 17, 18])
    expect(result.area).toBe(32)
    expect(result.face.x).toBe(104.25)
    expect(result.face.y).toBe(204.25)
    expect(result.face.z).toBe(40.75)
    expect(result.face.slope).toBeCloseTo(65.905157)
    expect(result.face.aspect).toBeCloseTo(243.434949)
    expect(result.face.rmse).toBeCloseTo(0, 12)
  })

  it('conserva los centros de la frontera y rechaza muestras colineales', () => {
    const b = bench(() => 40)
    expect(zone(b, [[102, 202], [106, 202], [102, 206]], settings).cells.map(cell => cell.i))
      .toEqual([6, 7, 8, 11, 12, 16])
    expect(() => zone(b, [[103, 201], [105, 201], [105, 207], [103, 207]], settings)).toThrow(RangeError)
  })

  it('tolera redondeo del borde EN a escala de coordenadas absolutas', () => {
    const b = bench(() => 40)
    const extent = (offset: number): XY[] => [[102 + offset, 200], [108, 200], [108, 208], [102 + offset, 208]]
    expect(zone(b, extent(2e-14), settings).cells.map(cell => cell.i)).toContain(6)
    expect(zone(b, extent(1e-5), settings).cells.map(cell => cell.i)).not.toContain(6)
  })

  it('integra el tazón por columnas, con la profundidad nula al radio exterior', () => {
    const b = bench((_e, n) => 40 + n - 204)
    const result = zone(b, polygon, { ...settings, shape: 'bowl' })
    expect(result.cells.map(cell => cell.thickness)).toEqual([0, 5, 0, 5, 10, 5, 0, 5, 0])
    expect(result.volume).toBe(120)
  })

  it('integra el máximo de los dos planos de la cuña y conserva el espesor cero', () => {
    const b = bench(() => 40)
    const c: Settings = { ...settings, depth: 1, shape: 'wedge', j1: { strike: 0, dip: 45 }, j2: { strike: 180, dip: 45 } }
    const result = zone(b, polygon, c)
    expect(result.volume).toBeCloseTo(12)
    expect(result.cells[0]!.base).toBeCloseTo(41)
    expect(result.cells[0]!.thickness).toBe(0)
    expect(result.cells[4]!.base).toBeCloseTo(39)
    expect(zone(b, polygon, { ...c, shape: 'plane' }).volume).toBeCloseTo(48)
  })

  it('evalúa planar con RHR hacia la cara y excluye la igualdad con fricción', () => {
    const b = bench((_e, n) => 40 + (n - 204) * tan(55))
    const c = { ...settings, j1: { strike: 90, dip: 30 } }
    expect(normal(c.j1)[1]).toBeCloseTo(-0.5)
    expect(normal(c.j1)[2]).toBeCloseTo(Math.sqrt(3) / 2)
    expect(zone(b, polygon, c).checks[0]).toEqual({ kind: 'planar', trend: 180, plunge: 30, ok: true })
    expect(zone(b, polygon, { ...c, friction: 30 }).checks[0]?.ok).toBe(false)
    expect(zone(b, polygon, { ...c, j1: { strike: 110, dip: 55 } }).checks[0]?.ok).toBe(false)
  })

  it('calcula la cuña descendente por intersección y detecta juntas paralelas', () => {
    const b = bench((_e, n) => 40 + (n - 204) * tan(55))
    const c = { ...settings, j1: { strike: 45, dip: 45 }, j2: { strike: 135, dip: 45 } }
    const check = zone(b, polygon, c).checks[1]!
    expect(check.trend).toBeCloseTo(180)
    expect(check.plunge).toBeCloseTo(35.2643897)
    expect(check.ok).toBe(true)
    expect(zone(b, polygon, { ...c, j2: c.j1 }).checks[1]).toEqual({
      kind: 'wedge', trend: null, plunge: null, ok: false,
    })
  })

  it('evalúa volcamiento flexural hacia la contrapendiente', () => {
    const b = bench((_e, n) => 40 + (n - 204) * tan(50))
    const c = { ...settings, j1: { strike: 270, dip: 65 } }
    expect(zone(b, polygon, c).checks[2]).toEqual({ kind: 'topple', trend: 0, plunge: 65, ok: true })
    expect(zone(b, polygon, { ...c, friction: 25 }).checks[2]?.ok).toBe(false)
    expect(zone(b, polygon, { ...c, j1: { strike: 90, dip: 65 } }).checks[2]?.ok).toBe(false)
  })

  it.each(['N', 'E', 'W'] as const)('calcula un bloque positivo en el sector sintético %s', (sector) => {
    const b = demoPit()
    const result = zone(b, preset(b, sector), PIT_DEFAULT)
    expect(result.volume).toBeGreaterThan(0)
    expect(result.area).toBe(result.cells.length * b.resolution ** 2)
    expect(result.cells.every(cell => Number.isFinite(cell.base) && Number.isFinite(cell.thickness))).toBe(true)
  })
})
