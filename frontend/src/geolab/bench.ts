import { LOSCellState } from '../types/api'
import { observe } from './los'
import { localFactor, mechanismVector } from './mechanisms'
import type { Enu } from './temporal'

export type Bench = {
  grid: number[][]
  bounds: { min_x: number; min_y: number }
  resolution: number
  radar: Enu
  coverage: { grid_rows: number; grid_cols: number; cell_states: Uint8Array }
  base: Enu
}

export type Motion = 'local' | 'translation' | 'rotation' | 'combined'

const durationHours = 24
const finalTranslationMm: Enu = [12, -24, -9]
const localPeakMm = 35
const localGuide: Enu = [0, -localPeakMm, 0]

/** Selecciona el nodo más cercano a una coordenada local dentro del DEM. */
export function pickNode(b: Bench, east: number, north: number): number | null {
  const { grid_rows: rows, grid_cols: cols } = b.coverage
  if (!Number.isFinite(b.resolution) || b.resolution <= 0 ||
      !Number.isFinite(east) || !Number.isFinite(north) ||
      east < 0 || east > (cols - 1) * b.resolution ||
      north < 0 || north > (rows - 1) * b.resolution) return null
  const row = Math.round(north / b.resolution)
  const col = Math.round(east / b.resolution)
  return Number.isFinite(b.grid[row]?.[col]) ? row * cols + col : null
}

/** Coordenadas ENU absolutas del nodo de terreno en metros. */
export function point(b: Bench, i: number): Enu {
  const { grid_rows: rows, grid_cols: cols } = b.coverage
  if (!Number.isInteger(i) || i < 0 || i >= rows * cols) throw new RangeError('Nodo fuera del talud')
  const row = Math.floor(i / cols)
  const col = i % cols
  const east = b.bounds.min_x + col * b.resolution
  const north = b.bounds.min_y + row * b.resolution
  const up = b.grid[row]?.[col]
  if (!Number.isFinite(east) || !Number.isFinite(north) || up === undefined || !Number.isFinite(up)) {
    throw new RangeError('Nodo sin coordenadas finitas')
  }
  return [east, north, up]
}

function displacement(b: Bench, p: Enu, time: number, mode: Motion, angle: number): Enu {
  if (time === 0) return [0, 0, 0]
  const fraction = time / durationHours
  const translation: Enu = [
    finalTranslationMm[0] * fraction,
    finalTranslationMm[1] * fraction,
    finalTranslationMm[2] * fraction,
  ]
  if (mode === 'translation') return translation

  const halfWidth = (b.coverage.grid_cols - 1) * b.resolution / 2
  const halfHeight = (b.coverage.grid_rows - 1) * b.resolution / 2
  const east = p[0] - b.bounds.min_x - halfWidth
  const north = p[1] - b.bounds.min_y - halfHeight
  if (mode === 'local') {
    const x = halfWidth > 0 ? east / halfWidth : 0
    const y = halfHeight > 0 ? north / halfHeight : 0
    // La envolvente gaussiana concentra el movimiento en el interior del talud.
    const weight = Math.exp(-((x / 0.48) ** 2 + (y / 0.56) ** 2))
    // La cabeza al norte se activa primero y el pie al sur se retrasa hasta 6 h.
    const onset = halfHeight > 0 ? 3 * (1 - y) : 0
    const factor = localFactor('progresivo', time, onset, durationHours)
    return mechanismVector('circular', localGuide, localPeakMm, weight * factor, x, y, 0)
  }

  // Giro exacto alrededor del eje vertical por el centro. La identidad de
  // medio ángulo evalúa cos(θ) − 1 sin perder precisión cuando θ es pequeño.
  const radians = angle * fraction / 1000
  if (radians === 0 || (east === 0 && north === 0)) return mode === 'rotation' ? [0, 0, 0] : translation
  const sin = Math.sin(radians)
  const cosMinusOne = -2 * Math.sin(radians / 2) ** 2
  const rotationEast = (cosMinusOne * east - sin * north) * 1000
  const rotationNorth = (sin * east + cosMinusOne * north) * 1000
  if (mode === 'rotation') return [rotationEast, rotationNorth, 0]
  return [rotationEast + translation[0], rotationNorth + translation[1], translation[2]]
}

