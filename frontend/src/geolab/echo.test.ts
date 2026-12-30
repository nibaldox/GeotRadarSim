import { describe, expect, it } from 'vitest'
import type { Bench } from './bench'
import { acquire, ECHO_DEFAULT, type EchoConfig } from './echo'
import type { Zone } from './pitBlock'
import { FLOW_DEFAULT, type FlowRun, type Parcel } from './pitFlow'

const config: EchoConfig = {
  ...ECHO_DEFAULT, precursor: 0, damage: 0, noise: 0, cadence: 1, sectors: 1,
}
const bench: Bench = {
  grid: Array.from({ length: 7 }, () => Array<number>(7).fill(0)),
  bounds: { min_x: 0, min_y: 0 }, resolution: 1, radar: [0, 3, 5], base: [0, 0, 0],
  coverage: { grid_cols: 7, grid_rows: 7, cell_states: new Uint8Array(49) },
}
const zone: Zone = {
  cells: [], polygon: [], volume: 0, area: 0, checks: [],
  face: { x: 3, y: 3, z: 0, slope: 0, aspect: 90, rmse: 0 },
}
const parcel = (overrides: Partial<Parcel> = {}): Parcel => ({
  id: 0, source: 25, d: 1, volume: 1, mass: 2600, multiplicity: 1,
  a: 0.5, b: 0.5, c: 0.5, inertia: 1, angle: 0, omega: 0, hits: 0,
  x: 4, y: 3, z: 5, vx: 0, vy: 0, vz: 0, state: 'flight', ...overrides,
})

function capture(run: FlowRun, settings: Partial<EchoConfig> = {}, terrain = bench) {
  return acquire(terrain, zone, FLOW_DEFAULT, run, { ...config, ...settings })
}

describe('adquisición radar sintética sobre dispersores materiales', () => {
  it('preserva identidad y ordena por tiempo real de sector con interpolación fraccional', () => {
    const items = [
      parcel({ id: 0, x: 2, y: 4 }), parcel({ id: 1, x: 4, y: 2 }),
      parcel({ id: 2, x: 4, y: 4 }), parcel({ id: 3, x: 2, y: 2 }),
    ]
    const rows = capture({ frames: [
      { time: 0, items }, { time: 1, items: items.map(a => ({ ...a, x: a.x + 0.5 })) },
    ] }, { sectors: 4 })
    expect(rows).toHaveLength(240)
    expect(rows.slice(0, 4).map(({ id, sector, time }) => [id, sector, time]))
      .toEqual([[2, 0, 0], [1, 1, 0.25], [3, 2, 0.5], [0, 3, 0.75]])
    expect(rows.filter(r => r.scan === 30).map(r => r.x)).toEqual([4, 4.125, 2.25, 2.375])
    expect(rows[rows.length - 1]?.time).toBe(59.75)
  })

  it('usa alcance positivo al alejarse y envuelve el incremento a media longitud de onda', () => {
    const rows = capture({ frames: [{ time: 0, items: [parcel()] }] }, { precursor: 150, wavelength: 8 })
    expect(rows[0]).toMatchObject({ x: 3.85, phase: 0, i: 1, q: 0, status: 'reference', trueStep: null })
    const row = rows[29]!
    const trueStep = 150 * (29 ** 2 - 28 ** 2) / 30 ** 2
    expect(row.x).toBeCloseTo(4 + (29 ** 2 / 30 ** 2 - 1) * 0.15, 12)
    expect(row.trueStep).toBeCloseTo(trueStep, 10)
    expect(row.cycles).toBe(2)
    expect(row.wrapped).toBeCloseTo((trueStep - 2 * 4) * Math.PI / 2, 9)
    expect(row.measuredMm).toBeCloseTo(trueStep - 2 * 4, 10)
    expect(row.velocity).toBeCloseTo((trueStep - 2 * 4) * 3600, 7)
    expect(rows[30]?.truthMm).toBeCloseTo(150, 10)
  })

  it('normaliza ambos extremos del intervalo de fase a −π', () => {
    const distance = 3 / 1024
    const rows = capture({ frames: [
      { time: 0, items: [parcel()] },
      { time: 1, items: [parcel({ x: 4 + distance })] },
      { time: 2, items: [parcel()] },
    ] }, { wavelength: 4 * 1000 * distance })
    expect(rows[31]).toMatchObject({ wrapped: -Math.PI, measuredMm: -1000 * distance, cycles: 1 })
    expect(rows[32]).toMatchObject({ wrapped: -Math.PI, measuredMm: -1000 * distance, cycles: 0 })
  })

  it('conserva I/Q bajo umbral y agrega ruido reproducible sin alterar la verdad', () => {
    const run = { frames: [
      { time: 0, items: [parcel({ vx: 12, hits: 4 })] },
      { time: 1, items: [parcel({ vx: 0, hits: 4 })] },
    ] }
    const settings = { noise: 0.05, threshold: 0.3 }
    const rows = capture(run, settings)
    expect(rows).toEqual(capture(run, settings))
    expect(rows[3]?.q).not.toBe(capture(run, { ...settings, seed: 43 })[3]?.q)
    expect(rows[30]).toMatchObject({ status: 'low', measuredMm: null, trueStep: 0, visible: true })
    expect(rows[30]?.coherence).toBeCloseTo(Math.exp(-2.6), 12)
    expect(rows[30]?.i).not.toBeNull()
    expect(rows[31]).toMatchObject({ status: 'gap', measuredMm: null, trueStep: 0 })
    expect(rows[32]?.status).toBe('ok')
    const damaged = capture(run, { noise: 0, damage: 1 })
    expect(damaged[10]!.coherence).toBeGreaterThan(damaged[20]!.coherence!)
  })

  it('bloquea blancos con relieve, enterrados, sin malla o fuera del ensayo', () => {
    const run = { frames: [
      { time: 0, items: [parcel()] },
      { time: 1, items: [parcel({ z: -1 })] },
      { time: 2, items: [parcel()] },
      { time: 3, items: [parcel({ state: 'out', x: 8 })] },
    ] }
    const rows = capture(run)
    expect(rows[31]).toMatchObject({ status: 'shadow', visible: false, i: null, phase: null, measuredMm: null })
    expect(rows[31]?.trueStep).toBeGreaterThan(0)
    expect(rows[32]).toMatchObject({ status: 'gap', measuredMm: null })
    expect(rows[33]).toMatchObject({ status: 'out', q: null, visible: false, measuredMm: null })
    for (const barrier of [6, NaN]) {
      const grid = bench.grid.map(row => row.map((v, i) => i === 2 ? barrier : v))
      expect(capture(run, {}, { ...bench, grid })[0]).toMatchObject({ status: 'shadow', coherence: null })
    }
  })

  it('rechaza controles inválidos y admite zonas sin material', () => {
    const run = { frames: [{ time: 0, items: [] }] }
    expect(capture(run)).toEqual([])
    expect(() => capture(run, { cadence: 0 })).toThrow(RangeError)
    expect(() => capture(run, { wavelength: NaN })).toThrow(RangeError)
  })
})
