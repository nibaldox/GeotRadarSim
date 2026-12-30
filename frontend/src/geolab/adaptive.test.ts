import { describe, expect, it } from 'vitest'
import { adaptive, adaptiveCsv } from './adaptive'
import { failureCase } from './failureCases'
import { predict } from './forecast'

describe('selección adaptativa', () => {
  it('reproduce cada pronóstico con el prefijo disponible en su corte', () => {
    const { observed } = failureCase('clean')
    const rows = observed.filter(({ time }) => time <= 20)
    const result = adaptive(rows)
    const best = result.selected

    expect(result.candidates).toHaveLength(20)
    expect(best).toBeTruthy()
    expect(best?.failureH).toBeCloseTo(24, 1)
    expect(best?.cuts.map(cut => cut.cutH)).toEqual([18, 18.5, 19, 19.5, 20])
    for (const candidate of result.candidates) {
      for (const cut of candidate.cuts) {
        const forecast = predict(rows.filter(({ time }) => time <= cut.cutH), candidate.speed, candidate.fit)
        expect(cut).toMatchObject({ failureH: forecast.failureH, r2: forecast.r2, reason: forecast.reason })
      }
    }
  })

  it('rechaza estimaciones presentes que aún no tienen cobertura o estabilidad reciente', () => {
    const { observed } = failureCase('noise')
    const early = adaptive(observed.filter(({ time }) => time <= 5))
    const mature = adaptive(observed.filter(({ time }) => time <= 20))

    expect(early.candidates.some(candidate => candidate.failureH && candidate.score === null && candidate.issued < 3)).toBe(true)
    expect(mature.selected).toBeTruthy()
    expect(mature.candidates.some(candidate => candidate.rangeMin !== null && candidate.limitMin !== null
      && candidate.rangeMin > candidate.limitMin && candidate.score === null)).toBe(true)
  })

  it.each(['stable', 'linear', 'pulse'] as const)('se abstiene en el control %s', name => {
    const { observed } = failureCase(name)
    for (let index = 0; index < observed.length; index += 6) {
      expect(adaptive(observed.slice(0, index + 1)).selected).toBeNull()
    }
  })

  it('se abstiene cuando la lectura más reciente se pierde aunque hubo estimaciones previas', () => {
    const { observed } = failureCase('outage')
    const result = adaptive(observed.filter(({ time }) => time <= 19.25))

    expect(result.selected).toBeNull()
    expect(result.candidates.some(candidate => candidate.issued > 0 && candidate.failureH === null)).toBe(true)
  })

  it('valida tiempos y omite las ventanas incompatibles con la cadencia', () => {
    const { observed } = failureCase('clean')
    const sparse = observed.filter((_, index) => index % 12 === 0)
    const result = adaptive(sparse)

    expect(adaptive([observed[1]!, observed[0]!]).candidates).toEqual([])
    expect(result.candidates).toHaveLength(4)
    expect(result.candidates.every(candidate => candidate.speed >= 120 && candidate.fit >= 360)).toBe(true)
    expect(result.candidates[0]?.cuts.map(cut => cut.cutH)).toEqual([19, 20, 21, 22, 23])
  })

  it('incluye cada combinación y cada corte en el CSV, con la referencia solo si está revelada', () => {
    const { observed } = failureCase('clean')
    const result = adaptive(observed.filter(({ time }) => time <= 20))
    const hidden = adaptiveCsv(result, null)
    const revealed = adaptiveCsv(result, 24)

    expect(hidden.split('\r\n')).toHaveLength(102)
    expect(hidden).not.toContain('synthetic_failure_h')
    expect(revealed).toContain('synthetic_failure_h,error_min')
    expect(result.selected).toBeTruthy()
    expect(revealed).toContain(`20,${result.selected?.speed},${result.selected?.fit},true,true,5,5,`)
  })
})
