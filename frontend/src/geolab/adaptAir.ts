import { compensate } from './compensate'
import type { Observation } from './forecast'

const WINDOW_SIZE = 12
const MAD_SCALE = 1.4826
const NOISE_FLOOR_MM = 0.05

/** Pondera la corrección LOS con las últimas 12 lecturas comunes contiguas, incluida la actual. */
export function adaptAir(
  target: readonly Observation[],
  refs: readonly (readonly Observation[])[],
) {
  const window: { signal: number; noise: number }[] = []

  return compensate(target, refs).map(({ time, air, mad, n }, index) => {
    if (air === null || mad === null) {
      window.length = 0
      return { time, los: null, air, mad, n, weight: null }
    }

    window.push({ signal: air ** 2, noise: Math.max(NOISE_FLOOR_MM, MAD_SCALE * mad) ** 2 })
    if (window.length > WINDOW_SIZE) window.shift()

    const signal = window.reduce((sum, reading) => sum + reading.signal / window.length, 0)
    const noise = window.reduce((sum, reading) => sum + reading.noise / window.length, 0)
    const weight = signal > noise ? 1 - noise / signal : 0
    const original = target[index]!.los
    const corrected = original === null ? null : original - weight * air

    return {
      time,
      los: corrected !== null && Number.isFinite(corrected) ? corrected : null,
      air,
      mad,
      n,
      weight,
    }
  })
}
