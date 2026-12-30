import type { Bench } from './bench'
import type { Zone } from './pitBlock'
import { flowFrame, type FlowParams, type FlowRun, type Parcel } from './pitFlow'
import type { Enu } from './temporal'

export type EchoConfig = {
  seed: number; wavelength: number; noise: number; threshold: number; cadence: number
  sectors: number; precursor: number; damage: number
}
export const ECHO_DEFAULT: EchoConfig = {
  seed: 42, wavelength: 17, noise: 0.025, threshold: 0.55, cadence: 2, sectors: 4, precursor: 30, damage: 0.6,
}
export type EchoRow = {
  id: number; scan: number; sector: number; time: number; x: number; y: number; z: number
  truthMm: number; visible: boolean; coherence: number | null; i: number | null; q: number | null
  phase: number | null; wrapped: number | null; trueStep: number | null; measuredMm: number | null
  velocity: number | null; cycles: number | null
  status: 'ok' | 'reference' | 'shadow' | 'low' | 'out' | 'gap'
}

const collapse = 30
const duration = 60
const tau = 2 * Math.PI
const heightTolerance = 1e-8 // m, para contactos en la superficie triangular.

function validate(c: EchoConfig) {
  const between = (value: number, low: number, high: number) =>
    Number.isFinite(value) && value >= low && value <= high
  if (!Number.isInteger(c.seed) || !between(c.seed, 1, 99999) || !between(c.wavelength, 8, 40) ||
      !between(c.noise, 0, 0.2) || !between(c.threshold, 0.1, 0.95) || ![1, 2, 4].includes(c.cadence) ||
      ![1, 2, 4].includes(c.sectors) || !between(c.precursor, 0, 150) || !between(c.damage, 0, 1)) {
    throw new RangeError('Configuración de eco fuera de rango')
  }
}

function uniform(seed: number, id: number, scan: number, channel: number) {
  let hash = seed ^ Math.imul(id + 1, 0x9e3779b1) ^ Math.imul(scan + 2, 0x85ebca6b) ^ Math.imul(channel, 0xc2b2ae35)
  hash = Math.imul(hash ^ (hash >>> 16), 0x21f0aaad)
  hash = Math.imul(hash ^ (hash >>> 15), 0x735a2d97)
  return (((hash ^ (hash >>> 15)) >>> 0) + 0.5) / 2 ** 32
}

/** Fase principal en [−π, π). */
function principal(phase: number) {
  const residue = phase % tau
  // atan2 y la resta entre fases pueden mover el corte exacto unos ulps.
  if (Math.abs(Math.abs(residue) - Math.PI) <= 8 * Number.EPSILON * Math.PI) return -Math.PI
  if (residue >= Math.PI) return residue - tau
  return residue < -Math.PI ? residue + tau : residue
}

function ambiguity(step: number, period: number) {
  const turns = step / period
  const whole = Math.floor(turns)
  return turns - whole >= 0.5 ? whole + 1 : whole
}

function snap(value: number) {
  const nearest = Math.round(value)
  return Math.abs(value - nearest) <= 8 * Number.EPSILON * Math.max(1, Math.abs(nearest)) ? nearest : value
}

function nextCrossing(start: number, delta: number, time: number) {
  if (delta === 0) return Infinity
  const coordinate = snap(start + time * delta)
  const step = Math.sign(delta)
  const line = delta > 0 ? Math.floor(coordinate) + 1 : Math.ceil(coordinate) - 1
  const next = (line - start) / delta
  return next > time ? next : (line + step - start) / delta
}

type Quad = { col: number; row: number; sw: number; se: number; nw: number; ne: number; upper: boolean }

function incident(grid: number[][], east: number, north: number): Quad | null {
  const x = snap(east), y = snap(north)
  const cols = grid[0]!.length, rows = grid.length
  if (x < 0 || y < 0 || x > cols - 1 || y > rows - 1) return null
  // Un punto sobre una arista puede pertenecer a dos cuadriláteros renderizables.
  for (let row = Math.max(0, Math.ceil(y) - 1); row <= Math.min(rows - 2, Math.floor(y)); row++) {
    const northRow = grid[row + 1]!, southRow = grid[row]!
    for (let col = Math.max(0, Math.ceil(x) - 1); col <= Math.min(cols - 2, Math.floor(x)); col++) {
      const sw = southRow[col]!, se = southRow[col + 1]!, nw = northRow[col]!, ne = northRow[col + 1]!
      if (Number.isFinite(sw) && Number.isFinite(se) && Number.isFinite(nw) && Number.isFinite(ne)) {
        return { col, row, sw, se, nw, ne, upper: (x - col) + (y - row) > 1 }
      }
    }
  }
  return null
}

