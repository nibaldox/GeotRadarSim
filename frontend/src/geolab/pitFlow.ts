import type { Bench } from './bench'
import type { Zone } from './pitBlock'
import type { PitFrame } from './pitChange'
import { rockDiameter } from './rocks'
import type { Enu } from './temporal'

export type FlowParams = {
  count: number; seed: number; density: number; size: number; spread: number; launch: number
  restitution: number; friction: number; swell: number; feedback: boolean; elongation: number
}
export const FLOW_DEFAULT: FlowParams = {
  count: 32, seed: 42, density: 2600, size: 0.7, spread: 2, launch: 6,
  restitution: 0.35, friction: 0.45, swell: 25, feedback: true, elongation: 1.6,
}
export type Parcel = {
  id: number; source: number; d: number; volume: number; mass: number; multiplicity: number
  a: number; b: number; c: number; inertia: number; x: number; y: number; z: number
  vx: number; vy: number; vz: number; angle: number; omega: number; hits: number
  state: 'flight' | 'rest' | 'out'
}
export type FlowSample = { time: number; items: Parcel[] }
export type FlowRun = { frames: FlowSample[] }

type Shape = Pick<Parcel, 'x' | 'y' | 'a' | 'b' | 'c' | 'angle'>
type Contact = { z: number; normal: Enu; arm: Enu }
type Direction = { e: number; n: number; axis: Enu }
type Surface = { b: Bench; delta: Float64Array; rows: number; cols: number; r: number; east: number; north: number }
type Vertex = readonly [number, number, number]
const gravity = 9.81
const dt = 0.025
const clearance = 1e-6

function dot(a: Enu, b: Enu) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
function add(a: Enu, b: Enu, factor = 1): Enu {
  return [a[0] + b[0] * factor, a[1] + b[1] * factor, a[2] + b[2] * factor]
}
function cross(a: Enu, b: Enu): Enu {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
function unit(v: Enu): Enu {
  const length = Math.hypot(...v)
  return [v[0] / length, v[1] / length, v[2] / length]
}
function direction(aspect: number): Direction {
  const e = Math.sin(aspect * Math.PI / 180)
  const n = Math.cos(aspect * Math.PI / 180)
  return { e, n, axis: [n, -e, 0] }
}
function setup(b: Bench): Surface {
  const { grid_rows: rows, grid_cols: cols } = b.coverage
  const { min_x: east, min_y: north } = b.bounds
  const r = b.resolution
  if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(cols) || rows < 2 || cols < 2 ||
      !Number.isFinite(east) || !Number.isFinite(north) || !Number.isFinite(r) || r <= 0 ||
      rows !== b.grid.length || b.grid.some(row => row.length !== cols)) throw RangeError('DEM inválido')
  return { b, delta: new Float64Array(rows * cols), rows, cols, r, east, north }
}
function vertexHeight(s: Surface, row: number, col: number) {
  return s.b.grid[row]![col]! + s.delta[row * s.cols + col]!
}
function outside(s: Surface, x: number, y: number) {
  const e = (x - s.east) / s.r
  const n = (y - s.north) / s.r
  if (e < 0 || n < 0 || e > s.cols - 1 || n > s.rows - 1) return true
  const col = Math.min(s.cols - 2, Math.floor(e))
  const row = Math.min(s.rows - 2, Math.floor(n))
  return ![vertexHeight(s, row, col), vertexHeight(s, row, col + 1),
    vertexHeight(s, row + 1, col), vertexHeight(s, row + 1, col + 1)].every(Number.isFinite)
}

