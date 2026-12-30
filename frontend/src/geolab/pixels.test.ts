import { describe, expect, it } from 'vitest'
import { LOSCellState } from '../types/api'
import { createPixels, type PixelFrame } from './pixels'
import { simulateArea } from './simulateArea'
import { simulateCell } from './simulate'
import type { InstrumentConfig } from './instrument'

const { VISIBLE, SHADOW, NODATA } = LOSCellState
const clean: InstrumentConfig = {
  seed: 10, sigmaMm: 0, atmosphereMm: 0, lossPct: 0,
  outageStartH: 0, outageDurationMin: 0, blastH: 0, blastMm: 0,
}

function makeGrid(size = 3) {
  const terrain = {
    terrain_id: 'pixel-test',
    grid: Array.from({ length: size }, () => new Array<number>(size).fill(0)),
    resolution: 10,
    bounds: { min_x: 0, min_y: 0, max_x: 10 * (size - 1), max_y: 10 * (size - 1) },
  }
  const polygon = { vertices: [
    { x: 0, y: 0 }, { x: terrain.bounds.max_x, y: 0 },
    { x: terrain.bounds.max_x, y: terrain.bounds.max_y }, { x: 0, y: terrain.bounds.max_y },
  ] }
  function radar(
    id: string,
    position: readonly [number, number, number] = [-20, 0, 0],
    states: number[] = new Array<number>(size * size).fill(VISIBLE),
  ) {
    return {
      id, position, terrain_id: terrain.terrain_id,
      coverage: { grid_rows: size, grid_cols: size, resolution: 10, cell_states: Uint8Array.from(states) },
    }
  }
  return { terrain, polygon, radar }
}

