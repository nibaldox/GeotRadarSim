import { describe, expect, it } from 'vitest'
import { BASE, cascade } from './cascade'

const gravity = 9.81
const flight = Math.sqrt(30 / gravity)

describe('cascada sintética de banco', () => {
  it('define tres prismas adyacentes y reutiliza el avance de corona', () => {
    expect(cascade(BASE, -18).map(b => [b.id, b.x, b.y, b.z, b.volume])).toEqual([
      ['A', 0, -2, 15, 96], ['B', -4, -2, 15, 96], ['C', 4, -2, 15, 96],
    ])
    expect(cascade(BASE, -12)[0]).toMatchObject({ phase: 'crack', depth: 3, y: -2, vy: 0 })
    expect(cascade(BASE, -6)[0]).toMatchObject({ phase: 'slide', depth: 6, y: -2, vy: 0 })
    expect(cascade(BASE, -3)[0]?.y).toBeCloseTo(0, 14)
    expect(cascade(BASE, -Number.EPSILON)[0]).toMatchObject({ phase: 'slide', hits: 0 })
    expect(cascade(BASE, 0).map(b => b.phase)).toEqual(['air', 'wait', 'wait'])
  })

  it('libera B tras el descenso de A y C tras la espera prescrita', () => {
    const config = { ...BASE, trigger: 6, delay: .3, spread: 2 }
    const trigger = Math.sqrt(12 / gravity)
    const releaseC = trigger + .3
    expect(cascade(config, trigger - 1e-8)[1]).toMatchObject({ phase: 'wait', y: 2, z: 15, vx: 0, vy: 0 })
    const [a, b] = cascade(config, trigger)
    expect(a?.z).toBeCloseTo(9, 12)
    expect(b).toMatchObject({ phase: 'air', y: 2, z: 15, release: trigger, vx: -2, vy: 3 })
    expect(cascade(config, releaseC - 1e-8)[2]?.phase).toBe('wait')
    expect(cascade(config, releaseC)[2]).toMatchObject({ phase: 'air', y: 2, z: 15, release: releaseC, vx: 2, vy: 3 })
    expect(cascade(config, releaseC + .1)[2]?.x).toBeCloseTo(4.2, 12)
  })

  it('sigue la parábola y registra contactos exactos sin penetrar el piso', () => {
    const [mid] = cascade(BASE, .6)
    expect(mid?.z).toBeCloseTo(15 - gravity * .6 ** 2 / 2, 12)
    expect(mid?.y).toBeCloseTo(3.8, 12)
    expect(mid?.vz).toBeCloseTo(-gravity * .6, 12)
    const [first] = cascade(BASE, flight)
    expect(first).toMatchObject({ phase: 'bounce', hits: 1, z: 0, vy: 0 })
    expect(first?.vz).toBeCloseTo(BASE.e * gravity * flight, 12)
    const [second] = cascade(BASE, flight + 2 * BASE.e * flight + 1e-9)
    expect(second?.hits).toBe(2)
    expect(second?.path.every(([, , z]) => z >= 3)).toBe(true)
    expect(second?.path.filter(([, , z]) => z === 3)).toHaveLength(2)
    expect(second?.path[0]).toEqual([0, -2, 18])
    expect(second?.path[1]).toEqual([0, 2, 18])
    const [rest] = cascade(BASE, 14)
    expect(rest?.hits).toBe(5)
    const contacts = rest?.path.flatMap(([, , z], i) => z === 3 ? [i] : []) ?? []
    expect(contacts).toHaveLength(5)
    for (const [i, contact] of contacts.entries()) {
      if (i > 0) expect(contact - contacts[i - 1]!).toBeGreaterThan(1)
    }
  })

  it('aplica impulso tangencial en las dos direcciones y desacelera sin revertir', () => {
    const c = { ...BASE, e: 0, mu: .1, speed: 4, spread: 2 }
    const release = Math.sqrt(2 * c.trigger / gravity)
    const t = release + flight
    const [before, contact, later, final] = [t - 1e-9, t, t + .5, 14].map(time => cascade(c, time)[1]!)
    const speed = Math.hypot(2, 4)
    const remaining = speed - c.mu * gravity * flight
    expect(before?.phase).toBe('air')
    expect(contact).toMatchObject({ phase: 'skid', hits: 1, z: 0, vz: 0 })
    expect(Math.hypot(contact!.vx, contact!.vy)).toBeCloseTo(remaining, 12)
    expect(contact!.vx / contact!.vy).toBeCloseTo(-.5, 12)
    expect(Math.hypot(later!.vx, later!.vy)).toBeCloseTo(remaining - c.mu * gravity * .5, 12)
    expect(final).toMatchObject({ phase: 'rest', z: 0, vy: 0, vz: 0 })
    const reach = remaining ** 2 / (2 * c.mu * gravity)
    expect(final!.x).toBeCloseTo(-4 - 2 * (flight + reach / speed), 12)
    expect(final!.y).toBeCloseTo(2 + 4 * (flight + reach / speed), 12)
  })

  it('apaga restitución menor a 0,2 m/s y conserva volumen y posición en reposo', () => {
    const c = { ...BASE, e: .01 }
    expect(cascade(c, flight)[0]).toMatchObject({ phase: 'rest', hits: 1, vz: 0 })
    expect(cascade(c, 14)[0]).toEqual(cascade(c, flight)[0])
    for (const t of [-18, -4, 0, 1, 2, 5, 14]) {
      expect(cascade(c, t).map(b => b.volume)).toEqual([96, 96, 96])
    }
  })

  it('mantiene el depósito dentro del dominio en los extremos de los controles', () => {
    for (const width of [3, 5]) for (const trigger of [1, 6]) for (const delay of [.3, 1.2])
      for (const e of [0, .2, .35, .5]) for (const mu of [.1, .65]) for (const spread of [0, 2]) for (const speed of [2, 4]) {
        for (const b of cascade({ width, trigger, delay, e, mu, spread, speed }, 14)) {
          expect(b.phase).toBe('rest')
          expect(Math.abs(b.x) + width / 2).toBeLessThanOrEqual(20)
          expect(b.y + 2).toBeLessThanOrEqual(32)
          expect(b.y - 2).toBeGreaterThanOrEqual(0)
        }
      }
  })

  it('rechaza parámetros no finitos y fuera de la envolvente y relojes inválidos', () => {
    for (const config of [{ width: NaN }, { delay: 0 }, { trigger: 15 }, { e: 1 }, { spread: -1 }, { mu: 0 }, { speed: Infinity }]) {
      expect(() => cascade({ ...BASE, ...config }, 0)).toThrow(RangeError)
    }
    for (const time of [-19, 15, Infinity, NaN]) expect(() => cascade(BASE, time)).toThrow(RangeError)
  })
})
