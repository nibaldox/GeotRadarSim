import type { Bench } from './bench'
import type { Enu } from './temporal'

// Coordenadas absolutas Este y Norte, en metros.
export type XY = [number, number]
// Ángulos en grados. El rumbo usa la regla de la mano derecha.
export type Joint = { strike: number; dip: number }
export type Settings = {
  j1: Joint; j2: Joint; friction: number; depth: number; shape: 'plane' | 'bowl' | 'wedge'
}
export const PIT_DEFAULT: Settings = {
  j1: { strike: 90, dip: 25 }, j2: { strike: 145, dip: 50 }, friction: 20, depth: 20, shape: 'bowl',
}
export type Face = { x: number; y: number; z: number; slope: number; aspect: number; rmse: number }
export type Check = { kind: 'planar' | 'wedge' | 'topple'; trend: number | null; plunge: number | null; ok: boolean }
export type Cell = { i: number; x: number; y: number; z: number; base: number; thickness: number }
export type Zone = { polygon: XY[]; face: Face; cells: Cell[]; area: number; volume: number; checks: Check[] }

const radians = Math.PI / 180
const angularTolerance = 1e-9
const lateralLimit = 20

function turn(a: XY, b: XY, p: XY) {
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
}

function chain(points: XY[]) {
  const boundary: XY[] = []
  for (const p of points) {
    while (boundary.length >= 2 && turn(boundary[boundary.length - 2]!, boundary[boundary.length - 1]!, p) <= 0) {
      boundary.pop()
    }
    boundary.push(p)
  }
  return boundary.slice(0, -1)
}

