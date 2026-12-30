import type { Observation } from './forecast'
import { selectModel } from './modelChoice'

export const calibrationCutoffH = 20
export const calibrationCadenceMin = 5
const casesPerSplit = 100

export type SyntheticGroup = 'ideal' | 'noise' | 'perturbation' | 'interruption' | 'control'
type SeedDomain = 'calibration' | 'evaluation' | 'stress'

export type SyntheticCase = {
  id: string
  seed: number
  group: SyntheticGroup
  failureH: number | null
  p: number | null
  amplitude: number
  noiseSigma: number
  lastObservationH: number | null
  chosen: 'free' | 'fixed' | null
  predictionH: number | null
  errorH: number | null
  interruptionH: number | null
  perturbation: number | null
}

export type IntervalFields = {
  lowerH: number | null
  upperH: number | null
  covered: boolean | null
}

export type CalibrationCase = SyntheticCase & IntervalFields & { split: 'calibration' | 'evaluation' }

export type CalibrationOptions = {
  seed?: number
  noiseSigma?: number
  coverage?: number
}

export type CalibrationResult = {
  seed: number
  noiseSigma: number
  nominalCoverage: number
  cutoffH: number
  calibrationEmitted: number
  calibrationAbstentions: number
  evaluationEmitted: number
  evaluationAbstentions: number
  evaluationCovered: number
  radiusH: number | null
  widthH: number | null
  empiricalCoverage: number | null
  cases: CalibrationCase[]
}

export function validateSyntheticOptions(seed: number, noiseSigma: number) {
  if (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32) {
    throw new RangeError('La semilla debe ser un entero entre 0 y 4294967295.')
  }
  if (!Number.isFinite(noiseSigma) || noiseSigma < 0) {
    throw new RangeError('Sigma LOS debe ser finito y mayor o igual a cero.')
  }
}

function caseSeed(seed: number, domain: SeedDomain, index: number) {
  const namespace = { calibration: 0, evaluation: 1, stress: 2 }[domain]
  const start = Math.imul(seed ^ (seed >>> 16), 0x85ebca6b)
  return namespace * 2 ** 30 + ((start + index) & 0x3fffffff)
}

function uniformGenerator(seed: number) {
  let state = seed
  return () => {
    // Mulberry32. El desplazamiento evita 0 y 1 para la transformación gaussiana.
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return (((mixed ^ (mixed >>> 14)) >>> 0) + 0.5) / 2 ** 32
  }
}

export function simulateIndependentCase(
  seed: number,
  domain: SeedDomain,
  index: number,
  group: SyntheticGroup,
  sigma: number,
): { rows: Observation[]; parameters: Omit<SyntheticCase, 'chosen' | 'predictionH' | 'errorH'> } {
  const trialSeed = caseSeed(seed, domain, index)
  const uniform = uniformGenerator(trialSeed)
  const failureH = group === 'control' ? null : 22 + 10 * uniform()
  const p = group === 'control' ? null : 0.75 + 0.5 * uniform()
  // Amplitud basal A en mm/h, con v(t) = A * (1 - t / T)^(-p).
  const amplitude = 0.3 + 0.9 * uniform()
  const noiseSigma = group === 'ideal' ? 0 : sigma
  // Tendencia atmosférica cuadrática. El coeficiente es el sesgo LOS al corte, en mm.
  const hasDrift = group === 'perturbation' || (group === 'control' && uniform() < 0.5)
  const perturbation = hasDrift ? (uniform() < 0.5 ? -1 : 1) * (3 + 9 * uniform()) : null
  // Pérdida sin recuperación antes del corte o brecha con retorno entre 18 y 20 h.
  const interruptionH = group === 'interruption' ? (144 + Math.floor(90 * uniform())) / 12 : null
  const earliestRecoveryH = interruptionH === null ? Infinity : Math.max(18, interruptionH + 0.5)
  const recoveryH = interruptionH !== null && uniform() < 0.5
    ? earliestRecoveryH + (calibrationCutoffH - earliestRecoveryH) * uniform()
    : Infinity
  const normal = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform())
  const samplesPerHour = 60 / calibrationCadenceMin
  const rows = Array.from({ length: calibrationCutoffH * samplesPerHour + 1 }, (_, step): Observation => {
    const time = step / samplesPerHour
    if (interruptionH !== null && time >= interruptionH && time < recoveryH) return { time, los: null }
    let los = amplitude * time
    if (failureH !== null && p !== null) {
      const ratio = Math.log1p(-time / failureH)
      const integral = Math.abs(1 - p) < 1e-10 ? ratio : Math.expm1((1 - p) * ratio) / (1 - p)
      los = -amplitude * failureH * integral
    }
    if (perturbation !== null) los += perturbation * (time / calibrationCutoffH) ** 2
    if (noiseSigma > 0) los += noiseSigma * normal()
    if (!Number.isFinite(los)) throw new RangeError('La perturbación LOS excede el rango numérico.')
    return { time, los }
  })
  let lastObservationH: number | null = null
  for (const row of rows) if (row.los !== null) lastObservationH = row.time
  return {
    rows,
    parameters: {
      id: `${domain}-${index + 1}`, seed: trialSeed, group, failureH, p, amplitude, noiseSigma,
      lastObservationH, interruptionH, perturbation,
    },
  }
}