// Soporte vertical exacto sobre las caras y aristas de los triángulos candidatos.
// En planta, la sección inferior del elipsoide es lineal más una raíz elíptica.
function contact(s: Surface, shape: Shape, heading: Direction, above = -Infinity): Contact | null {
  const { r, east, north, cols, rows } = s
  const { e, n } = heading
  const cos = Math.cos(shape.angle)
  const sin = Math.sin(shape.angle)
  const aa = shape.a ** 2
  const bb = shape.b ** 2
  const cc = shape.c ** 2
  const forward = aa * cos ** 2 + cc * sin ** 2
  const up = aa * sin ** 2 + cc * cos ** 2
  const mixed = (aa - cc) * sin * cos
  const shear = mixed / forward
  const rootForward = Math.sqrt(forward)
  const rootUp = Math.sqrt(up)
  const lower = shape.a * shape.c / rootForward
  const x = shape.x - east
  const y = shape.y - north
  const dx = Math.sqrt(forward * e ** 2 + bb * n ** 2)
  const dy = Math.sqrt(forward * n ** 2 + bb * e ** 2)
  const c0 = Math.max(0, Math.ceil((x - dx) / r) - 1)
  const c1 = Math.min(cols - 2, Math.floor((x + dx) / r))
  const r0 = Math.max(0, Math.ceil((y - dy) / r) - 1)
  const r1 = Math.min(rows - 2, Math.floor((y + dy) / r))
  let best: Contact | null = null
  let bestHeight = -Infinity

  function edge(a: Vertex, b: Vertex) {
    const ux = (a[0] * e + a[1] * n) / rootForward
    const uy = (a[0] * n - a[1] * e) / shape.b
    const ex = b[0] - a[0]
    const ey = b[1] - a[1]
    const vx = (ex * e + ey * n) / rootForward
    const vy = (ex * n - ey * e) / shape.b
    const lengthSquared = vx * vx + vy * vy
    const mid = -(ux * vx + uy * vy) / lengthSquared
    const radial = 1 - (ux + mid * vx) ** 2 - (uy + mid * vy) ** 2
    if (radial < 0) return
    const width = Math.sqrt(radial / lengthSquared)
    const start = Math.max(0, mid - width)
    const end = Math.min(1, mid + width)
    if (start > end) return
    const grade = (b[2] - a[2] - shear * vx * rootForward) / Math.sqrt(lengthSquared)
    const t = Math.min(end, Math.max(start, mid + width * grade / Math.hypot(grade, lower)))
    const along = (ux + t * vx) * rootForward
    const side = (uy + t * vy) * shape.b
    const vertical = shear * along - lower * Math.sqrt(Math.max(0, radial - lengthSquared * (t - mid) ** 2))
    const z = a[2] + t * (b[2] - a[2]) - vertical
    if (z <= bestHeight) return
    bestHeight = z
    const major = -(cos * along + sin * vertical) / aa
    const minor = -(-sin * along + cos * vertical) / cc
    const lateral = -side / bb
    const horizontal = cos * major - sin * minor
    best = {
      z, arm: [a[0] + t * ex, a[1] + t * ey, vertical],
      normal: unit([e * horizontal + n * lateral, n * horizontal - e * lateral, sin * major + cos * minor]),
    }
  }

  function triangle(a: Vertex, b: Vertex, c: Vertex, gx: number, gy: number, diagonal: number) {
    const along = -gx * e - gy * n
    const side = -gx * n + gy * e
    const qa = forward * along + mixed
    const qb = bb * side
    const qc = mixed * along + up
    const h = Math.sqrt(along * qa + side * qb + qc)
    const rx = -(qa * e + qb * n) / h
    const ry = -(qa * n - qb * e) / h
    const u = (rx - a[0]) * diagonal
    const v = (ry - a[1]) * diagonal
    if (u >= 0 && v >= 0 && u + v <= r) {
      const z = a[2] - a[0] * gx - a[1] * gy + h
      if (z > bestHeight) {
        bestHeight = z
        best = { z, arm: [rx, ry, -qc / h], normal: unit([-gx, -gy, 1]) }
      }
      return
    }
    edge(a, b)
    edge(b, c)
    edge(c, a)
  }

  for (let row = r0; row <= r1; row++) {
    for (let col = c0; col <= c1; col++) {
      const sw = vertexHeight(s, row, col)
      const se = vertexHeight(s, row, col + 1)
      const nw = vertexHeight(s, row + 1, col)
      const ne = vertexHeight(s, row + 1, col + 1)
      const bound = Math.max(sw, se, nw, ne) + rootUp
      if (!Number.isFinite(sw + se + nw + ne) || bound < Math.max(above, bestHeight)) continue
      const west = col * r - x
      const south = row * r - y
      const first: Vertex = [west + r, south, se]
      const second: Vertex = [west, south + r, nw]
      triangle([west, south, sw], first, second, (se - sw) / r, (nw - sw) / r, 1)
      triangle([west + r, south + r, ne], first, second, (ne - nw) / r, (ne - se) / r, -1)
    }
  }
  return best
}

