import { describe, expect, it } from 'vitest'
import { advanceForecast, asymmetricLoss, calibrateCost } from './asymmetric'

describe('calibración sintética con costo asimétrico', () => {
  it('pondera los minutos tardíos y limita la hora ajustada al corte', () => {
    expect(asymmetricLoss(0.25, 4)).toBe(60)
    expect(asymmetricLoss(-0.25, 4)).toBe(15)
    expect(asymmetricLoss(0, 4)).toBe(0)
    expect(advanceForecast(25, 3, 20)).toBe(22)
    expect(advanceForecast(25, 7, 20)).toBe(20)
    expect(advanceForecast(null, 7, 20)).toBeNull()
  })

  it('elige el menor adelanto óptimo con emisiones de calibración y conserva el error base', () => {
    const { ratio, advanceH, cutoffH, rows } = calibrateCost(6)
    const calibration = rows.filter(row => row.split === 'calibration')
    const evaluation = rows.filter(row => row.split === 'evaluation')
    expect(calibration).toHaveLength(100)
    expect(evaluation).toHaveLength(100)
    expect(new Set(rows.map(row => row.seed)).size).toBe(200)
    const calibrationErrors = calibration.flatMap(row => row.predictionH === null ? [] : [row.predictionH - row.truth])
    expect(calibrationErrors.length).toBeGreaterThan(0)

    // La pérdida sin límite de corte cambia de pendiente en cada error positivo.
    const candidates = [0, ...calibrationErrors.filter(error => error > 0)].sort((a, b) => a - b)
    let optimalH = 0
    let lowestLoss = Infinity
    for (const candidate of candidates) {
      const loss = calibrationErrors.reduce((sum, error) => {
        const residualH = error - candidate
        return sum + 60 * (residualH > 0 ? ratio * residualH : -residualH)
      }, 0)
      if (loss < lowestLoss - 1e-9) {
        optimalH = candidate
        lowestLoss = loss
      }
    }
    expect(advanceH).toBeCloseTo(optimalH, 12)
    for (const row of evaluation) {
      if (row.predictionH === null) {
        expect(row).toMatchObject({ errorH: null, adjustedH: null, adjustedErrorH: null, baseLoss: null, adjustedLoss: null })
        continue
      }
      expect(row.errorH).toBe(row.predictionH - row.truth)
      expect(row.adjustedH).toBe(Math.max(cutoffH, row.predictionH - advanceH))
      expect(row.adjustedErrorH).toBe(row.adjustedH! - row.truth)
    }
  })

  it('rechaza costos fuera del rango permitido', () => {
    for (const ratio of [0.9, 10.1, NaN, Infinity]) {
      expect(() => calibrateCost(ratio)).toThrow(RangeError)
    }
  })
})