/** Muestra sintética en horas, desplazamientos en mm y estado del radar. */
export function sample(b: Bench, i: number, time: number, mode: Motion, angle: number) {
  if (!Number.isFinite(time) || time < 0 || time > durationHours) throw new RangeError('Hora fuera de rango')
  if (!Number.isFinite(angle) || Math.abs(angle) > 0.3) throw new RangeError('Giro fuera de rango')
  if (mode !== 'local' && mode !== 'translation' && mode !== 'rotation' && mode !== 'combined') {
    throw new RangeError('Modo de movimiento desconocido')
  }
  const p = point(b, i)
  const mm = displacement(b, p, time, mode, angle)
  const [e, n, u] = mm
  const length = Math.hypot(e, n, u)
  const { state, los_mm: los } = observe(b, b.radar, b.coverage, i, mm)

  // Prisma con visual libre ideal. Racionalizar |r+d|−|r| (r en m, d en mm)
  // conserva el signo de cambio de distancia y evita cancelar distancias cercanas.
  const east = p[0] - b.base[0]
  const north = p[1] - b.base[1]
  const up = p[2] - b.base[2]
  const totalRange = Math.hypot(east, north, up) + Math.hypot(east + e / 1000, north + n / 1000, up + u / 1000)
  const prism = length === 0 ? 0 : (2 * (east * e + north * n + up * u) + length ** 2 / 1000) / totalRange
  return { time, index: i, e, n, u, los, prism, length, state }
}

// El radar de esta escena está fuera del borde sur, dentro del ancho del DEM.
// Como el DEM es continuo y lineal por triángulos, basta comparar alturas en
// la entrada y en los cruces de la malla E, N y E+N. El destino toca el terreno.
function demoCellState(b: Bench, row: number, col: number) {
  const startCol = (b.radar[0] - b.bounds.min_x) / b.resolution
  const startRow = (b.radar[1] - b.bounds.min_y) / b.resolution
  const targetUp = b.grid[row]![col]!
  const entry = -startRow / (row - startRow)
  if (entry === 1) return LOSCellState.VISIBLE

  function blocked(fraction: number) {
    const east = startCol + (col - startCol) * fraction
    const north = Math.max(0, startRow + (row - startRow) * fraction)
    const left = Math.min(Math.floor(east), b.coverage.grid_cols - 2)
    const south = Math.min(Math.floor(north), b.coverage.grid_rows - 2)
    const x = east - left
    const y = north - south
    const sw = b.grid[south]![left]!
    const se = b.grid[south]![left + 1]!
    const nw = b.grid[south + 1]![left]!
    const ne = b.grid[south + 1]![left + 1]!
    const surface = x + y <= 1
      ? sw * (1 - x - y) + se * x + nw * y
      : ne * (x + y - 1) + se * (1 - y) + nw * (1 - x)
    return surface > b.radar[2] + (targetUp - b.radar[2]) * fraction
  }

  if (blocked(entry)) return LOSCellState.SHADOW
  const axes = [[startCol, col], [startRow, row], [startCol + startRow, col + row]] as const
  for (const [start, end] of axes) {
    if (start === end) continue
    const atEntry = start + (end - start) * entry
    const first = Math.ceil(Math.min(atEntry, end))
    const last = Math.floor(Math.max(atEntry, end))
    for (let line = first; line <= last; line++) {
      const fraction = (line - start) / (end - start)
      if (fraction > entry && fraction < 1 && blocked(fraction)) return LOSCellState.SHADOW
    }
  }
  return LOSCellState.VISIBLE
}

export function demoBench(): Bench {
  const rows = 81
  const cols = 121
  const resolution = 2
  const bounds = { min_x: 0, min_y: 0 }
  const radar: Enu = [120, -100, 100]
  const base: Enu = [40, -62, 97]
  const grid = Array.from({ length: rows }, (_, row) => Array.from({ length: cols }, (_, col) => {
    const east = 2 * Math.PI * col / (cols - 1)
    const north = row * resolution
    const toe = 22 + 2.2 * Math.sin(east) + 1.4 * Math.cos(2 * east)
    const undulation = 0.65 * Math.sin(east) * Math.cos(2 * Math.PI * row / (rows - 1)) + 0.25 * Math.cos(2 * east)
    let elevation = 45 + 0.016 * north + undulation
    for (let bank = 0; bank < 6; bank++) {
      // Cada cara sube 14 m en 6 m horizontales, con una berma de 15 m.
      elevation += 14 * Math.min(1, Math.max(0, (north - toe - 21 * bank) / 6))
    }
    return elevation
  }))

  const cell_states = new Uint8Array(rows * cols)
  const coverage = { grid_rows: rows, grid_cols: cols, cell_states }
  const bench = { grid, bounds, resolution, radar, coverage, base }
  for (let i = 0; i < cell_states.length; i++) {
    cell_states[i] = demoCellState(bench, Math.floor(i / cols), i % cols)
  }
  return bench
}