export function evaluateIndependentCase(
  seed: number,
  domain: SeedDomain,
  index: number,
  group: SyntheticGroup,
  sigma: number,
): SyntheticCase {
  const { rows, parameters } = simulateIndependentCase(seed, domain, index, group, sigma)
  const { chosen, fit } = selectModel(rows)
  const predictionH = chosen !== null && fit && Number.isFinite(fit.failureH) ? fit.failureH : null
  const errorH = predictionH !== null && parameters.failureH !== null ? predictionH - parameters.failureH : null
  return { ...parameters, chosen: predictionH === null ? null : chosen, predictionH, errorH }
}

export function intervalFor(record: SyntheticCase, radiusH: number | null): IntervalFields {
  if (radiusH === null || record.predictionH === null) return { lowerH: null, upperH: null, covered: null }
  return {
    lowerH: record.predictionH - radiusH,
    upperH: record.predictionH + radiusH,
    covered: record.errorH === null ? null : Math.abs(record.errorH) <= radiusH,
  }
}

export function conformalRadius(absoluteErrors: readonly number[], coverage: number): number | null {
  if (!Number.isFinite(coverage) || coverage <= 0 || coverage >= 1) {
    throw new RangeError('La cobertura nominal debe estar entre 0 y 1, sin incluir los extremos.')
  }
  const rank = Math.ceil((absoluteErrors.length + 1) * coverage)
  // Sin un estadístico de orden a ese rango, la construcción no da un intervalo finito.
  if (rank > absoluteErrors.length) return null
  return [...absoluteErrors].sort((a, b) => a - b)[rank - 1]!
}

export function runCalibration(options: CalibrationOptions = {}): CalibrationResult {
  const { seed = 23, noiseSigma = 0.05, coverage = 0.9 } = options
  validateSyntheticOptions(seed, noiseSigma)
  conformalRadius([], coverage)
  const calibrating = Array.from({ length: casesPerSplit }, (_, index) =>
    evaluateIndependentCase(seed, 'calibration', index, 'noise', noiseSigma))
  const scores = calibrating.flatMap(record => record.errorH === null ? [] : [Math.abs(record.errorH)])
  const radiusH = conformalRadius(scores, coverage)
  const evaluating = Array.from({ length: casesPerSplit }, (_, index): CalibrationCase => {
    const record = evaluateIndependentCase(seed, 'evaluation', index, 'noise', noiseSigma)
    return { ...record, split: 'evaluation', ...intervalFor(record, radiusH) }
  })
  const evaluationEmitted = evaluating.filter(record => record.predictionH !== null).length
  const evaluationCovered = evaluating.filter(record => record.covered === true).length
  return {
    seed, noiseSigma, nominalCoverage: coverage, cutoffH: calibrationCutoffH,
    calibrationEmitted: scores.length, calibrationAbstentions: casesPerSplit - scores.length,
    evaluationEmitted, evaluationAbstentions: casesPerSplit - evaluationEmitted, evaluationCovered,
    radiusH, widthH: radiusH === null ? null : 2 * radiusH,
    empiricalCoverage: radiusH === null || evaluationEmitted === 0 ? null : evaluationCovered / evaluationEmitted,
    cases: [
      ...calibrating.map((record): CalibrationCase =>
        ({ ...record, split: 'calibration', lowerH: null, upperH: null, covered: null })),
      ...evaluating,
    ],
  }
}
