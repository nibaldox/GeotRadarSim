export type ZonePoint = { x: number; y: number }

export type ZoneDefinition = {
  id: string
  label: string
  vertices: ZonePoint[]
  onset: number
  duration: number
  amplitude: number
}

export type ZoneConfig = {
  mode: 'independent' | 'propagation'
  sourceId: string
  frontSpeed: number
  zones: ZoneDefinition[]
}

export type ZoneTiming = ZoneDefinition & ZonePoint & {
  scheduledOnset: number
  collapse: number
  arrival: number | null
  distance: number | null
}

export type ZonePhase = 'waiting' | 'moving' | 'collapsed'
export type ZoneState = ZoneTiming & { phase: ZonePhase; los: number | null }

export const zoneBounds = { width: 320, height: 180 }

export const defaultZones: ZoneConfig = {
  mode: 'propagation',
  sourceId: 'A',
  frontSpeed: 18,
  zones: [
    {
      id: 'A', label: 'Zona A', onset: 3, duration: 22, amplitude: 120,
      vertices: [{ x: 31, y: 79 }, { x: 79, y: 73 }, { x: 99, y: 105 }, { x: 76, y: 135 }, { x: 39, y: 123 }],
    },
    {
      id: 'B', label: 'Zona B', onset: 3, duration: 24, amplitude: 160,
      vertices: [{ x: 131, y: 109 }, { x: 180, y: 103 }, { x: 198, y: 130 }, { x: 173, y: 153 }, { x: 135, y: 148 }],
    },
    {
      id: 'C', label: 'Zona C', onset: 3, duration: 24, amplitude: 95,
      vertices: [{ x: 215, y: 40 }, { x: 270, y: 32 }, { x: 290, y: 64 }, { x: 267, y: 91 }, { x: 226, y: 81 }],
    },
  ],
}

function edgeMoments(vertices: ZonePoint[]) {
  let area = 0
  let x = 0
  let y = 0
  for (const [i, point] of vertices.entries()) {
    const next = vertices[(i + 1) % vertices.length]!
    const cross = point.x * next.y - point.y * next.x
    area += cross
    x += (point.x + next.x) * cross
    y += (point.y + next.y) * cross
  }
  return { area, x, y }
}

export function zoneCentroid(vertices: ZonePoint[]): ZonePoint {
  const { area, x, y } = edgeMoments(vertices)
  if (area !== 0) return { x: x / (3 * area), y: y / (3 * area) }
  const count = Math.max(1, vertices.length)
  return {
    x: vertices.reduce((total, point) => total + point.x, 0) / count,
    y: vertices.reduce((total, point) => total + point.y, 0) / count,
  }
}

export function clampZoneValue(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

export function translateZone(vertices: ZonePoint[], dx: number, dy: number): ZonePoint[] {
  const xs = vertices.map(point => point.x)
  const ys = vertices.map(point => point.y)
  const x = clampZoneValue(dx, -Math.min(...xs), zoneBounds.width - Math.max(...xs))
  const y = clampZoneValue(dy, -Math.min(...ys), zoneBounds.height - Math.max(...ys))
  return vertices.map(point => ({ x: point.x + x, y: point.y + y }))
}

const crossProduct = (a: ZonePoint, b: ZonePoint, c: ZonePoint) =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)

function segmentsIntersect(a: ZonePoint, b: ZonePoint, c: ZonePoint, d: ZonePoint) {
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x)
      || Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) return false
  return crossProduct(a, b, c) * crossProduct(a, b, d) <= 0
    && crossProduct(c, d, a) * crossProduct(c, d, b) <= 0
}

export function moveZoneVertex(vertices: ZonePoint[], index: number, point: ZonePoint): ZonePoint[] {
  const edited = vertices.map((vertex, i) => i === index ? {
    x: clampZoneValue(point.x, 0, zoneBounds.width),
    y: clampZoneValue(point.y, 0, zoneBounds.height),
  } : vertex)
  const newArea = edgeMoments(edited).area
  if (Math.abs(newArea) < 2 || Math.sign(newArea) !== Math.sign(edgeMoments(vertices).area)) return vertices
  for (const [i, a] of edited.entries()) {
    const next = (i + 1) % edited.length
    const b = edited[next]!
    if (Math.hypot(b.x - a.x, b.y - a.y) < 1) return vertices
    for (let j = i + 2; j < edited.length; j += 1) {
      const last = (j + 1) % edited.length
      if (i !== last && segmentsIntersect(a, b, edited[j]!, edited[last]!)) return vertices
    }
  }
  return edited
}

export function zoneSchedule(config: ZoneConfig): ZoneTiming[] {
  const centers = config.zones.map(zone => ({ zone, ...zoneCentroid(zone.vertices) }))
  const source = centers.find(item => item.zone.id === config.sourceId) ?? centers[0]
  const speed = config.frontSpeed > 0 && Number.isFinite(config.frontSpeed) ? config.frontSpeed : defaultZones.frontSpeed
  return centers.map(({ zone, x, y }) => {
    const distance = config.mode === 'propagation' && source ? Math.hypot(x - source.x, y - source.y) : null
    const arrival = distance !== null && source ? source.zone.onset + distance / speed : null
    const onset = Math.max(zone.onset, arrival ?? zone.onset)
    return { ...zone, x, y, scheduledOnset: zone.onset, onset, collapse: onset + zone.duration, arrival, distance }
  })
}

export function zoneState(zone: ZoneTiming, time: number): ZoneState {
  if (time < zone.onset) return { ...zone, phase: 'waiting', los: 0 }
  if (time >= zone.collapse) return { ...zone, phase: 'collapsed', los: null }
  const progress = (time - zone.onset) / zone.duration
  return { ...zone, phase: 'moving', los: zone.amplitude * progress ** 3 }
}

/** x/y are area-centroid coordinates in metres. los is guide movement in mm, before radar projection. */
export function zoneStates(config: ZoneConfig, time: number): ZoneState[] {
  return zoneSchedule(config).map(zone => zoneState(zone, time))
}

export function zoneHorizon(config: ZoneConfig) {
  return Math.max(1, ...zoneSchedule(config).map(zone => Math.ceil(zone.collapse + 2)))
}

export function zoneCsv(config: ZoneConfig) {
  const schedule = zoneSchedule(config)
  const horizon = zoneHorizon(config)
  const ticks = Array.from({ length: horizon * 4 + 1 }, (_, quarter) => quarter / 4)
  const events = schedule.flatMap(zone => [zone.onset, zone.collapse, ...(zone.arrival === null ? [] : [zone.arrival])])
  const times = [...new Set([...ticks, ...events])].sort((a, b) => a - b)
  const source = config.mode === 'propagation'
    ? (schedule.find(item => item.id === config.sourceId) ?? schedule[0])?.id ?? ''
    : ''
  const rows = ['tiempo_h,zona,modo,origen,x_m,y_m,inicio_programado_h,llegada_frente_h,inicio_efectivo_h,colapso_h,fase,desplazamiento_guia_mm']
  const csvText = (value: string) => '"' + value.replace(/"/g, '""') + '"'
  for (const time of times) {
    for (const zone of schedule) {
      const { phase, los } = zoneState(zone, time)
      rows.push([
        time, csvText(zone.id), config.mode, csvText(source), zone.x, zone.y,
        zone.scheduledOnset, zone.arrival, zone.onset, zone.collapse, phase, los,
      ].join(','))
    }
  }
  return rows.join('\r\n') + '\r\n'
}
