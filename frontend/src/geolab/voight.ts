import type { Observation } from './forecast'

export type VoightFit = {
  failureH: number
  p: number
  alpha: number
  rmse: number
  at: (time: number) => number
}

const minP = 0.35
const maxP = 2.75
const maxSearchSamples = 33

// Integral of (1 - x / failure)^(-p), with time and failure normalized by history length.
function integratedVelocity(x: number, failure: number, p: number): number {
  const logRatio = -Math.log1p(-x / failure)
  return failure * (p === 1 ? logRatio : Math.expm1((p - 1) * logRatio) / (p - 1))
}

function minimize(score: (value: number) => number, lower: number, upper: number, iterations: number) {
  const fraction = (Math.sqrt(5) - 1) / 2
  let left = upper - fraction * (upper - lower)
  let right = lower + fraction * (upper - lower)
  let leftScore = score(left)
  let rightScore = score(right)
  for (let index = 0; index < iterations; index++) {
    if (leftScore <= rightScore) {
      upper = right
      right = left
      rightScore = leftScore
      left = upper - fraction * (upper - lower)
      leftScore = score(left)
    } else {
      lower = left
      left = right
      leftScore = rightScore
      right = lower + fraction * (upper - lower)
      rightScore = score(right)
    }
  }
  return leftScore <= rightScore ? { value: left, score: leftScore } : { value: right, score: rightScore }
}

function prepare(samples: readonly { x: number; y: number }[]) {
  const count = samples.length
  const meanY = samples.reduce((sum, sample) => sum + sample.y, 0) / count
  const centeredY = samples.map(sample => sample.y - meanY)
  const varianceY = centeredY.reduce((sum, y) => sum + y * y, 0)
  const basis = new Float64Array(count)

  function regress(failure: number, p: number) {
    let sumBasis = 0
    for (let index = 0; index < count; index++) {
      const x = samples[index]!.x
      const value = p === 0 ? x : integratedVelocity(x, failure, p)
      basis[index] = value
      sumBasis += value
    }
    const meanBasis = sumBasis / count
    let covariance = 0
    let varianceBasis = 0
    for (let index = 0; index < count; index++) {
      const centered = basis[index]! - meanBasis
      varianceBasis += centered * centered
      covariance += centered * centeredY[index]!
    }
    const scale = covariance / varianceBasis
    let sse = 0
    for (let index = 0; index < count; index++) {
      const residual = centeredY[index]! - scale * (basis[index]! - meanBasis)
      sse += residual * residual
    }
    return { offset: meanY - scale * meanBasis, scale, sse }
  }

  return { regress, varianceY }
}

/**
 * Synthetic LOS fit for a single complete, regularly sampled observation window.
 * The signed coefficient preserves the LOS direction. at() returns NaN at or after
 * the estimated failure, outside the forward domain of the fitted curve.
 */
export function fitVoight(rows: readonly Observation[], fixed = false): VoightFit | null {
  if (rows.length < 8) return null
  const first = rows[0]!
  const last = rows[rows.length - 1]!
  const span = last.time - first.time
  const step = rows[1]!.time - first.time
  if (first.los === null || !Number.isFinite(span) || step <= 0 || span <= 0) return null

  const samples: { x: number; y: number }[] = []
  for (let index = 0; index < rows.length; index++) {
    const { time, los } = rows[index]!
    if (los === null || !Number.isFinite(los) || !Number.isFinite(time)) return null
    if (index > 0 && Math.abs(time - rows[index - 1]!.time - step) > step * 1e-6) return null
    samples.push({ x: (time - first.time) / span, y: los - first.los })
  }

  const full = prepare(samples)
  const linear = full.regress(1, 0)
  if (!Number.isFinite(full.varianceY) || linear.sse <= full.varianceY * 1e-8) return null

  const count = Math.min(maxSearchSamples, samples.length)
  const search = prepare(Array.from({ length: count }, (_, index) =>
    samples[Math.round(index * (samples.length - 1) / (count - 1))]!,
  ))
  const lowerGap = Math.log(0.25 * step / span)
  const upperGap = Math.log(4)
  const limitMargin = 0.001
  const searchGap = (p: number) => minimize(
    logGap => search.regress(1 + Math.exp(logGap), p).sse,
    lowerGap, upperGap, 34,
  )
  const p = fixed ? 1 : minimize(value => searchGap(value).score, minP, maxP, 31).value
  const logGap = searchGap(p).value
  if ((!fixed && (p - minP < limitMargin || maxP - p < limitMargin)) ||
      logGap - lowerGap < limitMargin || upperGap - logGap < limitMargin) return null

  const failure = 1 + Math.exp(logGap)
  const failureH = first.time + span * failure
  const { offset, scale, sse } = full.regress(failure, p)
  const speedGain = Math.exp(-p * Math.log1p(-1 / failure))
  if (!Number.isFinite(failureH) || failureH <= last.time || !Number.isFinite(sse) ||
      sse > full.varianceY * 0.05 || sse > linear.sse * 0.65 ||
      speedGain < 1.15 || Math.abs(scale) * speedGain / span < 0.05) return null

  const originLos = first.los
  const originH = first.time
  return {
    failureH,
    p,
    alpha: 1 + 1 / p,
    rmse: Math.sqrt(sse / samples.length),
    at: time => Number.isFinite(time) && time < failureH
      ? originLos + offset + scale * integratedVelocity((time - originH) / span, failure, p)
      : NaN,
  }
}
