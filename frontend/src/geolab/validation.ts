import {
  calibrationCutoffH, evaluateIndependentCase, intervalFor, validateSyntheticOptions,
  type CalibrationResult, type IntervalFields, type SyntheticCase, type SyntheticGroup,
} from './calibration'

export const lateThresholdH = 1 / 60

const groups = ['ideal', 'noise', 'perturbation', 'interruption', 'control'] as const

export type ValidationOptions = { seed?: number; count?: 500 | 1000 }

export type ValidationCase = SyntheticCase & IntervalFields & {
  late: boolean | null
  falsePositive: boolean | null
}

export type ValidationMetrics = {
  group: SyntheticGroup
  count: number
  emitted: number
  abstentions: number
  forecastRate: number
  maeH: number | null
  biasH: number | null
  lateCount: number
  lateRate: number | null
  coverage: number | null
  falsePositiveCount: number
  falsePositiveRate: number | null
}

export type ValidationResult = {
  seed: number
  count: number
  cutoffH: number
  radiusH: number | null
  nominalCoverage: number
  lateThresholdH: number
  groups: ValidationMetrics[]
  cases: ValidationCase[]
}

export function summarizeValidationGroup(
  group: SyntheticGroup,
  cases: readonly ValidationCase[],
): ValidationMetrics {
  const records = cases.filter(record => record.group === group)
  const emitted = records.filter(record => record.predictionH !== null).length
  const errors = records.flatMap(record => record.errorH === null ? [] : [record.errorH])
  const intervals = records.filter(record => record.covered !== null)
  const lateCount = records.filter(record => record.late === true).length
  const falsePositiveCount = records.filter(record => record.falsePositive === true).length
  return {
    group, count: records.length, emitted, abstentions: records.length - emitted,
    forecastRate: records.length ? emitted / records.length : 0,
    maeH: errors.length ? errors.reduce((sum, error) => sum + Math.abs(error), 0) / errors.length : null,
    biasH: errors.length ? errors.reduce((sum, error) => sum + error, 0) / errors.length : null,
    lateCount, lateRate: errors.length ? lateCount / errors.length : null,
    coverage: intervals.length ? intervals.filter(record => record.covered).length / intervals.length : null,
    falsePositiveCount,
    falsePositiveRate: group === 'control' && records.length ? falsePositiveCount / records.length : null,
  }
}

export function runValidation(
  calibration: Pick<CalibrationResult, 'radiusH' | 'nominalCoverage' | 'noiseSigma'>,
  options: ValidationOptions = {},
): ValidationResult {
  const { seed = 24, count = 500 } = options
  const { radiusH, nominalCoverage, noiseSigma } = calibration
  validateSyntheticOptions(seed, noiseSigma)
  if (count !== 500 && count !== 1000) throw new RangeError('Elige 500 o 1000 ensayos.')
  if (radiusH !== null && (!Number.isFinite(radiusH) || radiusH < 0)) {
    throw new RangeError('El radio calibrado debe ser finito y mayor o igual a cero.')
  }
  if (!Number.isFinite(nominalCoverage) || nominalCoverage <= 0 || nominalCoverage >= 1) {
    throw new RangeError('La cobertura nominal debe estar entre 0 y 1, sin incluir los extremos.')
  }
  const cases = Array.from({ length: count }, (_, index): ValidationCase => {
    const group = groups[index % groups.length]!
    const record = evaluateIndependentCase(seed, 'stress', index, group, noiseSigma)
    return {
      ...record,
      ...intervalFor(record, radiusH),
      // Pronóstico tardío: la hora estimada supera por más de un minuto la falla sintética.
      late: record.errorH === null ? null : record.errorH > lateThresholdH,
      falsePositive: group === 'control' ? record.predictionH !== null : null,
    }
  })
  return {
    seed, count, cutoffH: calibrationCutoffH, radiusH, nominalCoverage, lateThresholdH,
    groups: groups.map(group => summarizeValidationGroup(group, cases)), cases,
  }
}
