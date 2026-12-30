import { measure, type InstrumentConfig } from './instrument'
import { projection, stations } from './radarFusion'

const MIME = 'application/x-ndjson'
const STEP_MIN = 5
const CUTOFF_H = 20
const LABEL_HORIZON_H = 6
const MAX_FAILURE_H = 36
const SAMPLES = CUTOFF_H * 60 / STEP_MIN + 1
const FAILURE_SCENARIOS = ['failure_slow', 'failure_inverse', 'failure_fast'] as const
const CONTROL_SCENARIOS = ['control_stable', 'control_linear', 'control_progressive'] as const

type Split = 'train' | 'validation' | 'test'
type FailureScenario = typeof FAILURE_SCENARIOS[number]
type ControlScenario = typeof CONTROL_SCENARIOS[number]
type Scenario = FailureScenario | ControlScenario
type Plan = { split: Split } & (
  { class: 'failure'; scenario: FailureScenario; near: boolean }
  | { class: 'control'; scenario: ControlScenario }
)
type Random = () => number

function mix(value: number) {
  const first = Math.imul(value ^ (value >>> 16), 0x85ebca6b)
  const second = Math.imul(first ^ (first >>> 13), 0xc2b2ae35)
  return (second ^ (second >>> 16)) >>> 0
}

function randomSequence(seed: number): Random {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32
  }
}

function shuffle<T>(values: T[], random: Random) {
  for (let index = values.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1))
    const current = values[index]!
    values[index] = values[other]!
    values[other] = current
  }
  return values
}

function stratifiedPlans(splits: Record<Split, number>, random: Random) {
  const plans: Plan[] = []
  for (const split of ['train', 'validation', 'test'] as const) {
    const perClass = splits[split] / 2
    const nearCount = Math.round(perClass * 3 / 8)
    const near = shuffle(Array.from({ length: perClass }, (_, index) => index < nearCount), random)
    const failures = shuffle([...FAILURE_SCENARIOS], random)
    const controls = shuffle([...CONTROL_SCENARIOS], random)
    for (let index = 0; index < perClass; index++) {
      plans.push({ split, class: 'failure', scenario: failures[index % failures.length]!, near: near[index]! })
      plans.push({ split, class: 'control', scenario: controls[index % controls.length]! })
    }
  }
  return shuffle(plans, random)
}

function guideShape(scenario: Scenario, failureH: number | null, random: Random) {
  const draw = random()
  switch (scenario) {
    case 'control_stable':
      return () => 0
    case 'control_linear':
      return (time: number) => time / CUTOFF_H
    case 'control_progressive':
      return (time: number) => (time / CUTOFF_H) ** (1.1 + 0.6 * draw)
    default: {
      const exponent = scenario === 'failure_slow' ? 0.8 + 0.15 * draw
        : scenario === 'failure_fast' ? 1.05 + 0.15 * draw : 1
      const collapse = failureH!
      // Integral de la ley de velocidad de potencia, normalizada al corte fijo.
      const integrated = (time: number) => {
        const logRemaining = Math.log1p(-time / collapse)
        return exponent === 1 ? -logRemaining : -Math.expm1((1 - exponent) * logRemaining) / (1 - exponent)
      }
      const end = integrated(CUTOFF_H)
      return (time: number) => integrated(time) / end
    }
  }
}

function roundReading(value: number | null) {
  return value === null ? null : Math.round(value * 100_000) / 100_000
}

