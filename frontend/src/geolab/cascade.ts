import { rupture } from './rupture'

export type Id = 'A' | 'B' | 'C'
export type Vec = [number, number, number] // Este, Norte, elevación (m)
export type Config = { width: number; delay: number; trigger: number; e: number; mu: number; spread: number; speed: number }
export const BASE: Config = { width: 4, delay: .6, trigger: 3, e: .35, mu: .45, spread: 1, speed: 3 }

export type Block = {
  id: Id
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  depth: number
  release: number
  hits: number
  phase: 'crack' | 'slide' | 'wait' | 'air' | 'bounce' | 'skid' | 'rest'
  path: Vec[]
  volume: number
}

const gravity = 9.81
const platform = 15
const height = 6
const length = 4
const reboundThreshold = .2
const flightTime = Math.sqrt(2 * platform / gravity)
const ids: ReadonlyArray<Id> = ['A', 'B', 'C']

const limits: { [K in keyof Config]: [number, number] } = {
  width: [3, 5],
  delay: [.3, 1.2],
  trigger: [1, 6],
  e: [0, .5],
  mu: [.1, .65],
  spread: [0, 2],
  speed: [2, 4],
}

function addPosition(b: Block) {
  b.path.push([b.x, b.y, b.z + height / 2])
}

function advanceAir(b: Block, dt: number, duration: number) {
  if (dt === 0) return
  const x = b.x
  const y = b.y
  const z = b.z
  const vz = b.vz
  // El muestreo dibuja la curva. El estado se calcula con la solución cerrada.
  const samples = b.phase === 'bounce'
    ? Math.max(2, Math.ceil(dt * 5) * 2)
    : Math.ceil(dt * 10)
  for (let i = 1; i <= samples; i++) {
    const s = (i / samples) * dt
    b.x = x + b.vx * s
    b.y = y + b.vy * s
    b.z = i === samples && dt === duration ? 0 : Math.max(0, z + vz * s - gravity * s ** 2 / 2)
    addPosition(b)
  }
  b.vz = vz - gravity * dt
}

function impact(b: Block, incoming: number, c: Config) {
  b.hits++
  const rebound = c.e * incoming
  b.vz = rebound >= reboundThreshold ? rebound : 0
  const speed = Math.hypot(b.vx, b.vy)
  // Impulso tangencial limitado por μ veces el cambio de velocidad normal.
  const remaining = Math.max(0, speed - c.mu * (incoming + b.vz))
  const fraction = speed > 0 ? remaining / speed : 0
  b.vx = remaining > 0 ? b.vx * fraction : 0
  b.vy = remaining > 0 ? b.vy * fraction : 0
  b.phase = b.vz > 0 ? 'bounce' : remaining > 0 ? 'skid' : 'rest'
}

function advanceFloor(b: Block, dt: number, c: Config) {
  const speed = Math.hypot(b.vx, b.vy)
  if (speed === 0 || dt === 0) return
  const deceleration = c.mu * gravity
  const stop = speed / deceleration
  const elapsed = Math.min(dt, stop)
  const remaining = dt >= stop ? 0 : speed - deceleration * elapsed
  const distance = (speed + remaining) * elapsed / 2
  b.x += (b.vx / speed) * distance
  b.y += (b.vy / speed) * distance
  b.vx = remaining > 0 ? b.vx * (remaining / speed) : 0
  b.vy = remaining > 0 ? b.vy * (remaining / speed) : 0
  b.phase = remaining > 0 ? 'skid' : 'rest'
  addPosition(b)
}

function advanceReleased(b: Block, t: number, c: Config, side: number) {
  b.phase = 'air'
  b.vx = c.spread > 0 ? side * c.spread : 0
  b.vy = c.speed

  let start = b.release
  let duration = flightTime
  let incoming = gravity * duration
  while (t >= start + duration) {
    advanceAir(b, duration, duration)
    start += duration
    impact(b, incoming, c)
    if (b.vz === 0) {
      advanceFloor(b, t - start, c)
      return
    }
    incoming = b.vz
    duration = 2 * incoming / gravity
  }

  advanceAir(b, t - start, duration)
}

/**
 * Banco sintético de tres prismas rígidos en traslación. La caída de A activa
 * la pérdida prescrita de confinamiento. t < 0 son horas previas y t ≥ 0
 * son segundos desde su liberación.
 */
export function cascade(c: Config, t: number): Block[] {
  if (!Number.isFinite(t) || t < -18 || t > 14) throw new RangeError('Tiempo fuera de la ventana de la cascada')
  for (const key of Object.keys(limits) as Array<keyof Config>) {
    const [min, max] = limits[key]
    if (!Number.isFinite(c[key]) || c[key] < min || c[key] > max) {
      throw new RangeError(`Parámetro de cascada fuera de rango: ${key}`)
    }
  }

  // Preserva la fase previa incluso si la suma del reloj redondea 18 + t a 18.
  const beforeRelease = 18 * (1 - Number.EPSILON)
  const pre = t < 0
    ? rupture({ H: platform, B: height, D: length, W: c.width, rho: 2600, v0: c.speed }, Math.min(t + 18, beforeRelease), 0)
    : null
  const triggerTime = Math.sqrt(2 * c.trigger / gravity)

  return ids.map((id): Block => {
    const side = id === 'A' ? 0 : id === 'B' ? -1 : 1
    const x = side * c.width
    const release = id === 'A' ? 0 : id === 'B' ? triggerTime : triggerTime + c.delay
    const y = pre ? pre.y + length / 2 : length / 2
    const b: Block = {
      id, x, y, z: platform,
      vx: 0, vy: pre?.vy ?? 0, vz: 0,
      depth: pre?.depth ?? height, release, hits: 0,
      phase: pre ? (pre.phase === 'fracture' ? 'crack' : 'slide') : 'wait',
      path: [[x, -length / 2, platform + height / 2]],
      volume: c.width * length * height,
    }
    // Los prismas retenidos conservan la pose del borde alcanzada al terminar el avance.
    if (y > -length / 2) addPosition(b)
    if (t >= release) advanceReleased(b, t, c, side)
    return b
  })
}