/** Cota de tangencia del centro y brazo de contacto sobre el DEM original. */
export function flowContact(b: Bench, shape: Shape, aspect: number): Contact | null {
  if (![shape.x, shape.y, shape.a, shape.b, shape.c, shape.angle, aspect].every(Number.isFinite) ||
      Math.min(shape.a, shape.b, shape.c) <= 0) throw RangeError('Fragmento inválido')
  return contact(setup(b), shape, direction(aspect))
}

/** Impulso de contacto, con restitución normal y límite de Coulomb en la dirección de deslizamiento. */
export function flowImpact(v: Enu, omega: number, mass: number, inertia: number, axis: Enu,
  surface: Pick<Contact, 'normal' | 'arm'>, restitution: number, friction: number) {
  const { normal, arm } = surface
  const lever = cross(axis, arm)
  const contactVelocity = add(v, lever, omega)
  const vn = dot(contactVelocity, normal)
  if (vn >= 0) return { v, omega, impulse: 0 }
  const ln = dot(lever, normal)
  const invMass = 1 / mass
  const nn = invMass + ln ** 2 / inertia
  const change = -(1 + restitution) * vn
  const tangent = add(contactVelocity, normal, -vn)
  const speed = Math.hypot(...tangent)
  const t = speed > 1e-12 ? unit(tangent) : null
  let jn = change / nn
  let jt = 0
  if (t) {
    const lt = dot(lever, t)
    const nt = ln * lt / inertia
    const tt = invMass + lt ** 2 / inertia
    const determinant = nn * tt - nt ** 2
    const sticking = (-speed * nn - change * nt) / determinant
    const normalImpulse = (change - sticking * nt) / nn
    if (normalImpulse >= 0 && Math.abs(sticking) <= friction * normalImpulse) {
      jn = normalImpulse
      jt = sticking
    } else {
      const ratio = Math.sign(sticking) * friction
      const denominator = nn + ratio * nt
      if (denominator > 0) {
        jn = change / denominator
        jt = ratio * jn
      }
    }
    // La restitución no puede aumentar la energía cinética total del fragmento.
    const work = vn * jn + speed * jt + 0.5 * (nn * jn ** 2 + 2 * nt * jn * jt + tt * jt ** 2)
    if (work > 0) {
      jn = change / nn
      jt = 0
    }
  }
  const impulse = add([normal[0] * jn, normal[1] * jn, normal[2] * jn], t ?? normal, jt)
  return { v: add(v, impulse, invMass), omega: omega + dot(lever, impulse) / inertia, impulse: jn }
}