function generateCase(plan: Plan, caseId: string, instrumentSeed: number) {
  const random = randomSequence(instrumentSeed)
  const terminal = (8 + random() * 18) * (random() < 0.5 ? -1 : 1)
  const drift = (random() - 0.5) * 5
  const timing = random()
  const nearStartH = CUTOFF_H + 0.5
  const nearEndH = CUTOFF_H + LABEL_HORIZON_H
  const farIntervals = (MAX_FAILURE_H - nearEndH) * 60 / STEP_MIN
  const failureH = plan.class === 'control' ? null
    : plan.near ? nearStartH + timing * (nearEndH - nearStartH)
      : nearEndH + (1 + Math.floor(timing * farIntervals)) * STEP_MIN / 60
  const shape = guideShape(plan.scenario, failureH, random)
  const guide = Array.from({ length: SAMPLES }, (_, index) => {
    const time = index * STEP_MIN / 60
    return terminal * shape(time) + drift * time / CUTOFF_H
  })

  const targetX = 90 + random() * 125
  const targetY = 70 + random() * 120
  const azimuth = random() * 360
  const outageRadar = Math.floor(random() * stations.length)
  const outageDurationMin = (3 + Math.floor(random() * 22)) * STEP_MIN
  const instrument: InstrumentConfig = {
    seed: instrumentSeed,
    sigmaMm: 0.025 + random() * 0.125,
    atmosphereMm: 0.04 + random() * 0.2,
    lossPct: 0.5 + random() * 7,
    outageStartH: (6 + Math.floor(random() * 207)) * STEP_MIN / 60,
    outageDurationMin,
    blastH: (30 + Math.floor(random() * 181)) * STEP_MIN / 60,
    blastMm: random() < 0.5 ? 0 : (random() - 0.5) * 3,
  }
  const measured = stations.map((station, radarIndex) => {
    const factor = projection(targetX, targetY, azimuth, station.position)
    return measure(guide.map((los, index) => ({
      radar: station.id, time_h: index * STEP_MIN / 60, state: 5, los_mm: los * factor, velocity_mm_hr: null,
    })), { ...instrument, outageDurationMin: radarIndex === outageRadar ? outageDurationMin : 0 }, [station])
  })

  const lines: string[] = []
  let missing = 0
  for (let index = 0; index < SAMPLES; index++) {
    for (const series of measured) {
      const { time_h, radar, status, los_mm, velocity_mm_hr } = series[index]!
      if (los_mm === null) missing++
      lines.push(JSON.stringify({
        case_id: caseId, split: plan.split, time_h, radar, status,
        los_mm: roundReading(los_mm), velocity_mm_hr: roundReading(velocity_mm_hr),
      }))
    }
  }
  const label = {
    case_id: caseId, split: plan.split, class: plan.class, scenario: plan.scenario,
    failure_h: failureH, failure_within_6h: failureH !== null && failureH - CUTOFF_H <= LABEL_HORIZON_H,
  }
  return { observations: new Blob([lines.join('\n') + '\n'], { type: MIME }), label, missing }
}

/** Corpus sintético por escenario. Las lecturas y la verdad se exportan por separado. */
export function generateDataset(count: number, seed: number) {
  if (!Number.isInteger(count) || count < 40 || count > 1000 || count % 40 !== 0) {
    throw new RangeError('La cantidad debe ser un múltiplo de 40 entre 40 y 1000.')
  }
  if (!Number.isSafeInteger(seed) || seed < 0) throw new RangeError('La semilla debe ser un entero seguro no negativo.')

  const splits = { train: count * 28 / 40, validation: count * 6 / 40, test: count * 6 / 40 }
  const lowSeed = seed >>> 0
  const highSeed = Math.floor(seed / 2 ** 32)
  const datasetSeed = mix(lowSeed ^ mix(highSeed) ^ mix(count))
  const corpus = mix(lowSeed ^ mix(highSeed ^ count)).toString(16).padStart(8, '0')
  const plans = stratifiedPlans(splits, randomSequence(datasetSeed))
  const jobs = plans.map((plan, index) => {
    const id = mix(mix(datasetSeed ^ 0x6964) + index).toString(16).padStart(8, '0')
    return { plan, id: `vigia-${corpus}${id}`, instrumentSeed: mix(mix(datasetSeed ^ 0x726164) + index) }
  })
  shuffle(jobs, randomSequence(mix(datasetSeed ^ 0x6f7264)))

  const chunks: Blob[] = []
  const labels: string[] = []
  let missing = 0
  const distribution = {
    train: { failure: 0, control: 0, failureWithin6h: 0 },
    validation: { failure: 0, control: 0, failureWithin6h: 0 },
    test: { failure: 0, control: 0, failureWithin6h: 0 },
  }
  for (const job of jobs) {
    const item = generateCase(job.plan, job.id, job.instrumentSeed)
    chunks.push(item.observations)
    labels.push(JSON.stringify(item.label))
    missing += item.missing
    distribution[item.label.split][item.label.class]++
    if (item.label.failure_within_6h) distribution[item.label.split].failureWithin6h++
  }

  return {
    observations: new Blob(chunks, { type: MIME }),
    labels: new Blob([labels.join('\n') + '\n'], { type: MIME }),
    manifest: {
      schemaVersion: 1, generatorVersion: 'GEOLAB-19', synthetic: true, count, seed, rows: count * SAMPLES * stations.length, missing,
      splits, distribution, sampleIntervalMin: STEP_MIN, observationEndH: CUTOFF_H, labelHorizonH: LABEL_HORIZON_H,
      samplesPerRadar: SAMPLES, radars: stations.map(({ id }) => id),
    },
  }
}
