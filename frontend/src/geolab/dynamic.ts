import { LOSCellState } from '../types/api'
import { point, type Bench } from './bench'
import { localFactor, mechanismVector } from './mechanisms'
import type { Enu } from './temporal'

export type DynamicMode = 'local' | 'rigid' | 'planar' | 'wedge' | 'topple'

/** Azimut horario desde N e inclinación hacia arriba en grados, giro final en mrad y tiempo en h. */
export type Config = { mode: DynamicMode; azimuth: number; dip: number; angle: number; time: number }

const durationHours = 24
const localPeakMm = 35
const localGuide: Enu = [0, -localPeakMm, 0]
const localModes = { local: 'circular', planar: 'planar', wedge: 'cuna', topple: 'volcamiento' } as const

function elevationSpan(b: Bench) {
  let low = Infinity
  let high = -Infinity
  for (const row of b.grid) {
    for (const up of row) {
      if (!Number.isFinite(up)) continue
      low = Math.min(low, up)
      high = Math.max(high, up)
    }
  }
  return [low, high] as const
}

function movement(b: Bench, c: Config): (p: Enu) => Enu {
  if (!Number.isFinite(c.time) || c.time < 0 || c.time > durationHours) throw new RangeError('Hora fuera de rango')
  const halfWidth = (b.coverage.grid_cols - 1) * b.resolution / 2
  const halfHeight = (b.coverage.grid_rows - 1) * b.resolution / 2

  if (c.mode === 'rigid') {
    if (!Number.isFinite(c.azimuth) || !Number.isFinite(c.dip) || Math.abs(c.dip) > 90) {
      throw new RangeError('Eje de giro fuera de rango')
    }
    if (!Number.isFinite(c.angle) || Math.abs(c.angle) > 0.3) throw new RangeError('Giro fuera de rango')
    const fraction = c.time / durationHours
    if (fraction === 0) return () => [0, 0, 0]
    const azimuth = (c.azimuth % 360) * Math.PI / 180
    const dip = c.dip * Math.PI / 180
    const horizontal = Math.abs(c.dip) === 90 ? 0 : Math.cos(dip)
    const axisE = Math.sin(azimuth) * horizontal
    const axisN = Math.cos(azimuth) * horizontal
    const axisU = Math.sin(dip)
    const radians = c.angle * fraction / 1000
    const sine = Math.sin(radians)
    const cosineMinusOne = -2 * Math.sin(radians / 2) ** 2

    return p => {
      // El eje pasa por el centro horizontal de la grilla a la cota fija de la base.
      const east = p[0] - b.bounds.min_x - halfWidth
      const north = p[1] - b.bounds.min_y - halfHeight
      const up = p[2] - b.base[2]
      const parallel = axisE * east + axisN * north + axisU * up
      // Rodrigues para (R − I)·r. La forma de medio ángulo conserva giros pequeños.
      return [
        (sine * (axisN * up - axisU * north) + cosineMinusOne * (east - axisE * parallel)) * 1000 + 12 * fraction,
        (sine * (axisU * east - axisE * up) + cosineMinusOne * (north - axisN * parallel)) * 1000 - 24 * fraction,
        (sine * (axisE * north - axisN * east) + cosineMinusOne * (up - axisU * parallel)) * 1000 - 9 * fraction,
      ]
    }
  }

  if (!Object.prototype.hasOwnProperty.call(localModes, c.mode)) throw new RangeError('Modo de movimiento desconocido')
  if (c.time === 0) return () => [0, 0, 0]
  const mechanism = localModes[c.mode]
  const [minUp, maxUp] = c.mode === 'topple' ? elevationSpan(b) : [0, 0]
  return p => {
    const x = halfWidth > 0 ? (p[0] - b.bounds.min_x - halfWidth) / halfWidth : 0
    const y = halfHeight > 0 ? (p[1] - b.bounds.min_y - halfHeight) / halfHeight : 0
    const weight = Math.exp(-((x / 0.48) ** 2 + (y / 0.56) ** 2))
    const onset = halfHeight > 0 ? 3 * (1 - y) : 0
    const factor = localFactor('progresivo', c.time, onset, durationHours)
    const elevation = maxUp > minUp ? (p[2] - minUp) / (maxUp - minUp) : 0
    return mechanismVector(mechanism, localGuide, localPeakMm, weight * factor, x, y, elevation)
  }
}

/** Desplazamiento ENU de un nodo en mm. */
export function vectorAt(b: Bench, index: number, c: Config): Enu {
  return movement(b, c)(point(b, index))
}

/** Geometría física deformada en metros ENU absolutos, en orden fila-columna. */
export function physical(b: Bench, c: Config): Float64Array {
  const { grid_rows: rows, grid_cols: cols } = b.coverage
  const move = movement(b, c)
  const coords = new Float64Array(rows * cols * 3).fill(NaN)
  for (let row = 0; row < rows; row++) {
    const north = b.bounds.min_y + row * b.resolution
    for (let col = 0; col < cols; col++) {
      const east = b.bounds.min_x + col * b.resolution
      const up = b.grid[row]?.[col]
      if (up === undefined || !Number.isFinite(up) || !Number.isFinite(east) || !Number.isFinite(north)) continue
      const [de, dn, du] = move([east, north, up])
      const offset = (row * cols + col) * 3
      coords[offset] = east + de / 1000
      coords[offset + 1] = north + dn / 1000
      coords[offset + 2] = up + du / 1000
    }
  }
  return coords
}

const heightTolerance = 1e-8 // m
const weightTolerance = 1e-12

