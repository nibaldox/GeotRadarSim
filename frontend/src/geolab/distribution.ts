export const bandColors = ['#28b7aa', '#ffbf47', '#ed526a'] as const

export function band(value: number, limit: number) {
  return Math.abs(value) >= limit ? 2 : Math.abs(value) >= limit / 2 ? 1 : 0
}

/** Percentiles de magnitud por interpolación lineal entre observaciones ordenadas. */
export function distribution(values: Float64Array, limit: number) {
  const magnitude: number[] = []
  let mean = 0
  const counts = [0, 0, 0]
  for (const value of values) {
    if (!Number.isFinite(value)) continue
    magnitude.push(Math.abs(value))
    mean += value / magnitude.length - mean / magnitude.length
    const group = band(value, limit)
    counts[group] = counts[group]! + 1
  }
  magnitude.sort((a, b) => a - b)
  const valid = magnitude.length
  function quantile(p: number) {
    if (!valid) return null
    const i = (valid - 1) * p
    const lo = Math.floor(i)
    return magnitude[lo]! + (magnitude[Math.ceil(i)]! - magnitude[lo]!) * (i - lo)
  }
  return { valid, missing: values.length - valid, counts, mean: valid ? mean : null,
    p90: quantile(0.9), p95: quantile(0.95), max: quantile(1) }
}
