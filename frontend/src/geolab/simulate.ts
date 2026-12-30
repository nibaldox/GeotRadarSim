import type { LOSResponse } from '../types/api.ts'
import { observe } from './los.ts'
import { generateTemporal, type Enu } from './temporal.ts'

type SimulationTerrain = Parameters<typeof observe>[0] & { terrain_id: string }

type SimulationRadar = {
  terrain_id: string
  id: string
  position: Enu
  coverage: Pick<LOSResponse, 'grid_rows' | 'grid_cols' | 'resolution' | 'cell_states'>
}

type SimulationRow = {
  time_h: number
  radar: string
  state: number
  los_mm: number | null
  velocity_mm_hr: number | null
}

const MAX_SIMULATION_ROWS = 100_000

export function simulateCell(
  terrain: SimulationTerrain,
  radars: readonly SimulationRadar[],
  index: number,
  config: Parameters<typeof generateTemporal>[0],
): SimulationRow[] {
  const { terrain_id, grid, bounds, resolution } = terrain
  const rowCount = grid.length
  const columnCount = grid[0]?.length ?? 0
  const cellCount = rowCount * columnCount
  if (typeof terrain_id !== 'string' || !terrain_id.trim()) {
    throw new RangeError('Identificador de terreno inválido')
  }
  if (!Number.isFinite(resolution) || resolution <= 0 ||
      !Number.isFinite(bounds.min_x) || !Number.isFinite(bounds.min_y) ||
      !Number.isSafeInteger(cellCount) || cellCount === 0) {
    throw new RangeError('Grilla de terreno inválida')
  }
  for (const row of grid) {
    if (!Array.isArray(row) || row.length !== columnCount) {
      throw new RangeError('Grilla de terreno irregular')
    }
  }
  if (!Number.isInteger(index) || index < 0 || index >= cellCount) {
    throw new RangeError('Índice de celda fuera de la grilla')
  }

  const { duration_hr, step_min } = config
  const step_hr = step_min / 60
  if (!(Number.isFinite(duration_hr) && duration_hr > 0 &&
        Number.isFinite(step_hr) && step_hr > 0)) {
    throw new RangeError('Duración o paso de simulación inválido')
  }
  const sampleCount = Math.max(1, Math.ceil(duration_hr / step_hr)) + 1
  if (radars.length === 0) throw new RangeError('Se requiere al menos un radar')
  if (sampleCount * radars.length > MAX_SIMULATION_ROWS) {
    throw new RangeError('La simulación supera el máximo de 100.000 observaciones')
  }

  const ids = new Set<string>()
  for (const { id, terrain_id: radarTerrainId, position, coverage } of radars) {
    if (radarTerrainId !== terrain_id) throw new RangeError('El radar pertenece a otro terreno')
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) {
      throw new RangeError('Identificador de radar vacío o duplicado')
    }
    ids.add(id)
    if (position.length !== 3 || ![position[0], position[1], position[2]].every(Number.isFinite)) {
      throw new RangeError('Posición de radar inválida')
    }
    if (coverage.grid_rows !== rowCount || coverage.grid_cols !== columnCount ||
        coverage.resolution !== resolution || !(coverage.cell_states instanceof Uint8Array) ||
        coverage.cell_states.length !== cellCount) {
      throw new RangeError('Cobertura incompatible con la grilla del terreno')
    }
  }

  const rows: SimulationRow[] = []
  for (const sample of generateTemporal(config)) {
    for (const { id, position, coverage } of radars) {
      const { state, los_mm } = observe(terrain, position, coverage, index, sample.displacement_enu_mm)
      const velocity = sample.velocity_enu_mm_hr
      rows.push({
        time_h: sample.time_hr,
        radar: id,
        state,
        los_mm,
        velocity_mm_hr: velocity === null || los_mm === null
          ? null
          : observe(terrain, position, coverage, index, velocity).los_mm,
      })
    }
  }
  return rows
}