function height(q: Quad, east: number, north: number) {
  const x = Math.min(1, Math.max(0, east - q.col))
  const y = Math.min(1, Math.max(0, north - q.row))
  return q.upper ? (1 - y) * q.se + (1 - x) * q.nw + (x + y - 1) * q.ne
    : (1 - x - y) * q.sw + x * q.se + y * q.nw
}

/**
 * Adapta el recorrido de losWorker.ts a un blanco ENU subcelda. El rayo se corta
 * en las líneas E, N y E+N de la malla del visor. El despeje es lineal entre
 * cortes, por lo que basta probar los extremos de cada triángulo atravesado.
 * Una cara ausente deja sin lectura y una parcela cubierta equivale a sombra.
 */
function lineOfSight(b: Bench, grid: number[][], x: number, y: number, up: number) {
  const radarX = snap((b.radar[0] - b.bounds.min_x) / b.resolution)
  const radarY = snap((b.radar[1] - b.bounds.min_y) / b.resolution)
  const dx = x - radarX, dy = y - radarY, dz = up - b.radar[2]
  const face = incident(grid, x, y)
  if (!face || height(face, x, y) - up > heightTolerance) return false

  // El destino está en el DEM. Se ignora el tramo exterior desde el radar.
  const enter = (origin: number, delta: number, maximum: number) =>
    origin < 0 ? -origin / delta : origin > maximum ? (maximum - origin) / delta : 0
  let start = Math.max(enter(radarX, dx, grid[0]!.length - 1), enter(radarY, dy, grid.length - 1))
  while (start < 1) {
    const end = Math.min(1, nextCrossing(radarX, dx, start), nextCrossing(radarY, dy, start),
      nextCrossing(radarX + radarY, dx + dy, start))
    if (!(end > start)) return false
    const midpoint = (start + end) / 2
    const q = incident(grid, radarX + midpoint * dx, radarY + midpoint * dy)
    if (!q) return false
    const startGap = height(q, radarX + start * dx, radarY + start * dy) - (b.radar[2] + start * dz)
    const endGap = end === 1 ? height(q, x, y) - up
      : height(q, radarX + end * dx, radarY + end * dy) - (b.radar[2] + end * dz)
    if (Math.max(startGap, endGap) > heightTolerance) return false
    start = end
  }
  return true
}

function position(item: Parcel): Enu {
  return [item.x, item.y, item.z]
}

function interpolate(a: number, b: number, fraction: number) {
  return a + (b - a) * fraction
}

/** Diferencia racionalizada de rangos. Alejarse del radar es positivo. */
function rangeStep(from: Enu, to: Enu, radar: Enu) {
  const e = from[0] - radar[0], n = from[1] - radar[1], u = from[2] - radar[2]
  const de = to[0] - from[0], dn = to[1] - from[1], du = to[2] - from[2]
  const sum = Math.hypot(e, n, u) + Math.hypot(e + de, n + dn, u + du)
  return sum === 0 ? 0 : 1000 * (de * (2 * e + de) + dn * (2 * n + dn) + du * (2 * u + du)) / sum
}

