import { describe, expect, it } from 'vitest'
import type { Bench } from './bench'
import type { Zone } from './pitBlock'
import { FLOW_DEFAULT, flowContact, flowFrame, flowImpact, runFlow } from './pitFlow'
import { rockDiameter } from './rocks'

function bench(grid = Array.from({ length: 21 }, () => Array<number>(21).fill(0)), r = 5): Bench {
  return { grid, resolution: r, bounds: { min_x: 0, min_y: 0 }, radar: [0, 0, 5], base: [0, 0, 0],
    coverage: { grid_rows: grid.length, grid_cols: grid[0]!.length, cell_states: new Uint8Array() } }
}
function zone(b: Bench, depth = 1): Zone {
  const r = b.resolution
  const face = { x: 4 * r, y: 5 * r, z: 0, slope: 0, aspect: 90, rmse: 0 }
  const cells = [5, 6, 7].map((row, index) => ({ i: row * b.coverage.grid_cols + 4, x: 4 * r, y: row * r,
    z: 0, base: -depth * index, thickness: depth * index }))
  return { face, polygon: [], checks: [], area: 3 * r ** 2, volume: 3 * r ** 2 * depth, cells }
}
const sphere = { a: 0.2, b: 0.2, c: 0.2, angle: 0 }

describe('Flujo sintético del rajo', () => {
  it('selecciona celdas por espesor y conserva volumen y masa con multiplicidad común', () => {
    const b = bench()
    const z = zone(b)
    const items = runFlow(b, z, FLOW_DEFAULT).frames[0]!.items
    expect(items.filter(item => item.source === z.cells[0]!.i)).toHaveLength(0)
    expect(items.filter(item => item.source === z.cells[1]!.i)).toHaveLength(11)
    expect(items.filter(item => item.source === z.cells[2]!.i)).toHaveLength(21)
    expect(items.reduce((sum, item) => sum + item.volume, 0)).toBe(z.volume)
    expect(items.reduce((sum, item) => sum + item.mass, 0)).toBeCloseTo(FLOW_DEFAULT.density * z.volume, 9)
    items.forEach((item, i) => {
      expect(item.d).toBe(rockDiameter((i + 0.5) / FLOW_DEFAULT.count, FLOW_DEFAULT.size, FLOW_DEFAULT.spread))
      const volume = 4 * Math.PI * item.a * item.b * item.c / 3
      expect(item.volume).toBeCloseTo(volume * item.multiplicity, 10)
      expect(item.inertia).toBeCloseTo(FLOW_DEFAULT.density * volume * (item.a ** 2 + item.c ** 2) / 5, 9)
    })
  })

  it('ubica el contacto sobre los triángulos SE–NO y sobre la arista de una cresta', () => {
    const facet = bench([[0, 0], [0, 2]], 1)
    const flat = flowContact(facet, { ...sphere, x: 0.25, y: 0.25 }, 90)!
    expect(flat.z).toBeCloseTo(0.2, 12)
    const slope = flowContact(facet, { ...sphere, x: 0.5, y: 0.5 }, 90)!
    expect(slope.z).toBeCloseTo(0.6, 12)
    expect(slope.normal).toEqual([-2 / 3, -2 / 3, 1 / 3])
    const ridge = flowContact(bench([[0, 2], [2, 0]], 1), { ...sphere, x: 0.5, y: 0.5 }, 37)!
    expect(ridge.z).toBeCloseTo(2.2, 12)
    expect(ridge.normal[2]).toBeCloseTo(1, 12)
    expect(flowContact(bench([[0, NaN], [0, 2]], 1), { ...sphere, x: 0.5, y: 0.5 }, 90)).toBeNull()
  })

  it('cambia la altura de apoyo con el giro y transfiere impulso a la rotación', () => {
    const b = bench()
    const horizontal = { ...sphere, x: 40, y: 40, a: 1, c: 0.3 }
    const upright = { ...horizontal, angle: Math.PI / 2 }
    expect(flowContact(b, horizontal, 90)!.z).toBeCloseTo(0.3, 12)
    expect(flowContact(b, upright, 90)!.z).toBeCloseTo(1, 12)
    const bounce = flowImpact([4, 0, -2], 0, 2, 0.032, [0, -1, 0],
      { normal: [0, 0, 1], arm: [0, 0, -0.2] }, 0.5, 0.4)
    expect(bounce.v[2]).toBeCloseTo(1, 12)
    expect(bounce.v[0]).toBeLessThan(4)
    expect(bounce.omega).toBeLessThan(0)
    expect(bounce.impulse).toBeCloseTo(6, 12)
  })

  it('conserva el balance en excavación y depósito y realimenta contactos posteriores', () => {
    const b = bench()
    const z = zone(b, 2)
    const independent = runFlow(b, z, { ...FLOW_DEFAULT, feedback: false })
    const coupled = runFlow(b, z, FLOW_DEFAULT)
    expect(coupled.frames).toHaveLength(151)
    expect(coupled.frames[150]!.time).toBe(30)
    expect(coupled.frames[0]).toEqual(independent.frames[0])
    expect(coupled.frames[150]).not.toEqual(independent.frames[150])
    const initial = flowFrame(b, z, FLOW_DEFAULT, coupled.frames[0]!)
    expect(initial.grid[7]![4]).toBe(-4)
    expect(initial.removed).toBe(z.volume)
    expect(initial.placed).toBe(0)
    expect(b.grid[7]![4]).toBe(0)
    for (const sample of coupled.frames) {
      const frame = flowFrame(b, z, FLOW_DEFAULT, sample)
      for (const item of sample.items.filter(item => item.state === 'flight')) {
        const support = flowContact({ ...b, grid: frame.grid }, item, z.face.aspect)
        expect(item.z + 1e-7).toBeGreaterThanOrEqual(support?.z ?? -Infinity)
      }
    }
    for (const run of [coupled, independent]) {
      const sample = run.frames[150]!
      const frame = flowFrame(b, z, FLOW_DEFAULT, sample)
      expect(frame.placed).toBeGreaterThan(0)
      const apparentInMotion = sample.items.filter(item => item.state === 'flight')
        .reduce((sum, item) => sum + item.volume * (1 + FLOW_DEFAULT.swell / 100), 0)
      expect(frame.placed + frame.exported + apparentInMotion).toBeCloseTo(z.volume * 1.25, 8)
      const net = frame.delta.reduce((sum, height) => sum + height * b.resolution ** 2, 0)
      expect(net).toBeCloseTo(frame.placed - frame.removed, 8)
    }
    expect(runFlow(b, z, FLOW_DEFAULT)).toEqual(coupled)
  })

  it('amplía la huella de un volumen grande con un kernel cónico conservativo', () => {
    const b = bench()
    const z = zone(b)
    const shape = runFlow(b, z, FLOW_DEFAULT).frames[0]!.items[0]!
    const frame = flowFrame(b, z, FLOW_DEFAULT, { time: 30, items: [
      { ...shape, x: 50, y: 50, volume: 50000, state: 'rest' },
    ] })
    expect(frame.placed).toBe(62500)
    expect(frame.delta.filter(height => height > 0).length).toBeGreaterThan(100)
    expect(frame.grid[10]![10]).toBeLessThan(30)
    expect(frame.delta.reduce((sum, height) => sum + height * b.resolution ** 2, 0)).toBeCloseTo(62500 - z.volume, 8)
  })
})
