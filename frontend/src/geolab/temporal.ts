export type Enu = readonly [number, number, number]
export type TemporalProfile = 'estable' | 'lineal' | 'progresivo' | 'regresivo' | 'falla'

type TemporalOptions = {
  duration_hr: number
  step_min: number
} & (
  | { profile: 'estable'; final_enu_mm?: Enu }
  | { profile: Exclude<TemporalProfile, 'estable'>; final_enu_mm: Enu }
)

export type TemporalSample = {
  time_hr: number
  displacement_enu_mm: Enu
  velocity_enu_mm_hr: Enu | null
}

// El último vector ENU corresponde al instante 30 minutos antes del colapso.
export const failureMarginH = 0.5
export function failureFactor(elapsed: number, duration: number) {
  const collapse = duration + failureMarginH
  return Math.log(collapse / (collapse - elapsed)) / Math.log(collapse / failureMarginH)
}
const profiles: Record<TemporalProfile, (fraction: number, duration: number) => number> = {
  falla: (fraction, duration) => failureFactor(fraction * duration, duration),
  estable: () => 0,
  lineal: fraction => fraction,
  progresivo: fraction => fraction ** 2,
  regresivo: fraction => fraction * (2 - fraction),
}

export function generateTemporal(options: TemporalOptions): TemporalSample[] {
  const { profile, duration_hr, step_min } = options
  if (!Object.prototype.hasOwnProperty.call(profiles, profile)) throw new RangeError('Perfil temporal desconocido')
  if (!(Number.isFinite(duration_hr) && duration_hr > 0)) {
    throw new RangeError('Duración inválida')
  }
  if (!(Number.isFinite(step_min) && step_min > 0)) throw new RangeError('Paso inválido')

  const zero: Enu = [0, 0, 0]
  const final = profile === 'estable' ? options.final_enu_mm ?? zero : options.final_enu_mm
  if (!Array.isArray(final) || final.length !== 3 ||
      ![final[0], final[1], final[2]].every(Number.isFinite)) {
    throw new RangeError('Desplazamiento final ENU inválido')
  }
  if (profile === 'estable' && final.some(component => component !== 0)) {
    throw new RangeError('El perfil estable requiere desplazamiento final cero')
  }

  const step_hr = step_min / 60
  const intervalCount = Math.ceil(duration_hr / step_hr)
  if (!(step_hr > 0 && intervalCount < 2 ** 32 - 1)) {
    throw new RangeError('La combinación de paso y duración produce demasiadas muestras')
  }

  const samples: TemporalSample[] = [
    { time_hr: 0, displacement_enu_mm: zero, velocity_enu_mm_hr: null },
  ]
  const scale = profiles[profile]
  const [east, north, up] = final
  let previous = samples[0]!

  function append(time_hr: number) {
    const fraction = scale(time_hr / duration_hr, duration_hr)
    const displacement: Enu = fraction === 0 ? zero : [east * fraction, north * fraction, up * fraction]
    const elapsed = time_hr - previous.time_hr
    const velocity: Enu = [
      (displacement[0] - previous.displacement_enu_mm[0]) / elapsed,
      (displacement[1] - previous.displacement_enu_mm[1]) / elapsed,
      (displacement[2] - previous.displacement_enu_mm[2]) / elapsed,
    ]
    if (!velocity.every(Number.isFinite)) throw new RangeError('Velocidad ENU fuera de rango')
    previous = { time_hr, displacement_enu_mm: displacement, velocity_enu_mm_hr: velocity }
    samples.push(previous)
  }

  for (let index = 1; index < intervalCount; index++) {
    const time = (step_min * index) / 60
    if (time < duration_hr) append(time)
  }
  append(duration_hr)
  return samples
}
