import { describe, expect, it } from 'vitest'
import { PIT_DEFAULT, zone, type Settings, type Zone } from './pitBlock'
import { demoPit, preset } from './pitChange'
import { DEFAULT_MATERIAL, simulate } from './slide'

const z: Zone = {
  polygon: [], cells: [], checks: [], area: 10, volume: 12,
  face: { x: 0, y: 0, z: 0, slope: 60, aspect: 180, rmse: 0 },
}
const c: Settings = { ...PIT_DEFAULT, j1: { strike: 90, dip: 30 } }
const m = { ...DEFAULT_MATERIAL, density: 2000, cohesion: 1, length: 40, retention: 60 }
const g = 9.81
const rad = Math.PI / 180

describe('Motor de movimiento sintético del rajo', () => {
  it('descompone peso y fuerzas usando la fricción del material', () => {
    const result = simulate(z, { ...c, friction: 50 }, m, 'planar', -1)
    const mass = 24000
    const weight = mass * g
    const normal = weight * Math.sqrt(3) / 2
    const drive = weight / 2
    const resistance = 1000 * 10 * 2 / Math.sqrt(3) + normal * Math.tan(15 * rad)
    expect(result).toMatchObject({ mass, weight, trend: 180, dip: 30, seconds: 0, x: 0, speed: 0, active: true })
    expect(result.normal).toBeCloseTo(normal)
    expect(result.drive).toBeCloseTo(drive)
    expect(result.resistance).toBeCloseTo(resistance)
    expect(result.acceleration).toBeCloseTo((drive - resistance) / mass)
  })

  it('revisa el afloramiento y mantiene en reposo una masa sin fuerza neta', () => {
    const opposite = { ...c, j1: { ...c.j1, strike: 270 } }
    const faceParallel = { ...c, j1: { ...c.j1, dip: 60 } }
    for (const settings of [opposite, faceParallel]) {
      expect(simulate(z, settings, m, 'planar', 100)).toMatchObject({ active: false, x: 0, endTime: 0 })
    }
    const equality = simulate(z, c, { ...m, cohesion: 0, phi: 30 }, 'planar', 100)
    expect(equality).toMatchObject({ active: false, x: 0, endTime: 0, acceleration: 0 })
    expect(equality.drive).toBeCloseTo(equality.resistance)
    expect(simulate({ ...z, volume: 0 }, c, m, 'planar', 100))
      .toMatchObject({ active: false, mass: 0, bulk: 0, bulkDensity: 0, seconds: 0 })
  })

  it('resuelve las componentes y el área equivalente de dos planos de contacto', () => {
    const settings = { ...c, j1: { strike: 45, dip: 45 }, j2: { strike: 135, dip: 45 } }
    const result = simulate(z, settings, m, 'wedge', 2)
    expect(result.active).toBe(true)
    expect(result.trend).toBeCloseTo(180)
    expect(result.dip).toBeCloseTo(Math.atan(1 / Math.sqrt(2)) / rad)
    expect(result.normal).toBeCloseTo(result.weight * 2 * Math.sqrt(2) / 3)
    expect(result.drive).toBeCloseTo(result.weight / Math.sqrt(3))
    expect(result.resistance).toBeCloseTo(1000 * 10 * Math.sqrt(2) + result.normal * Math.tan(15 * rad))
    expect(simulate(z, { ...settings, j2: settings.j1 }, m, 'wedge', 2).active).toBe(false)
    const lostContact = { ...settings, j1: { strike: 70, dip: 10 }, j2: { strike: 110, dip: 65 } }
    expect(simulate(z, lostContact, m, 'wedge', 2)).toMatchObject({ active: false, normal: 0 })
  })

  it('integra rampa, choque en el pie y frenado sin desplazamiento posterior', () => {
    const start = simulate(z, c, m, 'planar', 0)
    const slopeHalfTime = simulate(z, c, m, 'planar', start.impactTime / 2)
    const impact = simulate(z, c, m, 'planar', start.impactTime)
    const end = simulate(z, c, m, 'planar', start.endTime + 120)
    const braking = g * Math.tan(m.phi * rad)
    expect(slopeHalfTime.drop).toBeCloseTo(5)
    expect(slopeHalfTime.lostEnergy).toBe(0)
    expect(impact.x).toBeCloseTo(20 * Math.sqrt(3))
    expect(impact.drop).toBeCloseTo(20)
    expect(impact.speed).toBeCloseTo(start.impactSpeed * 0.6)
    expect(impact.lostEnergy).toBeCloseTo(0.5 * start.mass * start.impactSpeed ** 2 * (1 - 0.6 ** 2))
    expect(end).toMatchObject({ speed: 0, seconds: start.endTime, x: start.reach })
    expect(end.drop).toBeCloseTo(20)
    expect(end.x).toBeCloseTo(impact.x + impact.speed ** 2 / (2 * braking))
  })

  it.each([0, 100])('respeta la retención de %s por ciento', retention => {
    const material = { ...m, retention }
    const start = simulate(z, c, material, 'planar', 0)
    const impact = simulate(z, c, material, 'planar', start.impactTime)
    if (retention === 0) {
      expect(impact.speed).toBe(0)
      expect(impact.endTime).toBe(impact.impactTime)
      expect(impact.lostEnergy).toBeCloseTo(0.5 * impact.mass * impact.impactSpeed ** 2)
    } else {
      expect(impact.speed).toBe(impact.impactSpeed)
      expect(impact.lostEnergy).toBe(0)
      expect(impact.endTime).toBeGreaterThan(impact.impactTime)
    }
  })

  it('mantiene la masa al aumentar las piezas y el volumen aparente', () => {
    const material = { ...m, pieces: 4, swell: 50 }
    const start = simulate(z, c, material, 'planar', 0)
    const impact = simulate(z, c, material, 'planar', start.impactTime)
    const end = simulate(z, c, material, 'planar', start.endTime)
    expect(start).toMatchObject({ pieces: 1, bulk: 12 })
    expect(impact.pieces).toBeGreaterThan(1)
    expect(impact.pieces).toBeLessThan(end.pieces)
    expect(end).toMatchObject({ pieces: 4, bulk: 18, mass: start.mass })
    expect(end.bulkDensity * end.bulk).toBeCloseTo(end.mass)
    expect(simulate(z, c, { ...material, pieces: 1 }, 'planar', end.endTime).bulk).toBe(z.volume)
  })

  it('aplica el umbral de vuelco y conserva energía hasta la horizontal', () => {
    const threshold = Math.atan(1 / m.ratio) / rad
    expect(simulate(z, c, { ...m, tilt: threshold }, 'topple', 5)).toMatchObject({ active: false, omega: 0 })
    const edge = simulate(z, c, { ...m, tilt: threshold + 1e-5 }, 'topple', 1)
    const start = simulate(z, c, m, 'topple', 0)
    expect(edge.active).toBe(true)
    expect(edge.endTime).toBeGreaterThan(start.endTime)
    const middle = simulate(z, c, m, 'topple', start.endTime / 2)
    const end = simulate(z, c, m, 'topple', start.endTime + 1)
    const width = Math.cbrt(z.volume / m.ratio)
    const height = width * m.ratio
    const inertia = (width ** 2 + height ** 2) / 3
    const initialHeight = (height * Math.cos(m.tilt * rad) + width * Math.sin(m.tilt * rad)) / 2
    expect(middle.angle).toBeGreaterThan(start.angle)
    expect(middle.angle).toBeLessThan(90)
    expect(inertia * middle.omega ** 2 / 2).toBeCloseTo(g * middle.drop)
    expect(end).toMatchObject({ angle: 90, omega: 0, speed: 0, seconds: start.endTime })
    expect(end.drop).toBeCloseTo(initialHeight - width / 2)
    expect(end.lostEnergy).toBeCloseTo(start.mass * g * end.drop)
  })

  it('valida las propiedades de entrada y acepta fracciones físicas', () => {
    expect(() => simulate(z, c, { ...m, pieces: 3.5 }, 'planar', 0)).toThrow(RangeError)
    expect(() => simulate(z, c, { ...m, phi: 0 }, 'planar', 0)).toThrow(RangeError)
    expect(() => simulate(z, c, m, 'planar', Infinity)).toThrow(RangeError)
    expect(simulate(z, c, { ...m, retention: 22.5, phi: 15.5 }, 'planar', 0).active).toBe(true)
  })

  it('usa la zona de demostración del rajo en el escenario base', () => {
    const b = demoPit()
    const block = zone(b, preset(b, 'N'), PIT_DEFAULT)
    expect(simulate(block, PIT_DEFAULT, DEFAULT_MATERIAL, 'planar', 0).active).toBe(true)
    const joints = { ...PIT_DEFAULT, j1: { strike: 45, dip: 32 }, j2: { strike: 135, dip: 32 } }
    const wedge = zone(b, preset(b, 'N'), joints)
    expect(simulate(wedge, joints, DEFAULT_MATERIAL, 'wedge', 0).active).toBe(true)
    expect(simulate(block, PIT_DEFAULT, DEFAULT_MATERIAL, 'topple', 0).active).toBe(true)
  })
})
