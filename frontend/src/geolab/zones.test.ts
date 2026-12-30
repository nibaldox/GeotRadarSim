import { describe, expect, it } from 'vitest'
import {
  defaultZones, moveZoneVertex, translateZone, zoneCentroid,
  zoneCsv, zoneHorizon, zoneSchedule, zoneStates,
} from './zones'

describe('zonas cinemáticas', () => {
  it('activa zonas simultáneas en modo independiente y mantiene su duración individual', () => {
    const config = { ...defaultZones, mode: 'independent' as const }
    const states = zoneStates(config, 3)
    expect(states.map(zone => [zone.id, zone.onset, zone.collapse, zone.phase, zone.los])).toEqual([
      ['A', 3, 25, 'moving', 0],
      ['B', 3, 27, 'moving', 0],
      ['C', 3, 27, 'moving', 0],
    ])
    expect(zoneStates(config, 14)[0]!.los).toBe(15)
    expect(zoneStates(config, 25)[0]!.los).toBeNull()
    expect(zoneStates(config, 25)[1]!.los).toBeGreaterThan(0)
  })

  it('propaga desde el origen con distancia euclidiana y respeta habilitación posterior', () => {
    const [source, second, third] = zoneSchedule(defaultZones)
    const distance = Math.hypot(source!.x - second!.x, source!.y - second!.y)
    const arrival = source!.onset + distance / defaultZones.frontSpeed
    expect(second!.distance).toBeCloseTo(distance)
    expect(second!.onset).toBeCloseTo(arrival)
    expect(third!.onset).toBeGreaterThan(second!.onset)
    expect(zoneStates(defaultZones, second!.onset - .01)[1]).toMatchObject({ phase: 'waiting', los: 0 })
    expect(zoneStates(defaultZones, second!.onset)[1]).toMatchObject({ phase: 'moving', los: 0 })
    const delayed = { ...defaultZones, zones: defaultZones.zones.map(zone => zone.id === 'B' ? { ...zone, onset: 20 } : zone) }
    expect(zoneSchedule(delayed)[1]).toMatchObject({ arrival, onset: 20, collapse: 44 })
    const faster = { ...defaultZones, frontSpeed: defaultZones.frontSpeed * 2 }
    expect(zoneSchedule(faster)[1]!.onset).toBeCloseTo(source!.onset + distance / faster.frontSpeed)
    expect(zoneSchedule({ ...defaultZones, sourceId: 'B' })[1]!.arrival).toBe(3)
    expect(zoneStates(defaultZones, 17).every(zone => zone.phase === 'moving')).toBe(true)
  })

  it('recalcula el frente al editar polígonos y conserva un recinto simple dentro del plano', () => {
    const square = [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }, { x: 10, y: 30 }]
    expect(zoneCentroid(square)).toEqual({ x: 20, y: 20 })
    expect(zoneCentroid(translateZone(square, 500, -500))).toEqual({ x: 310, y: 10 })
    expect(moveZoneVertex(square, 0, { x: 40, y: 20 })).toBe(square)
    expect(moveZoneVertex(square, 0, { x: 30, y: 10 })).toBe(square)
    expect(moveZoneVertex(square, 0, { x: -40, y: -50 })[0]).toEqual({ x: 0, y: 0 })
    const closer = { ...defaultZones, zones: defaultZones.zones.map(zone => zone.id === 'B'
      ? { ...zone, vertices: translateZone(zone.vertices, -24, 0) } : zone) }
    expect(zoneSchedule(closer)[1]!.arrival!).toBeLessThan(zoneSchedule(defaultZones)[1]!.arrival!)
  })

  it('exporta todos los vértices temporales con las lecturas faltantes vacías', () => {
    const schedule = zoneSchedule(defaultZones)
    const [, second, third] = schedule
    const csv = zoneCsv(defaultZones)
    const lines = csv.trimEnd().split('\r\n').slice(1)
    const exact = lines.find(line => line.startsWith(`${second!.collapse},"B",`))
    expect(exact?.split(',').slice(-2)).toEqual(['collapsed', ''])
    expect(lines.find(line => line.startsWith(`${second!.onset},"B",`))?.split(',').slice(-2)).toEqual(['moving', '0'])
    expect(lines.find(line => line.startsWith('0,"C",'))?.split(',').slice(-2)).toEqual(['waiting', '0'])
    expect(lines[lines.length - 1]?.startsWith(`${zoneHorizon(defaultZones)},"C",`)).toBe(true)
    expect(zoneHorizon(defaultZones)).toBeGreaterThan(third!.collapse)
    expect(csv).toBe(zoneCsv(defaultZones))
  })
})
