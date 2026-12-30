import { minimumHistoryH, predict, type Observation } from './forecast'

const SPEED_WINDOWS = [30, 60, 120, 180]
const FIT_WINDOWS = [60, 120, 180, 360, 720]
const MAX_CUTS = 5
const CUT_SPACING_H = 0.5
const MIN_ISSUED = 3
const MIN_COVERAGE = 0.8
const TIME_TOLERANCE_H = 1e-8

type AdaptiveCut = {
  cutH: number
  failureH: number | null
  r2: number | null
  reason: string
}

export type AdaptiveCandidate = {
  speed: number
  fit: number
  cuts: AdaptiveCut[]
  issued: number
  coverage: number
  failureH: number | null
  rangeMin: number | null
  limitMin: number | null
  meanR2: number | null
  score: number | null
  reason: string
}

type Selection = AdaptiveCandidate & { failureH: number; rangeMin: number; score: number }

function recentPrefixes(rows: readonly Observation[]) {
  const prefixes: Observation[][] = []
  let nextH = rows[rows.length - 1]?.time ?? 0
  for (let index = rows.length - 1; index >= 0 && prefixes.length < MAX_CUTS; index--) {
    const { time } = rows[index]!
    if (time > nextH + TIME_TOLERANCE_H) continue
    prefixes.push(rows.slice(0, index + 1))
    nextH = time - CUT_SPACING_H
  }
  return prefixes.reverse()
}

function candidateFor(prefixes: readonly Observation[][], speed: number, fit: number): AdaptiveCandidate {
  const cuts = prefixes.map(prefix => {
    const cutH = prefix[prefix.length - 1]!.time
    const { failureH, r2, reason } = predict(prefix, speed, fit)
    return { cutH, failureH, r2, reason }
  })
  const estimates = cuts.flatMap(({ failureH }) => failureH === null ? [] : [failureH])
  const fits = cuts.flatMap(({ failureH, r2 }) => failureH === null || r2 === null ? [] : [r2])
  const issued = estimates.length
  const coverage = issued / cuts.length
  const meanR2 = fits.length ? fits.reduce((sum, value) => sum + value, 0) / fits.length : null
  const rangeMin = issued > 1 ? (Math.max(...estimates) - Math.min(...estimates)) * 60 : null
  const current = cuts[cuts.length - 1]!
  const { failureH } = current
  // La tolerancia crece con la anticipación, con límites absolutos en minutos.
  const limitMin = failureH === null ? null : Math.min(90, Math.max(30, (failureH - current.cutH) * 12))
  const metrics = { speed, fit, cuts, issued, coverage, failureH, rangeMin, limitMin, meanR2, score: null }

  if (limitMin === null) return { ...metrics, reason: current.reason }
  if (issued < MIN_ISSUED || coverage < MIN_COVERAGE || rangeMin === null || meanR2 === null) {
    return { ...metrics, reason: 'Cobertura reciente insuficiente.' }
  }
  if (rangeMin > limitMin) {
    return { ...metrics, reason: 'La variación entre estimaciones supera la tolerancia.' }
  }
  return {
    ...metrics,
    // Menor es mejor. Las abstenciones penalizan incluso cuando se cumple la cobertura mínima.
    score: rangeMin / limitMin + 2 * (1 - coverage) + (1 - meanR2),
    reason: 'Cumple cobertura, ajuste y estabilidad.',
  }
}

function compare(a: AdaptiveCandidate, b: AdaptiveCandidate) {
  return (a.score ?? Infinity) - (b.score ?? Infinity)
    || b.issued - a.issued
    || Number(b.failureH !== null) - Number(a.failureH !== null)
    || (a.rangeMin ?? Infinity) - (b.rangeMin ?? Infinity)
    || (b.meanR2 ?? 0) - (a.meanR2 ?? 0)
    || a.speed - b.speed
    || a.fit - b.fit
}

/** Solo admite el historial observado hasta el corte activo. */
export function adaptive(rows: readonly Observation[]) {
  const lastH = rows[rows.length - 1]?.time ?? null
  const cutH = lastH !== null && Number.isFinite(lastH) ? lastH : null
  const empty = { cutH, candidates: [] as AdaptiveCandidate[], selected: null, cutCount: 0 }
  if (!rows.length) return { ...empty, reason: 'Todavía no hay observaciones en el corte seleccionado.' }
  if (rows.some(({ time }, index) => !Number.isFinite(time) || (index > 0 && time <= rows[index - 1]!.time))) {
    return { ...empty, reason: 'Los tiempos LOS deben ser finitos y estar en orden estrictamente creciente.' }
  }

  const cadenceMin = rows.length > 1 ? (rows[1]!.time - rows[0]!.time) * 60 : 0
  const prefixes = recentPrefixes(rows)
  const candidates = SPEED_WINDOWS.flatMap(speed => FIT_WINDOWS
    .filter(fit => Number.isFinite(minimumHistoryH(cadenceMin, speed, fit)))
    .map(fit => candidateFor(prefixes, speed, fit))).sort(compare)
  const best = candidates[0]
  const selected: Selection | null = best && best.failureH !== null && best.rangeMin !== null && best.score !== null
    ? { ...best, failureH: best.failureH, rangeMin: best.rangeMin, score: best.score }
    : null
  const reason = selected
    ? 'Las ventanas elegidas obtuvieron la mejor combinación de estabilidad, cobertura y R².'
    : candidates.length
      ? 'Ninguna combinación permite sostener un pronóstico estable en el corte actual.'
      : rows.length < 2
        ? 'Avanza el corte para reunir lecturas LOS.'
        : 'Las ventanas disponibles requieren más muestras con esta cadencia.'
  return { cutH, candidates, selected, reason, cutCount: prefixes.length }
}

export function adaptiveCsv(result: ReturnType<typeof adaptive>, truth: number | null) {
  const reference = truth !== null && Number.isFinite(truth) ? truth : null
  const referenceColumns = reference === null ? '' : ',synthetic_failure_h,error_min'
  const header = 'evaluation_cut_h,speed_window_min,fit_window_min,selected,eligible,issued,recent_cuts,range_min,range_limit_min,mean_r2,score,candidate_reason,cut_h,failure_h,r2,forecast_reason'
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`
  const lines = result.candidates.flatMap(candidate => {
    const { speed, fit, score, issued, rangeMin, limitMin, meanR2, reason, cuts } = candidate
    const selected = speed === result.selected?.speed && fit === result.selected.fit
    return cuts.map(cut => {
      const values = [
        result.cutH, speed, fit, selected, score !== null, issued, cuts.length, rangeMin, limitMin,
        meanR2, score, quote(reason), cut.cutH, cut.failureH, cut.r2, quote(cut.reason),
      ]
      if (reference !== null) values.push(reference, cut.failureH === null ? null : (cut.failureH - reference) * 60)
      return values.join(',')
    })
  })
  return [header + referenceColumns, ...lines].join('\r\n') + '\r\n'
}
