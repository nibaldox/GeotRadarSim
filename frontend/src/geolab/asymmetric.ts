import { calibrationCutoffH, simulateIndependentCase } from './calibration'
import { selectModel } from './modelChoice'

const CASES_PER_SPLIT = 100
const SPLITS = ['calibration', 'evaluation'] as const

type Split = typeof SPLITS[number]

function forecastCase(split: Split, index: number) {
  const { rows, parameters } = simulateIndependentCase(32, split, index, 'noise', 0.05)
  const truth = parameters.failureH
  if (truth === null) throw new Error('El escenario con ruido debe tener una hora de falla sintética.')

  const predictionH = selectModel(rows).fit?.failureH ?? null
  return {
    id: parameters.id,
    split,
    seed: parameters.seed,
    truth,
    predictionH,
    errorH: predictionH === null ? null : predictionH - truth,
  }
}

export function advanceForecast(predictionH: number | null, advanceH: number, cutoffH: number) {
  return predictionH === null ? null : Math.max(cutoffH, predictionH - advanceH)
}

/** Pérdida lineal en minutos ponderados para un error firmado en horas. */
export function asymmetricLoss(errorH: number, ratio: number) {
  return 60 * (ratio * Math.max(errorH, 0) + Math.max(-errorH, 0))
}

export function calibrateCost(ratio: number) {
  if (!Number.isFinite(ratio) || ratio < 1 || ratio > 10) {
    throw new RangeError('El costo relativo del retraso debe estar entre 1 y 10.')
  }

  const cutoffH = calibrationCutoffH
  const calibration = Array.from({ length: CASES_PER_SPLIT }, (_, index) => forecastCase(SPLITS[0], index))
  const sortedErrorsH = calibration.flatMap(({ errorH }) => errorH === null ? [] : [errorH]).sort((a, b) => a - b)
  const rank = Math.ceil(sortedErrorsH.length * ratio / (ratio + 1))
  const advanceH = Math.max(0, sortedErrorsH[rank - 1] ?? 0)

  const evaluation = Array.from({ length: CASES_PER_SPLIT }, (_, index) => forecastCase(SPLITS[1], index))
  const rows = [...calibration, ...evaluation].map(row => {
    const adjustedH = advanceForecast(row.predictionH, advanceH, cutoffH)
    const adjustedErrorH = adjustedH === null ? null : adjustedH - row.truth
    return {
      ...row,
      adjustedH,
      adjustedErrorH,
      baseLoss: row.errorH === null ? null : asymmetricLoss(row.errorH, ratio),
      adjustedLoss: adjustedErrorH === null ? null : asymmetricLoss(adjustedErrorH, ratio),
    }
  })

  return { ratio, advanceH, cutoffH, rows }
}
