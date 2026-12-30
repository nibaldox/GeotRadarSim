import { measure } from './instrument'
import type { Observation } from './forecast'
import { failureMarginH } from './temporal'

export const caseLabels = {
  clean: 'Falla · ideal',
  noise: 'Falla · ruido',
  outage: 'Falla · interrupción',
  reverse: 'Falla · alejamiento',
  slow: 'Falla · exponente 0,8',
  fast: 'Falla · exponente 1,2',
  stable: 'Control · estable',
  linear: 'Control · lineal',
  pulse: 'Control · tronadura',
}
export type CaseName = keyof typeof caseLabels

/** Ensayos puntuales de cinemática LOS. El generador conserva la verdad fuera de las lecturas. */
export function failureCase(name: CaseName, collapse = 24, seed = 84) {
  if (!Number.isInteger(collapse) || collapse < 12 || collapse > 36) throw new RangeError('Colapso fuera del ensayo')
  const control = ['stable','linear','pulse'].includes(name)
  const horizon = control ? 24 : collapse - failureMarginH
  const power = name === 'slow' ? 0.8 : name === 'fast' ? 1.2 : 1
  const rows = Array.from({ length: horizon * 12 + 1 }, (_, i) => {
    const time_h = i / 12
    const ratio = 1 - time_h / collapse
    const deformation = control ? 0 : power === 1 ? -Math.log(ratio) : (1 - ratio ** (1 - power)) / (1 - power)
    const los_mm = control ? name === 'linear' ? -0.8 * time_h : 0 : (name === 'reverse' ? 18 : -18) * deformation
    return { radar: 'R1', time_h, state: 5, los_mm, velocity_mm_hr: null }
  })
  const noisy = name !== 'clean' && name !== 'linear' && name !== 'stable'
  const samples = measure(rows, {
    seed, sigmaMm: noisy ? 0.015 : 0, atmosphereMm: noisy ? 0.04 : 0,
    lossPct: 0, outageStartH: collapse - 5, outageDurationMin: name === 'outage' ? 45 : 0,
    blastH: 15, blastMm: name === 'pulse' ? 2 : 0,
  }, [{ id:'R1', position:[0,0,0] }])
  const observed: Observation[] = samples.map(({time_h,los_mm}) => ({time: time_h,los: los_mm}))
  return { observed, truth: control ? null : collapse }
}
