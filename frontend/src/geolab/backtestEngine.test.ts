import { describe, expect, it } from 'vitest'
import { backtest, backtestCsv } from './backtestEngine'
import { predict, type Observation } from './forecast'

function series(endMin: number, cadenceMin = 5, failureH = 12): Observation[] {
  return Array.from({ length: Math.floor(endMin / cadenceMin) + 1 }, (_, index) => {
    const time = index * cadenceMin / 60
    return { time, los: -60 * Math.log(1 - time / failureH) }
  })
}

describe('evaluación retrospectiva', () => {
  it.each([1, 2, 5, 10, 15, 30])('evalúa cada media hora a una cadencia de %s min y excluye el arranque', cadenceMin => {
    const rows = series(300, cadenceMin)
    const result = backtest(rows, 12, 60, 120)
    expect(result.records.map(record => record.cutH)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5])
    expect(result.records.slice(0, 6).every(record => !record.attempted)).toBe(true)
    expect(result.attempts).toBe(5)
  })

  it('añade el último corte irregular respecto de la rejilla de evaluación y limita el horizonte a 36 h', () => {
    const partial = backtest(series(155), null, 20, 40)
    expect(partial.records.map(record => record.cutH)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 155 / 60])

    const long = backtest(series(40 * 60, 30, 48), null, 60, 120)
    expect(long.records).toHaveLength(73)
    expect(long.records[72]?.cutH).toBe(36)
  })

  it('reproduce cada pronóstico causal y calcula métricas al entregar la referencia', () => {
    const rows = series(305)
    const hidden = backtest(rows, null, 20, 40)
    const result = backtest(rows, 12, 20, 40)
    expect(result.records.map(({ errorMin, ...record }) => {
      expect(errorMin === null).toBe(record.failureH === null)
      return { ...record, errorMin: null }
    })).toEqual(hidden.records)
    expect(result.issued).toBeGreaterThan(0)
    expect(hidden.maeMin).toBeNull()
    expect(hidden.biasMin).toBeNull()
    expect(hidden.firstLeadH).toBeNull()

    const errors: number[] = []
    for (const record of result.records.filter(record => record.attempted)) {
      const prefix = rows.filter(row => row.time <= record.cutH)
      const forecast = predict(prefix, 20, 40)
      expect(record.failureH).toBe(forecast.failureH)
      expect(record.r2).toBe(forecast.r2)
      expect(record.reason).toBe(forecast.reason)
      if (forecast.failureH !== null) errors.push((forecast.failureH - 12) * 60)
    }
    expect(result.maeMin).toBeCloseTo(errors.reduce((sum, error) => sum + Math.abs(error), 0) / errors.length)
    expect(result.biasMin).toBeCloseTo(errors.reduce((sum, error) => sum + error, 0) / errors.length)
    expect(result.firstLeadH).toBe(12 - result.records.find(record => record.failureH !== null)!.cutH)
  })

  it('conserva un corte con pérdida de LOS como abstención y exporta vacíos cuando falta la referencia', () => {
    const rows = series(155).map(row => row.time === 155 / 60 ? { ...row, los: null } : row)
    const result = backtest(rows, null, 20, 40)
    const last = result.records[result.records.length - 1]
    expect(last).toMatchObject({ cutH: 155 / 60, attempted: true, failureH: null, errorMin: null })
    expect(result.issued).toBeLessThan(result.attempts)
    const lines = backtestCsv(result, 20, 40).trimEnd().split('\r\n')
    expect(lines).toHaveLength(result.records.length + 1)
    expect(lines[lines.length - 1]).toContain(`${155 / 60},abstained,,,,,20,40,`)
  })
})
