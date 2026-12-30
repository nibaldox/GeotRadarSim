import { describe, expect, it } from 'vitest'
import { LOSCellState, type DTMMetadata } from '../types/api'
import { simulateArea } from './simulateArea'
import { simulateCell } from './simulate'

const terrain: DTMMetadata & { grid: number[][] } = {
  terrain_id: 'synthetic-aoi',
  grid: [[0, 0, 0], [0, NaN, 0], [0, 0, 0]],
  bounds: { min_x: 100, min_y: 200, min_z: 0, max_x: 120, max_y: 220, max_z: 0 },
  resolution: 10,
  grid_rows: 3,
  grid_cols: 3,
}
const polygon = {
  vertices: [
    { x: 100, y: 200 }, { x: 120, y: 200 }, { x: 120, y: 210 }, { x: 100, y: 210 },
  ],
}
const { VISIBLE, NODATA, SHADOW, UNKNOWN_RAY, OUT_OF_RANGE } = LOSCellState
const config = { profile: 'progresivo', duration_hr: 2.5, step_min: 60, final_enu_mm: [10, 4, 2] } as const

function radar(id: string, position: readonly [number, number, number], states: number[]) {
  return {
    id,
    terrain_id: terrain.terrain_id,
    position,
    coverage: {
      grid_rows: 3,
      grid_cols: 3,
      resolution: 10,
      cell_states: Uint8Array.from(states),
    },
  }
}

describe('simulación de AOI', () => {
  it('usa el polígono cerrado, excluye NODATA y promedia solo los nodos visibles de cada radar', () => {
    const west = radar('A', [70, 200, 10], [
      VISIBLE, SHADOW, VISIBLE, VISIBLE, NODATA, SHADOW, VISIBLE, VISIBLE, VISIBLE,
    ])
    const east = radar('B', [150, 200, 10], [
      SHADOW, VISIBLE, SHADOW, VISIBLE, NODATA, VISIBLE, VISIBLE, VISIBLE, VISIBLE,
    ])
    const radars = [west, east]
    const { rows, counts, total } = simulateArea(terrain, radars, polygon, config)
    expect(total).toBe(5)
    expect(counts).toEqual({ A: 3, B: 3 })
    expect(rows.map(({ time_h, radar }) => [time_h, radar])).toEqual([
      [0, 'A'], [0, 'B'], [1, 'A'], [1, 'B'], [2, 'A'], [2, 'B'], [2.5, 'A'], [2.5, 'B'],
    ])

    for (const [radarIndex, nodes] of [[0, [0, 2, 3]], [1, [1, 3, 5]]] as const) {
      const independent = nodes.map(index => simulateCell(terrain, [radars[radarIndex]!], index, config))
      for (const [timeIndex, row] of rows.filter(row => row.radar === radars[radarIndex]!.id).entries()) {
        expect(row.state).toBe(VISIBLE)
        const displacement = independent.reduce((sum, cells) => sum + cells[timeIndex]!.los_mm!, 0) / nodes.length
        expect(row.los_mm).toBeCloseTo(displacement, 12)
        if (timeIndex === 0) {
          expect(row.velocity_mm_hr).toBeNull()
        } else {
          const velocity = independent.reduce((sum, cells) => sum + cells[timeIndex]!.velocity_mm_hr!, 0) / nodes.length
          expect(row.velocity_mm_hr).toBeCloseTo(velocity, 12)
        }
      }
    }
    expect(rows[6]!.los_mm).toBeGreaterThan(0)
    expect(rows[7]!.los_mm).toBeLessThan(0)
  })

  it('conserva una causa sin cobertura común y usa UNKNOWN_RAY con motivos mixtos', () => {
    const shadowed = radar('S', [70, 200, 10], [
      SHADOW, SHADOW, SHADOW, SHADOW, NODATA, SHADOW, VISIBLE, VISIBLE, VISIBLE,
    ])
    const mixed = radar('M', [150, 200, 10], [
      OUT_OF_RANGE, SHADOW, SHADOW, SHADOW, NODATA, SHADOW, VISIBLE, VISIBLE, VISIBLE,
    ])
    const { rows, counts } = simulateArea(terrain, [shadowed, mixed], polygon, config)
    expect(counts).toEqual({ S: 0, M: 0 })
    for (const row of rows) {
      expect(row).toMatchObject({
        state: row.radar === 'S' ? SHADOW : UNKNOWN_RAY, los_mm: null, velocity_mm_hr: null,
      })
    }
  })

  it('rechaza una cobertura ajena y conserva el error del helper para un AOI fuera del terreno', () => {
    const source = radar('A', [70, 200, 10], [
      VISIBLE, VISIBLE, VISIBLE, VISIBLE, NODATA, VISIBLE, VISIBLE, VISIBLE, VISIBLE,
    ])
    expect(() => simulateArea(terrain, [{ ...source, terrain_id: 'otro' }], polygon, config)).toThrow(/otro terreno/)
    const outside = { vertices: polygon.vertices.map(({ x, y }) => ({ x: x + 1000, y })) }
    expect(() => simulateArea(terrain, [source], outside, config)).toThrow(/does not overlap/)
  })
})