function verticalFaceBlocks(a: Enu, ab: Enu, ac: Enu, radar: Enu, target: Enu) {
  // Una cara vertical no tiene huella EN, pero un cruce interior puede bloquear.
  const normalE = ab[1] * ac[2] - ab[2] * ac[1]
  const normalN = ab[2] * ac[0] - ab[0] * ac[2]
  const de = target[0] - radar[0]
  const dn = target[1] - radar[1]
  const rayNormal = de * normalE + dn * normalN
  if (rayNormal === 0) return false
  const fraction = ((a[0] - radar[0]) * normalE + (a[1] - radar[1]) * normalN) / rayNormal
  if (fraction <= weightTolerance || fraction >= 1 - weightTolerance) return false

  const up = radar[2] - a[2] + fraction * (target[2] - radar[2])
  const useEast = Math.abs(normalN) > Math.abs(normalE)
  const horizontal = useEast ? radar[0] - a[0] + fraction * de : radar[1] - a[1] + fraction * dn
  const b = ab[useEast ? 0 : 1]
  const c = ac[useEast ? 0 : 1]
  const determinant = b * ac[2] - ab[2] * c
  const weightB = (horizontal * ac[2] - up * c) / determinant
  const weightC = (b * up - ab[2] * horizontal) / determinant
  return weightB >= -weightTolerance && weightC >= -weightTolerance && weightB + weightC <= 1 + weightTolerance
}

function triangleBlocks(coords: Float64Array, a: number, b: number, c: number, radar: Enu, target: Enu, offset: number) {
  const ae = coords[a]!, an = coords[a + 1]!, au = coords[a + 2]!
  const be = coords[b]! - ae, bn = coords[b + 1]! - an, bu = coords[b + 2]! - au
  const ce = coords[c]! - ae, cn = coords[c + 1]! - an, cu = coords[c + 2]! - au
  const determinant = be * cn - bn * ce
  if (determinant === 0) {
    return offset !== a && offset !== b && offset !== c &&
      verticalFaceBlocks([ae, an, au], [be, bn, bu], [ce, cn, cu], radar, target)
  }

  const re = radar[0] - ae, rn = radar[1] - an
  const te = target[0] - ae, tn = target[1] - an
  const startB = (re * cn - rn * ce) / determinant
  const startC = (be * rn - bn * re) / determinant
  const endB = (te * cn - tn * ce) / determinant
  const endC = (be * tn - bn * te) / determinant
  let near = 0, far = 1

  function clip(start: number, end: number) {
    start += weightTolerance
    end += weightTolerance
    if (start < 0) {
      if (end < 0) return false
      near = Math.max(near, start / (start - end))
    } else if (end < 0) {
      far = Math.min(far, start / (start - end))
    }
    return near <= far
  }

  // Las coordenadas baricéntricas y el despeje vertical son lineales sobre el rayo.
  if (!clip(startB, endB) || !clip(startC, endC) ||
      !clip(1 - startB - startC, 1 - endB - endC) || far <= 0 || near >= 1) return false
  const startGap = (au - radar[2]) + startB * bu + startC * cu
  const endGap = offset === a || offset === b || offset === c ? 0 : (au - target[2]) + endB * bu + endC * cu
  const gapAtNear = (1 - near) * startGap + near * endGap
  const gapAtFar = (1 - far) * startGap + far * endGap
  return gapAtNear > heightTolerance || gapAtFar > heightTolerance
}

/** Visibilidad del nodo con la misma triangulación del visor sobre la geometría física. */
export function sight(b: Bench, coords: Float64Array, index: number): number {
  const { grid_rows: rows, grid_cols: cols, cell_states: states } = b.coverage
  const state = states[index]
  if (!Number.isInteger(index) || index < 0 || index >= rows * cols ||
      coords.length !== rows * cols * 3 || state === undefined || state > LOSCellState.VISIBLE) {
    throw new RangeError('Grilla de visibilidad incompatible')
  }
  if (state < LOSCellState.SHADOW) return state
  const offset = index * 3
  const target: Enu = [coords[offset]!, coords[offset + 1]!, coords[offset + 2]!]
  if (!target.every(Number.isFinite)) return LOSCellState.NODATA
  const radar = b.radar
  const minE = Math.min(target[0], radar[0]), maxE = Math.max(target[0], radar[0])
  const minN = Math.min(target[1], radar[1]), maxN = Math.max(target[1], radar[1])

  for (let row = 0; row < rows - 1; row++) {
    for (let col = 0; col < cols - 1; col++) {
      const tl = (row * cols + col) * 3
      const tr = tl + 3, bl = tl + cols * 3, br = bl + 3
      // Usar los límites físicos de cada cuadrilátero para descartar candidatos.
      const e0 = coords[tl]!, e1 = coords[tr]!, e2 = coords[bl]!, e3 = coords[br]!
      if (Math.max(e0, e1, e2, e3) < minE || Math.min(e0, e1, e2, e3) > maxE) continue
      const n0 = coords[tl + 1]!, n1 = coords[tr + 1]!, n2 = coords[bl + 1]!, n3 = coords[br + 1]!
      if (Math.max(n0, n1, n2, n3) < minN || Math.min(n0, n1, n2, n3) > maxN) continue
      if (!Number.isFinite(coords[tl + 2]) || !Number.isFinite(coords[tr + 2]) ||
          !Number.isFinite(coords[bl + 2]) || !Number.isFinite(coords[br + 2])) continue
      if (triangleBlocks(coords, tl, tr, bl, radar, target, offset) ||
          triangleBlocks(coords, tr, br, bl, radar, target, offset)) return LOSCellState.SHADOW
    }
  }
  return LOSCellState.VISIBLE
}
