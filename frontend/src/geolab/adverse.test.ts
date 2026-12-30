import { expect, it, vi } from 'vitest'
import { runAdverse } from './adverse'
import { calibrationCutoffH } from './calibration'
import type { Observation } from './forecast'
import { runPairs } from './paired'

type Inputs = { target: readonly Observation[]; refs: readonly (readonly Observation[])[] }

const calls = vi.hoisted(() => ({
  compensate: [] as Inputs[],
  pipeline: [] as Inputs[],
  air: [] as number[][],
}))

// Aíslan el generador y el apareamiento de los ajustes de pronóstico.
vi.mock('./modelChoice', () => ({
  selectModel: (rows: readonly Observation[]) => ({ fit: { failureH: rows[rows.length-1]?.los ?? null } }),
}))
vi.mock('./recovery', () => ({
  recover: () => ({ failureH: -99 }),
}))
vi.mock('./pipeline', () => ({
  pipeline: (target: Inputs['target'], refs: Inputs['refs']) => {
    if (calls.pipeline.length < 15) calls.pipeline.push({ target, refs })
    return { predictionH: 7, selected: refs.length }
  },
}))
vi.mock('./compensate', async importOriginal => {
  const original = await importOriginal<typeof import('./compensate')>()
  return {
    compensate: (target: Inputs['target'], refs: Inputs['refs']) => {
      if (calls.compensate.length < 15) calls.compensate.push({ target, refs })
      return original.compensate(target, refs)
    },
  }
})
vi.mock('./airField', () => ({
  makeAir: (...parameters: number[]) => {
    if (calls.air.length < 10) calls.air.push(parameters)
    return (x: number, y: number, time: number) => parameters[1]! * ((x + y) / 100 + time / 10)
  },
}))

it('reproduce los casos y resultados fijos del sprint 29 y comparte las series con el ajuste adaptativo', () => {
  const paired = runPairs(24, 500)
  const original = calls.compensate.splice(0)
  calls.air.length = 0
  const results = runAdverse(24, 500)
  const comparable = results.filter(row => row.cohort !== 'adverse')

  expect(results).toHaveLength(1500)
  expect(new Set(results.map(row => row.id)).size).toBe(500)
  expect(comparable).toEqual(paired.map(({ id, seed, airSeed, cohort, group, truth, drift, raw, final }) => ({
    id, seed, airSeed, cohort, group, truth, drift, raw, fixed: final,
    contaminated: 0, adaptive: 7, selected: 5,
  })))
  const matchingInputs = calls.compensate.filter((_, index) => index % 3 !== 2)
  expect(matchingInputs).toEqual(original.slice(0, matchingInputs.length))
  expect(calls.pipeline).toEqual(calls.compensate)
  expect(results.slice(0, 12).filter(row => row.cohort === 'adverse').map(row => row.contaminated)).toEqual([0, 1, 2, 3])

  const baseline = results[6]!
  const adverse = results[8]!
  expect(adverse).toMatchObject({
    id: baseline.id, seed: baseline.seed, airSeed: baseline.airSeed, truth: baseline.truth, drift: baseline.drift,
    cohort: 'adverse', contaminated: 2, adaptive: 7, selected: 5,
  })
  expect(adverse.drift).not.toBeNull()
  expect(calls.air[4]).toEqual([baseline.airSeed, 0.5, 60, 4])
  expect(calls.air[5]).toEqual([baseline.airSeed, 1, 30, 2])

  const baselineInputs = calls.compensate[6]!
  const adverseInputs = calls.compensate[8]!
  const coordinateSums = [300, 340, 340, 300, 360]
  for (const time of [7, 8, 9, calibrationCutoffH]) {
    const step = baselineInputs.target.findIndex(row => row.time === time)
    const commonDrift = baseline.drift! * (time / calibrationCutoffH) ** 2
    expect(adverseInputs.target[step]!.los! - baselineInputs.target[step]!.los!).toBeCloseTo(3.2 + time / 10, 12)
    for (const [site, coordinateSum] of coordinateSums.entries()) {
      const movement = site < 2 ? 0.5 * Math.max(0, time - 8) : 0
      const atmosphere = coordinateSum / 100 + time / 10
      const difference = adverseInputs.refs[site]![step]!.los! - baselineInputs.refs[site]![step]!.los!
      expect(difference).toBeCloseTo(atmosphere + movement - 0.4 * commonDrift, 12)
    }
  }

  const interruption = calls.compensate[9]!.target.map(row => row.los === null)
  expect(interruption).toContain(true)
  expect(calls.compensate[11]!.target.map(row => row.los === null)).toEqual(interruption)
})

it('rechaza tamaños y semillas fuera del catálogo', () => {
  expect(() => runAdverse(-1, 500)).toThrow(RangeError)
  expect(() => runAdverse(24, 250 as 500)).toThrow(RangeError)
})
