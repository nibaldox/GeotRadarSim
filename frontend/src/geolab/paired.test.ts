import { expect, it, vi } from 'vitest'
import { simulateIndependentCase } from './calibration'
import type { Observation } from './forecast'
import { runPairs } from './paired'

const inputs = vi.hoisted(() => ({
  compensation: [] as { target: readonly Observation[]; refs: readonly (readonly Observation[])[] }[],
  adjusted: [] as (readonly Observation[])[],
  recovery: [] as (readonly Observation[])[],
  atmosphere: [] as number[][],
}))

// Aíslan el apareamiento sin repetir miles de ajustes Voight en esta prueba.
vi.mock('./modelChoice', () => ({
  selectModel: (rows: readonly Observation[]) => {
    if ('air' in rows[0]! && inputs.adjusted.length < 10) inputs.adjusted.push(rows)
    return { fit: { failureH: rows[rows.length - 1]?.los ?? null } }
  },
}))
vi.mock('./recovery', () => ({
  recover: (rows: readonly Observation[]) => {
    if (inputs.recovery.length < 10) inputs.recovery.push(rows)
    return { failureH: rows[rows.length - 1]?.los ?? null }
  },
}))
vi.mock('./compensate', async importOriginal => {
  const original = await importOriginal<typeof import('./compensate')>()
  return {
    compensate: (target: readonly Observation[], refs: readonly (readonly Observation[])[]) => {
      if (inputs.compensation.length < 10) inputs.compensation.push({ target, refs })
      return original.compensate(target, refs)
    },
  }
})
vi.mock('./airField', () => ({
  makeAir: (...parameters: number[]) => {
    if (inputs.atmosphere.length < 5) inputs.atmosphere.push(parameters)
    return (x: number, y: number, time: number) => (x + y) / 100 + time / 10
  },
}))

it('conserva el caso original, comparte su ruido y transmite solo las series al diagnóstico', () => {
  const results = runPairs(24, 500)

  expect(results).toHaveLength(1000)
  expect(new Set(results.map(record => record.id)).size).toBe(500)
  expect(new Set(results.map(record => record.airSeed)).size).toBe(500)
  expect(results.slice(0, 10).map(record => record.group)).toEqual([
    'ideal', 'ideal', 'noise', 'noise', 'perturbation', 'perturbation',
    'interruption', 'interruption', 'control', 'control',
  ])
  const baseline = results[4]!
  const spatial = results[5]!
  const referenceCase = simulateIndependentCase(24, 'stress', 2, 'perturbation', 0.05)
  expect(baseline).toMatchObject({
    id: referenceCase.parameters.id,
    seed: referenceCase.parameters.seed,
    parameters: referenceCase.parameters,
    truth: referenceCase.parameters.failureH,
    drift: referenceCase.parameters.perturbation,
    driftMagnitude: Math.abs(referenceCase.parameters.perturbation!),
    driftSign: Math.sign(referenceCase.parameters.perturbation!),
    cohort: 'baseline',
  })
  expect(spatial.id).toBe(baseline.id)
  expect(spatial.cohort).toBe('spatial')
  expect(spatial.airSeed).toBe(baseline.airSeed)
  expect(inputs.atmosphere[2]).toEqual([baseline.airSeed, 0.5, 60, 4])
  expect(inputs.compensation[4]!.target).toEqual(referenceCase.rows)
  expect(baseline.raw).toBe(referenceCase.rows[referenceCase.rows.length - 1]!.los)
  expect(inputs.recovery).not.toContain(inputs.adjusted[4])
  expect(inputs.recovery).not.toContain(inputs.adjusted[5])
  expect(inputs.recovery).toContain(inputs.adjusted[6])
  expect(inputs.recovery).toContain(inputs.adjusted[7])
  expect(baseline.corrected).toBe(baseline.final)
  expect(spatial.corrected).toBe(spatial.final)

  const baselineInput = inputs.compensation[4]!
  const spatialInput = inputs.compensation[5]!
  const step = 240
  const targetDifference = spatialInput.target[step]!.los! - baselineInput.target[step]!.los!
  expect(targetDifference).toBeCloseTo(5.2, 12)
  expect(new Set(baselineInput.refs.map(series => series[step]!.los)).size).toBe(5)
  for (const [site, expected] of [5, 5.4, 5.4, 5, 5.6].entries()) {
    const baselineLos = baselineInput.refs[site]![step]!.los!
    expect(Math.abs(baselineLos - baseline.drift!)).toBeLessThan(0.3)
    expect(spatialInput.refs[site]![step]!.los! - baselineLos).toBeCloseTo(expected, 12)
  }

  const interrupted = inputs.compensation[6]!.target
  const spatialInterrupted = inputs.compensation[7]!.target
  expect(interrupted.some(row => row.los === null)).toBe(true)
  expect(spatialInterrupted.map(row => row.los === null)).toEqual(interrupted.map(row => row.los === null))
})

it('rechaza una semilla o cantidad fuera del dominio de validación', () => {
  expect(() => runPairs(-1, 500)).toThrow(RangeError)
  expect(() => runPairs(24, 250 as 500)).toThrow(RangeError)
})