describe('lectura instrumental por píxel', () => {
  it('acepta saltos en el límite y excluye el extremo final del corte instrumental', () => {
    const { terrain, polygon, radar } = makeGrid()
    const radars = [radar('A')]
    const motion = { profile: 'lineal', duration_hr: 24, step_min: 5, final_enu_mm: [576, 0, 0] } as const
    const area = simulateArea(terrain, radars, polygon, motion)
    const pixel = createPixels(terrain, radars, area, clean, 2).history!('A', 0, 0)
    expect(pixel.every(point => point.status === 'ok')).toBe(true)
    expect(createPixels(terrain, radars, area, clean, 1.99).history!('A', 0, 0)[1]?.status).toBe('tracking')

    const outage = { ...clean, outageStartH: 0.5, outageDurationMin: 25 }
    const history = createPixels(terrain, radars, area, outage, 2).history!('A', 0, 0)
    expect(history.slice(5, 13).map(point => point.status)).toEqual([
      'ok', 'outage', 'outage', 'outage', 'outage', 'outage', 'ok', 'ok',
    ])
    expect(history[11]?.velocity).toBeNull()
  })

  it('mantiene índices DTM, geometría de cada radar y el LOS exacto del nodo', () => {
    const { terrain, polygon, radar } = makeGrid()
    terrain.grid[1]![1] = NaN
    const radars = [
      radar('west', [-20, 0, 10], [VISIBLE, SHADOW, VISIBLE, VISIBLE, NODATA, SHADOW, VISIBLE, VISIBLE, VISIBLE]),
      radar('east', [40, 0, 5], [SHADOW, VISIBLE, SHADOW, VISIBLE, NODATA, VISIBLE, VISIBLE, VISIBLE, VISIBLE]),
    ]
    const config = { profile: 'progresivo', duration_hr: 2.5, step_min: 60, final_enu_mm: [12, 3, -2] } as const
    const area = simulateArea(terrain, radars, polygon, config)
    const source = createPixels(terrain, radars, area, clean, 0)

    expect(source.measured).toHaveLength(area.rows.length)
    for (const [offset, radar] of radars.entries()) {
      for (const timeIndex of [3, 1, 0, 2]) {
        const frame = source.frame(radar.id, timeIndex)
        expect([...frame.indices]).toEqual([0, 1, 2, 3, 5, 6, 7, 8])
        for (const [cell, flat] of frame.indices.entries()) {
          const expected = simulateCell(terrain, [radar], flat, config)[timeIndex]!
          expect(frame.status[cell]).toBe(expected.los_mm === null ? 'geometry' : 'ok')
          if (expected.los_mm === null) expect(frame.los[cell]).toBeNaN()
          else expect(frame.los[cell]).toBeCloseTo(expected.los_mm, 12)
          if (expected.velocity_mm_hr === null) expect(frame.velocity[cell]).toBeNaN()
          else expect(frame.velocity[cell]).toBeCloseTo(expected.velocity_mm_hr, 12)
        }
        const rowIndex = timeIndex * radars.length + offset
        const row = source.measured[rowIndex]!
        expect(row.time_h).toBe(area.rows[rowIndex]!.time_h)
        expect(row.radar).toBe(radar.id)
        expect(row.n_valid).toBe(area.counts[radar.id])
        expect(row.n_velocity).toBe(timeIndex === 0 ? 0 : area.counts[radar.id])
        expect(row.los_mm).toBeCloseTo(area.rows[rowIndex]!.los_mm!, 12)
      }
    }
    expect(() => source.frame('absent', 0)).toThrow(RangeError)
    expect(() => source.frame('west', 1.5)).toThrow(RangeError)
  })

  it('proyecta el mecanismo y aplica el retardo de cada nodo', () => {
    const { terrain, polygon, radar } = makeGrid()
    terrain.grid[1] = [2, 4, 6]
    terrain.grid[2] = [8, 10, 12]
    const radars = [radar('A')]
    const motion = { profile: 'regresivo', duration_hr: 2.5, step_min: 30, final_enu_mm: [12, 3, -2] } as const
    const area = simulateArea(terrain, radars, polygon, motion, 'cota',
      { mechanism: 'circular', delayHours: 1, origin: 'alto' })
    const source = createPixels(terrain, radars, area, clean, 0)

    expect(area.field.onset[0]).toBe(1)
    expect(source.frame('A', 1).los[0]).toBe(0)
    expect(source.frame('A', 3).los[0]).not.toBe(0)
    for (const [index, row] of source.measured.entries()) {
      expect(row.los_mm).toBeCloseTo(area.rows[index]!.los_mm!, 12)
      if (index > 0) expect(row.velocity_mm_hr).toBeCloseTo(area.rows[index]!.velocity_mm_hr!, 12)
    }
  })

  it('crea ruido determinista e individual por nodo, instante y radar', () => {
    const { terrain, polygon, radar } = makeGrid()
    const radars = [radar('A'), radar('B')]
    const area = simulateArea(terrain, radars, polygon, { profile: 'estable', duration_hr: 1, step_min: 30 })
    const effects = { ...clean, sigmaMm: 0.5 }
    const source = createPixels(terrain, radars, area, effects, 0)
    const current = source.frame('A', 1)

    expect(current).toEqual(createPixels(terrain, radars, area, effects, 0).frame('A', 1))
    expect(current).not.toEqual(createPixels(terrain, radars, area, { ...effects, seed: effects.seed + 2 ** 32 }, 0).frame('A', 1))
    expect(current.los).not.toEqual(source.frame('B', 1).los)
    expect(current.los).not.toEqual(source.frame('A', 2).los)
    expect(new Set(current.los).size).toBe(area.total)
  })

  it('aplica corte, atmósfera espacial y tronadura sin calcular velocidad a través del corte', () => {
    const { terrain, polygon, radar } = makeGrid()
    const radars = [radar('A')]
    const area = simulateArea(terrain, radars, polygon, { profile: 'estable', duration_hr: 1, step_min: 15 })
    const effects = { ...clean, atmosphereMm: 2, outageStartH: 0.25, outageDurationMin: 30, blastH: 0.75 }
    const ambient = createPixels(terrain, radars, area, effects, 0)
    const source = createPixels(terrain, radars, area, { ...effects, blastMm: 3 }, 0)

    expect(new Set(source.frame('A', 0).los).size).toBe(area.total)
    expect(source.measured.map(row => row.status)).toEqual(['ok', 'outage', 'outage', 'ok', 'ok'])
    expect(source.measured.map(row => row.n_velocity)).toEqual([0, 0, 0, 0, 9])
    expect(source.frame('A', 2).status).toEqual(Array(9).fill('outage'))
    expect([...source.frame('A', 3).velocity].every(Number.isNaN)).toBe(true)
    expect(source.frame('A', 3).los[0]! - ambient.frame('A', 3).los[0]!).toBeCloseTo(3, 12)
    expect(source.frame('A', 4).los[0]! - ambient.frame('A', 4).los[0]!).toBeCloseTo(3 / Math.E, 12)
  })

  it('pierde seguimiento por salto y recupera primero LOS y luego velocidad', () => {
    const { terrain, polygon, radar } = makeGrid()
    const radars = [radar('A', undefined, [VISIBLE, ...Array(8).fill(SHADOW)])]
    const area = simulateArea(terrain, radars, polygon, {
      profile: 'regresivo', duration_hr: 4, step_min: 60, final_enu_mm: [8, 0, 0],
    })
    const source = createPixels(terrain, radars, area, clean, 2)

    expect(source.measured.map(row => row.status)).toEqual(['ok', 'tracking', 'tracking', 'ok', 'ok'])
    expect(source.measured.map(row => row.n_valid)).toEqual([1, 0, 0, 1, 1])
    expect(source.measured.map(row => row.velocity_mm_hr)).toEqual([null, null, null, null, 0.5])
    expect(source.frame('A', 2).status.slice(0, 2)).toEqual(['tracking', 'geometry'])
    expect(source.frame('A', 3).los[0]).toBe(7.5)
    expect(source.frame('A', 3).velocity[0]).toBeNaN()
    expect(source.frame('A', 4).velocity[0]).toBe(0.5)
    expect(createPixels(terrain, radars, area, clean, 0).measured.every(row => row.status === 'ok')).toBe(true)
  })

  it('agrupa pérdidas de coherencia por vecindad y escaneo y promedia velocidades contiguas', () => {
    const { terrain, polygon, radar } = makeGrid(12)
    const radars = [radar('A')]
    const area = simulateArea(terrain, radars, polygon, {
      profile: 'progresivo', duration_hr: 6, step_min: 15, final_enu_mm: [5, 0, 0],
    })
    const source = createPixels(terrain, radars, area, { ...clean, seed: 873, sigmaMm: 0.1, lossPct: 40 }, 0)
    const frames = source.measured.map((_, index) => source.frame('A', index))
    let neighbors = 0
    let distant = 0
    let successive = 0
    let separated = 0

    for (const [index, frame] of frames.entries()) {
      const previous = frames[index - 1]
      const later = frames[index + 8]
      const valid = [...frame.los].filter(Number.isFinite)
      const rates = [...frame.velocity].filter(Number.isFinite)
      expect(source.measured[index]!.n_valid).toBe(valid.length)
      expect(source.measured[index]!.n_velocity).toBe(rates.length)
      if (valid.length) {
        expect(source.measured[index]!.los_mm).toBeCloseTo(valid.reduce((a, b) => a + b, 0) / valid.length, 12)
      }
      if (rates.length) {
        expect(source.measured[index]!.velocity_mm_hr).toBeCloseTo(rates.reduce((a, b) => a + b, 0) / rates.length, 12)
      }
      for (const [cell, status] of frame.status.entries()) {
        if (cell % 12 === 0) {
          neighbors += Number(status === frame.status[cell + 1])
          distant += Number(status === frame.status[cell + 8])
        }
        if (previous && later) {
          successive += Number(status === previous.status[cell])
          separated += Number(status === later.status[cell])
        }
        if (status !== 'ok' || previous?.status[cell] !== 'ok') expect(frame.velocity[cell]).toBeNaN()
      }
    }

    expect(neighbors).toBeGreaterThan(distant)
    expect(successive).toBeGreaterThan(separated)
    expect(source.measured.some(row => row.n_valid! > 0 && row.n_valid! < area.total)).toBe(true)
    const noSignal = createPixels(terrain, radars, area, { ...clean, lossPct: 100 }, 0)
    expect(noSignal.measured.every(row => row.status === 'coherence' && row.n_valid === 0)).toBe(true)
  })

  it('limita simulaciones de más de diez millones de observaciones de píxel', () => {
    const { terrain, polygon, radar } = makeGrid(100)
    const radars = [radar('A')]
    const area = simulateArea(terrain, radars, polygon, { profile: 'estable', duration_hr: 1000, step_min: 60 })
    expect(() => createPixels(terrain, radars, area, clean, 0)).toThrow(/10\.000\.000/)
  })
})

