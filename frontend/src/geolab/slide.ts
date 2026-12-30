import { normal, type Settings, type Zone } from './pitBlock'
import type { Enu } from './temporal'

export type Material = {
  density: number
  cohesion: number
  phi: number
  length: number
  retention: number
  swell: number
  pieces: number
  tilt: number
  ratio: number
}

export const DEFAULT_MATERIAL: Material = {
  density: 2600, cohesion: 2, phi: 15, length: 100,
  retention: 70, swell: 25, pieces: 16, tilt: 25, ratio: 3,
}

export type Mode = 'planar' | 'wedge' | 'topple'

export type Motion = {
  mass: number
  weight: number
  normal: number
  drive: number
  resistance: number
  acceleration: number
  trend: number
  dip: number
  active: boolean
  reason: string
  seconds: number
  x: number
  drop: number
  speed: number
  impactTime: number
  endTime: number
  impactSpeed: number
  lostEnergy: number
  reach: number
  angle: number
  omega: number
  pieces: number
  bulk: number
  bulkDensity: number
}

const gravity = 9.81
const radians = Math.PI / 180
const angularTolerance = 1e-9
const contactTolerance = 1e-12
const materialLimits = {
  density: [1500, 3500], cohesion: [0, 100], phi: [5, 45], length: [20, 150],
  retention: [0, 100], swell: [0, 60], pieces: [1, 64], tilt: [0, 60], ratio: [1, 6],
} as const satisfies Record<keyof Material, readonly [number, number]>

function checkMaterial(m: Material) {
  for (const key of Object.keys(materialLimits) as Array<keyof Material>) {
    const [min, max] = materialLimits[key]
    if (!Number.isFinite(m[key]) || m[key] < min || m[key] > max) {
      throw new RangeError(`Propiedad sintética fuera de rango: ${key}`)
    }
  }
  if (!Number.isInteger(m.pieces)) throw new RangeError('El número de piezas debe ser entero')
}

function separation(a: number, b: number) {
  return Math.abs(((a - b + 540) % 360) - 180)
}

function daylight(face: Zone['face'], trend: number, dip: number) {
  const lateral = separation(trend, face.aspect)
  const apparent = Math.atan2(
    Math.sin(face.slope * radians) * Math.cos(lateral * radians),
    Math.cos(face.slope * radians),
  ) / radians
  return dip > angularTolerance && dip < apparent - angularTolerance
}

