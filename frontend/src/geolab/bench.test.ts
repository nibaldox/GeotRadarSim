import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOSCellState } from '../types/api'
import type { LOSWorkerInput, LOSWorkerOutput } from '../workers/losWorker'
import { demoBench, pickNode, point, sample, type Motion } from './bench'

const bench = demoBench()
const { grid, bounds, base, coverage, radar, resolution } = bench
const center = 40 * 121 + 60
const presetStations = [28 * 121 + 32, 53 * 121 + 78, 36 * 121 + 92]

afterEach(() => vi.unstubAllGlobals())

describe('Talud sintético', () => {
  it('usa ejes ENU, paso de 2 m y seis caras de banco', () => {
    expect(coverage).toMatchObject({ grid_rows: 81, grid_cols: 121 })
    expect(grid).toHaveLength(81)
    expect(grid.every(row => row.length === 121)).toBe(true)
    expect(point(bench, center).slice(0, 2)).toEqual([120, 80])
    expect(point(bench, grid.length * grid[0]!.length - 1).slice(0, 2)).toEqual([240, 160])
    const profile = grid.map(row => row[60]!)
    const steep = profile.map((height, row) => row > 0 && height - profile[row - 1]! > 2)
    expect(steep.filter((face, row) => face && !steep[row - 1])).toHaveLength(6)
    expect(profile[80]! - profile[0]!).toBeGreaterThan(84)
  })

  it('selecciona nodos con coordenadas locales y devuelve coordenadas absolutas', () => {
    const shifted = { ...bench, bounds: { min_x: 230, min_y: -30 } }
    expect(pickNode(shifted, 119.4, 80.6)).toBe(center)
    expect(point(shifted, center).slice(0, 2)).toEqual([350, 50])
    expect(pickNode(bench, -0.1, 4)).toBeNull()
    expect(pickNode(bench, 12, 160.1)).toBeNull()
    expect(pickNode(bench, Number.NaN, 12)).toBeNull()
    expect(() => point(bench, 0.5)).toThrow(RangeError)
    expect(() => point(bench, 81 * 121)).toThrow(RangeError)
    const noData = { ...bench, grid: [[Number.NaN, ...grid[0]!.slice(1)], ...grid.slice(1)] }
    expect(pickNode(noData, 0, 0)).toBeNull()
    expect(() => point(noData, 0)).toThrow(RangeError)
    expect(() => sample(noData, 0, 12, 'combined', 0.3)).toThrow(RangeError)
  })

  it('reproduce la máscara del worker LOS para todos los nodos de la escena', async () => {
    vi.resetModules()
    const scope = {
      onmessage: null as ((event: MessageEvent<LOSWorkerInput>) => void | Promise<void>) | null,
      postMessage: vi.fn<(result: LOSWorkerOutput) => void>(),
    }
    vi.stubGlobal('self', scope)
    await import('../workers/losWorker')
    const input: LOSWorkerInput = {
      grid, bounds: { ...bounds, max_x: 240, max_y: 160 }, resolution,
      radar_position: [...radar], engine: 'ts', engine_explicit: true,
      radar_config: {
        model_id: 'bench', display_name: 'Talud sintético', manufacturer: 'GEOLAB',
        min_range_m: 1, max_range_m: 500, h_beam_width_deg: 360, v_beam_width_deg: 180,
        elevation_min_deg: -90, elevation_max_deg: 90, scan_pattern: 'SAR360', azimuth_range_deg: null,
      },
    }
    if (!scope.onmessage) throw new Error('El worker LOS no aceptó la solicitud')
    await scope.onmessage({ data: input } as MessageEvent<LOSWorkerInput>)
    const result = scope.postMessage.mock.calls[0]?.[0]
    expect(result?.error).toBeUndefined()
    expect(result?.cell_states).toEqual(coverage.cell_states)
    expect(coverage.cell_states).toContain(LOSCellState.SHADOW)
    for (const station of [center, ...presetStations]) {
      expect(coverage.cell_states[station], `Estado de estación ${station}`).toBe(LOSCellState.VISIBLE)
    }
  })
})

