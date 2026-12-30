import { isInOutage, measure, type InstrumentConfig, type MeasuredRow } from './instrument'
import { observe } from './los'
import { localFactor } from './mechanisms'
import type { simulateArea } from './simulateArea'

export type PixelStatus = 'ok' | 'geometry' | 'outage' | 'coherence' | 'tracking'

export type PixelFrame = {
  indices: Uint32Array
  los: Float64Array
  velocity: Float64Array
  status: PixelStatus[]
}

export type AnalysisFrame = PixelFrame & { acceleration: Float64Array }

export type PixelPoint = {
  time: number
  los: number | null
  velocity: number | null
  acceleration: number | null
  status: PixelStatus
}

export type PixelSummaryPoint = Pick<PixelPoint, 'time' | 'velocity' | 'acceleration'>

export type PixelSource = {
  frame(radar: string, index: number): PixelFrame
  analyze?(radar: string, index: number, windowMin: number): AnalysisFrame
  history?(radar: string, flat: number, windowMin: number): PixelPoint[]
  summary?(radar: string, windowMin: number): PixelSummaryPoint[]
  summaryAsync?(radar: string, windowMin: number, signal?: AbortSignal): Promise<PixelSummaryPoint[]>
  measured: MeasuredRow[]
}

type Area = ReturnType<typeof simulateArea>
type Sample = {
  row: Area['rows'][number]
  outputIndex: number
  intervalHours: number
  outage: boolean
  blast: number
  phaseA: number
  phaseB: number
  key: number
}

type RadarSetup = {
  projected: Float64Array
  visible: number
  seed: number
  samples: Sample[]
}

type RadarModel = RadarSetup & {
  readings: Float64Array
  statuses: Uint8Array
  blockSum: Float64Array
  blockMoment: Float64Array
  cadence: number
  regularStart: Uint32Array
  windows: Map<number, WindowPlan>
}

type WindowPlan = {
  native: boolean
  intervals: number
  divisor: number
  frames: Map<number, Float64Array>
  summary?: PixelSummaryPoint[]
}

const MAX_PIXEL_OBSERVATIONS = 10_000_000
const TAU = 2 * Math.PI
const TILE_SIZE = 4
const TILE_DURATION = 4
const BLOCK_SIZE = 16
const BLOCK_MIDPOINT = (BLOCK_SIZE - 1) / 2
const MAX_CACHED_FRAMES = 4
const MAX_CACHED_FRAME_VALUES = 250_000
const SUMMARY_CHUNK = 125_000
const statuses = ['ok', 'geometry', 'outage', 'coherence', 'tracking'] as const

function finiteOrNull(value: number) {
  return Number.isFinite(value) ? value : null
}

function mix(value: number) {
  const first = Math.imul(value ^ (value >>> 16), 0x85ebca6b)
  const second = Math.imul(first ^ (first >>> 13), 0xc2b2ae35)
  return (second ^ (second >>> 16)) >>> 0
}

function uniform(key: number) {
  return mix(key) / 2 ** 32
}

function keyed(base: number, value: number) {
  return base ^ Math.imul(value + 1, 0x9e3779b1)
}

function radarKey(seed: number, id: string) {
  let key = seed ^ 0x811c9dc5
  for (let i = 0; i < id.length; i++) {
    key = Math.imul(key ^ id.charCodeAt(i), 16777619)
  }
  return mix(key)
}

/**
 * Construye una fuente de lecturas sobre los nodos válidos del AOI. El límite
 * de salto se aplica a lecturas candidatas de instantes contiguos y cero lo
 * desactiva. La velocidad requiere dos lecturas válidas consecutivas.
 */
