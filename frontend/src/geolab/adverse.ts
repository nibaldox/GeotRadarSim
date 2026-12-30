import { makeAir } from './airField'
import { calibrationCutoffH, simulateIndependentCase, validateSyntheticOptions, type SyntheticGroup } from './calibration'
import { compensate } from './compensate'
import type { Observation } from './forecast'
import { selectModel } from './modelChoice'
import { pipeline } from './pipeline'
import { recover } from './recovery'

const groups = ['ideal', 'noise', 'perturbation', 'interruption', 'control'] as const
const noiseSigma = 0.05
const center = [200, 120] as const
const referenceSites = [[180, 120], [220, 120], [200, 140], [200, 100], [220, 140]] as const

export type AdverseRow = {
  id: string
  seed: number
  airSeed: number
  cohort: 'baseline' | 'spatial' | 'adverse'
  group: SyntheticGroup
  truth: number | null
  drift: number | null
  contaminated: number
  raw: number | null
  fixed: number | null
  adaptive: number | null
  selected: number
}

// Conserva la mezcla, el generador y la asignación de semillas de paired.ts.
function mix(value: number) {
  const first = Math.imul(value ^ (value >>> 16), 0x85ebca6b)
  const second = Math.imul(first ^ (first >>> 13), 0xc2b2ae35)
  return (second ^ (second >>> 16)) >>> 0
}

function referenceNoise(seed: number) {
  let state = seed
  function uniform() {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return (((mixed ^ (mixed >>> 14)) >>> 0) + 0.5) / 2 ** 32
  }
  return () => noiseSigma * Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform())
}

function addField(rows: readonly Observation[], x: number, y: number, air: ReturnType<typeof makeAir>): Observation[] {
  return rows.map(({ time, los }) => ({ time, los: los === null ? null : los + air(x, y, time) }))
}

function diagnose(target: readonly Observation[], refs: readonly (readonly Observation[])[]) {
  const raw = selectModel(target).fit?.failureH ?? null
  const adjusted = compensate(target, refs)
  const corrected = selectModel(adjusted).fit?.failureH ?? null
  const complete = adjusted[adjusted.length - 1]?.time === calibrationCutoffH &&
    adjusted.every(row => row.los !== null)
  const fixed = complete ? corrected : recover(adjusted).failureH
  const { predictionH, selected } = pipeline(target, refs)
  return { raw, fixed, adaptive: predictionH, selected }
}

export function runAdverse(seed = 24, count: 500 | 1000 = 1000): AdverseRow[] {
  validateSyntheticOptions(seed, noiseSigma)
  if (count !== 500 && count !== 1000) throw new RangeError('Elige 500 o 1000 ensayos.')
  const results: AdverseRow[] = []
  const stream = mix(seed ^ 0xffac7109)

  for (let index = 0; index < count; index++) {
    const group = groups[index % groups.length]!
    const { rows, parameters } = simulateIndependentCase(seed, 'stress', index, group, noiseSigma)
    const drift = parameters.perturbation
    const airSeed = mix(stream + 6 * index)
    const commonDrift = rows.map(({ time }) => (drift ?? 0) * (time / calibrationCutoffH) ** 2)
    const noises = referenceSites.map((_, site) => {
      const noise = referenceNoise(mix(stream + 6 * index + site + 1))
      return rows.map(() => noise())
    })
    const refs = noises.map((noise): Observation[] =>
      rows.map(({ time }, step) => ({ time, los: commonDrift[step]! + noise[step]! })),
    )
    const shared = {
      id: parameters.id, seed: parameters.seed, airSeed, group, truth: parameters.failureH, drift,
    }
    results.push({ ...shared, cohort: 'baseline', contaminated: 0, ...diagnose(rows, refs) })

    const air = makeAir(airSeed, 0.5, 60, 4)
    const spatialTarget = addField(rows, ...center, air)
    const spatialRefs = referenceSites.map(([x, y], site) => addField(refs[site]!, x, y, air))
    results.push({ ...shared, cohort: 'spatial', contaminated: 0, ...diagnose(spatialTarget, spatialRefs) })

    const contaminated = index % 4
    const adverseAir = makeAir(airSeed, 1, 30, 2)
    const adverseTarget = addField(rows, ...center, adverseAir)
    const adverseRefs = referenceSites.map(([x, y], site): Observation[] =>
      rows.map(({ time }, step) => {
        const movement = site < contaminated ? 0.5 * Math.max(0, time - 8) : 0
        const los = 0.6 * commonDrift[step]! + noises[site]![step]! + movement + adverseAir(x, y, time)
        return { time, los }
      }),
    )
    results.push({ ...shared, cohort: 'adverse', contaminated, ...diagnose(adverseTarget, adverseRefs) })
  }
  return results
}