/** Realiza barridos sintéticos con persistencia de identidad y reloj por sector. */
export function acquire(b: Bench, z: Zone, p: FlowParams, run: FlowRun, cfg: EchoConfig): EchoRow[] {
  validate(cfg)
  const first = run.frames[0]
  if (!first || first.time !== 0) throw new RangeError('Trayectorias sin cuadro inicial')
  if (first.items.length === 0) return []
  const { seed, wavelength, noise, threshold, cadence, sectors, precursor, damage } = cfg
  const aspect = z.face.aspect * Math.PI / 180, slope = z.face.slope * Math.PI / 180
  const axis: Enu = [Math.sin(aspect) * Math.cos(slope), Math.cos(aspect) * Math.cos(slope), -Math.sin(slope)]
  const period = wavelength / 2
  const precursorPosition = (item: Parcel, time: number): Enu => {
    const offset = precursor * ((time / collapse) ** 2 - 1) / 1000
    return [item.x + axis[0] * offset, item.y + axis[1] * offset, item.z + axis[2] * offset]
  }

  const groups = Array.from({ length: sectors }, () => [] as { item: Parcel; origin: Enu; damageAtRelease: number }[])
  for (const item of first.items) {
    const origin = precursorPosition(item, 0)
    const azimuth = Math.atan2(origin[0] - z.face.x, origin[1] - z.face.y)
    const bearing = azimuth < 0 ? azimuth + tau : azimuth
    const sector = Math.min(sectors - 1, Math.floor(bearing / tau * sectors))
    const damageAtRelease = damage * (0.55 + 0.45 * uniform(seed, item.id, -1, 1))
    groups[sector]!.push({ item, origin, damageAtRelease })
  }
  for (const group of groups) group.sort((a, b) => a.item.id - b.item.id)

  const rows: EchoRow[] = []
  const previous = new Map<number, { position: Enu; time: number; phase: number | null }>()
  let index = 0, gridIndex = -1, grid = b.grid
  for (let scan = 0; scan < duration / cadence; scan++) {
    for (let sector = 0; sector < sectors; sector++) {
      const group = groups[sector]!
      if (!group.length) continue
      const time = scan * cadence + sector * cadence / sectors
      const sliding = time >= collapse
      const elapsed = time - collapse
      while (sliding && run.frames[index + 1] && run.frames[index + 1]!.time <= elapsed) index++
      const sample = run.frames[index]!
      const next = run.frames[index + 1]
      const fraction = sliding && next ? (elapsed - sample.time) / (next.time - sample.time) : 0
      if (sliding && gridIndex !== index) {
        grid = flowFrame(b, z, p, sample).grid
        gridIndex = index
      }
      for (const { item, origin, damageAtRelease } of group) {
        const id = item.id
        const current = sample.items[id]
        const following = next?.items[id] ?? current
        if (!current || !following || current.id !== id || following.id !== id) {
          throw new RangeError('Identidad material ausente en la trayectoria')
        }
        const coordinates: Enu = !sliding ? precursorPosition(item, time) : fraction === 0 ? position(current) : [
          interpolate(current.x, following.x, fraction),
          interpolate(current.y, following.y, fraction),
          interpolate(current.z, following.z, fraction),
        ]
        const [x, y, up] = coordinates
        const localE = snap((x - b.bounds.min_x) / b.resolution), localN = snap((y - b.bounds.min_y) / b.resolution)
        const out = (sliding && current.state === 'out') || localE < 0 || localN < 0 ||
          localE > b.coverage.grid_cols - 1 || localN > b.coverage.grid_rows - 1
        const visible = !out && lineOfSight(b, grid, localE, localN, up)
        const truthMm = rangeStep(origin, coordinates, b.radar)
        const prior = previous.get(id)
        const trueStep = prior ? rangeStep(prior.position, coordinates, b.radar) : null
        const cycles = trueStep === null ? null : ambiguity(trueStep, period)
        const row: EchoRow = {
          id, scan, sector, time, x, y, z: up, truthMm, visible, trueStep, cycles,
          coherence: null, i: null, q: null, phase: null, wrapped: null, measuredMm: null, velocity: null,
          status: out ? 'out' : 'shadow',
        }
        let validPhase: number | null = null
        if (visible) {
          const progress = Math.min(1, time / collapse) ** 2
          const speed = sliding ? Math.hypot(
            interpolate(current.vx, following.vx, fraction),
            interpolate(current.vy, following.vy, fraction),
            interpolate(current.vz, following.vz, fraction),
          ) : 0
          const coherence = (1 - damageAtRelease * progress) * Math.exp(-speed / 6 - (sliding ? 0.15 * current.hits : 0))
          const phase = principal((truthMm / period % 1) * tau)
          const sigma = noise === 0 ? 0 : noise * Math.sqrt(-2 * Math.log(uniform(seed, id, scan, 2)))
          const randomPhase = tau * uniform(seed, id, scan, 3)
          row.coherence = coherence
          row.i = coherence * Math.cos(phase) + sigma * Math.cos(randomPhase)
          row.q = coherence * Math.sin(phase) + sigma * Math.sin(randomPhase)
          row.phase = principal(Math.atan2(row.q, row.i))
          row.status = 'low'
          if (coherence >= threshold) {
            validPhase = row.phase
            row.status = scan === 0 ? 'reference' : 'gap'
            if (prior && prior.phase !== null) {
              row.wrapped = principal(validPhase - prior.phase)
              row.measuredMm = (row.wrapped / tau) * period
              row.velocity = row.measuredMm * 3600 / (time - prior.time)
              row.status = 'ok'
            }
          }
        }
        previous.set(id, { position: coordinates, time, phase: validPhase })
        rows.push(row)
      }
    }
  }
  return rows
}
