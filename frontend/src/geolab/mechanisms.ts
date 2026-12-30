import { failureFactor } from './temporal'
import type { Enu, TemporalProfile } from './temporal'

export type Mechanism = 'libre' | 'planar' | 'cuna' | 'circular' | 'volcamiento' | 'bloques'
export type ActivationOrigin = 'alto' | 'bajo' | 'interior'
export type MechanismSettings = { mechanism: Mechanism; delayHours: number; origin: ActivationOrigin }

export const DEFAULT_MECHANISM: MechanismSettings = { mechanism: 'libre', delayHours: 0, origin: 'alto' }

export function mechanismVector(
  mechanism: Mechanism, guide: Enu, peak: number, weight: number,
  east: number, north: number, elevation: number,
): Enu {
  if (peak === 0 || weight === 0) return [0, 0, 0]
  if (mechanism === 'libre') return [guide[0] * weight, guide[1] * weight, guide[2] * weight]

  const horizontal = Math.hypot(guide[0] / peak, guide[1] / peak)
  const hEast = horizontal > 0 ? guide[0] / peak / horizontal : 1
  const hNorth = horizontal > 0 ? guide[1] / peak / horizontal : 0
  const up = guide[2] / peak
  const along = east * hEast + north * hNorth
  const across = -east * hNorth + north * hEast

  // Componentes en la base local avance, transversal y vertical.
  let forward = horizontal
  let lateral = 0
  let vertical = up
  switch (mechanism) {
    case 'planar':
      // Traslación paralela a un plano sintético con buzamiento fijo.
      forward = 1
      vertical = -0.5
      break
    case 'cuna':
      // Ambos flancos convergen al eje y se desplazan cuesta abajo.
      forward = 1
      lateral = -across * 0.6
      vertical = -0.35
      break
    case 'circular': {
      // Tangente a un arco en el plano vertical, con giro progresivo cabeza–pie.
      const angle = 0.65 * along
      const base = Math.atan2(up, horizontal) - 0.35
      forward = Math.cos(base + angle)
      vertical = Math.sin(base + angle)
      break
    }
    case 'volcamiento':
      // Velocidad tangencial ω×r de un bloque que gira hacia el avance sobre su pie.
      forward = 0.35 + elevation
      vertical = -along * 0.8
      break
    case 'bloques': {
      // Tres bandas transversales con orientaciones discretas de deslizamiento.
      const band = across < -1 / 3 ? -1 : across > 1 / 3 ? 1 : 0
      forward = 1
      lateral = 0.45 * band
      vertical = up - 0.3 - 0.15 * band
      break
    }
  }
  const magnitude = Math.hypot(forward, lateral, vertical)
  const amplitude = peak * weight
  return [
    ((hEast * forward - hNorth * lateral) / magnitude) * amplitude,
    ((hNorth * forward + hEast * lateral) / magnitude) * amplitude,
    (vertical / magnitude) * amplitude,
  ]
}

export function localFactor(profile: TemporalProfile, time: number, onset: number, duration: number) {
  const u = Math.max(0, Math.min(1, (time - onset) / (duration - onset)))
  switch (profile) {
    case 'falla': return failureFactor(u * (duration - onset), duration - onset)
    case 'estable': return 0
    case 'lineal': return u
    case 'progresivo': return u * u
    case 'regresivo': return u * (2 - u)
  }
}