export function hull(points: XY[]): XY[] {
  if (points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return []
  const ordered = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const distinct = ordered.filter((p, i) => i === 0 || p[0] !== ordered[i - 1]![0] || p[1] !== ordered[i - 1]![1])
  const polygon = [...chain(distinct), ...chain(distinct.reverse())]
  return polygon.length >= 3 ? polygon : []
}

function azimuth(east: number, north: number) {
  return (Math.atan2(east, north) / radians + 360) % 360
}

function separation(a: number, b: number) {
  return Math.abs(((a - b + 540) % 360) - 180)
}

function cross(a: Enu, b: Enu): Enu {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function planeGradient(points: readonly Enu[]) {
  if (points.length < 3) return null
  const origin = points[0]!
  let meanEast = 0
  let meanNorth = 0
  let meanUp = 0
  for (const [east, north, up] of points) {
    meanEast += east - origin[0]
    meanNorth += north - origin[1]
    meanUp += up - origin[2]
  }
  meanEast /= points.length
  meanNorth /= points.length
  meanUp /= points.length

  let eastEast = 0
  let eastNorth = 0
  let northNorth = 0
  let eastUp = 0
  let northUp = 0
  for (const [east, north, up] of points) {
    const e = east - origin[0] - meanEast
    const n = north - origin[1] - meanNorth
    const u = up - origin[2] - meanUp
    eastEast += e * e
    eastNorth += e * n
    northNorth += n * n
    eastUp += e * u
    northUp += n * u
  }
  const determinant = eastEast * northNorth - eastNorth ** 2
  if (determinant <= 1e-12 * (eastEast + northNorth) ** 2) return null
  const east = (northNorth * eastUp - eastNorth * northUp) / determinant
  const north = (eastEast * northUp - eastNorth * eastUp) / determinant
  if (!Number.isFinite(east) || !Number.isFinite(north)) return null
  const center: Enu = [origin[0] + meanEast, origin[1] + meanNorth, origin[2] + meanUp]
  let squaredResidual = 0
  for (const [e, n, u] of points) {
    squaredResidual += (u - origin[2] - meanUp - east * (e - origin[0] - meanEast) - north * (n - origin[1] - meanNorth)) ** 2
  }
  return { east, north, center, rmse: Math.sqrt(squaredResidual / points.length) }
}

function dipDirection(joint: Joint) {
  return (joint.strike + 90) % 360
}

function validateJoint(joint: Joint) {
  if (!Number.isFinite(joint.strike) || joint.strike < 0 || joint.strike >= 360 ||
      !Number.isFinite(joint.dip) || joint.dip < 0 || joint.dip > 90) {
    throw new RangeError('Orientación de junta fuera de rango')
  }
}

export function normal(joint: Joint): [number, number, number] {
  validateJoint(joint)
  const direction = dipDirection(joint) * radians
  const dip = joint.dip * radians
  return [Math.sin(dip) * Math.sin(direction), Math.sin(dip) * Math.cos(direction), Math.cos(dip)]
}

function apparentDip(face: Face, direction: number) {
  return Math.atan(Math.tan(face.slope * radians) * Math.cos(separation(face.aspect, direction) * radians)) / radians
}

/** Filtros geométricos con fricción uniforme y tolerancia lateral de 20° en planar y volcamiento.
 * El deslizamiento exige un ángulo sobre la fricción y bajo el buzamiento aparente de la cara.
 * El volcamiento flexural exige una junta hacia dentro y que cara + junta superen 90° + fricción.
 * El resultado describe orientaciones y no calcula factores de seguridad ni persistencia de juntas.
 */
function kinematics(face: Face, c: Settings, j1: Enu, j2: Enu): Check[] {
  const trend = dipDirection(c.j1)
  const plunge = c.j1.dip
  const opposite = (trend + 180) % 360
  const slides = (direction: number, dip: number) =>
    dip > c.friction + angularTolerance && dip < apparentDip(face, direction) - angularTolerance
  const planar: Check = {
    kind: 'planar', trend, plunge,
    ok: separation(trend, face.aspect) <= lateralLimit + angularTolerance && slides(trend, plunge),
  }
  const topple: Check = {
    kind: 'topple', trend, plunge,
    ok: separation(opposite, face.aspect) <= lateralLimit + angularTolerance &&
      apparentDip(face, opposite) + plunge > 90 + c.friction + angularTolerance,
  }

  const axis = cross(j1, j2)
  const horizontalLength = Math.hypot(axis[0], axis[1])
  const wedge: Check = { kind: 'wedge', trend: null, plunge: null, ok: false }
  // La cuña debe contar con una dirección descendente única y azimut definido.
  if (horizontalLength > 1e-12 && Math.abs(axis[2]) > 1e-12) {
    const descending = axis[2] > 0 ? -1 : 1
    wedge.trend = azimuth(descending * axis[0], descending * axis[1])
    wedge.plunge = Math.atan2(Math.abs(axis[2]), horizontalLength) / radians
    wedge.ok = slides(wedge.trend, wedge.plunge)
  }
  return [planar, wedge, topple]
}

function insideEdge(a: XY, b: XY, p: XY) {
  // Absorbe el redondeo al transformar coordenadas absolutas del DEM.
  const east = Math.max(Math.abs(a[0]), Math.abs(b[0]), Math.abs(p[0]))
  const north = Math.max(Math.abs(a[1]), Math.abs(b[1]), Math.abs(p[1]))
  const tolerance = 4 * Number.EPSILON * (Math.abs(b[0] - a[0]) * north + Math.abs(b[1] - a[1]) * east)
  return turn(a, b, p) >= -tolerance
}

function selectedPoints(b: Bench, polygon: XY[]) {
  const { grid_rows: rows, grid_cols: cols } = b.coverage
  const r = b.resolution
  const { min_x: east, min_y: north } = b.bounds
  const points: Array<{ i: number; p: Enu }> = []
  for (let row = 1; row < rows - 1; row++) {
    const y = north + row * r
    for (let col = 1; col < cols - 1; col++) {
      const x = east + col * r
      const u = b.grid[row]?.[col]
      const p: XY = [x, y]
      if (u !== undefined && Number.isFinite(u) &&
          polygon.every((vertex, j) => insideEdge(vertex, polygon[(j + 1) % polygon.length]!, p))) {
        points.push({ i: row * cols + col, p: [x, y, u] })
      }
    }
  }
  return points
}

export function zone(b: Bench, points: XY[], c: Settings): Zone {
  const polygon = hull(points)
  if (!polygon.length) throw new RangeError('Define un polígono con al menos tres puntos no colineales')
  const j1 = normal(c.j1)
  const j2 = normal(c.j2)
  if (!Number.isFinite(c.depth) || c.depth <= 0 ||
      !Number.isFinite(c.friction) || c.friction < 0 || c.friction >= 90 ||
      !['plane', 'bowl', 'wedge'].includes(c.shape) ||
      (c.shape !== 'bowl' && c.j1.dip === 90) || (c.shape === 'wedge' && c.j2.dip === 90)) {
    throw new RangeError('Parámetros de base o fricción fuera de rango')
  }
  const { grid_rows: rows, grid_cols: cols } = b.coverage
  if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(cols) || rows < 3 || cols < 3 ||
      !Number.isFinite(b.resolution) || b.resolution <= 0 ||
      !Number.isFinite(b.bounds.min_x + (cols - 1) * b.resolution) ||
      !Number.isFinite(b.bounds.min_y + (rows - 1) * b.resolution)) {
    throw new RangeError('DEM sin dimensiones, origen o resolución válidos')
  }

  const selected = selectedPoints(b, polygon)
  const fit = planeGradient(selected.map(({ p }) => p))
  if (!fit) throw new RangeError('La zona requiere al menos tres nodos interiores válidos y no colineales')
  const [x, y, z] = fit.center
  const gradient = Math.hypot(fit.east, fit.north)
  const face = {
    x, y, z, slope: Math.atan(gradient) / radians,
    aspect: gradient > 0 ? azimuth(-fit.east, -fit.north) : 0, rmse: fit.rmse,
  }

  let radiusSquared = 0
  if (c.shape === 'bowl') {
    for (const { p } of selected) radiusSquared = Math.max(radiusSquared, (p[0] - x) ** 2 + (p[1] - y) ** 2)
  }
  // Los planos de junta pasan por el centroide a la cota z - profundidad.
  const baseAt = (de: number, dn: number) => {
    if (c.shape === 'bowl') {
      return z + fit.east * de + fit.north * dn - c.depth * (1 - (de ** 2 + dn ** 2) / radiusSquared)
    }
    const first = z - c.depth - (j1[0] * de + j1[1] * dn) / j1[2]
    if (c.shape === 'plane') return first
    const second = z - c.depth - (j2[0] * de + j2[1] * dn) / j2[2]
    return Math.max(first, second)
  }
  let totalThickness = 0
  const cells = selected.map(({ i, p: [east, north, up] }) => {
    const base = baseAt(east - x, north - y)
    const thickness = Math.max(0, up - base)
    totalThickness += thickness
    return { i, x: east, y: north, z: up, base, thickness }
  })
  const cellArea = b.resolution ** 2
  return { polygon, face, cells, area: cells.length * cellArea, volume: totalThickness * cellArea,
    checks: kinematics(face, c, j1, j2) }
}
