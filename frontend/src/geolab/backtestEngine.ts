import { minimumHistoryH, predict, type Observation } from './forecast'

const CUT_INTERVAL_H = 0.5
const MAX_CUT_H = 36
const TIME_TOLERANCE_H = 1e-8

export type BacktestRecord = {
  cutH: number
  attempted: boolean
  failureH: number | null
  r2: number | null
  errorMin: number | null
  reason: string
}

export function backtest(rows: readonly Observation[], truth: number | null, speedMin: number, fitMin: number) {
  const firstOutside = rows.findIndex(({ time }) => time > MAX_CUT_H + TIME_TOLERANCE_H)
  const length = firstOutside === -1 ? rows.length : firstOutside
  const firstH = rows[0]?.time ?? 0
  const cadenceMin = length > 1 ? (rows[1]!.time - firstH) * 60 : 0
  const historyH = length > 1 ? minimumHistoryH(cadenceMin, speedMin, fitMin) : null
  const truthH = truth !== null && Number.isFinite(truth) ? truth : null
  const records: BacktestRecord[] = []
  let attempts = 0
  let issued = 0
  let firstCutH: number | null = null
  let errorSum = 0
  let absoluteErrorSum = 0

  for (let index = 0; index < length; index++) {
    const { time: cutH } = rows[index]!
    const scheduledH = Math.round(cutH / CUT_INTERVAL_H) * CUT_INTERVAL_H
    if (index !== length - 1 && Math.abs(cutH - scheduledH) > TIME_TOLERANCE_H) continue

    if (historyH === null || cutH - firstH + TIME_TOLERANCE_H < historyH) {
      const reason = historyH === Infinity
        ? 'Las ventanas requieren más muestras con esta cadencia.'
        : 'Historial inicial insuficiente para completar ambas ventanas.'
      records.push({ cutH, attempted: false, failureH: null, r2: null, errorMin: null, reason })
      continue
    }

    const { failureH, r2, reason } = predict(rows.slice(0, index + 1), speedMin, fitMin)
    const errorMin = failureH === null || truthH === null ? null : (failureH - truthH) * 60
    attempts++
    if (failureH !== null) {
      issued++
      firstCutH ??= cutH
    }
    if (errorMin !== null) {
      errorSum += errorMin
      absoluteErrorSum += Math.abs(errorMin)
    }
    records.push({ cutH, attempted: true, failureH, r2, errorMin, reason })
  }

  return {
    attempts,
    issued,
    maeMin: truthH === null || !issued ? null : absoluteErrorSum / issued,
    biasMin: truthH === null || !issued ? null : errorSum / issued,
    firstLeadH: truthH === null || firstCutH === null ? null : truthH - firstCutH,
    truthH,
    records,
  }
}

export function backtestCsv(result: ReturnType<typeof backtest>, speedMin: number, fitMin: number) {
  const columns = 'cut_h,status,failure_h,r2,synthetic_failure_h,error_min,speed_window_min,fit_window_min,reason'
  const lines = result.records.map(record => {
    const status = record.failureH !== null ? 'issued' : record.attempted ? 'abstained' : 'excluded'
    const reason = `"${record.reason.replace(/"/g, '""')}"`
    return [record.cutH, status, record.failureH, record.r2, result.truthH, record.errorMin,
      speedMin, fitMin, reason].join(',')
  })
  return [columns, ...lines].join('\r\n') + '\r\n'
}
