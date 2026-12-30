import { describe, expect, it } from 'vitest'
import { predict, type Observation } from './forecast'
import { failureHistogram, maxMonteCarloReplicas, monteCarloCsv, runMonteCarlo } from './uncertainty'

const settings = { sigmaMm: 0.35, seed: 42, replicas: 100, speedMin: 60, fitMin: 180 }
const prefix = Array.from({ length: 241 }, (_, index) => {
  const time = index / 12
  return Object.freeze({ time, los: 18 * Math.log(1 - time / 24) })
})

describe('sensibilidad Monte Carlo del pronóstico LOS', () => {
  it('reproduce exactamente el pronóstico base si sigma es cero', () => {
    const base = predict(prefix, settings.speedMin, settings.fitMin)
    const result = runMonteCarlo(prefix, { ...settings, seed: 0, sigmaMm: 0, replicas: 7 })

    expect(base.failureH).not.toBeNull()
    expect(result.issued).toBe(7)
    expect(result.abstentions).toBe(0)
    expect(result.records).toEqual(Array(7).fill({ failureH: base.failureH, r2: base.r2, reason: base.reason }))
    expect([result.p05, result.p50, result.p95]).toEqual(Array(3).fill(base.failureH))
  })

  it('reproduce las réplicas con la misma semilla y calcula los percentiles solo entre las emisiones', () => {
    const observed = Object.freeze([...prefix])
    const result = runMonteCarlo(observed, settings)
    const anotherSeed = runMonteCarlo(observed, { ...settings, seed: 43 })

    expect(runMonteCarlo(observed, settings)).toEqual(result)
    expect(anotherSeed.records).not.toEqual(result.records)
    expect(result.cutoffH).toBe(20)
    expect(result.issued).toBeGreaterThan(1)
    expect(result.abstentions).toBeGreaterThan(0)
    expect(result.issued + result.abstentions).toBe(settings.replicas)
    expect(result.estimates).toEqual(result.records.flatMap(record => record.failureH ?? []).sort((a, b) => a - b))
    expect(result.estimates[0]).toBeGreaterThan(20)
    const answer = [0.05, 0.5, 0.95].map(quantile => {
      const position = (result.issued - 1) * quantile
      const lower = Math.floor(position)
      const lo = result.estimates[lower]!
      return lo + (position - lower) * (result.estimates[Math.ceil(position)]! - lo)
    })
    expect([result.p05, result.p50, result.p95]).toEqual(answer.map(value => expect.closeTo(value, 12)))
  })

  it('conserva tanto huecos LOS como saltos en la cadencia', () => {
    const gap: Observation[] = prefix.map((row, index) => index === 235 ? { time: row.time, los: null } : row)
    const omitted = prefix.filter((_, index) => index !== 235)
    for (const rows of [gap, omitted]) {
      const base = predict(rows, settings.speedMin, settings.fitMin)
      const result = runMonteCarlo(rows, { ...settings, replicas: 12 })

      expect(result.issued).toBe(0)
      expect(result.abstentions).toBe(12)
      expect([result.p05, result.p50, result.p95]).toEqual([null, null, null])
      expect(result.records.every(record => record.reason === base.reason)).toBe(true)
    }
    expect(gap[235]?.los).toBeNull()
  })

  it('arma el histograma y conserva el último valor y los casos degenerados', () => {
    expect(failureHistogram([])).toEqual([])
    expect(failureHistogram([24, 24])).toEqual([{ start: 24, end: 24, count: 2 }])
    const bins = failureHistogram([20, 23, 26, 29])
    expect(bins).toEqual([{ start: 20, end: 24.5, count: 2 }, { start: 24.5, end: 29, count: 2 }])
  })

  it('exporta cada intento, incluso las abstenciones, con los parámetros de la corrida y la referencia optativa', () => {
    const result = runMonteCarlo(prefix, settings)
    const withoutTruth = monteCarloCsv(result, null).trimEnd().split('\r\n')
    const evaluated = monteCarloCsv(result, 24).trimEnd().split('\r\n')
    const header = evaluated[0]!.split(',')
    expect(evaluated).toHaveLength(settings.replicas + 1)
    expect(header.slice(0, 5)).toEqual(['replica', 'cut_h', 'status', 'failure_h', 'r2'])

    for (const [index, record] of result.records.entries()) {
      const cells = evaluated[index + 1]!.split(',')
      const hidden = withoutTruth[index + 1]!.split(',')
      expect(cells.slice(0, 2)).toEqual([String(index + 1), '20'])
      expect(cells[2]).toBe(record.failureH === null ? 'abstained' : 'issued')
      expect(cells[3]).toBe(record.failureH === null ? '' : String(record.failureH))
      const errorMin = record.failureH === null ? '' : String((record.failureH - 24) * 60)
      expect(cells.slice(5, 12)).toEqual(['24', errorMin, '0.35', '42', '100', '60', '180'])
      expect(hidden.slice(5, 7)).toEqual(['', ''])
    }
  })

  it('valida parámetros de la simulación', () => {
    for (const invalid of [{ sigmaMm: -1 }, { sigmaMm: Infinity }, { seed: 1.5 }, { seed: 2 ** 32 },
      { replicas: maxMonteCarloReplicas + 1 }, { replicas: 0 }]) {
      expect(() => runMonteCarlo(prefix, { ...settings, ...invalid })).toThrow(RangeError)
    }
  })
})
