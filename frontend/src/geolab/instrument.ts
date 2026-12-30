import type { simulateCell } from './simulate'

type Observation = ReturnType<typeof simulateCell>[number]
type Radar = { id: string; position: readonly [number, number, number] }

export type InstrumentConfig = {
  seed: number
  sigmaMm: number
  atmosphereMm: number
  lossPct: number
  outageStartH: number
  outageDurationMin: number
  blastH: number
  blastMm: number
}

export type MeasuredRow = Observation & { status: 'ok' | 'geometry' | 'outage' | 'coherence' | 'tracking'; n_valid?: number; n_velocity?: number }

export function isInOutage(time: number, start: number, end: number) {
  // Los tiempos de muestreo y los límites pueden llegar por cálculos distintos.
  const tolerance = Math.min(4 * Number.EPSILON * Math.max(Math.abs(start), Math.abs(end)), (end - start) / 4)
  return time - start >= -tolerance && end - time > tolerance
}

function uniform(seed: number, key: string) {
  let hash = seed | 0
  for (let index = 0; index < key.length; index++) {
    hash = Math.imul(hash ^ key.charCodeAt(index), 16777619)
  }
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b)
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35)
  return ((hash ^ (hash >>> 16)) >>> 0) / 2 ** 32
}

/**
 * Ruido blanco N(0, sigmaMm²) por Box–Muller. Atmósfera como promedio de dos ondas
 * seno con fases compartidas y escalas de cientos de metros y varias horas.
 * La tronadura añade blastMm · exp(−Δh/0,25) · cos(2πΔh/0,25) desde blastH.
 * Las pérdidas Bernoulli usan otra secuencia. El corte incluye su inicio y excluye su fin.
 */
export function measure(
  rows: ReturnType<typeof simulateCell>,
  config: InstrumentConfig,
  radars: readonly Radar[],
): MeasuredRow[] {
  const { seed, sigmaMm, atmosphereMm, lossPct, outageStartH, outageDurationMin, blastH, blastMm } = config
  if (!Number.isSafeInteger(seed) || seed < 0 ||
      ![sigmaMm, atmosphereMm, lossPct, outageStartH, outageDurationMin, blastH].every(value => Number.isFinite(value) && value >= 0) ||
      lossPct > 100 || !Number.isFinite(blastMm)) {
    throw new RangeError('Configuración instrumental inválida')
  }
  const outageEnd = outageStartH + outageDurationMin / 60
  if (!Number.isFinite(outageEnd)) throw new RangeError('Fin de corte instrumental fuera de rango')

  const positions = new Map<string, Radar['position']>()
  for (const { id, position } of radars) {
    if (typeof id !== 'string' || !id.trim() || positions.has(id) || position.length !== 3 ||
        ![position[0], position[1], position[2]].every(Number.isFinite)) {
      throw new RangeError('Identificador o posición instrumental inválidos')
    }
    positions.set(id, position)
  }

  const hasAdditiveEffects = sigmaMm !== 0 || atmosphereMm !== 0 || blastMm !== 0
  const tau = 2 * Math.PI
  const seedKey = String(seed)
  const phaseA = tau * uniform(seed, seedKey + ':atmosphere:a')
  const phaseB = tau * uniform(seed, seedKey + ':atmosphere:b')
  const previous = new Map<string, { time: number; reading: number | null }>()

  return rows.map(({ time_h, radar, state, los_mm, velocity_mm_hr }): MeasuredRow => {
    const position = positions.get(radar)
    const prior = previous.get(radar)
    if (!position || !Number.isFinite(time_h) || time_h < 0 ||
        (prior && time_h <= prior.time) || (los_mm !== null && !Number.isFinite(los_mm)) ||
        (velocity_mm_hr !== null && !Number.isFinite(velocity_mm_hr))) {
      throw new RangeError('Serie LOS instrumental inválida')
    }

    const key = JSON.stringify([seed, radar, time_h])
    let status: MeasuredRow['status'] = 'ok'
    if (los_mm === null) status = 'geometry'
    else if (isInOutage(time_h, outageStartH, outageEnd)) status = 'outage'
    else if (100 * uniform(seed, key + ':coherence') < lossPct) status = 'coherence'

    let reading: number | null = null
    let velocity: number | null = null
    if (status === 'ok' && los_mm !== null) {
      reading = los_mm
      if (sigmaMm !== 0) {
        const u = 1 - uniform(seed, key + ':noise:u')
        const v = uniform(seed, key + ':noise:v')
        reading += sigmaMm * Math.sqrt(-2 * Math.log(u)) * Math.cos(tau * v)
      }
      if (atmosphereMm !== 0) {
        const [x, y, z] = position
        const a = x / 480 + y / 690 + z / 1100 + time_h / 9
        const b = x / 970 - y / 550 + z / 730 - time_h / 5
        reading += atmosphereMm * ((Math.sin(tau * (a % 1) + phaseA) + Math.sin(tau * (b % 1) + phaseB)) / 2)
      }
      if (blastMm !== 0 && time_h >= blastH) {
        const elapsed = (time_h - blastH) / 0.25
        const decay = Math.exp(-elapsed)
        if (decay > 0) reading += blastMm * decay * Math.cos(tau * elapsed)
      }
      if (prior && prior.reading !== null) {
        velocity = hasAdditiveEffects ? (reading - prior.reading) / (time_h - prior.time) : velocity_mm_hr
      }
      if (!Number.isFinite(reading) || (velocity !== null && !Number.isFinite(velocity))) {
        throw new RangeError('Medición instrumental fuera de rango')
      }
    }
    previous.set(radar, { time: time_h, reading })
    return { time_h, radar, state, los_mm: reading, velocity_mm_hr: velocity, status }
  })
}
