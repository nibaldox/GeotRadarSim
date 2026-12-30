import { profile } from './rockTerrain'
import type { Enu } from './temporal'

const gravity = 9.81
const zero: Enu = [0, 0, 0]

function add(a: Enu, b: Enu): Enu {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function sub(a: Enu, b: Enu): Enu {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function scale(v: Enu, factor: number): Enu {
  return [v[0] * factor, v[1] * factor, v[2] * factor]
}

function dot(a: Enu, b: Enu) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function norm(v: Enu) {
  return Math.hypot(...v)
}

function tangent(v: Enu, normal: Enu): Enu {
  return sub(v, scale(normal, dot(v, normal)))
}

/** Normal unitaria hacia el aire. La retención tangencial y la restitución están entre 0 y 1. */
export function rockBounce(v: Enu, normal: Enu, restitution: number, tangential: number): Enu {
  const inward = dot(v, normal)
  if (inward >= 0) return v
  const normalPart = scale(normal, inward)
  return add(scale(sub(v, normalPart), tangential), scale(normalPart, -restitution))
}

/** Impulso central sin fricción. La normal unitaria apunta del centro de a al centro de b. */
export function rockPair(a: Enu, b: Enu, massA: number, massB: number, normal: Enu, restitution: number) {
  const closing = dot(sub(a, b), normal)
  if (closing <= 0) return { a, b, impulse: 0, lost: 0 }
  const reducedMass = 1 / (1 / massA + 1 / massB)
  const impulse = (1 + restitution) * reducedMass * closing
  return {
    a: sub(a, scale(normal, impulse / massA)),
    b: add(b, scale(normal, impulse / massB)),
    impulse,
    lost: 0.5 * reducedMass * closing ** 2 * (1 - restitution ** 2),
  }
}

/** Paso tangencial con peso normal y resistencia seca que se opone al movimiento. */
export function rockSurfaceVelocity(v: Enu, normal: Enu, friction: number, dt: number): Enu {
  const weight: Enu = [0, 0, -gravity]
  const driven = add(tangent(v, normal), scale(tangent(weight, normal), dt))
  const speed = norm(driven)
  const braking = Math.max(0, -dot(weight, normal)) * friction * dt
  return speed <= braking ? zero : scale(driven, (speed - braking) / speed)
}

export type Params = {
  count: number
  seed: number
  density: number
  size: number
  spread: number
  launch: number
  width: number
  restitution: number
  friction: number
  rolling: number
  pairs: boolean
}

export const ROCK_DEFAULT: Params = {
  count: 36, seed: 42, density: 2600, size: 0.7, spread: 2, launch: 4, width: 6,
  restitution: 0.38, friction: 0.42, rolling: 0.15, pairs: true,
}

export type Rock = {
  id: number
  d: number
  mass: number
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  state: 'waiting' | 'flight' | 'slide' | 'roll' | 'rest' | 'out'
  place: 'B1' | 'B2' | 'floor' | 'other'
}

export type Hit = {
  time: number
  id: number
  other: number | null
  x: number
  y: number
  z: number
  before: number
  after: number
}

export type Sample = { time: number; rocks: Rock[] }
export type Run = { frames: Sample[]; hits: Hit[] }

type Segment = { x0: number; z0: number; x1: number; grade: number; slopeUnit: number; place: Rock['place'] }
type Contact = { z: number; normal: Enu; place: Rock['place'] }

const stepsInFrame = 20
const dt = 0.1 / stepsInFrame
const separation = 1e-7
const bounceCutoff = 0.7
const rollingCutoff = 1.4
const staticCutoff = 1e-7

function segments(width: number): Segment[] {
  const vertices = profile(width)
  return vertices.slice(1).map(([x1, z1], i) => {
    const [x0, z0] = vertices[i]!
    const grade = (z1 - z0) / (x1 - x0)
    const place = i === 2 ? 'B1' : i === 4 ? 'B2' : i === 6 ? 'floor' : 'other'
    return { x0, z0, x1, grade, slopeUnit: grade / Math.hypot(1, grade), place }
  })
}

function contactAt(x: number, radius: number, terrain: Segment[]): Contact | null {
  if (x < 0 || x > 100) return null
  let contact: Contact | null = null
  for (const bank of terrain) {
    if (x < bank.x0 - radius || x > bank.x1 + radius) continue
    const foot = Math.min(bank.x1, Math.max(bank.x0, x + radius * bank.slopeUnit))
    const offset = x - foot
    const rise = Math.sqrt(Math.max(0, radius ** 2 - offset ** 2))
    const z = bank.z0 + (foot - bank.x0) * bank.grade + rise
    if (!contact || z > contact.z) {
      contact = { z, normal: [offset / radius, 0, rise / radius], place: bank.place }
    }
  }
  return contact
}

/** Cota del centro tangente al perfil extruido, incluido el arco de una arista convexa. */
export function rockContact(x: number, radius: number, width: number) {
  if (!Number.isFinite(x) || !Number.isFinite(radius) || radius <= 0) throw RangeError('Esfera inválida')
  return contactAt(x, radius, segments(width))
}

/** Cuantil Weibull por número, condicionado al intervalo de diámetros de 0,25 a 1,5 m. */
export function rockDiameter(q: number, size: number, spread: number) {
  if (q === 0) return 0.25
  if (q === 1) return 1.5
  const lower = (0.25 / size) ** spread
  const upper = (1.5 / size) ** spread
  const exponent = lower - Math.log1p(q * Math.expm1(lower - upper))
  return size * exponent ** (1 / spread)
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

function validate(p: Params) {
  const limits = {
    count: [12, 48], seed: [1, 999], density: [1500, 3500], size: [0.4, 1], spread: [1, 4], launch: [1, 10],
    width: [3, 10], restitution: [0, 0.8], friction: [0.1, 0.8], rolling: [0.05, 0.4],
  } as const
  for (const key of Object.keys(limits) as Array<keyof typeof limits>) {
    const [min, max] = limits[key]
    if (!Number.isFinite(p[key]) || p[key] < min || p[key] > max) throw RangeError(`Parámetro fuera de rango: ${key}`)
  }
  if (![p.count, p.seed, p.width].every(Number.isInteger) || typeof p.pairs !== 'boolean') {
    throw RangeError('Configuración de fragmentos inválida')
  }
}

function pos(r: Rock): Enu {
  return [r.x, r.y, r.z]
}

function velocity(r: Rock): Enu {
  return [r.vx, r.vy, r.vz]
}

function setPosition(r: Rock, value: Enu) {
  r.x = value[0]
  r.y = value[1]
  r.z = value[2]
}

function setVelocity(r: Rock, value: Enu) {
  r.vx = value[0]
  r.vy = value[1]
  r.vz = value[2]
}

function available(r: Rock) {
  return r.state !== 'waiting' && r.state !== 'out'
}

function outside(x: number, y: number) {
  return x < 0 || x > 100 || y < 0 || y > 40
}

function leave(r: Rock) {
  r.state = 'out'
  r.place = 'other'
}

function init(p: Params) {
  const uniform = randomSequence(p.seed)
  return Array.from({ length: p.count }, (_, id) => {
    const d = rockDiameter(uniform(), p.size, p.spread)
    const rock: Rock = {
      id, d, mass: p.density * Math.PI * d ** 3 / 6, x: 10,
      y: 20 + 8 * (uniform() - 0.5), z: 36 + d / 2 + 0.22 + 0.35 * uniform(),
      vx: p.launch * (0.2 + 1.6 * uniform()), vy: 2.2 * (uniform() - 0.5),
      vz: 2.4 * (uniform() - 0.4), state: 'waiting', place: 'other',
    }
    return { rock, launchTime: 0.075 * id, sourceY: rock.y }
  })
}

function launch(rocks: ReturnType<typeof init>, time: number) {
  for (const { rock, launchTime, sourceY } of rocks) {
    if (rock.state !== 'waiting' || launchTime > time + separation) continue
    const clearAt = (y: number) => rocks.every(({ rock: other }) => !available(other) ||
      Math.hypot(rock.x - other.x, y - other.y, rock.z - other.z) > (rock.d + other.d) / 2 + separation)
    if (clearAt(sourceY)) {
      rock.state = 'flight'
      continue
    }
    // Una esfera en espera busca el punto libre más cercano de la misma línea de lanzamiento.
    if (time - launchTime < 0.4) continue
    for (let offset = 0.25; offset <= 6; offset += 0.25) {
      const north = sourceY + offset
      const south = sourceY - offset
      const free = north <= 26 && clearAt(north) ? north : south >= 14 && clearAt(south) ? south : null
      if (free === null) continue
      rock.y = free
      rock.state = 'flight'
      break
    }
  }
}

function hitGround(r: Rock, contact: Contact, incident: Enu, p: Params, time: number, hits: Hit[]) {
  const normal = contact.normal
  const before = Math.max(0, -dot(incident, normal))
  const after = before * p.restitution > bounceCutoff ? before * p.restitution : 0
  const incidentTangent = norm(tangent(incident, normal))
  const retention = incidentTangent ? Math.max(0, 1 - p.friction * (before + after) / incidentTangent) : 0
  const outgoing = rockBounce(incident, normal, before > 0 ? after / before : 0, retention)
  if (before > separation) {
    const radius = r.d / 2
    hits.push({
      time, id: r.id, other: null, x: r.x - radius * normal[0], y: r.y,
      z: contact.z - radius * normal[2], before, after,
    })
  }
  r.z = contact.z + separation
  setVelocity(r, outgoing)
  r.state = after > 0 ? 'flight' : 'slide'
  r.place = after > 0 ? 'other' : contact.place
}

function airborne(r: Rock, terrain: Segment[], p: Params, time: number, hits: Hit[]) {
  const start = pos(r)
  const v = velocity(r)
  function positionAt(t: number): Enu {
    return [start[0] + v[0] * t, start[1] + v[1] * t, start[2] + (v[2] - 0.5 * gravity * t) * t]
  }
  const next = positionAt(dt)
  setPosition(r, next)
  setVelocity(r, [v[0], v[1], v[2] - gravity * dt])
  if (outside(r.x, r.y)) return leave(r)

  const radius = r.d / 2
  const endContact = contactAt(r.x, radius, terrain)!
  if (r.z > endContact.z) return
  let low = 0
  let high = dt
  for (let i = 0; i < 12; i++) {
    const mid = (high + low) / 2
    const [x, , z] = positionAt(mid)
    if (z > contactAt(x, radius, terrain)!.z) low = mid
    else high = mid
  }
  const [x, y] = positionAt(high)
  r.x = x
  r.y = y
  const contact = contactAt(x, radius, terrain)!
  hitGround(r, contact, [v[0], v[1], v[2] - gravity * high], p, time + high, hits)
}

function grounded(r: Rock, terrain: Segment[], p: Params, time: number, hits: Hit[]) {
  const radius = r.d / 2
  const current = contactAt(r.x, radius, terrain)!
  const previous = velocity(r)
  const rolling = r.state === 'roll' || norm(previous) <= rollingCutoff
  const v = rockSurfaceVelocity(previous, current.normal, rolling ? p.rolling : p.friction, dt)
  const next = add(pos(r), scale(add(previous, v), dt / 2))
  setPosition(r, next)
  setVelocity(r, v)
  if (outside(r.x, r.y)) return leave(r)

  const contact = contactAt(r.x, radius, terrain)!
  if (r.z > contact.z + separation * 4) {
    r.state = 'flight'
    r.place = 'other'
    return
  }
  if (current.place !== contact.place && dot(v, contact.normal) < -bounceCutoff) {
    return hitGround(r, contact, v, p, time + dt, hits)
  }
  r.z = contact.z + separation
  const constrained = tangent(v, contact.normal)
  if (norm(constrained) <= staticCutoff && Math.abs(contact.normal[0]) <= p.friction * contact.normal[2]) {
    setVelocity(r, zero)
    r.state = 'rest'
  } else {
    setVelocity(r, constrained)
    r.state = rolling ? 'roll' : 'slide'
  }
  r.place = contact.place
}

function sweepPair(a: Rock, b: Rock, startA: Enu, startB: Enu) {
  const radius = (a.d + b.d) / 2
  const dx = b.x - a.x
  const dy = b.y - a.y
  const dz = b.z - a.z
  if (Math.abs(dx) > radius + dt * 65 || Math.abs(dy) > radius + dt * 65 || Math.abs(dz) > radius + dt * 65) return null
  const end: Enu = [dx, dy, dz]
  const start = sub(startB, startA)
  const delta = sub(end, start)
  const length2 = dot(delta, delta)
  const distance2 = dot(start, start) - radius ** 2
  const approach = -dot(start, delta)
  const disc = approach ** 2 - length2 * distance2
  if (distance2 > 0 && approach > 0 && disc >= 0) {
    const when = distance2 / (approach + Math.sqrt(disc))
    if (when <= 1) return { normal: scale(add(start, scale(delta, when)), 1 / radius), when }
  }
  const distance = norm(end)
  if (distance >= radius) return null
  return { normal: distance > separation ? scale(end, 1 / distance) : [1, 0, 0] as const, when: 1 }
}

function pairCollision(a: Rock, b: Rock, startA: Enu, startB: Enu, p: Params, time: number, hits: Hit[]) {
  const contact = sweepPair(a, b, startA, startB)
  if (!contact) return
  const { normal, when } = contact
  const va = velocity(a)
  const vb = velocity(b)
  const incident = dot(sub(va, vb), normal)
  const response = rockPair(va, vb, a.mass, b.mass, normal, p.restitution)
  if (response.impulse > 0) {
    const remainder = (1 - when) * dt
    const centerA = add(startA, scale(sub(pos(a), startA), when))
    const point = add(centerA, scale(normal, a.d / 2))
    hits.push({
      time: time + when * dt, id: a.id, other: b.id, x: point[0], y: point[1], z: point[2],
      before: incident, after: Math.max(0, dot(sub(response.b, response.a), normal)),
    })
    setPosition(a, add(pos(a), scale(sub(response.a, va), remainder)))
    setPosition(b, add(pos(b), scale(sub(response.b, vb), remainder)))
    setVelocity(a, response.a)
    setVelocity(b, response.b)
    a.state = b.state = 'flight'
    a.place = b.place = 'other'
  }
}

function separatePair(a: Rock, b: Rock, terrain: Segment[]) {
  const minDistance = (a.d + b.d) / 2
  const d = sub(pos(b), pos(a))
  if (Math.abs(d[0]) >= minDistance || Math.abs(d[1]) >= minDistance || Math.abs(d[2]) >= minDistance) return false
  const distance = norm(d)
  if (distance >= minDistance) return false
  const normal: Enu = distance > separation ? scale(d, 1 / distance) : [1, 0, 0]
  const moveA = separatingDirection(a, scale(normal, -1), terrain)
  const moveB = separatingDirection(b, normal, terrain)
  const inverseMassA = 1 / a.mass
  const inverseMassB = 1 / b.mass
  const mobility = dot(moveB, normal) * inverseMassB - dot(moveA, normal) * inverseMassA
  if (mobility <= separation) return false
  const correction = (minDistance - distance + separation) / mobility
  setPosition(a, add(pos(a), scale(moveA, correction * inverseMassA)))
  setPosition(b, add(pos(b), scale(moveB, correction * inverseMassB)))
  return true
}

function separatingDirection(r: Rock, direction: Enu, terrain: Segment[]) {
  const contact = contactAt(r.x, r.d / 2, terrain)
  if (!contact || r.z > contact.z + separation * 4 || dot(direction, contact.normal) >= 0) return direction
  return tangent(direction, contact.normal)
}

function repairContact(r: Rock, terrain: Segment[], p: Params) {
  if (outside(r.x, r.y)) return leave(r)
  const contact = contactAt(r.x, r.d / 2, terrain)!
  if (r.z < contact.z + separation) r.z = contact.z + separation
  if (r.state === 'flight') return
  if (r.z > contact.z + separation * 4) {
    r.state = 'flight'
    r.place = 'other'
    return
  }
  if (r.state === 'rest' && Math.abs(contact.normal[0]) > p.friction * contact.normal[2]) r.state = 'slide'
  r.place = contact.place
}

/** Corrige posiciones de contactos múltiples sin aplicar un segundo impulso. */
function separate(rocks: Rock[], terrain: Segment[], p: Params) {
  for (let pass = 0; pass < 4; pass++) {
    let corrected = false
    for (let i = 0; i < rocks.length; i++) {
      const a = rocks[i]!
      if (!available(a)) continue
      for (let j = i + 1; j < rocks.length; j++) {
        const b = rocks[j]!
        if (available(b) && separatePair(a, b, terrain)) corrected = true
      }
    }
    if (!corrected) break
    for (const r of rocks) if (available(r)) repairContact(r, terrain, p)
  }
}

/** Simulación local determinista. Los fotogramas contienen copias de los estados. */
export function runRocks(p: Params): Run {
  validate(p)
  const terrain = segments(p.width)
  const release = init(p)
  const rocks = release.map(({ rock }) => rock)
  const hits: Hit[] = []
  const frames: Sample[] = []
  for (let frame = 0; frame <= 200; frame++) {
    const time = frame / 10
    launch(release, time)
    frames.push({ time, rocks: rocks.map(r => ({ ...r })) })
    if (frame === 200) break
    for (let step = 0; step < stepsInFrame; step++) {
      const now = time + step * dt
      if (step > 0) launch(release, now)
      const previous = p.pairs ? rocks.map(pos) : []
      for (const r of rocks) {
        if (r.state === 'flight') airborne(r, terrain, p, now, hits)
        else if (r.state === 'slide' || r.state === 'roll') grounded(r, terrain, p, now, hits)
      }
      if (!p.pairs) continue
      for (let i = 0; i < rocks.length; i++) {
        const a = rocks[i]!
        if (!available(a)) continue
        for (let j = i + 1; j < rocks.length; j++) {
          const b = rocks[j]!
          if (available(b) && (a.state !== 'rest' || b.state !== 'rest')) {
            pairCollision(a, b, previous[i]!, previous[j]!, p, now, hits)
          }
        }
      }
      for (const r of rocks) if (available(r)) repairContact(r, terrain, p)
      separate(rocks, terrain, p)
    }
  }
  hits.sort((a, b) => a.time - b.time || a.id - b.id)
  return { frames, hits }
}
