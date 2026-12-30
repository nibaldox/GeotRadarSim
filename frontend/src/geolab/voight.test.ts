import { describe, expect, it } from 'vitest'
import { fitVoight } from './voight'
import type { Observation } from './forecast'

function fixture(p: number, direction = 1, noise = 0): Observation[] {
  return Array.from({ length: 121 }, (_, index) => {
    const time = index / 6
    const remaining = 24 - time
    const motion = p === 1
      ? Math.log(24 / remaining)
      : (24 ** (1 - p) - remaining ** (1 - p)) / (1 - p)
    return { time, los: 8 + direction * 14 * motion + noise * Math.sin(index * 2.83) }
  })
}

describe('ajuste integrado de Voight', () => {
  it.each([0.8, 1, 1.2])('recupera el tiempo de fallo para p = %s y ambos signos LOS', p => {
    for (const sign of [-1, 1]) {
      const rows = fixture(p, sign)
      const fit = fitVoight(rows)!
      expect(Math.abs(fit.failureH - 24)).toBeLessThan(0.02)
      expect(Math.abs(fit.p - p)).toBeLessThan(0.01)
      expect(fit.alpha).toBeCloseTo(1 + 1 / p, 2)
      expect(fit.at(15)).toBeCloseTo(rows[90]!.los!, 3)
      expect(fit.at(fit.failureH)).toBeNaN()
    }
  })

  it('ajusta el caso logarítmico fijo con ruido y conserva el signo', () => {
    const fit = fitVoight(fixture(1, -1, 0.15), true)!
    expect(fit.p).toBe(1)
    expect(Math.abs(fit.failureH - 24)).toBeLessThan(0.25)
    expect(fit.rmse).toBeLessThan(0.15)
    expect(fit.at(21)).toBeLessThan(fit.at(20))
  })

  it('ajusta p libre con ruido sintético', () => {
    const fit = fitVoight(fixture(1.2, 1, 0.04))!
    expect(Math.abs(fit.failureH - 24)).toBeLessThan(0.25)
    expect(fit.rmse).toBeLessThan(0.05)
  })

  it('rechaza series planas, lineales, discontinuas y de mala calidad', () => {
    const rows = fixture(1)
    expect(fitVoight(rows.map(row => ({ ...row, los: 9 })))).toBeNull()
    expect(fitVoight(rows.map(row => ({ ...row, los: row.time * -2 })))).toBeNull()
    expect(fitVoight(rows.filter((_, index) => index !== 10))).toBeNull()
    expect(fitVoight(rows.map((row, index) => index === 80 ? { ...row, los: null } : row))).toBeNull()
    expect(fitVoight(rows.map(row => ({ ...row, los: 10 * Math.sin(row.time) })))).toBeNull()
    expect(fitVoight(fixture(3.5))).toBeNull()
  })
})
