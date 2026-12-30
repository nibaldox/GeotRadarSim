import { describe, expect, it } from 'vitest'
import { measure, type InstrumentConfig } from './instrument'

const quiet: InstrumentConfig = {
  seed: 123, sigmaMm: 0, atmosphereMm: 0, lossPct: 0,
  outageStartH: 0, outageDurationMin: 0, blastH: 0, blastMm: 0,
}
const radars = [
  { id: 'A', position: [0, 0, 0] },
  { id: 'B', position: [0, 0, 0] },
] as const
const rows = [0, 0.25, 0.5, 0.75, 1].flatMap(time_h => radars.map(({ id }) => ({
  time_h, radar: id, state: 5, los_mm: time_h * 2, velocity_mm_hr: time_h === 0 ? null : 2,
})))

describe('instrumento sintético', () => {
  it('preserva observaciones con efectos en cero y deja geometría sin lectura', () => {
    const input = rows.map((row, index) => index === 0 ? { ...row, state: 4, los_mm: null } : row)
    expect(measure(rows, quiet, radars)).toEqual(rows.map(row => ({ ...row, status: 'ok' })))
    expect(measure(input, quiet, radars)[0]).toMatchObject({ status: 'geometry', los_mm: null, velocity_mm_hr: null })
    expect(measure(input, quiet, radars)[2]?.velocity_mm_hr).toBeNull()
  })

  it('aplica el corte semiabierto y descarta la velocidad al reanudar', () => {
    const result = measure(rows, { ...quiet, outageStartH: 0.25, outageDurationMin: 30 }, radars)
    expect(result.filter(row => row.radar === 'A').map(row => [row.status, row.velocity_mm_hr]))
      .toEqual([['ok', null], ['outage', null], ['outage', null], ['ok', null], ['ok', 2]])
    expect(measure(rows, { ...quiet, lossPct: 100 }, radars).every(row =>
      row.status === 'coherence' && row.los_mm === null && row.velocity_mm_hr === null)).toBe(true)
  })

  it('excluye el minuto 55 aunque el inicio y la duración redondeen la hora de término', () => {
    const series = [25, 30, 50, 55, 60].map(minute => ({ ...rows[0]!, time_h: minute / 60 }))
    const result = measure(series, { ...quiet, outageStartH: 0.5, outageDurationMin: 25 }, radars)
    expect(result.map(row => row.status)).toEqual(['ok', 'outage', 'outage', 'ok', 'ok'])
    expect(result[3]?.velocity_mm_hr).toBeNull()
  })

  it('reproduce el ruido y la pérdida por semilla y preserva el resultado al reordenar radares', () => {
    const config = { ...quiet, sigmaMm: 0.8, lossPct: 25 }
    const baseline = measure(rows, config, radars)
    expect(measure(rows, config, radars)).toEqual(baseline)
    expect(measure(rows, { ...config, seed: 124 }, radars)).not.toEqual(baseline)
    const reversed = rows.filter(row => row.radar === 'B').concat(rows.filter(row => row.radar === 'A'))
    expect(measure(reversed, config, [...radars].reverse())).toEqual(
      baseline.filter(row => row.radar === 'B').concat(baseline.filter(row => row.radar === 'A')),
    )
    const clean = measure(rows, { ...config, lossPct: 0 }, radars)
    baseline.forEach((row, index) => {
      if (row.status === 'ok') expect(row.los_mm).toBe(clean[index]?.los_mm)
    })
  })

  it('comparte la atmósfera por posición y aplica el transitorio amortiguado desde la tronadura', () => {
    const air = measure(rows, { ...quiet, atmosphereMm: 2 }, radars)
    expect(air[0]?.los_mm).toBe(air[1]?.los_mm)
    expect(air[0]?.los_mm).not.toBe(air[2]?.los_mm)
    const blast = measure(rows, { ...quiet, blastH: 0.25, blastMm: 8 }, radars)
    expect(blast[0]?.los_mm).toBe(0)
    expect(blast[2]?.los_mm).toBe(8.5)
    expect(blast[4]?.los_mm).toBeCloseTo(1 + 8 / Math.E, 12)
    expect(blast[2]?.velocity_mm_hr).toBe(34)
  })

  it('rechaza parámetros inválidos y tiempos repetidos por radar', () => {
    expect(() => measure(rows, { ...quiet, lossPct: 101 }, radars)).toThrow(RangeError)
    expect(() => measure([rows[0]!, rows[0]!], quiet, radars)).toThrow(RangeError)
    expect(() => measure(rows, quiet, [radars[0]])).toThrow(RangeError)
  })
})
