import { predict, type Observation } from './forecast'

export const maxMonteCarloReplicas = 2000
export const maxMonteCarloSeed = 2 ** 32 - 1

export type MonteCarloOptions = {
  sigmaMm: number
  seed: number
  replicas: number
  speedMin: number
  fitMin: number
}

type Replica = {
  failureH: number | null
  r2: number | null
  reason: string
}

export type MonteCarloResult = {
  options: MonteCarloOptions
  cutoffH: number | null
  records: Replica[]
  issued: number
  abstentions: number
  p05: number | null
  p50: number | null
  p95: number | null
  estimates: number[]
}

function gaussianGenerator(seed: number) {
  let state = seed
  function uniform() {
    // Mulberry32. El desplazamiento evita los extremos 0 y 1 al transformar a normal.
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return (((mixed ^ (mixed >>> 14)) >>> 0) + 0.5) / 2 ** 32
  }
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform())
}

/** Repite el pronóstico sobre el prefijo observado, perturbando solo el LOS disponible. */
export function runMonteCarlo(rows: readonly Observation[], options: MonteCarloOptions): MonteCarloResult {
  const { sigmaMm, seed, replicas, speedMin, fitMin } = options
  if (!Number.isFinite(sigmaMm) || sigmaMm < 0) throw new RangeError('Ingresa un sigma LOS mayor o igual a 0.')
  if (!Number.isInteger(seed) || seed < 0 || seed > maxMonteCarloSeed) {
    throw new RangeError(`Ingresa una semilla entera entre 0 y ${maxMonteCarloSeed}.`)
  }
  if (!Number.isInteger(replicas) || replicas < 1 || replicas > maxMonteCarloReplicas) {
    throw new RangeError(`Ingresa de 1 a ${maxMonteCarloReplicas} réplicas.`)
  }

  const normal = gaussianGenerator(seed)
  const records: Replica[] = []
  const estimates: number[] = []
  for (let index = 0; index < replicas; index++) {
    const observations = sigmaMm === 0 ? rows : rows.map(({ time, los }) => {
      if (los === null || !Number.isFinite(los)) return { time, los }
      const perturbedLos = los + sigmaMm * normal()
      if (!Number.isFinite(perturbedLos)) throw new RangeError('La perturbación LOS excede el rango numérico.')
      return { time, los: perturbedLos }
    })
    const { failureH, r2, reason } = predict(observations, speedMin, fitMin)
    records.push({ failureH, r2, reason })
    if (failureH !== null) estimates.push(failureH)
  }

  estimates.sort((a, b) => a - b)
  const issued = estimates.length
  function percentile(p: number) {
    if (!issued) return null
    const index = (issued - 1) * p
    const lower = Math.floor(index)
    const fraction = index - lower
    const lowH = estimates[lower]!
    const highH = estimates[Math.ceil(index)]!
    return lowH === highH ? lowH : (1 - fraction) * lowH + fraction * highH
  }
  const cutoff = rows[rows.length - 1]?.time
  return {
    options: { ...options }, cutoffH: cutoff !== undefined && Number.isFinite(cutoff) ? cutoff : null,
    records, estimates, issued, abstentions: replicas - issued,
    p05: percentile(0.05), p50: percentile(0.5), p95: percentile(0.95),
  }
}

/** Clases equiespaciadas que incluyen el máximo en la última clase. Recibe la serie ordenada. */
export function failureHistogram(estimates: readonly number[]) {
  if (!estimates.length) return []
  const start = estimates[0]!
  const end = estimates[estimates.length - 1]!
  if (start === end) return [{ start, end, count: estimates.length }]

  const size = Math.min(16, Math.ceil(Math.sqrt(estimates.length)))
  const scale = Math.max(Math.abs(start), Math.abs(end))
  const span = end / scale - start / scale
  const bins = Array.from({ length: size }, (_, index) => {
    const a = index / size
    const b = (index + 1) / size
    return { start: start * (1 - a) + end * a, end: start * (1 - b) + end * b, count: 0 }
  })
  for (const value of estimates) {
    const position = (value / scale - start / scale) / span
    const index = Math.min(size - 1, Math.floor(position * size))
    bins[index]!.count++
  }
  return bins
}

export function monteCarloCsv(result: MonteCarloResult, truth: number | null) {
  const referenceH = truth !== null && Number.isFinite(truth) ? truth : null
  const { sigmaMm, seed, replicas, speedMin, fitMin } = result.options
  const columns = 'replica,cut_h,status,failure_h,r2,reference_h,error_min,sigma_los_mm,seed,replicas,speed_window_min,fit_window_min,reason'
  const lines = result.records.map(({ failureH, r2, reason }, index) => {
    const errorMin = failureH !== null && referenceH !== null ? (failureH - referenceH) * 60 : null
    return [index + 1, result.cutoffH, failureH === null ? 'abstained' : 'issued', failureH, r2,
      referenceH, errorMin, sigmaMm, seed, replicas, speedMin, fitMin, `"${reason.replace(/"/g, '""')}"`].join(',')
  })
  return [columns, ...lines].join('\r\n') + '\r\n'
}