const limits: Record<Exclude<keyof FlowParams, 'feedback'>, readonly [number, number]> = {
  count: [12, 64], seed: [1, 99999999], density: [1500, 3500], size: [0.4, 1], spread: [1, 4], launch: [1, 15],
  restitution: [0, 0.8], friction: [0.15, 0.8], swell: [0, 60], elongation: [1, 2.5],
}
function validate(p: FlowParams) {
  for (const key of Object.keys(limits) as Array<keyof typeof limits>) {
    const [min, max] = limits[key]
    if (!Number.isFinite(p[key]) || p[key] < min || p[key] > max) throw RangeError(`Parámetro fuera de rango: ${key}`)
  }
  if (!Number.isInteger(p.count) || !Number.isInteger(p.seed) || typeof p.feedback !== 'boolean') {
    throw RangeError('Configuración de parcelas inválida')
  }
}
function randomSequence(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32
  }
}
function init(s: Surface, z: Zone, p: FlowParams, heading: Direction): Parcel[] {
  if (z.volume === 0) return []
  const source = z.cells.filter(cell => cell.thickness > 0)
  const total = source.reduce((sum, cell) => sum + cell.thickness, 0)
  if (!(total > 0)) throw RangeError('Zona sin espesor positivo')
  const random = randomSequence(p.seed)
  const indices = Array.from({ length: p.count }, (_, i) => i)
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    const previous = indices[i]!
    indices[i] = indices[j]!
    indices[j] = previous
  }
  let k = 0
  let thickness = source[0]!.thickness
  const chosen = Array.from({ length: p.count }, (_, i) => {
    const target = total * (i + 0.5) / p.count
    while (thickness < target && k + 1 < source.length) thickness += source[++k]!.thickness
    return source[k]!
  })
  const ds = indices.map((_, i) => rockDiameter((i + 0.5) / p.count, p.size, p.spread))
  const singleVolumes = ds.map(d => Math.PI * d ** 3 / 6)
  const multiplicity = z.volume / singleVolumes.reduce((sum, volume) => sum + volume, 0)
  let assigned = 0
  return ds.map((d, id) => {
    const cell = chosen[indices[id]!]!
    const singleVolume = singleVolumes[id]!
    const volume = id === ds.length - 1 ? z.volume - assigned : multiplicity * singleVolume
    assigned += volume
    const a = d * p.elongation / 2
    const b = d / (2 * p.elongation ** 0.35)
    const c = d / (2 * p.elongation ** 0.65)
    const angle = (random() - 0.5) * 0.6
    const inertia = p.density * singleVolume * (a ** 2 + c ** 2) / 5
    const { x, y } = cell
    const along = p.launch * (0.7 + 0.6 * random())
    const across = p.launch * 0.3 * (random() - 0.5)
    const shape = { x, y, a, b, c, angle }
    const local = contact(s, shape, heading)
    const vertical = Math.hypot(a * Math.sin(angle), c * Math.cos(angle))
    return {
      ...shape, id, source: cell.i, d, volume, mass: p.density * volume, multiplicity, inertia,
      z: Math.max(cell.z + vertical, local?.z ?? -Infinity) + 0.06,
      vx: heading.e * along + heading.n * across, vy: heading.n * along - heading.e * across, vz: 0.6 * random(),
      omega: (random() - 0.5) * 0.6, hits: 0, state: 'flight',
    }
  })
}

function excavate(s: Surface, z: Zone) {
  if (!Number.isFinite(z.volume) || z.volume < 0 || !Number.isFinite(z.face.aspect)) throw RangeError('Zona inválida')
  for (const cell of z.cells) {
    const row = Math.floor(cell.i / s.cols)
    const col = cell.i % s.cols
    if (!Number.isInteger(cell.i) || col < 1 || col >= s.cols - 1 || row < 1 || row >= s.rows - 1 ||
        !Number.isFinite(s.b.grid[row]?.[col]) || !Number.isFinite(cell.thickness) || cell.thickness < 0 ||
        ![cell.x, cell.y, cell.z].every(Number.isFinite)) throw RangeError('Celda de zona inválida')
    s.delta[cell.i] = -cell.thickness
  }
}

// El cono ideal de 32° determina el radio. El truncado y la superposición
// de depósitos pueden modificar la pendiente que resulta en el DEM.
function deposit(s: Surface, item: Parcel, swell: number) {
  const x = (item.x - s.east) / s.r
  const y = (item.y - s.north) / s.r
  const volume = item.volume * (1 + swell / 100)
  const radius = Math.max(2.5, Math.cbrt(3 * volume / (Math.PI * Math.tan(32 * Math.PI / 180))) / s.r)
  const nodes: Array<[number, number]> = []
  let sum = 0
  for (let row = Math.max(1, Math.ceil(y - radius)); row <= Math.min(s.rows - 2, Math.floor(y + radius)); row++) {
    for (let col = Math.max(1, Math.ceil(x - radius)); col <= Math.min(s.cols - 2, Math.floor(x + radius)); col++) {
      if (!Number.isFinite(s.b.grid[row]?.[col])) continue
      const weight = 1 - Math.hypot(x - col, y - row) / radius
      if (weight <= 0) continue
      nodes.push([row * s.cols + col, weight])
      sum += weight
    }
  }
  const height = volume / (sum * s.r ** 2)
  for (const [i, weight] of nodes) s.delta[i]! += height * weight
  return sum > 0 ? volume : 0
}

function rest(item: Parcel) {
  item.vx = 0
  item.vy = 0
  item.vz = 0
  item.omega = 0
  item.state = 'rest'
}

