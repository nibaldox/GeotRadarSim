import { describe, expect, it } from 'vitest'
import { DEFAULT, rupture } from './rupture'

const setup = { H: 19.62, B: 4, D: 2, W: 5, rho: 2500, v0: 3 }

describe('ruptura sintética de banco', () => {
  it('propaga la grieta de corona a base sin mover el bloque', () => {
    expect(rupture(setup, 0, 0)).toMatchObject({ phase: 'fracture', depth: 0, gap: 0, y: -2, z: 19.62 })
    expect(rupture(setup, 3, 0)).toMatchObject({ depth: 0.625, gap: 0, vy: 0 })
    expect(rupture(setup, 6, 0)).toMatchObject({ depth: 2, gap: 0, vy: 0 })
    expect(rupture(setup, 9, 0)).toMatchObject({ depth: 3.375, gap: 0, vy: 0 })
    expect(rupture(setup, 12, 0)).toMatchObject({ phase: 'slide', depth: 4, gap: 0, vy: 0 })
  })

  it('abre la grieta y conserva el apoyo hasta que la cara trasera llega al frente', () => {
    const halfway = rupture(setup, 15, 0)
    expect(halfway).toMatchObject({ phase: 'slide', depth: 4, gap: 1, y: -1, z: 19.62, vz: 0 })
    expect(halfway.vy).toBeCloseTo(3 / 21600, 14)
    const before = rupture(setup, 17.999, 0)
    expect(before.y).toBeLessThan(0)
    expect(before.y).toBeCloseTo(0, 6)
    expect(before.vy).toBeCloseTo(0, 6)
    expect(rupture(setup, 18, 0)).toMatchObject({ phase: 'flight', gap: 2, y: 0, z: 19.62, vy: 3, vz: 0 })
  })

  it('sigue una parábola hasta el contacto y conserva la posición en reposo', () => {
    const midway = rupture(setup, 18, 1)
    expect(midway).toMatchObject({ phase: 'flight', flight: 2, gap: 5, y: 3, vy: 3, vz: -9.81 })
    expect(midway.z).toBeCloseTo(14.715, 12)
    const before = rupture(setup, 18, 2 - 1e-8)
    expect(before.phase).toBe('flight')
    expect(before.z).toBeGreaterThan(0)
    expect(before.vz).toBeCloseTo(-19.62, 6)
    const impact = rupture(setup, 18, 2)
    expect(impact).toMatchObject({ phase: 'rest', y: 6, gap: 8, z: 0, vy: 0, vz: 0 })
    expect(rupture(setup, 18, 90)).toEqual({ ...impact, sec: 90 })
  })

  it('conserva masa y volumen y contabiliza la ocupación retirada y añadida', () => {
    for (const [hour, sec, changed] of [[0, 0, 0], [15, 0, 20], [18, 0, 40], [18, 1, 40], [18, 2, 40]] as const) {
      expect(rupture(setup, hour, sec)).toMatchObject({ volume: 40, mass: 100000, cut: changed, fill: changed })
    }
    expect(rupture(DEFAULT, 0, 0)).toMatchObject({ volume: 288, mass: 748800 })
  })

  it('conserva energía en vuelo y disipa la cinética del impacto', () => {
    const launch = rupture(setup, 18, 0)
    const launchPotential = 981000 * 21.62
    expect(launch.potential).toBeCloseTo(launchPotential, 6)
    expect(launch.kinetic).toBe(450000)
    const initialEnergy = launchPotential + 450000
    for (const sec of [0.13, 0.5, 1, 1.99]) {
      const s = rupture(setup, 18, sec)
      expect(s.potential + s.kinetic).toBeCloseTo(initialEnergy, 6)
      expect(s.lost).toBe(0)
    }
    const rest = rupture(setup, 18, 2)
    expect(rest.potential).toBe(1962000)
    expect(rest.kinetic).toBe(0)
    expect(rest.lost).toBeCloseTo(19697220, 6)
    expect(rest.potential + rest.lost).toBeCloseTo(initialEnergy, 6)
  })

  it.each([[-1, 0], [19, 0], [12, 1], [18, -1], [NaN, 0], [18, Infinity]])(
    'rechaza reloj inconsistente (%s h, %s s)', (hour, sec) => {
      expect(() => rupture(setup, hour, sec)).toThrow(RangeError)
    },
  )

  it.each([{ H: 0 }, { B: NaN }, { D: -1 }, { W: Infinity }, { rho: Number.MAX_VALUE }, { v0: Number.MIN_VALUE }])(
    'rechaza parámetros fuera del dominio numérico %o', (override) => {
      expect(() => rupture({ ...setup, ...override }, 0, 0)).toThrow(RangeError)
    },
  )
})
