export type Setup = { H: number; B: number; D: number; W: number; rho: number; v0: number }

export const DEFAULT: Setup = { H: 15, B: 6, D: 4, W: 12, rho: 2600, v0: 3 }

export type State = {
  hour: number
  sec: number
  phase: 'fracture' | 'slide' | 'flight' | 'rest'
  depth: number
  gap: number
  y: number
  z: number
  vy: number
  vz: number
  flight: number
  volume: number
  mass: number
  potential: number
  kinetic: number
  lost: number
  cut: number
  fill: number
}

const gravity = 9.81
const fractureEnd = 12
const releaseHour = 18
const slideHours = releaseHour - fractureEnd
const secondsPerHour = 3600

function smoothstep(u: number) {
  return u * u * (3 - 2 * u)
}

/** Banco sintético extruido en x. y avanza hacia el vacío y z crece desde el piso. */
export function rupture(c: Setup, hour: number, sec: number): State {
  const { H, B, D, W, rho, v0 } = c
  if (![H, B, D, W, rho, v0].every(value => Number.isFinite(value) && value > 0)) {
    throw new RangeError('Los parámetros físicos deben ser positivos y finitos')
  }
  if (!Number.isFinite(hour) || hour < 0 || hour > releaseHour ||
      !Number.isFinite(sec) || sec < 0 || (hour < releaseHour && sec !== 0)) {
    throw new RangeError('Tiempo fuera de rango para la fase de ruptura')
  }

  const section = W * B
  const volume = D * section
  const mass = volume * rho
  const flight = Math.sqrt(2 * H / gravity)
  const reach = v0 * flight
  const weight = mass * gravity
  const launchEnergy = mass * v0 ** 2 / 2
  const impactEnergy = weight * H + launchEnergy
  const restPotential = weight * (B / 2)
  const positiveScales = [section, volume, mass, flight, reach, restPotential, launchEnergy, impactEnergy]
  if (!positiveScales.every(value => value > 0 && Number.isFinite(value)) ||
      ![H + B, reach + D, restPotential + impactEnergy].every(Number.isFinite)) {
    throw new RangeError('El escenario excede el rango numérico del modelo')
  }
  const depth = B * smoothstep(Math.min(hour / fractureEnd, 1))

  let phase: State['phase'] = 'fracture'
  let y = -D
  let z = H
  let gap = 0
  let vy = 0
  let vz = 0
  let lost = 0
  let changedDepth = 0

  if (hour === releaseHour) {
    const elapsed = Math.min(sec, flight)
    y = v0 * elapsed
    gap = D + y
    changedDepth = D
    if (sec < flight) {
      // Impulso horizontal prescrito al separarse. El deslizamiento termina con vy=0.
      phase = 'flight'
      z = Math.max(0, H - gravity * elapsed ** 2 / 2)
      vy = v0
      vz = 0 - gravity * elapsed
    } else {
      phase = 'rest'
      z = 0
      lost = impactEnergy
    }
  } else if (hour >= fractureEnd) {
    phase = 'slide'
    const u = (hour - fractureEnd) / slideHours
    gap = D * smoothstep(u)
    y += gap
    vy = (D / (slideHours * secondsPerHour)) * (6 * u * (1 - u))
    changedDepth = gap
  }

  const potential = weight * z + restPotential
  const kinetic = mass * (vy ** 2 + vz ** 2) / 2
  // Diferencia de ocupación sólida con la posición inicial. En vuelo no queda traslape.
  const cut = changedDepth * section
  if (!Number.isFinite(kinetic)) throw new RangeError('Velocidad fuera del rango numérico del modelo')

  return { hour, sec, phase, depth, gap, y, z, vy, vz, flight, volume, mass, potential, kinetic, lost, cut, fill: cut }
}