function cross(a: Enu, b: Enu): Enu {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function dot(a: Enu, b: Enu) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function materialState(initial: Motion, m: Material, progress: number) {
  const pieces = 1 + Math.floor((m.pieces - 1) * Math.min(1, progress + 1e-12))
  const expanded = m.pieces > 1 ? (m.swell / 100) * (pieces - 1) / (m.pieces - 1) : 0
  return { pieces, bulk: initial.bulk * (1 + expanded), bulkDensity: m.density / (1 + expanded) }
}

function translate(initial: Motion, m: Material, time: number): Motion {
  const { mass, dip, drive, resistance } = initial
  if (drive - resistance <= initial.weight * contactTolerance) {
    return { ...initial, reason: 'La resistencia iguala o supera la fuerza motriz.' }
  }
  const acceleration = (drive - resistance) / mass
  const horizontal = Math.cos(dip * radians)
  const vertical = Math.sin(dip * radians)
  const impactSpeed = Math.sqrt(2 * acceleration * m.length)
  const impactTime = impactSpeed / acceleration
  const afterImpact = impactSpeed * (m.retention / 100)
  const braking = gravity * Math.tan(m.phi * radians)
  const endTime = impactTime + afterImpact / braking
  const rampX = m.length * horizontal
  const reach = rampX + afterImpact ** 2 / (2 * braking)
  const seconds = Math.min(time, endTime)
  const impacted = seconds >= impactTime
  const floorTime = seconds - impactTime
  const stopped = seconds >= endTime
  const rampDistance = impacted ? m.length : 0.5 * acceleration * seconds ** 2
  const x = stopped ? reach : impacted ? rampX + floorTime * (afterImpact - 0.5 * braking * floorTime) : rampDistance * horizontal
  const speed = stopped ? 0 : impacted ? Math.max(0, afterImpact - braking * floorTime) : acceleration * seconds
  const lostEnergy = impacted ? 0.5 * mass * (impactSpeed ** 2 - afterImpact ** 2) : 0

  return {
    ...initial, ...materialState(initial, m, x / reach), acceleration, active: true, reason: '',
    x, drop: rampDistance * vertical, speed, seconds, impactTime, endTime, impactSpeed, lostEnergy, reach,
  }
}

function planar(z: Zone, c: Settings, m: Material, time: number, initial: Motion): Motion {
  const n = normal(c.j1)
  const trend = (c.j1.strike + 90) % 360
  const dip = c.j1.dip
  const motion = { ...initial, trend, dip }
  if (separation(trend, z.face.aspect) > 20 + angularTolerance || !daylight(z.face, trend, dip)) {
    return { ...motion, reason: 'El plano no aflora hacia la cara del talud.' }
  }

  const reaction = initial.weight * n[2]
  const drive = initial.weight * Math.hypot(n[0], n[1])
  const area = z.area / n[2]
  const resistance = 1000 * m.cohesion * area + reaction * Math.tan(m.phi * radians)
  return translate({ ...motion, normal: reaction, drive, resistance }, m, time)
}

function wedge(z: Zone, c: Settings, m: Material, time: number, initial: Motion): Motion {
  const first = normal(c.j1)
  const second = normal(c.j2)
  const line = cross(first, second)
  const horizontal = Math.hypot(line[0], line[1])
  const determinant = dot(line, line)
  if (determinant <= contactTolerance || horizontal <= contactTolerance || Math.abs(line[2]) <= contactTolerance) {
    return { ...initial, reason: 'Las juntas requieren una intersección descendente con azimut definido.' }
  }

  const descending = line[2] > 0 ? -1 : 1
  const trend = (Math.atan2(descending * line[0], descending * line[1]) / radians + 360) % 360
  const dip = Math.atan2(Math.abs(line[2]), horizontal) / radians
  const motion = { ...initial, trend, dip }
  if (!daylight(z.face, trend, dip)) {
    return { ...motion, reason: 'La intersección no aflora en la cara del talud.' }
  }

  // Equilibrio transversal: [1 n₁·n₂; n₁·n₂ 1] N = W [n₁z; n₂z].
  const alignment = dot(first, second)
  const firstReaction = initial.weight * (first[2] - alignment * second[2]) / determinant
  const secondReaction = initial.weight * (second[2] - alignment * first[2]) / determinant
  if (firstReaction <= initial.weight * contactTolerance || secondReaction <= initial.weight * contactTolerance ||
      first[2] <= contactTolerance || second[2] <= contactTolerance) {
    return { ...motion, reason: 'La cuña requiere compresión y área proyectable en ambas juntas.' }
  }

  // Cada contacto recibe la mitad del área horizontal muestreada.
  const area = (z.area / 2) * (1 / first[2] + 1 / second[2])
  const reaction = firstReaction + secondReaction
  const drive = initial.weight * Math.abs(line[2]) / Math.sqrt(determinant)
  const resistance = 1000 * m.cohesion * area + reaction * Math.tan(m.phi * radians)
  return translate({ ...motion, normal: reaction, drive, resistance }, m, time)
}

function topple(initial: Motion, m: Material, time: number): Motion {
  const theta0 = m.tilt * radians
  const motion = { ...initial, angle: m.tilt }
  const critical = Math.atan(1 / m.ratio)
  const offset = theta0 - critical
  if (offset <= angularTolerance * radians) {
    return { ...motion, reason: 'El centro de masa todavía queda detrás del pivote.' }
  }

  // Prisma B × B × H. La arista inferior frontal actúa como pivote.
  const height = Math.cbrt(initial.bulk) * Math.cbrt(m.ratio ** 2)
  const width = height / m.ratio
  const radius = Math.hypot(height, width) / 2
  const inertia = (height ** 2 + width ** 2) / 3
  const x0 = radius * Math.sin(offset)
  const maxRotation = Math.PI / 2 - theta0
  const fall = (rotation: number) => 2 * radius * Math.sin(rotation / 2) * Math.sin(offset + rotation / 2)
  const angularSpeed = (rotation: number) => Math.sqrt(2 * gravity * fall(rotation) / inertia)

  // θ−θ₀ = 2·offset·sinh²(u) regulariza la integral cerca del umbral de vuelco.
  const rotationAt = (u: number) => 2 * offset * Math.sinh(u) ** 2
  const arc = Math.asinh(Math.sqrt(maxRotation / (2 * offset)))
  const intervals = 128
  const step = arc / intervals
  const sinc = (x: number) => x === 0 ? 1 : Math.sin(x) / x
  const timeFactor = 2 * Math.sqrt(inertia / (gravity * radius))
  const timeByArc = (u: number) => {
    const halfRotation = rotationAt(u) / 2
    return timeFactor / Math.sqrt(sinc(halfRotation) * sinc(offset + halfRotation))
  }
  const timeBetween = (a: number, b: number) =>
    (b - a) * (timeByArc(a) + 4 * timeByArc((a + b) / 2) + timeByArc(b)) / 6
  const sums = [0]
  for (let i = 0; i < intervals; i++) sums.push(sums[i]! + timeBetween(i * step, (i + 1) * step))

  const endTime = sums[intervals]!
  const seconds = Math.min(time, endTime)
  const stopped = seconds >= endTime
  let rotation = maxRotation
  if (!stopped) {
    const interval = sums.findIndex(t => t > seconds) - 1
    const start = interval * step
    let lower = start
    let upper = (interval + 1) * step
    for (let i = 0; i < 32; i++) {
      const middle = (lower + upper) / 2
      if (sums[interval]! + timeBetween(start, middle) < seconds) lower = middle
      else upper = middle
    }
    rotation = seconds === 0 ? 0 : rotationAt((lower + upper) / 2)
  }

  const x = 2 * radius * Math.sin(rotation / 2) * Math.cos(offset + rotation / 2)
  const drop = fall(rotation)
  const reach = height / 2 - x0
  const omega = stopped ? 0 : angularSpeed(rotation)
  const impactOmega = angularSpeed(maxRotation)
  return {
    ...motion, ...materialState(initial, m, rotation / maxRotation),
    active: true, reason: '', seconds, x: stopped ? reach : x, drop, omega, angle: (theta0 + rotation) / radians,
    acceleration: gravity * x0 * radius / inertia, speed: omega * radius, impactSpeed: impactOmega * radius,
    impactTime: endTime, endTime, reach, lostEnergy: stopped ? 0.5 * initial.mass * inertia * impactOmega ** 2 : 0,
  }
}

/** Movimiento sintético desde el reposo con fuerzas constantes en rampa y frenado en piso horizontal. */
export function simulate(z: Zone, c: Settings, m: Material, mode: Mode, time: number): Motion {
  checkMaterial(m)
  if (!Number.isFinite(time)) throw new RangeError('Tiempo sintético inválido')
  const mass = z.volume * m.density
  const weight = mass * gravity
  if (!Number.isFinite(weight) || z.volume < 0 || !Number.isFinite(z.area) || z.area < 0 ||
      !Number.isFinite(z.face.aspect) || z.face.aspect < 0 || z.face.aspect >= 360 ||
      !Number.isFinite(z.face.slope) || z.face.slope < 0 || z.face.slope > 90) {
    throw new RangeError('Zona sintética inválida')
  }
  const initial: Motion = {
    mass, weight, normal: 0, drive: 0, resistance: 0, acceleration: 0, trend: z.face.aspect, dip: 0,
    active: false, reason: '', seconds: 0, x: 0, drop: 0, speed: 0, impactTime: 0, endTime: 0,
    impactSpeed: 0, lostEnergy: 0, reach: 0, angle: 0, omega: 0, pieces: 1, bulk: z.volume,
    bulkDensity: mass > 0 ? m.density : 0,
  }
  if (mass === 0 || z.area === 0) return { ...initial, reason: 'La zona requiere volumen y área positivos.' }
  const seconds = Math.max(0, time)
  const result = mode === 'planar' ? planar(z, c, m, seconds, initial)
    : mode === 'wedge' ? wedge(z, c, m, seconds, initial)
      : topple(initial, m, seconds)
  if (Object.values(result).some(value => typeof value === 'number' && !Number.isFinite(value))) {
    throw new RangeError('La magnitud de la zona excede la capacidad del modelo sintético')
  }
  return result
}
