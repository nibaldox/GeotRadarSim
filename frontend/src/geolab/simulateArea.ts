import type { useAoiStore } from '../store/aoiStore'
import { LOSCellState, type DTMMetadata } from '../types/api'
import { aoiMaskForGrid } from '../utils/aoi/aoiMask'
import { validateTerrainGridDimensions } from '../utils/terrainLimits'
import { DEFAULT_MECHANISM, localFactor, mechanismVector, type MechanismSettings } from './mechanisms'
import { observe } from './los'
import type { simulateCell } from './simulate'
import { generateTemporal, type Enu } from './temporal'

type CellArguments = Parameters<typeof simulateCell>
type ScenarioTerrain = CellArguments[0] & Partial<Pick<DTMMetadata, 'grid_rows' | 'grid_cols'>> & {
  bounds: Partial<DTMMetadata['bounds']>
}
type ScenarioPolygon = NonNullable<ReturnType<typeof useAoiStore.getState>['polygon']>

export type SpatialMode = 'uniforme' | 'interior' | 'cota'

type SpatialField = {
  weights: Float32Array; peakMm: number; factors: number[]; mode: SpatialMode
  vectors: Float64Array; onset: Float64Array
  mechanism: MechanismSettings['mechanism']; profile: CellArguments[3]['profile']; durationHours: number
}

const MAX_SIMULATION_ROWS = 100_000

/**
 * Resume el LOS medio firmado por radar sobre los nodos finitos del AOI.
 * Con algún nodo visible se informa VISIBLE. Sin visibles se conserva la causa
 * común o se devuelve UNKNOWN_RAY si coexisten distintos motivos de exclusión.
 * En ambos casos sin visibles, las mediciones quedan en null.
 */