function feedback(s: Surface, settled: Parcel[], items: Parcel[], heading: Direction, swell: number) {
  while (settled.length > 0) {
    for (const item of settled) deposit(s, item, swell)
    settled.length = 0
    // El material recién colocado captura los centros activos que su nuevo apoyo alcanza.
    // La deformación sintética del lecho no actúa como un impacto ni un lanzamiento.
    for (const item of items) {
      if (item.state !== 'flight') continue
      const support = contact(s, item, heading, item.z)
      if (support && support.z >= item.z) {
        item.hits++
        rest(item)
        settled.push(item)
      }
    }
  }
}

function step(s: Surface, item: Parcel, p: FlowParams, heading: Direction, part: number) {
  item.x += item.vx * dt
  item.y += item.vy * dt
  item.z += (item.vz - 0.5 * gravity * dt) * dt
  item.vz -= gravity * dt
  item.angle = (item.angle + item.omega * dt) % (2 * Math.PI)
  if (outside(s, item.x, item.y)) {
    item.state = 'out'
    return false
  }
  const support = contact(s, item, heading, item.z)
  if (!support || item.z > support.z) return false
  item.z = support.z + clearance
  const v: Enu = [item.vx, item.vy, item.vz]
  const slip = add(v, cross(heading.axis, support.arm), item.omega)
  const normalSpeed = dot(slip, support.normal)
  const restitution = normalSpeed < -1.0 ? p.restitution : 0
  const impulse = flowImpact(v, item.omega, part, item.inertia, heading.axis, support, restitution, p.friction)
  item.vx = impulse.v[0]
  item.vy = impulse.v[1]
  item.vz = impulse.v[2]
  item.omega = impulse.omega
  if (impulse.impulse > 0 && (normalSpeed < -1.0 || item.hits === 0)) item.hits++
  if (normalSpeed >= -1.0) item.omega *= Math.exp(-2.5 * dt)
  const grade = Math.hypot(support.normal[0], support.normal[1])
  if (restitution > 0 || Math.hypot(item.vx, item.vy, item.vz) > 0.3 ||
      Math.abs(item.omega * item.a) > 0.35 || grade > support.normal[2] * p.friction) return false
  rest(item)
  return true
}

/** Ensayo sintético en ENU y segundos. Una parcela representa partículas estadísticamente equivalentes. */
export function runFlow(b: Bench, z: Zone, p: FlowParams): FlowRun {
  validate(p)
  const s = setup(b)
  const heading = direction(z.face.aspect)
  excavate(s, z)
  s.delta.fill(0)
  const items = init(s, z, p, heading)
  excavate(s, z)
  const masses = items.map(item => item.mass / item.multiplicity)
  const snapshot = (time: number) => ({ time, items: items.map(item => ({ ...item })) })
  const frames = [snapshot(0)]
  for (let i = 1; i <= 150; i++) {
    for (let sub = 0; sub < 8; sub++) {
      const settled: Parcel[] = []
      for (const item of items) {
        if (item.state === 'flight' && step(s, item, p, heading, masses[item.id]!) && p.feedback) settled.push(item)
      }
      feedback(s, settled, items, heading, p.swell)
    }
    frames.push(snapshot(i / 5))
  }
  return { frames }
}

/** Superficie sintética retirada y acumulada en una muestra del ensayo. */
export function flowFrame(b: Bench, z: Zone, p: FlowParams, sample: FlowSample): PitFrame {
  const s = setup(b)
  excavate(s, z)
  let placed = 0
  let exported = 0
  for (const item of sample.items) {
    if (item.state === 'rest') {
      const volume = deposit(s, item, p.swell)
      placed += volume
      exported += item.volume * (1 + p.swell / 100) - volume
    }
    if (item.state === 'out') exported += item.volume * (1 + p.swell / 100)
  }
  const grid = b.grid.map((row, j) => row.map((height, i) => height + s.delta[j * s.cols + i]!))
  return { grid, delta: s.delta, states: new Uint8Array(), initial: new Uint8Array(), progress: 1,
    removed: z.volume, placed, exported, hour: sample.time / 3600 }
}
