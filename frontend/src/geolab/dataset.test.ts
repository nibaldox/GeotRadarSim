import { expect, it } from 'vitest'
import { generateDataset } from './dataset'

type Label = {
  case_id: string
  split: 'train' | 'validation' | 'test'
  class: 'failure' | 'control'
  scenario: string
  failure_h: number | null
  failure_within_6h: boolean
}

type Reading = {
  case_id: string
  split: Label['split']
  radar: 'R1' | 'R2' | 'R3'
  time_h: number
  status: string
  los_mm: number | null
  velocity_mm_hr: number | null
}

async function entries<T>(blob: Blob): Promise<T[]> {
  const text = await blob.text()
  return text.trimEnd().split('\n').map(line => JSON.parse(line) as T)
}

it('estratifica por caso y clase con tiempos posteriores al corte y etiqueta a seis horas', async () => {
  const { manifest, labels } = generateDataset(40, 42)
  const truth = await entries<Label>(labels)
  const known = new Map(truth.map(label => [label.case_id, label]))

  expect(manifest.splits).toEqual({ train: 28, validation: 6, test: 6 })
  expect(known.size).toBe(40)
  expect(truth.every(label => /^vigia-[0-9a-f]{16}$/.test(label.case_id))).toBe(true)
  for (const split of ['train', 'validation', 'test'] as const) {
    const cases = truth.filter(label => label.split === split)
    expect(cases).toHaveLength(manifest.splits[split])
    expect(cases.some(label => label.failure_within_6h)).toBe(true)
    expect(cases.some(label => label.class === 'failure' && !label.failure_within_6h)).toBe(true)
    for (const labelClass of ['failure', 'control'] as const) {
      const matching = cases.filter(label => label.class === labelClass)
      const counts = new Map<string, number>()
      for (const { scenario } of matching) counts.set(scenario, (counts.get(scenario) ?? 0) + 1)
      expect(matching).toHaveLength(cases.length / 2)
      expect(counts.size).toBe(3)
      expect(Math.max(...counts.values()) - Math.min(...counts.values())).toBeLessThanOrEqual(1)
      expect(manifest.distribution[split][labelClass]).toBe(matching.length)
    }
  }
  for (const label of truth) {
    if (label.class === 'control') expect(label.failure_h).toBeNull()
    else {
      expect(label.failure_h).toBeGreaterThan(20)
      expect(label.failure_h).toBeLessThanOrEqual(36)
    }
    expect(label.failure_within_6h).toBe(label.failure_h !== null && label.failure_h <= 26)
  }
  expect(truth.slice(0, 10).some(label => label.split !== truth[0]?.split)).toBe(true)
})

it('entrega las 241 lecturas por radar sin incluir la verdad y conserva las pérdidas', async () => {
  const { manifest, observations, labels } = generateDataset(40, 42)
  const readings = await entries<Reading>(observations)
  const labelById = new Map((await entries<Label>(labels)).map(label => [label.case_id, label]))
  const radarOrder: Reading['radar'][] = ['R1', 'R2', 'R3']
  const rowsPerCase = 241 * radarOrder.length
  const seen = new Set<string>()
  let missing = 0
  let outage = 0
  let coherence = 0
  let invalid = 0

  expect(observations.type).toBe('application/x-ndjson')
  expect(Object.keys(readings[0]!)).toEqual(['case_id', 'split', 'time_h', 'radar', 'status', 'los_mm', 'velocity_mm_hr'])
  expect(readings).toHaveLength(40 * rowsPerCase)
  expect(manifest.rows).toBe(readings.length)
  for (let index = 0; index < readings.length; index++) {
    const row = readings[index]!
    const offset = index % rowsPerCase
    const first = readings[index - offset]!
    const previous = offset >= radarOrder.length ? readings[index - radarOrder.length] : undefined
    if (offset === 0) seen.add(row.case_id)
    if (row.radar !== radarOrder[offset % radarOrder.length] || row.time_h !== Math.floor(offset / 3) / 12
        || row.case_id !== first.case_id || row.split !== labelById.get(row.case_id)?.split) invalid++
    if (row.los_mm === null) missing++
    if (row.status === 'outage') outage++
    if (row.status === 'coherence') coherence++
    if ((row.status === 'ok') !== (row.los_mm !== null)) invalid++
    if (row.velocity_mm_hr !== null && (!previous || previous.los_mm === null || row.los_mm === null)) invalid++
  }
  expect(invalid).toBe(0)
  expect(seen.size).toBe(labelById.size)
  expect(missing).toBe(manifest.missing)
  expect(outage).toBeGreaterThan(0)
  expect(coherence).toBeGreaterThan(0)
  expect(outage + coherence).toBe(missing)
})

it('reproduce el corpus completo con la misma semilla y diferencia la parte alta de la semilla', async () => {
  const first = generateDataset(40, 42)
  const second = generateDataset(40, 42)
  const other = generateDataset(40, 42 + 2 ** 32)
  expect(first.manifest).toEqual(second.manifest)
  expect((await first.labels.text()) === (await second.labels.text())).toBe(true)
  expect((await first.observations.text()) === (await second.observations.text())).toBe(true)
  const known = new Set((await entries<Label>(first.labels)).map(label => label.case_id))
  expect((await entries<Label>(other.labels)).some(label => known.has(label.case_id))).toBe(false)
})

it('rechaza tamaños y semillas fuera del dominio', () => {
  for (const count of [0, 39, 41, 60, 1001, 1040, 40.1, Infinity]) {
    expect(() => generateDataset(count, 42)).toThrow(RangeError)
  }
  for (const seed of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => generateDataset(40, seed)).toThrow(RangeError)
  }
})