export function createPixels(
  terrain: Parameters<typeof simulateArea>[0],
  radars: Parameters<typeof simulateArea>[1],
  area: Area,
  config: InstrumentConfig,
  maxStepMm: number,
): PixelSource {
  if (!Number.isFinite(maxStepMm) || maxStepMm < 0) {
    throw new RangeError('El incremento máximo por muestra debe ser finito y no negativo')
  }
  if (area.total * area.rows.length > MAX_PIXEL_OBSERVATIONS) {
    throw new RangeError('La simulación por píxel supera 10.000.000 de evaluaciones. Reduce el AOI, los radares o las muestras.')
  }
  // Reutiliza la validación instrumental sin generar una segunda serie.
  measure([], config, radars)

  const { seed, sigmaMm, lossPct, atmosphereMm, outageStartH, outageDurationMin, blastH, blastMm } = config
  const outageEnd = outageStartH + outageDurationMin / 60
  const seedKey = mix(seed ^ mix(Math.floor(seed / 2 ** 32)))
  const phaseA = TAU * uniform(seedKey ^ 0xc859064e)
  const phaseB = TAU * uniform(seedKey ^ 0x7a951f9d)
  const { weights, vectors, onset, factors, profile, durationHours } = area.field
  const indices = new Uint32Array(area.total)
  const tileKeys = lossPct > 0 && lossPct < 100 ? new Uint32Array(area.total) : undefined
  const spaceA = atmosphereMm !== 0 ? new Float64Array(area.total) : undefined
  const spaceB = atmosphereMm !== 0 ? new Float64Array(area.total) : undefined
  const columns = terrain.grid[0]!.length
  const tileColumns = Math.ceil(columns / TILE_SIZE)

  let offset = 0
  for (let index = 0; index < weights.length; index++) {
    if (!(weights[index]! >= 0)) continue
    indices[offset] = index
    if (tileKeys || (spaceA && spaceB)) {
      const row = Math.floor(index / columns)
      const column = index % columns
      if (tileKeys) {
        tileKeys[offset] = mix(Math.floor(row / TILE_SIZE) * tileColumns + Math.floor(column / TILE_SIZE) + 1)
      }
      if (spaceA && spaceB) {
        const x = terrain.bounds.min_x + column * terrain.resolution
        const y = terrain.bounds.min_y + row * terrain.resolution
        const z = terrain.grid[row]![column]!
        spaceA[offset] = TAU * ((x / 480 + y / 690 + z / 1100) % 1)
        spaceB[offset] = TAU * ((x / 970 - y / 550 + z / 730) % 1)
      }
    }
    offset++
  }

  const setups = new Map<string, RadarSetup>()
  for (const { id, position, coverage } of radars) {
    const projected = new Float64Array(indices.length)
    let visible = 0
    for (let cell = 0; cell < indices.length; cell++) {
      const index = indices[cell]!
      const vector = index * 3
      const { los_mm } = observe(terrain, position, coverage, index,
        [vectors[vector]!, vectors[vector + 1]!, vectors[vector + 2]!])
      projected[cell] = los_mm ?? NaN
      if (los_mm !== null) visible++
    }
    setups.set(id, { projected, visible, seed: radarKey(seedKey, id), samples: [] })
  }

  for (const [outputIndex, row] of area.rows.entries()) {
    const model = setups.get(row.radar)
    if (!model) throw new RangeError('Radar de la serie LOS desconocido')
    const index = model.samples.length
    const prior = model.samples[index - 1]
    const time = row.time_h
    const elapsed = (time - blastH) / 0.25
    const decay = blastMm !== 0 && elapsed >= 0 ? Math.exp(-elapsed) : 0
    model.samples.push({
      row,
      outputIndex,
      intervalHours: prior ? time - prior.row.time_h : 0,
      outage: isInOutage(time, outageStartH, outageEnd),
      blast: decay > 0 ? blastMm * decay * Math.cos(TAU * elapsed) : 0,
      phaseA: phaseA + TAU * ((time / 9) % 1),
      phaseB: phaseB - TAU * ((time / 5) % 1),
      key: mix(keyed(model.seed, index)),
    })
  }

  function candidate(model: RadarSetup, cell: number, index: number): number {
    const sample = model.samples[index]
    const projection = model.projected[cell]!
    if (!sample || sample.outage || Number.isNaN(projection) || lossPct === 100) return NaN
    const flat = indices[cell]!
    const key = keyed(sample.key, flat)
    if (tileKeys) {
      // Parte de las pérdidas se comparte entre vecinos y persiste varios escaneos.
      const tile = tileKeys[cell]!
      const window = Math.floor((index + tile % TILE_DURATION) / TILE_DURATION)
      const groupKey = keyed(model.seed ^ tile ^ 0x86ab1f03, window)
      const shared = uniform(key ^ 0x63c96855) < 0.8
      if (100 * uniform(shared ? groupKey : key ^ 0xaf9c47e6) < lossPct) return NaN
    }

    const start = onset[flat]!
    const factor = start === 0 ? factors[index]! : localFactor(profile, sample.row.time_h, start, durationHours)
    let reading = projection * factor
    if (sigmaMm !== 0) {
      const u = 1 - uniform(key ^ 0x2e9b0def)
      const v = uniform(key ^ 0x425bd312)
      reading += sigmaMm * Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v)
    }
    if (spaceA && spaceB) {
      reading += atmosphereMm * ((Math.sin(spaceA[cell]! + sample.phaseA) + Math.sin(spaceB[cell]! + sample.phaseB)) / 2)
    }
    reading += sample.blast
    if (!Number.isFinite(reading)) throw new RangeError('Medición por píxel fuera de rango')
    return reading === 0 ? 0 : reading
  }

  function exceedsStep(current: number, previous: number) {
    // Una candidata ausente reinicia la referencia, incluso durante un corte.
    if (maxStepMm === 0) return false
    const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(current), Math.abs(previous), maxStepMm)
    return Math.abs(current - previous) - maxStepMm > tolerance
  }

  function rate(current: number, previous: number, hours: number) {
    const velocity = (current - previous) / hours
    if (!Number.isFinite(velocity)) throw new RangeError('Velocidad por píxel fuera de rango')
    return velocity
  }

  const measured = new Array<MeasuredRow>(area.rows.length)
  const models = new Map<string, RadarModel>()
  for (const [id, setup] of setups) {
    const { samples, projected, visible } = setup
    const count = samples.length
    const observations = count * indices.length
    const blocks = Math.floor(count / BLOCK_SIZE)
    const readings = new Float64Array(observations)
    const codes = new Uint8Array(observations)
    const blockSum = new Float64Array(blocks * indices.length)
    const blockMoment = new Float64Array(blockSum.length)
    const valid = new Uint32Array(count)
    const velocities = new Uint32Array(count)
    const tracking = new Uint32Array(count)
    const meanLos = new Float64Array(count)
    const meanVelocity = new Float64Array(count)
    const cadence = samples[1]?.intervalHours ?? 0
    const regularStart = new Uint32Array(count)
    for (let index = 1; index < count; index++) {
      const { intervalHours, row } = samples[index]!
      const tolerance = 8 * Number.EPSILON * Math.max(cadence, row.time_h)
      regularStart[index] = Math.abs(intervalHours - cadence) <= tolerance ? regularStart[index - 1]! : index
    }

    for (let cell = 0; cell < indices.length; cell++) {
      let prior = NaN
      let previousValid = NaN
      let base = 0
      let sum = 0
      let moment = 0
      const first = cell * count
      for (let index = 0; index < count; index++) {
        const sample = samples[index]!
        const current = candidate(setup, cell, index)
        const lost = exceedsStep(current, prior)
        // El seguimiento usa la candidata anterior incluso si fue rechazada.
        prior = current
        let code = 0
        if (Number.isNaN(current)) {
          code = Number.isNaN(projected[cell]) ? 1 : sample.outage ? 2 : 3
        } else if (lost) {
          code = 4
        }
        const reading = code === 0 ? current : NaN
        readings[first + index] = reading
        codes[first + index] = code
        if (lost) tracking[index]!++
        if (code === 0) {
          const observed = ++valid[index]!
          meanLos[index]! += current / observed - meanLos[index]! / observed
          if (!Number.isNaN(previousValid)) {
            const velocity = rate(current, previousValid, sample.intervalHours)
            const measuredRates = ++velocities[index]!
            meanVelocity[index]! += velocity / measuredRates - meanVelocity[index]! / measuredRates
          }
        }
        previousValid = reading

        // Momentos de bloques completos para consultar un instante sin recorrer toda su ventana.
        const position = index % BLOCK_SIZE
        if (position === 0) {
          base = reading
          sum = 0
          moment = 0
        }
        const delta = reading - base
        sum += delta
        moment += (position - BLOCK_MIDPOINT) * delta
        if (position === BLOCK_SIZE - 1) {
          const block = cell * blocks + Math.floor(index / BLOCK_SIZE)
          blockSum[block] = sum
          blockMoment[block] = moment
        }
      }
    }
    for (const [index, sample] of samples.entries()) {
      let status: MeasuredRow['status'] = 'ok'
      if (valid[index] === 0) {
        if (visible === 0) status = 'geometry'
        else if (sample.outage) status = 'outage'
        else if (tracking[index]! > 0) status = 'tracking'
        else status = 'coherence'
      }
      measured[sample.outputIndex] = {
        ...sample.row,
        status,
        los_mm: valid[index]! > 0 ? meanLos[index]! : null,
        velocity_mm_hr: velocities[index]! > 0 ? meanVelocity[index]! : null,
        n_valid: valid[index],
        n_velocity: velocities[index],
      }
    }
    models.set(id, { ...setup, readings, statuses: codes, blockSum, blockMoment, cadence, regularStart, windows: new Map() })
  }

  // Las medias se conservan por radar y ventana. La serie densa más reciente
  // se comparte con mapa e historial sin retener un cubo por cada combinación.
  let activeRates: { model: RadarModel; window: WindowPlan; rates: Float64Array } | undefined

  function radarModel(radar: string) {
    const model = models.get(radar)
    if (!model) throw new RangeError('Radar o instante fuera de la simulación')
    return model
  }

  function frameModel(radar: string, index: number) {
    const model = radarModel(radar)
    if (!Number.isInteger(index) || !model.samples[index]) throw new RangeError('Radar o instante fuera de la simulación')
    return model
  }

  function getWindow(model: RadarModel, minutes: number) {
    if (!Number.isFinite(minutes) || minutes < 0) throw new RangeError('Ventana de velocidad inválida')
    const native = minutes === 0
    const ratio = minutes / (60 * model.cadence)
    const intervals = native ? 1 : Number.isFinite(ratio)
      ? Math.max(1, Math.ceil(ratio - 8 * Number.EPSILON * ratio)) : Infinity
    const key = native ? 0 : intervals
    const existing = model.windows.get(key)
    if (existing) return existing
    const length = intervals + 1
    const window: WindowPlan = {
      native, intervals,
      divisor: model.cadence * (length * (length ** 2 - 1) / 12),
      frames: new Map(),
    }
    model.windows.set(key, window)
    return window
  }

  function nativeRate(model: RadarModel, index: number, position: number) {
    if (index === 0) return NaN
    const current = model.readings[position]!
    const prior = model.readings[position - 1]!
    return Number.isNaN(current) || Number.isNaN(prior) ? NaN : rate(current, prior, model.samples[index]!.intervalHours)
  }

  function slope(moment: number, window: WindowPlan) {
    const velocity = moment / window.divisor
    if (!Number.isFinite(velocity)) throw new RangeError('Velocidad por píxel fuera de rango')
    return velocity === 0 ? 0 : velocity
  }

  function regressionAt(model: RadarModel, index: number, cell: number, window: WindowPlan) {
    const count = model.samples.length
    const first = cell * count
    const base = model.readings[first + index]!
    if (Number.isNaN(base)) return NaN
    const blocks = Math.floor(count / BLOCK_SIZE)
    const start = index - window.intervals
    const center = start + window.intervals / 2
    let moment = 0
    let sample = start
    while (sample <= index) {
      const delta = model.readings[first + sample]! - base
      if (Number.isNaN(delta)) return NaN
      if (sample % BLOCK_SIZE === 0 && sample + BLOCK_SIZE - 1 <= index) {
        const block = cell * blocks + sample / BLOCK_SIZE
        const sum = model.blockSum[block]!
        if (Number.isNaN(sum)) return NaN
        moment += model.blockMoment[block]! + (sample + BLOCK_MIDPOINT - center) * (sum + BLOCK_SIZE * delta)
        sample += BLOCK_SIZE
      } else {
        moment += (sample - center) * delta
        sample++
      }
    }
    return slope(moment, window)
  }

  function seriesRates(model: RadarModel, cell: number, window: WindowPlan, rates: Float64Array, output: number) {
    const count = model.samples.length
    const first = cell * count
    if (window.native) {
      for (let index = 0; index < count; index++) rates[output + index] = nativeRate(model, index, first + index)
      return
    }
    const length = window.intervals + 1
    if (length > count) {
      rates.fill(NaN, output, output + count)
      return
    }
    const center = window.intervals / 2
    let run = 0
    let updates = 0
    let base = 0
    let sum = 0
    let moment = 0
    for (let index = 0; index < count; index++) {
      const current = model.readings[first + index]!
      rates[output + index] = NaN
      if (Number.isNaN(current)) {
        run = 0
        continue
      }
      if (index === model.regularStart[index]) run = 0
      if (run === 0) {
        base = current
        sum = 0
        moment = 0
        updates = 0
      }
      const delta = current - base
      if (run < length) {
        sum += delta
        moment += (run - center) * delta
        run++
      } else if (updates === length) {
        // Volver a centrar periódicamente limita el error acumulado al deslizar.
        const start = first + index - window.intervals
        base = model.readings[start]!
        sum = 0
        moment = 0
        for (let position = 0; position < length; position++) {
          const value = model.readings[start + position]! - base
          sum += value
          moment += (position - center) * value
        }
        updates = 0
      } else {
        const outgoing = model.readings[first + index - length]! - base
        moment += (center + 1) * outgoing - sum + center * delta
        sum += delta - outgoing
        updates++
      }
      if (run === length) rates[output + index] = slope(moment, window)
    }
  }

  function velocitiesAt(model: RadarModel, index: number, window: WindowPlan) {
    const stored = window.frames.get(index)
    if (stored) return stored
    const velocity = new Float64Array(indices.length).fill(NaN)
    if (index < window.intervals || (!window.native && index - model.regularStart[index]! < window.intervals)) {
      return velocity
    }
    const count = model.samples.length
    const ready = activeRates?.model === model && activeRates.window === window ? activeRates.rates : undefined
    for (let cell = 0; cell < indices.length; cell++) {
      const position = cell * count + index
      velocity[cell] = ready ? ready[position]! : window.native ? nativeRate(model, index, position)
        : regressionAt(model, index, cell, window)
    }
    const capacity = Math.min(MAX_CACHED_FRAMES, Math.floor(MAX_CACHED_FRAME_VALUES / indices.length))
    if (capacity > 0) {
      if (window.frames.size === capacity) window.frames.delete(window.frames.keys().next().value!)
      window.frames.set(index, velocity)
    }
    return velocity
  }

  function accelerationAt(current: number, previous: number, hours: number) {
    if (!Number.isFinite(current) || !Number.isFinite(previous)) return NaN
    const value = (current - previous) / hours
    if (!Number.isFinite(value)) throw new RangeError('Aceleración por píxel fuera de rango')
    return value === 0 ? 0 : value
  }

  function accelerationHours(model: RadarModel, index: number) {
    // Las velocidades consecutivas representan los centros de sus intervalos.
    const current = model.samples[index]!.intervalHours
    const previous = model.samples[index - 1]?.intervalHours ?? 0
    return current / 2 + previous / 2
  }

  function observationsAt(model: RadarModel, index: number) {
    const los = new Float64Array(indices.length)
    const status = new Array<PixelStatus>(indices.length)
    const count = model.samples.length
    for (let cell = 0; cell < indices.length; cell++) {
      const position = cell * count + index
      los[cell] = model.readings[position]!
      status[cell] = statuses[model.statuses[position]!]!
    }
    return { indices: indices.slice(), los, status }
  }

  function* summarize(model: RadarModel, window: WindowPlan) {
    const count = model.samples.length
    const points: PixelSummaryPoint[] = model.samples.map(sample => ({ time: sample.row.time_h, velocity: null, acceleration: null }))
    if (window.intervals >= count || indices.length === 0) return { points, rates: undefined }
    const rates = new Float64Array(model.readings.length)
    const velocityCount = new Uint32Array(count)
    const accelerationCount = new Uint32Array(count)
    const velocityMeans = new Float64Array(count)
    const accelerationMeans = new Float64Array(count)
    let work = 0
    for (let cell = 0; cell < indices.length; cell++) {
      const first = cell * count
      seriesRates(model, cell, window, rates, first)
      for (let index = window.intervals; index < count; index++) {
        const velocity = rates[first + index]!
        if (!Number.isFinite(velocity)) continue
        const contributing = ++velocityCount[index]!
        velocityMeans[index]! += velocity / contributing - velocityMeans[index]! / contributing
        const acceleration = accelerationAt(velocity, rates[first + index - 1]!, accelerationHours(model, index))
        if (Number.isFinite(acceleration)) {
          const accelerating = ++accelerationCount[index]!
          accelerationMeans[index]! += acceleration / accelerating - accelerationMeans[index]! / accelerating
        }
      }
      work += count
      if (work >= SUMMARY_CHUNK) {
        work = 0
        yield
      }
    }
    for (let index = window.intervals; index < count; index++) {
      if (velocityCount[index]) points[index]!.velocity = velocityMeans[index]!
      if (accelerationCount[index]) points[index]!.acceleration = accelerationMeans[index]!
    }
    return { points, rates }
  }

  function cacheSummary(model: RadarModel, window: WindowPlan, result: { points: PixelSummaryPoint[]; rates?: Float64Array }) {
    window.summary = result.points
    if (result.rates) {
      activeRates = { model, window, rates: result.rates }
      window.frames.clear()
    }
    return result.points
  }

  return {
    measured,
    frame(radar, index) {
      const model = frameModel(radar, index)
      const window = getWindow(model, 0)
      return { ...observationsAt(model, index), velocity: velocitiesAt(model, index, window).slice() }
    },
    analyze(radar, index, windowMin) {
      const model = frameModel(radar, index)
      const window = getWindow(model, windowMin)
      const velocity = velocitiesAt(model, index, window)
      const acceleration = new Float64Array(indices.length).fill(NaN)
      if (index > window.intervals) {
        const previous = velocitiesAt(model, index - 1, window)
        const hours = accelerationHours(model, index)
        for (let cell = 0; cell < indices.length; cell++) acceleration[cell] = accelerationAt(velocity[cell]!, previous[cell]!, hours)
      }
      return { ...observationsAt(model, index), velocity: velocity.slice(), acceleration }
    },
    history(radar, flat, windowMin) {
      const model = radarModel(radar)
      const window = getWindow(model, windowMin)
      let start = 0
      let end = indices.length
      while (start < end) {
        const middle = start + Math.floor((end - start) / 2)
        if (indices[middle]! < flat) start = middle + 1
        else end = middle
      }
      if (start === indices.length || indices[start] !== flat) return []
      const count = model.samples.length
      const first = start * count
      let velocities: Float64Array
      if (activeRates?.model === model && activeRates.window === window) {
        velocities = activeRates.rates.subarray(first, first + count)
      } else {
        velocities = new Float64Array(count)
        seriesRates(model, start, window, velocities, 0)
      }
      return model.samples.map((sample, index) => {
        const velocity = velocities[index]!
        const previous = velocities[index - 1] ?? NaN
        return {
          time: sample.row.time_h,
          status: statuses[model.statuses[first + index]!]!,
          los: finiteOrNull(model.readings[first + index]!),
          velocity: finiteOrNull(velocity),
          acceleration: finiteOrNull(accelerationAt(velocity, previous, accelerationHours(model, index))),
        }
      })
    },
    summary(radar, windowMin) {
      const model = radarModel(radar)
      const window = getWindow(model, windowMin)
      if (window.summary) return window.summary
      const steps = summarize(model, window)
      let step = steps.next()
      while (!step.done) step = steps.next()
      return cacheSummary(model, window, step.value)
    },
    async summaryAsync(radar, windowMin, signal) {
      signal?.throwIfAborted()
      const model = radarModel(radar)
      const window = getWindow(model, windowMin)
      if (window.summary) return window.summary
      const steps = summarize(model, window)
      let step = steps.next()
      while (!step.done) {
        await new Promise<void>(resolve => setTimeout(resolve, 0))
        signal?.throwIfAborted()
        if (window.summary) return window.summary
        step = steps.next()
      }
      return cacheSummary(model, window, step.value)
    },
  }
}
