import { describe, expect, it } from 'vitest'
import { conformalRadius, runCalibration, simulateIndependentCase } from './calibration'

describe('calibración conformal sintética', () => {
  it('usa el rango conformal finito con errores de calibración ordenados', () => {
    const scores = [5, 2, 3, 1, 4]
    expect(conformalRadius(scores, 0.5)).toBe(3)
    expect(conformalRadius(scores, 0.8)).toBe(5)
    expect(conformalRadius(scores, 0.9)).toBeNull()
    expect(conformalRadius([], 0.9)).toBeNull()
    expect(scores).toEqual([5, 2, 3, 1, 4])
  })

  it('genera observaciones reproducibles, con cadencia y corte fijos', () => {
    const first = simulateIndependentCase(23, 'calibration', 0, 'noise', 0.05)
    expect(simulateIndependentCase(23, 'calibration', 0, 'noise', 0.05)).toEqual(first)
    expect(first.rows.length).toBe(241)
    expect(first.rows[1]?.time).toBe(1 / 12)
    expect(first.rows[first.rows.length - 1]?.time).toBe(20)
    expect(first.parameters.failureH).toBeGreaterThanOrEqual(22)
    expect(first.parameters.failureH).toBeLessThanOrEqual(32)
    expect(first.parameters.p).toBeGreaterThanOrEqual(0.75)
    expect(first.parameters.p).toBeLessThanOrEqual(1.25)
    const evaluation = simulateIndependentCase(23, 'evaluation', 0, 'noise', 0.05)
    expect(evaluation.parameters.seed).not.toBe(first.parameters.seed)
    expect(evaluation.parameters.failureH).not.toBe(first.parameters.failureH)
  })

  it('calibra solo con emisiones de la primera mitad y mide cobertura en la segunda', () => {
    const result = runCalibration({ seed: 23, noiseSigma: 0 })
    const training = result.cases.filter(record => record.split === 'calibration')
    const evaluation = result.cases.filter(record => record.split === 'evaluation')
    expect(training).toHaveLength(100)
    expect(evaluation).toHaveLength(100)
    expect(new Set(result.cases.map(record => record.seed)).size).toBe(200)
    const scores = training.flatMap(record => record.errorH === null ? [] : [Math.abs(record.errorH)])
    expect(result.radiusH).toBe(conformalRadius(scores, 0.9))
    expect(result.radiusH).not.toBeNull()
    expect(result.calibrationEmitted + result.calibrationAbstentions).toBe(100)
    expect(result.evaluationEmitted + result.evaluationAbstentions).toBe(100)
    expect(result.empiricalCoverage).toBe(
      evaluation.filter(record => record.covered).length / result.evaluationEmitted,
    )
    for (const record of evaluation) {
      if (record.errorH === null) expect(record.covered).toBeNull()
    }
  })
})
