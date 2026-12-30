import { makeAir } from './airField'
import { calibrationCutoffH, simulateIndependentCase, validateSyntheticOptions, type SyntheticGroup } from './calibration'
import { compensate } from './compensate'
import type { Observation } from './forecast'
import { selectModel } from './modelChoice'
import { recover } from './recovery'

const groups = ['ideal', 'noise', 'perturbation', 'interruption', 'control'] as const
const noiseSigma = 0.05
const center = [200, 120] as const
const referenceSites = [[180, 120], [220, 120], [200, 140], [200, 100], [220, 140]] as const

export type PairedCohort = 'baseline' | 'spatial'
type Parameters = ReturnType<typeof simulateIndependentCase>['parameters']
export type PairedCase = {
  id: string
  group: SyntheticGroup
  seed: number
  parameters: Parameters
  drift: number | null
  driftMagnitude: number | null
  driftSign: -1 | 0 | 1 | null
  truth: number | null
  cohort: PairedCohort
  raw: number | null
  corrected: number | null
  final: number | null
  airSeed: number
}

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
  return { raw, corrected, final: complete ? corrected : recover(adjusted).failureH }
}

export function runPairs(seed = 24, count: 500 | 1000 = 1000): PairedCase[] {
  validateSyntheticOptions(seed, noiseSigma)
  if (count !== 500 && count !== 1000) throw new RangeError('Elige 500 o 1000 ensayos.')
  const results: PairedCase[] = []
  const stream = mix(seed ^ 0xffac7109)

  for (let index = 0; index < count; index++) {
    const group = groups[index % groups.length]!
    const { rows, parameters } = simulateIndependentCase(seed, 'stress', index, group, noiseSigma)
    const drift = parameters.perturbation
    const airSeed = mix(stream + 6 * index)
    const commonDrift = rows.map(({ time }) => (drift ?? 0) * (time / calibrationCutoffH) ** 2)
    const refs = referenceSites.map((_, site): Observation[] => {
      const noise = referenceNoise(mix(stream + 6 * index + site + 1))
      return rows.map(({ time }, step) => ({ time, los: commonDrift[step]! + noise() }))
    })
    const shared = {
      id: parameters.id, group, seed: parameters.seed, parameters, drift,
      driftMagnitude: drift === null ? null : Math.abs(drift),
      driftSign: drift === null ? null : drift < 0 ? -1 as const : drift > 0 ? 1 as const : 0 as const,
      truth: parameters.failureH, airSeed,
    }
    results.push({ ...shared, cohort: 'baseline', ...diagnose(rows, refs) })

    const air = makeAir(airSeed, 0.5, 60, 4)
    const spatialTarget = addField(rows, ...center, air)
    const spatialRefs = referenceSites.map(([x, y], site) => addField(refs[site]!, x, y, air))
    results.push({ ...shared, cohort: 'spatial', ...diagnose(spatialTarget, spatialRefs) })
  }

  return results
}
