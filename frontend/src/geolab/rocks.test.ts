import { describe, expect, it } from 'vitest'
import { ROCK_DEFAULT, rockBounce, rockContact, rockDiameter, rockPair, rockSurfaceVelocity, runRocks } from './rocks'

describe('Caída sintética de esferas', () => {
  const run = runRocks(ROCK_DEFAULT)

  it('preserva esferas, masa compacta y fotogramas deterministas sin referencias mutables compartidas', () => {
    expect(run.frames).toHaveLength(201)
    const initial = run.frames[0]!
    const last = run.frames[200]!
    expect(initial.time).toBe(0)
    expect(last.time).toBe(20)
    expect(initial.rocks).toHaveLength(ROCK_DEFAULT.count)
    for (const [i, rock] of initial.rocks.entries()) {
      expect(rock.id).toBe(i)
      expect(rock.d).toBeGreaterThanOrEqual(0.25)
      expect(rock.d).toBeLessThanOrEqual(1.5)
      expect(rock.mass).toBeCloseTo(ROCK_DEFAULT.density * Math.PI * rock.d ** 3 / 6, 10)
      expect(last.rocks[i]!.mass).toBe(rock.mass)
      expect(last.rocks[i]).not.toBe(rock)
    }
    expect(runRocks(ROCK_DEFAULT)).toEqual(run)
    expect(rockDiameter(0, 0.4, 4)).toBe(0.25)
    expect(rockDiameter(1, 0.4, 4)).toBe(1.5)
    expect(rockDiameter(0.5, 0.7, 2)).toBeCloseTo(0.629708675841, 8)
  })

  it('integra gravedad tridimensional durante el primer tramo libre', () => {
    const a = run.frames[0]!.rocks[0]!
    const b = run.frames[1]!.rocks[0]!
    expect(a.state).toBe('flight')
    expect(b.state).toBe('flight')
    expect(b.x).toBeCloseTo(a.x + 0.1 * a.vx, 10)
    expect(b.y).toBeCloseTo(a.y + 0.1 * a.vy, 10)
    expect(b.z).toBeCloseTo(a.z + 0.1 * a.vz - 0.5 * 9.81 * 0.1 ** 2, 10)
    expect(b.vz).toBeCloseTo(a.vz - 0.981, 10)
  })

  it('calcula separación perpendicular, rebote, fricción y un impulso de masas distintas', () => {
    const contact = rockContact(14, 0.5, 6)!
    expect(contact.z).toBeCloseTo(30 + Math.hypot(1.5, 1) * 0.5, 10)
    expect(rockContact(21, 0.5, 6)).toEqual({ z: 24.5, normal: [0, 0, 1], place: 'B1' })
    expect(rockBounce([3, 4, -10], [0, 0, 1], 0.4, 0.5)).toEqual([1.5, 2, 4])
    expect(rockSurfaceVelocity([2, 0, 0], [0, 0, 1], 0.5, 0.5)).toEqual([0, 0, 0])
    const pair = rockPair([3, 2, 0], [-1, 0, 0], 2, 6, [1, 0, 0], 0.5)
    expect(pair).toEqual({ a: [-1.5, 2, 0], b: [0.5, 0, 0], impulse: 9, lost: 9 })
  })

  it('registra contactos ordenados y retiene esferas en bancos con el escenario de referencia', () => {
    const terrain = run.hits.filter(hit => hit.other === null)
    const pairs = run.hits.filter(hit => hit.other !== null)
    expect(terrain.length).toBeGreaterThan(0)
    expect(pairs.length).toBeGreaterThan(0)
    for (const [index, hit] of run.hits.entries()) {
      expect(hit.time).toBeGreaterThanOrEqual(run.hits[index - 1]?.time ?? 0)
      expect(hit.after).toBeLessThanOrEqual(hit.before * ROCK_DEFAULT.restitution + 1e-9)
    }
    expect(run.frames[200]!.rocks.some(r => r.state === 'rest' && (r.place === 'B1' || r.place === 'B2'))).toBe(true)
    let penetration = 0
    for (const frame of run.frames) {
      const active = frame.rocks.filter(r => r.state !== 'waiting' && r.state !== 'out')
      for (const [index, a] of active.entries()) for (const b of active.slice(index + 1)) {
        const distance = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
        penetration = Math.max(penetration, (a.d + b.d) / 2 - distance)
      }
    }
    expect(penetration).toBeLessThan(0.001)
    expect(runRocks({ ...ROCK_DEFAULT, pairs: false }).hits.every(hit => hit.other === null)).toBe(true)
  })
})
