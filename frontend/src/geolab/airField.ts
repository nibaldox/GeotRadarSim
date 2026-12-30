const MODE_COUNT = 40

/**
 * Perturbación sintética LOS en mm. Las coordenadas x, y están en metros y t en horas.
 * La covarianza de ensamble es σ² exp(−0,5 [(Δx² + Δy²)/lengthM² + Δt²/tauH²]).
 * Cada semilla fija una realización continua del campo con un conjunto finito de modos.
 */
export function makeAir(seed: number, sigma: number, lengthM: number, tauH: number) {
  if (!Number.isSafeInteger(seed) || seed < 0 || !Number.isFinite(sigma) || sigma < 0 ||
      !Number.isFinite(lengthM) || lengthM <= 0 || !Number.isFinite(tauH) || tauH <= 0) {
    throw new RangeError('Configuración del campo atmosférico inválida')
  }
  if (sigma === 0) return (_x: number, _y: number, _t: number) => 0

  let state = (seed | 0) ^ Math.imul(Math.floor(seed / 2 ** 32), 0x85ebca6b)
  function uniform() {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32
  }

  function normalPair() {
    const radius = Math.sqrt(-2 * Math.log(1 - uniform()))
    const angle = 2 * Math.PI * uniform()
    return [radius * Math.cos(angle), radius * Math.sin(angle)] as const
  }

  const frequencyX = new Float64Array(MODE_COUNT)
  const frequencyY = new Float64Array(MODE_COUNT)
  const frequencyT = new Float64Array(MODE_COUNT)
  const amplitude = new Float64Array(MODE_COUNT)
  const phase = new Float64Array(MODE_COUNT)
  for (let mode = 0; mode < MODE_COUNT; mode++) {
    const [cosine, sine] = normalPair()
    const [kx, ky] = normalPair()
    const [kt] = normalPair()
    frequencyX[mode] = kx
    frequencyY[mode] = ky
    frequencyT[mode] = kt
    // a cos(θ) + b sin(θ) se expresa como un solo coseno por modo.
    amplitude[mode] = Math.hypot(cosine, sine) / Math.sqrt(MODE_COUNT)
    phase[mode] = Math.atan2(-sine, cosine)
  }

  return (x: number, y: number, t: number) => {
    const scaledX = x / lengthM
    const scaledY = y / lengthM
    const scaledT = t / tauH
    let value = 0
    for (let mode = 0; mode < MODE_COUNT; mode++) {
      const angle = frequencyX[mode]! * scaledX + frequencyY[mode]! * scaledY +
        frequencyT[mode]! * scaledT + phase[mode]!
      value += amplitude[mode]! * Math.cos(angle)
    }
    return sigma * value
  }
}
