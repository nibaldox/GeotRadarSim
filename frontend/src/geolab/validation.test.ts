import { describe, expect, it } from 'vitest'
import { simulateIndependentCase } from './calibration'
import { runValidation, summarizeValidationGroup, type ValidationCase } from './validation'

function record(values: Partial<ValidationCase>): ValidationCase {
  const { parameters } = simulateIndependentCase(24, 'stress', 0, 'noise', 0)
  return {
    ...parameters, chosen: null, predictionH: null, errorH: null, late: null, falsePositive: null,
    lowerH: null, upperH: null, covered: null, ...values,
  }
}

describe('validación Monte Carlo sintética', () => {
  it('usa emisiones como denominador de errores, tardíos y cobertura', () => {
    const result = summarizeValidationGroup('noise', [
      record({ predictionH: 24, errorH: 2, late: true, covered: true }),
      record({ predictionH: 24, errorH: -4, late: false, covered: false }),
      record({}),
    ])
    expect(result).toMatchObject({
      count: 3, emitted: 2, abstentions: 1, forecastRate: 2 / 3, maeH: 3, biasH: -1,
      lateCount: 1, lateRate: 0.5, coverage: 0.5, falsePositiveRate: null,
    })
  })

  it('mide falsas emisiones sobre todos los controles', () => {
    const result = summarizeValidationGroup('control', [
      record({ group: 'control', failureH: null, predictionH: 25, falsePositive: true }),
      record({ group: 'control', failureH: null, falsePositive: false }),
    ])
    expect(result).toMatchObject({ falsePositiveRate: 0.5, maeH: null, biasH: null, coverage: null, lateRate: null })
  })

  it('balancea los cinco grupos y reusa el radio calibrado por caso', () => {
    const result = runValidation({ nominalCoverage: 0.9, noiseSigma: 0.05, radiusH: 1 }, { seed: 23 })
    expect(result.groups.every(group => group.count === 100 && group.emitted + group.abstentions === 100)).toBe(true)
    expect(result.cases).toHaveLength(500)
    expect(result.lateThresholdH).toBe(1 / 60)
    expect(result.groups.find(group => group.group === 'ideal')?.lateCount).toBe(0)
    expect(new Set(result.cases.map(item => item.seed)).size).toBe(500)
    const other = simulateIndependentCase(23, 'evaluation', 0, 'noise', 0.05)
    expect(result.cases.some(item => item.seed === other.parameters.seed)).toBe(false)
    for (const item of result.cases) {
      if (item.errorH !== null) {
        expect(item.covered).toBe(Math.abs(item.errorH) <= 1)
        expect(item.late).toBe(item.errorH > 1 / 60)
      }
      if (item.group === 'control') expect(item.falsePositive).toBe(item.predictionH !== null)
    }
  })

  it('marca las lecturas ausentes dentro de una interrupción real', () => {
    const sample = simulateIndependentCase(24, 'stress', 3, 'interruption', 0.05)
    expect(sample.parameters.interruptionH).not.toBeNull()
    expect(sample.rows.find(row => row.time === sample.parameters.interruptionH)?.los).toBeNull()
    expect(sample.rows.filter(row => row.los === null).length).toBeGreaterThanOrEqual(6)
  })
})