describe('Cinemática y observaciones', () => {
  const modes: Motion[] = ['local', 'translation', 'rotation', 'combined']

  it.each(modes)('parte del reposo a las 0 h en modo %s', mode => {
    expect(sample(bench, center, 0, mode, 0.3)).toEqual({
      time: 0, index: center, e: 0, n: 0, u: 0, los: 0, prism: 0, length: 0, state: LOSCellState.VISIBLE,
    })
  })

  it('traslada todos los nodos por igual y proyecta la LOS positiva al alejarse', () => {
    const node = presetStations[0]!
    const observed = sample(bench, node, 12, 'translation', 0)
    expect(observed).toMatchObject({ e: 6, n: -12, u: -4.5, length: Math.hypot(6, -12, -4.5) })
    expect(sample(bench, center, 12, 'translation', 0)).toMatchObject({ e: 6, n: -12, u: -4.5 })
    const [east, north, up] = point(bench, node)
    const rho = [east - radar[0], north - radar[1], up - radar[2]] as const
    expect(observed.los).toBeCloseTo((6 * rho[0] - 12 * rho[1] - 4.5 * rho[2]) / Math.hypot(...rho), 10)
    expect(observed.los).toBeLessThan(0)
  })

  it.each([-0.3, 0, 0.3])('gira con ángulo %s mrad y conserva las distancias entre puntos', angle => {
    const node = presetStations[1]!
    const [east, north, up] = point(bench, node)
    const [centerEast, centerNorth] = point(bench, center)
    const radius = Math.hypot(east - centerEast, north - centerNorth)
    const heading = Math.atan2(north - centerNorth, east - centerEast)
    const rotated = sample(bench, node, 24, 'rotation', angle)
    const afterRotation = [east + rotated.e / 1000, north + rotated.n / 1000, up + rotated.u / 1000]
    expect(afterRotation[0]).toBeCloseTo(centerEast + radius * Math.cos(heading + angle / 1000), 12)
    expect(afterRotation[1]).toBeCloseTo(centerNorth + radius * Math.sin(heading + angle / 1000), 12)
    expect(afterRotation[2]).toBe(up)
    expect(sample(bench, center, 24, 'rotation', angle)).toMatchObject({ e: 0, n: 0, u: 0 })
    const combined = sample(bench, node, 24, 'combined', angle)
    expect(combined).toMatchObject({ e: rotated.e + 12, n: rotated.n - 24, u: -9 })
    const another = presetStations[2]!
    const q = point(bench, another)
    const moved = sample(bench, another, 24, 'combined', angle)
    const separation = Math.hypot(east - q[0], north - q[1], up - q[2])
    expect(Math.hypot(
      east + combined.e / 1000 - q[0] - moved.e / 1000,
      north + combined.n / 1000 - q[1] - moved.n / 1000,
      up + combined.u / 1000 - q[2] - moved.u / 1000,
    )).toBeCloseTo(separation, 12)
  })

  it('activa el movimiento local desde la cabeza y concentra la deformación en el interior', () => {
    const toe = 60
    const head = 80 * 121 + 60
    expect(sample(bench, toe, 6, 'local', 0).length).toBe(0)
    expect(sample(bench, head, 1, 'local', 0).length).toBeGreaterThan(0)
    expect(sample(bench, center, 3, 'local', 0).length).toBe(0)
    expect(sample(bench, center, 13.5, 'local', 0).length).toBeCloseTo(35 / 4, 10)
    expect(sample(bench, center, 24, 'local', 0).length).toBeCloseTo(35, 10)
    expect(sample(bench, head, 24, 'local', 0).length).toBeLessThan(35)
    const atHead = sample(bench, head, 24, 'local', 0)
    const atToe = sample(bench, toe, 24, 'local', 0)
    expect(atToe.u / atToe.n).not.toBeCloseTo(atHead.u / atHead.n)
  })

  it('mide la distancia exacta al prisma aunque el radar esté en sombra', () => {
    const node = coverage.cell_states.indexOf(LOSCellState.SHADOW)
    const [east, north, up] = point(bench, node)
    const rangeBefore = Math.hypot(east - base[0], north - base[1], up - base[2])
    const result = sample(bench, node, 19, 'combined', -0.23)
    const rangeAfter = Math.hypot(east + result.e / 1000 - base[0], north + result.n / 1000 - base[1], up + result.u / 1000 - base[2])
    expect(result).toMatchObject({ state: LOSCellState.SHADOW, los: null })
    expect(result.prism).toBeCloseTo((rangeAfter - rangeBefore) * 1000, 8)
    expect(result.length).toBeGreaterThan(0)
  })

  it('rechaza hora, giro o modo fuera del dominio', () => {
    expect(() => sample(bench, center, 24.01, 'combined', 0)).toThrow(RangeError)
    expect(() => sample(bench, center, 24, 'combined', -0.31)).toThrow(RangeError)
    expect(() => sample(bench, center, 24, 'otro' as Motion, 0)).toThrow(RangeError)
  })
})