export function simulateArea(
  terrain: ScenarioTerrain,
  radars: CellArguments[1],
  polygon: ScenarioPolygon,
  config: CellArguments[3],
  mode: SpatialMode = 'uniforme',
  settings: MechanismSettings = DEFAULT_MECHANISM,
): { rows: ReturnType<typeof simulateCell>; counts: Record<string, number>; total: number; field: SpatialField } {
  const { terrain_id, grid, resolution } = terrain
  const gridRows = grid.length
  const gridColumns = grid[0]?.length ?? 0
  const cellCount = validateTerrainGridDimensions(gridRows, gridColumns)
  if (typeof terrain_id !== 'string' || !terrain_id.trim()) {
    throw new RangeError('Identificador de terreno inválido')
  }
  if ((terrain.grid_rows !== undefined && terrain.grid_rows !== gridRows) ||
      (terrain.grid_cols !== undefined && terrain.grid_cols !== gridColumns)) {
    throw new RangeError('Las dimensiones del terreno no coinciden con la grilla')
  }

  const { duration_hr, step_min, profile } = config
  const step_hr = step_min / 60
  if (!(Number.isFinite(duration_hr) && duration_hr > 0 &&
        Number.isFinite(step_hr) && step_hr > 0)) {
    throw new RangeError('Duración o paso de simulación inválido')
  }
  if (radars.length === 0) throw new RangeError('Se requiere al menos un radar')
  const sampleCount = Math.max(1, Math.ceil(duration_hr / step_hr)) + 1
  if (sampleCount * radars.length > MAX_SIMULATION_ROWS) {
    throw new RangeError('La simulación supera el máximo de 100.000 observaciones')
  }

  const final: Enu = profile === 'estable' ? config.final_enu_mm ?? [0, 0, 0] : config.final_enu_mm
  if (!Array.isArray(final) || final.length !== 3 ||
      ![final[0], final[1], final[2]].every(Number.isFinite)) {
    throw new RangeError('Desplazamiento final ENU inválido')
  }
  if (profile === 'estable' && final.some(component => component !== 0)) {
    throw new RangeError('El perfil estable requiere desplazamiento final cero')
  }
  const temporal = generateTemporal(profile === 'estable'
    ? config
    : { profile, duration_hr, step_min, final_enu_mm: [1, 0, 0] })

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
    if (coverage.grid_rows !== gridRows || coverage.grid_cols !== gridColumns ||
        coverage.resolution !== resolution || !(coverage.cell_states instanceof Uint8Array) ||
        coverage.cell_states.length !== cellCount) {
      throw new RangeError('Cobertura incompatible con la grilla del terreno')
    }
  }

  const mask = aoiMaskForGrid(terrain, polygon)
  const selected: number[] = []
  for (let index = 0; index < mask.length; index++) {
    if (mask[index] === 1) selected.push(index)
  }

  const weights = new Float32Array(cellCount).fill(-1)
  if (mode === 'uniforme') {
    for (const index of selected) weights[index] = 1
  } else if (mode === 'interior' || mode === 'cota') {
    const vertices = polygon.vertices
    const values: number[] = []
    let minimum = Infinity
    let maximum = -Infinity
    for (const index of selected) {
      const row = Math.floor(index / gridColumns)
      const col = index % gridColumns
      let value = grid[row]![col]!
      if (mode === 'interior') {
        const x = terrain.bounds.min_x + col * resolution
        const y = terrain.bounds.min_y + row * resolution
        value = Infinity
        for (let edge = 0; edge < vertices.length; edge++) {
          const a = vertices[edge]!
          const b = vertices[(edge + 1) % vertices.length]!
          const dx = b.x - a.x
          const dy = b.y - a.y
          const length = Math.hypot(dx, dy)
          if (length === 0) continue
          const fraction = Math.max(0, Math.min(1, ((x - a.x) * (dx / length) + (y - a.y) * (dy / length)) / length))
          const distance = Math.hypot((x - a.x) - fraction * dx, (y - a.y) - fraction * dy)
          const tolerance = 8 * Number.EPSILON * Math.max(length, Math.hypot(x - a.x, y - a.y))
          value = Math.min(value, distance <= tolerance ? 0 : distance)
          if (value === 0) break
        }
      }
      minimum = Math.min(minimum, value)
      maximum = Math.max(maximum, value)
      values.push(value)
    }
    const range = mode === 'interior' ? maximum : maximum - minimum
    if (!(Number.isFinite(range) && range > 0)) {
      throw new RangeError(mode === 'interior'
        ? 'La distribución interior requiere al menos un nodo válido separado del borde.'
        : 'La distribución por cota requiere nodos válidos con cotas distintas.')
    }
    for (const [offset, index] of selected.entries()) {
      const value = values[offset]!
      weights[index] = mode === 'interior' ? value / range : (maximum - value) / range
    }
  } else {
    throw new RangeError('Distribución espacial desconocida.')
  }

  const { mechanism, origin, delayHours } = settings
  if (!['libre', 'planar', 'cuna', 'circular', 'volcamiento', 'bloques'].includes(mechanism) ||
      !['alto', 'bajo', 'interior'].includes(origin)) {
    throw new RangeError('Mecanismo u origen de activación desconocido.')
  }
  if (!(Number.isFinite(delayHours) && delayHours >= 0 && delayHours < duration_hr)) {
    throw new RangeError('El retardo debe ser no negativo y menor que la duración.')
  }

  const peakMm = Math.hypot(...final)
  if (!Number.isFinite(peakMm)) throw new RangeError('Amplitud pico ENU fuera de rango')
  const vectors = new Float64Array(cellCount * 3)
  const onset = new Float64Array(cellCount).fill(-1)
  let minRow = Infinity, maxRow = -Infinity, minCol = Infinity, maxCol = -Infinity
  let minZ = Infinity, maxZ = -Infinity
  for (const index of selected) {
    const row = Math.floor(index / gridColumns)
    const col = index % gridColumns
    const z = grid[row]![col]!
    minRow = Math.min(minRow, row)
    maxRow = Math.max(maxRow, row)
    minCol = Math.min(minCol, col)
    maxCol = Math.max(maxCol, col)
    minZ = Math.min(minZ, z)
    maxZ = Math.max(maxZ, z)
  }
  const centerRow = (minRow + maxRow) / 2
  const centerCol = (minCol + maxCol) / 2
  let minRadius = Infinity, maxRadius = 0
  if (delayHours > 0 && origin === 'interior') {
    for (const index of selected) {
      const radius = Math.hypot(index % gridColumns - centerCol, Math.floor(index / gridColumns) - centerRow)
      minRadius = Math.min(minRadius, radius)
      maxRadius = Math.max(maxRadius, radius)
    }
  }
  const scale = Math.max(maxRow - minRow, maxCol - minCol, 1) / 2
  for (const index of selected) {
    const row = Math.floor(index / gridColumns)
    const col = index % gridColumns
    const z = grid[row]![col]!
    const elevation = maxZ === minZ ? 0 : (z - minZ) / (maxZ - minZ)
    const east = (col - centerCol) / scale
    const north = (row - centerRow) / scale
    const vector = mechanismVector(mechanism, final, peakMm, weights[index]!, east, north, elevation)
    vectors.set(vector, index * 3)
    let delay = 0
    if (delayHours > 0) {
      const radius = Math.hypot(col - centerCol, row - centerRow)
      const fraction = origin === 'interior'
        ? maxRadius === minRadius ? 0 : (radius - minRadius) / (maxRadius - minRadius)
        : maxZ === minZ ? 0 : origin === 'alto' ? 1 - elevation : elevation
      const ideal = fraction * delayHours
      // Inicia en el siguiente instante de muestreo, salvo el límite configurado en horas.
      let lower = 0
      let upper = temporal.length - 1
      while (lower < upper) {
        const middle = Math.floor((lower + upper) / 2)
        if (temporal[middle]!.time_hr < ideal) lower = middle + 1
        else upper = middle
      }
      delay = Math.min(delayHours, temporal[lower]!.time_hr)
    }
    onset[index] = delay
  }

  const field: SpatialField = {
    weights, peakMm, factors: temporal.map(sample => sample.displacement_enu_mm[0]), mode,
    vectors, onset, mechanism, profile, durationHours: duration_hr,
  }

  const summaries = radars.map(({ id, position, coverage }) => {
    let count = 0
    const groups = new Map<number, { count: number; mean: number }>()
    let commonState: number | undefined
    for (const index of selected) {
      const offset = index * 3
      const { state, los_mm } = observe(terrain, position, coverage, index,
        [vectors[offset]!, vectors[offset + 1]!, vectors[offset + 2]!])
      if (los_mm !== null) {
        count++
        const start = onset[index]!
        const group = groups.get(start) ?? { count: 0, mean: 0 }
        group.count++
        group.mean += los_mm / group.count - group.mean / group.count
        groups.set(start, group)
      } else {
        commonState = commonState === undefined || commonState === state ? state : LOSCellState.UNKNOWN_RAY
      }
    }
    return {
      id, count, groups, previousLos: 0,
      state: count > 0 ? LOSCellState.VISIBLE : commonState ?? LOSCellState.UNKNOWN_RAY,
    }
  })

  const rows: ReturnType<typeof simulateCell> = []
  let previousTime = 0
  for (const sample of temporal) {
    for (const summary of summaries) {
      const { id, count, groups, state } = summary
      let los = 0
      for (const [start, group] of groups) {
        const fraction = start === 0 ? sample.displacement_enu_mm[0]
          : localFactor(profile, sample.time_hr, start, duration_hr)
        los += group.mean * (group.count / count) * fraction
      }
      const rate = sample.velocity_enu_mm_hr?.[0]
      const velocity = rate === undefined ? null : delayHours === 0
        ? (groups.get(0)?.mean ?? 0) * rate
        : (los - summary.previousLos) / (sample.time_hr - previousTime)
      summary.previousLos = los
      if (!Number.isFinite(los) || (velocity !== null && !Number.isFinite(velocity))) {
        throw new RangeError('Desplazamiento o velocidad LOS fuera de rango')
      }
      rows.push({
        time_h: sample.time_hr,
        radar: id,
        state,
        los_mm: count === 0 ? null : los === 0 ? 0 : los,
        velocity_mm_hr: count === 0 ? null : velocity === 0 ? 0 : velocity,
      })
    }
    previousTime = sample.time_hr
  }

  const counts = Object.fromEntries(summaries.map(({ id, count }) => [id, count]))
  return { rows, counts, total: selected.length, field }
}
