import { describe, expect, it } from 'vitest'
import { makeAir } from './airField'
import { network } from './network'
import { tie, tieStep } from './tie'

describe('amarre externo del bloque', () => {
  it('conserva la verdad del objetivo y el radar corregido por las cinco referencias móviles', () => {
    const result = tie(25, 0.5, 'full', 0)
    const { rows, truth } = network({ seed: 25, sigma: 0, length: 60, tau: 4, time: 20 }, 5, 31, 0.5)
    expect(result).toHaveLength(241)
    result.forEach((row, index) => {
      expect(row.time).toBe(index / 12)
      expect(row.truth).toBe(truth[index])
      expect(row.motion).toBe(0.5 * Math.max(0, row.time - 8))
      expect(row.radar).toBe(rows[index]!.raw! - rows[index]!.median!)
      expect(row.radar).toBeCloseTo(row.truth - row.motion, 12)
    })
  })

  it('contrasta las referencias internas con los tres testigos inmóviles del mismo campo', () => {
    const seed = 25
    const sigma = 2
    const field = makeAir(seed, sigma, 60, 4)
    const fixed = tie(seed, 0, 'full', sigma)
    const moving = tie(seed, -0.5, 'full', sigma)
    const { rows } = network({ seed, sigma, length: 60, tau: 4, time: 20 }, 5, 31, 0)

    fixed.forEach(({ time, external }, index) => {
      const witnessWithoutNoise = [field(160, 120, time), field(240, 120, time), field(200, 160, time)]
        .sort((left, right) => left - right)[1]! + 4 * (time / 20) ** 2
      const expectedWithoutNoise = rows[index]!.median! - witnessWithoutNoise
      expect(Math.abs(external! - expectedWithoutNoise)).toBeLessThan(0.45)
      expect(moving[index]!.external! - external!).toBeCloseTo(moving[index]!.motion, 12)
    })
    expect(moving[240]!.external).toBeLessThan(0)
  })

  it('observa por cadencia y fusiona por varianza inversa en cada instante', () => {
    const result = tie()
    result.forEach((row, index) => {
      expect(row.prism !== null).toBe(index % 3 === 0)
      expect([row.e, row.n, row.u, row.gnss].every(value => value !== null)).toBe(index % 6 === 0)
      if (row.gnss !== null) {
        expect(row.gnss).toBeCloseTo(0.6 * row.e! + 0.8 * row.n!, 12)
        expect(row.fused).toBeCloseTo((row.prism! + 0.16 * row.gnss) / 1.16, 12)
      } else {
        expect([row.e, row.n, row.u]).toEqual([null, null, null])
        expect(row.fused).toBe(row.prism)
      }

      if (row.fused === null) {
        expect(row).toMatchObject({ corrected: null, residual: null, flag: null })
      } else {
        expect(row.corrected).toBeCloseTo(row.radar! + row.fused, 12)
        expect(row.residual).toBeCloseTo(row.fused - row.external!, 12)
        expect(row.flag).toBe(Math.abs(row.fused) > 1.5 && Math.abs(row.residual!) <= 1)
      }
    })
    expect(result.some(row => row.flag === true)).toBe(true)
    expect(result.some(row => row.flag === false)).toBe(true)
  })

  it('enmascara la brecha desde las 16 h hasta antes de las 18 h y admite modo apagado', () => {
    const full = tie()
    const gap = tie(25, 0.5, 'gap')
    const off = tie(25, 0.5, 'off')
    const missing = { external: null, prism: null, e: null, n: null, u: null, gnss: null,
      fused: null, residual: null, corrected: null, flag: null }

    full.forEach((row, index) => {
      const masked = { ...row, ...missing }
      expect(off[index]).toEqual(masked)
      expect(gap[index]).toEqual(index >= 192 && index < 216 ? masked : row)
    })
  })

  it('conserva estimaciones parciales y aplica ambos umbrales con sus bordes', () => {
    expect(tieStep(11, -3, null, -2)).toEqual({ fused: -2, corrected: 9, residual: 1, flag: true })
    expect(tieStep(11, 3, 2, null)).toEqual({ fused: 2, corrected: 13, residual: -1, flag: true })
    expect(tieStep(11, 3.01, 2, null).flag).toBe(false)
    expect(tieStep(null, 1.5, 1.5, null)).toEqual({ fused: 1.5, corrected: null, residual: 0, flag: false })
    expect(tieStep(11, null, null, 2)).toEqual({ fused: 2, corrected: 13, residual: null, flag: null })
    expect(tieStep(11, 2, null, null)).toEqual({ fused: null, corrected: null, residual: null, flag: null })
  })

  it.each([1, -1])('conserva los umbrales exactos al fusionar ambas mediciones con signo %i', sign => {
    expect(tieStep(0, sign * 1.5, sign * 0.5, sign * 7.75)).toMatchObject({
      fused: sign * 1.5, residual: 0, flag: false,
    })
    expect(tieStep(0, sign * 1.5, sign * 2.5, sign * 2.5)).toMatchObject({
      fused: sign * 2.5, residual: sign, flag: true,
    })
  })

  it('simula ruido instrumental independiente y reproducible en prismas y ENU', () => {
    const fixed = tie(25, 0, 'full', 0)
    const moving = tie(25, 0.5, 'full', 3)
    const otherSeed = tie(25 + 2 ** 32, 0, 'full', 0)
    expect(tie(25, 0, 'full', 0)).toEqual(fixed)
    expect(otherSeed[0]!.prism).not.toBe(fixed[0]!.prism)
    expect(otherSeed[0]!.e).not.toBe(fixed[0]!.e)

    fixed.forEach((row, index) => {
      const current = moving[index]!
      if (row.prism !== null) expect(current.prism! - row.prism).toBeCloseTo(current.motion, 9)
      if (row.gnss === null) return
      expect(current.e! - row.e!).toBeCloseTo(0.6 * current.motion, 12)
      expect(current.n! - row.n!).toBeCloseTo(0.8 * current.motion, 12)
      expect(current.u).toBe(row.u)
    })

    const samples = Array.from({ length: 256 }, (_, seed) => tie(seed, 0, 'full', 0)[0]!)
    const std = (values: number[]) => {
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length
      return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length)
    }
    for (const [component, target] of [['prism', 0.4], ['e', 1], ['n', 1], ['u', 2], ['gnss', 1]] as const) {
      const observed = std(samples.map(row => row[component]!))
      expect(observed).toBeGreaterThan(0.8 * target)
      expect(observed).toBeLessThan(1.2 * target)
    }
  })
})