describe('velocidad y aceleración por ventana LOS', () => {
  it('calcula la aceleración nativa entre los centros de intervalos de distinta duración', () => {
    const { terrain, polygon, radar } = makeGrid()
    const radars = [radar('A', [-20, 0, 0], [VISIBLE, SHADOW, SHADOW, SHADOW, SHADOW, SHADOW, SHADOW, SHADOW, SHADOW])]
    const motion = { profile: 'progresivo', duration_hr: 3.5, step_min: 40, final_enu_mm: [12.25, 0, 0] } as const
    const area = simulateArea(terrain, radars, polygon, motion)
    const source = createPixels(terrain, radars, area, clean, 0)
    expect(source.analyze!('A', 6, 0).acceleration[0]).toBeCloseTo(2, 12)
    expect(source.history!('A', 0, 0)[6]?.acceleration).toBeCloseTo(2, 12)
    expect(source.summary!('A', 0)[6]?.acceleration).toBeCloseTo(2, 12)
  })

  it('mantiene las velocidades nativas y redondea hacia arriba la ventana de regresión', () => {
    const { terrain, polygon, radar } = makeGrid()
    const radars = [radar('A')]
    const duration = 3.5
    const area = simulateArea(terrain, radars, polygon, {
      profile: 'progresivo', duration_hr: duration, step_min: 40, final_enu_mm: [duration ** 2, 0, 0],
    })
    const source = createPixels(terrain, radars, area, clean, 0)
    const native = source.history!('A', 0, 0)
    const hourly = source.history!('A', 0, 60)

    for (const [index, point] of native.entries()) {
      const { acceleration, ...original } = source.analyze!('A', index, 0)
      const legacy = source.frame('A', index)
      expect(original).toEqual(legacy)
      expect(point.los).toBe(legacy.los[0])
      expect(point.velocity).toBe(index ? legacy.velocity[0] : null)
      if (index < 2) expect(acceleration[0]).toBeNaN()
    }
    expect(hourly.slice(0, 2).map(point => point.velocity)).toEqual([null, null])
    expect(hourly[2]!.velocity).toBeCloseTo(4 / 3, 12)
    expect(hourly[3]!.velocity).toBeCloseTo(8 / 3, 12)
    expect(hourly[3]!.acceleration).toBeCloseTo(2, 12)
    expect(hourly[hourly.length - 1]).toMatchObject({ time: duration, velocity: null, acceleration: null, status: 'ok' })
    expect(native[native.length - 1]!.velocity).toBeCloseTo(3.5 + 10 / 3, 12)
    expect(source.analyze!('A', 3, 60).velocity[0]).toBeCloseTo(8 / 3, 12)
  })

  it('requiere observaciones consecutivas válidas después de un corte o una pérdida de seguimiento', () => {
    const { terrain, polygon, radar } = makeGrid()
    const radars = [radar('A', undefined, [VISIBLE, ...Array(8).fill(SHADOW)])]
    const area = simulateArea(terrain, radars, polygon, {
      profile: 'regresivo', duration_hr: 1.5, step_min: 5, final_enu_mm: [9, 0, 0],
    })
    const source = createPixels(terrain, radars, area, { ...clean, outageStartH: 0.5, outageDurationMin: 10 }, 0.8)
    const points = source.history!('A', 0, 15)

    expect(points.slice(1, 4).map(point => point.status)).toEqual(['tracking', 'tracking', 'tracking'])
    expect(points.slice(6, 8).map(point => point.status)).toEqual(['outage', 'outage'])
    expect(points.slice(8, 11).map(point => point.velocity)).toEqual([null, null, null])
    expect(points[11]).toMatchObject({ status: 'ok', acceleration: null })
    expect(points[11]!.velocity).not.toBeNull()
    expect(points[12]!.acceleration).toBeCloseTo(-8, 12)
    expect(source.analyze!('A', 10, 15).velocity[0]).toBeNaN()
    expect(source.history!('A', 1, 15).every(point => point.status === 'geometry' && point.los === null)).toBe(true)
    expect(source.history!('A', 99, 15)).toEqual([])
  })

  it('mantiene la concordancia entre regresión directa, mapa, historial y media sobre píxeles válidos', () => {
    const { terrain, polygon, radar } = makeGrid()
    const radars = [radar('A'), radar('B', [40, 0, 0])]
    const area = simulateArea(terrain, radars, polygon, {
      profile: 'progresivo', duration_hr: 28, step_min: 5, final_enu_mm: [28, 2, 0],
    })
    const source = createPixels(terrain, radars, area, { ...clean, sigmaMm: 0.08, atmosphereMm: 0.2 }, 0)

    for (const [window, end] of [[15, 21], [60, 34], [180, 86], [360, 158], [720, 201], [1440, 320]] as const) {
      const frame = source.analyze!('A', end, window)
      const observedFrames: PixelFrame[] = []
      const intervals = window / 5
      for (let index = end - intervals - 1; index <= end; index++) observedFrames.push(source.frame('A', index))
      const expected = (offset: number, pixel: number) => {
        let covariance = 0
        let variance = 0
        for (let index = 0; index <= intervals; index++) {
          const centeredTime = (index - intervals / 2) / 12
          covariance += centeredTime * observedFrames[offset + index]!.los[pixel]!
          variance += centeredTime ** 2
        }
        return covariance / variance
      }
      for (const [pixel, flat] of frame.indices.entries()) {
        const point = source.history!('A', flat, window)[end]!
        expect(frame.velocity[pixel]).toBeCloseTo(expected(1, pixel), 11)
        expect(frame.acceleration[pixel]).toBeCloseTo(12 * (expected(1, pixel) - expected(0, pixel)), 10)
        expect(point.velocity).toBeCloseTo(frame.velocity[pixel]!, 11)
        expect(point.acceleration).toBeCloseTo(frame.acceleration[pixel]!, 10)
      }
      const point = source.summary!('A', window)[end]!
      expect(point.velocity).toBeCloseTo(frame.velocity.reduce((sum, next) => sum + next) / area.total, 11)
      expect(point.acceleration).toBeCloseTo(frame.acceleration.reduce((sum, next) => sum + next) / area.total, 10)
      expect(source.analyze!('A', end, window).velocity[0]).toBeCloseTo(frame.velocity[0]!, 11)
    }
    expect(source.analyze!('A', 320, 1440).velocity[0]).toBeGreaterThan(0)
    expect(source.analyze!('B', 320, 1440).velocity[0]).toBeLessThan(0)
  })

  it('excluye píxeles sin ventana de los promedios y permite cancelar un resumen largo', async () => {
    const { terrain, polygon, radar } = makeGrid(25)
    const radars = [radar('A')]
    const area = simulateArea(terrain, radars, polygon, {
      profile: 'lineal', duration_hr: 18, step_min: 5, final_enu_mm: [18, 0, 0],
    })
    const source = createPixels(terrain, radars, area, { ...clean, lossPct: 20, sigmaMm: 0.1 }, 0)
    const controller = new AbortController()
    const pending = source.summaryAsync!('A', 15, controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })

    const summary = await source.summaryAsync!('A', 15)
    expect(source.summary!('A', 15)).toBe(summary)
    for (const index of [3, 50, 100, 175]) {
      const frame = source.analyze!('A', index, 15)
      for (const metric of ['velocity', 'acceleration'] as const) {
        const valid = frame[metric].filter(Number.isFinite)
        const mean = valid.length ? valid.reduce((sum, value) => sum + value) / valid.length : null
        if (mean === null) expect(summary[index]![metric]).toBeNull()
        else expect(summary[index]![metric]).toBeCloseTo(mean, 11)
      }
      expect(frame.velocity.some(Number.isNaN)).toBe(true)
      expect(frame.velocity.some(Number.isFinite)).toBe(true)
    }
  })
})
