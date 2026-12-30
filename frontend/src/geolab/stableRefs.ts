import type { Observation } from './forecast'

type ReferenceScore = {
  available: number
  deviation: number | null
  selected: boolean
}

const windowSize = 24
const minimumReferences = 3
const minimumSamples = 12
const minimumAvailable = 0.8
const maximumDeviationMm = 0.75

function rootMeanSquare(values: number[]): number | null {
  if (values.length === 0) return null
  const scale = Math.max(...values.map(Math.abs))
  if (scale === 0 || !Number.isFinite(scale)) return scale
  const squares = values.reduce((sum, value) => sum + (value / scale) ** 2, 0)
  return scale * Math.sqrt(squares / values.length)
}

/** Selecciona referencias según su estabilidad relativa en la grilla LOS compartida.
 * La mediana usa las observaciones originales, incluidas las referencias excluidas.
 * Una deriva común a la mayoría puede desplazar la mediana y sesgar la selección.
 */
export function stableRefs(refs: readonly (readonly Observation[])[]): {
  filtered: Observation[][]
  scores: ReferenceScore[]
} {
  const clock = refs[0] ?? []
  if (clock.some(({ time }, index) => !Number.isFinite(time) || (index > 0 && time <= clock[index - 1]!.time))) {
    throw new RangeError('Los tiempos LOS deben ser finitos y estar en orden estrictamente creciente.')
  }
  if (refs.some(series => series.length !== clock.length || series.some(({ time }, index) => time !== clock[index]!.time))) {
    throw new RangeError('Los tiempos de cada referencia deben coincidir con la grilla LOS.')
  }

  const filtered: Observation[][] = refs.map(() => [])
  const scores: ReferenceScore[] = refs.map(() => ({ available: 0, deviation: null, selected: false }))
  const windows: (number | null)[][] = refs.map(() => Array<number | null>(windowSize).fill(null))
  for (let index = 0; index < clock.length; index++) {
    const time = clock[index]!.time
    const readings = refs.map(series => series[index]!.los)
    const valid = readings.filter((los): los is number => los !== null && Number.isFinite(los))
    let median: number | null = null
    if (valid.length >= minimumReferences) {
      valid.sort((left, right) => left - right)
      const middle = Math.floor(valid.length / 2)
      const high = valid[middle]!
      const low = valid[middle - 1]!
      median = valid.length % 2 ? high : low / 2 + high / 2
    }

    const elapsed = Math.min(index + 1, windowSize)
    const slot = index % windowSize
    for (let refIndex = 0; refIndex < refs.length; refIndex++) {
      const reading = readings[refIndex]!
      const residual = median !== null && reading !== null && Number.isFinite(reading) ? reading - median : null
      const window = windows[refIndex]!
      window[slot] = residual
      const useful = window.filter((value): value is number => value !== null)
      const available = useful.length / elapsed
      const deviation = rootMeanSquare(useful)
      const selected = residual !== null && useful.length >= minimumSamples && available >= minimumAvailable
        && deviation !== null && deviation <= maximumDeviationMm
      scores[refIndex] = { available, deviation, selected }
      filtered[refIndex]!.push({ time, los: selected ? reading : null })
    }
  }

  return { filtered, scores }
}
