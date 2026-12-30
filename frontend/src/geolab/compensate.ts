import type { Observation } from './forecast'

type CompensatedObservation = Observation & {
  air: number | null
  mad: number | null
  n: number
}

function median(values: number[]): number {
  values.sort((left, right) => left - right)
  const middle = Math.floor(values.length / 2)
  const high = values[middle]!
  if (values.length % 2) return high
  const low = values[middle - 1]!
  const sum = low + high
  return Number.isFinite(sum) ? sum / 2 : low / 2 + high / 2
}

/**
 * Estima el componente común de deriva y atmósfera a partir de referencias
 * sintéticas expresadas en el mismo datum y signo LOS que el objetivo (mm).
 * Cada instante usa únicamente sus propias referencias. Los huecos se pasan
 * como LOS nula en una grilla compartida y estrictamente creciente.
 */
export function compensate(
  target: readonly Observation[],
  refs: readonly (readonly Observation[])[],
): CompensatedObservation[] {
  if (target.some(({ time }, index) => !Number.isFinite(time) || (index > 0 && time <= target[index - 1]!.time))) {
    throw new RangeError('Los tiempos LOS deben ser finitos y estar en orden estrictamente creciente.')
  }
  for (const series of refs) {
    if (series.length !== target.length || series.some(({ time }, index) => time !== target[index]!.time)) {
      throw new RangeError('Los tiempos de cada referencia deben coincidir con los del objetivo.')
    }
  }

  return target.map(({ time, los }, index) => {
    const readings: number[] = []
    for (const series of refs) {
      const value = series[index]!.los
      if (value !== null && Number.isFinite(value)) readings.push(value)
    }

    const n = readings.length
    if (n < 3) return { time, los: null, air: null, mad: null, n }

    const air = median(readings)
    const mad = median(readings.map(value => Math.abs(value - air)))
    const corrected = los === null ? null : los - air
    return {
      time,
      los: corrected !== null && Number.isFinite(corrected) ? corrected : null,
      air,
      mad,
      n,
    }
  })
}