describe('distribución espacial', () => {
  const relief = { ...terrain, grid: [[0, 2, 4], [6, 8, 10], [12, 14, 16]] }
  const full = { vertices: [
    { x: 100, y: 200 }, { x: 120, y: 200 }, { x: 120, y: 220 }, { x: 100, y: 220 },
  ] }
  const source = radar('A', [70, 200, 10], Array(9).fill(VISIBLE))
  const motion = { ...config, final_enu_mm: [10, 0, 0] } as const

  it('pondera el campo interior y mantiene los ceros visibles del borde en la media', () => {
    const { field, rows, counts } = simulateArea(relief, [source], full, motion, 'interior')
    expect([...field.weights]).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0])
    expect(field.peakMm).toBe(10)
    expect(field.factors).toEqual([0, 0.4 ** 2, 0.8 ** 2, 1])
    expect(counts).toEqual({ A: 9 })
    expect(rows[3]!.los_mm).toBeCloseTo(simulateCell(relief, [source], 4, motion)[3]!.los_mm! / 9, 12)
    expect(() => simulateArea(relief, [source], polygon, motion, 'interior')).toThrow(/separado del borde/)
  })

  it('no convierte el redondeo de un borde diagonal en un nodo interior', () => {
    const triangle = { vertices: [{ x: 100, y: 200 }, { x: 110, y: 200 }, { x: 100, y: 210 }] }
    expect(() => simulateArea(relief, [source], triangle, motion, 'interior')).toThrow(/separado del borde/)
  })

  it('normaliza por cota sobre nodos válidos y deja -1 fuera del AOI', () => {
    const { field, rows, counts } = simulateArea(relief, [source], polygon, motion, 'cota')
    expect([...field.weights]).toEqual([1, Math.fround(0.8), Math.fround(0.6), Math.fround(0.4),
      Math.fround(0.2), 0, -1, -1, -1])
    const weighted = [0, 1, 2, 3, 4, 5].reduce((sum, index) => (
      sum + simulateCell(relief, [source], index, motion)[3]!.los_mm! * field.weights[index]!
    ), 0) / 6
    expect(counts).toEqual({ A: 6 })
    expect(rows[3]!.los_mm).toBeCloseTo(weighted, 12)
    const flat = { ...relief, grid: relief.grid.map(row => row.map(() => 2)) }
    expect(() => simulateArea(flat, [source], full, motion, 'cota')).toThrow(/cotas distintas/)
  })
})

describe('mecanismo y activación', () => {
  const relief = { ...terrain, grid: [[0, 2, 4], [6, 8, 10], [12, 14, 16]] }
  const source = radar('A', [70, 200, 10], Array(9).fill(VISIBLE))
  const motion = { profile: 'progresivo', duration_hr: 2.5, step_min: 30, final_enu_mm: [10, 0, 0] } as const

  it('conserva el resultado sin retardo y mantiene los nodos inactivos en el denominador', () => {
    const baseline = simulateArea(relief, [source], polygon, motion)
    const explicit = simulateArea(relief, [source], polygon, motion, 'uniforme',
      { mechanism: 'libre', delayHours: 0, origin: 'bajo' })
    expect(explicit.rows).toEqual(baseline.rows)
    const delayed = simulateArea(relief, [source], polygon, motion, 'uniforme',
      { mechanism: 'libre', delayHours: 1, origin: 'alto' })
    expect([...delayed.field.onset]).toEqual([1, 1, 1, 0.5, 0.5, 0, -1, -1, -1])
    expect(delayed.counts).toEqual({ A: 6 })
    const originSeries = simulateCell(relief, [source], 5, motion)
    expect(delayed.rows[1]!.los_mm).toBeCloseTo(originSeries[1]!.los_mm! / 6, 12)
    expect(delayed.rows[1]!.velocity_mm_hr).toBeCloseTo(delayed.rows[1]!.los_mm! / 0.5, 12)
    expect(delayed.rows[5]!.los_mm).toBeCloseTo(baseline.rows[5]!.los_mm!, 12)
    expect(delayed.field.factors).toEqual(baseline.field.factors)
  })

  it('distingue mecanismos y conserva la amplitud final de los nodos uniformes', () => {
    const signatures = new Set<string>()
    for (const mechanism of ['libre', 'planar', 'cuna', 'circular', 'volcamiento', 'bloques'] as const) {
      const { field } = simulateArea(relief, [source], polygon, motion, 'uniforme',
        { mechanism, delayHours: 0, origin: 'interior' })
      expect(field.mechanism).toBe(mechanism)
      for (let index = 0; index < 6; index++) {
        const enu = field.vectors.slice(index * 3, index * 3 + 3)
        expect(Math.hypot(...enu)).toBeCloseTo(10, 12)
      }
      signatures.add([...field.vectors].map(value => value.toFixed(8)).join(','))
    }
    expect(signatures.size).toBe(6)
  })

  it('activa desde el centro o pie y rechaza un retardo igual a la duración', () => {
    const low = simulateArea(relief, [source], polygon, motion, 'uniforme',
      { mechanism: 'planar', delayHours: 1.2, origin: 'bajo' })
    const interior = simulateArea(relief, [source], polygon, motion, 'uniforme',
      { mechanism: 'planar', delayHours: 1.2, origin: 'interior' })
    expect(low.field.onset[0]).toBe(0)
    expect(low.field.onset[5]).toBe(1.2)
    expect(interior.field.onset[1]).toBe(0)
    expect(interior.field.onset[0]).toBe(1.2)
    expect(() => simulateArea(relief, [source], polygon, motion, 'uniforme',
      { mechanism: 'planar', delayHours: motion.duration_hr, origin: 'alto' })).toThrow(/menor que la duración/)
  })
})
