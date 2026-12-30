import { measure, type MeasuredRow } from './instrument'
import { generateTemporal } from './temporal'

type Reference = Pick<MeasuredRow, 'time_h' | 'radar' | 'velocity_mm_hr'>
type Reading = Pick<MeasuredRow, 'time_h' | 'radar' | 'los_mm'>
export const windows = [0, 15, 60, 180]

/** Estimadores causales. Reciben exclusivamente desplazamientos observados. */
export function slopes(readings: Reading[], minutes: number) {
  const interval = (readings[1]?.time_h ?? 0) - (readings[0]?.time_h ?? 0)
  const steps = minutes === 0 ? 1 : Math.round(minutes / 60 / interval)
  const supported = steps >= 1 && (minutes === 0 || Math.abs(steps * interval * 60 - minutes) < 1e-6)
  return readings.map((row, end) => {
    if (!supported || end < steps) return null
    let sum = 0
    for (let j = 0; j <= steps; j++) {
      const other = readings[end - j]!
      if (other.los_mm === null || Math.abs(row.time_h - other.time_h - j * interval) > 1e-8) return null
      sum += (steps / 2 - j) * other.los_mm
    }
    return 12 * sum / (interval * steps * (steps + 1) * (steps + 2))
  })
}

export function score(reference: Reference[], measured: Reading[], threshold: number) {
  if (!Number.isFinite(threshold) || threshold <= 0) throw new RangeError('Se requiere un umbral positivo')
  if (reference.length !== measured.length || reference.some((r, i) =>
    measured[i]?.time_h !== r.time_h || measured[i]?.radar !== r.radar || r.radar !== reference[0]!.radar ||
    (i > 0 && reference[i - 1]!.time_h >= r.time_h))) throw new RangeError('Las series no están alineadas')
  const events = reference.map(r => r.velocity_mm_hr !== null && Math.abs(r.velocity_mm_hr) >= threshold)
  const first = events.indexOf(true)
  const end = first < 0 ? -1 : events.findIndex((v, i) => i > first && !v)
  const target = reference.filter(r => r.velocity_mm_hr !== null).length
  return windows.map(minutes => {
    const estimates = slopes(measured, minutes)
    let squared = 0, n = 0, falseEpisodes = 0, missed = 0, undetermined = 0
    let consecutive = 0
    let leadMin: number | null = null
    for (const [i, value] of estimates.entries()) {
      const truth = reference[i]!.velocity_mm_hr
      if (truth === null || value === null) {
        if (events[i]) undetermined++
        consecutive = 0
        continue
      }
      squared += (value - truth) ** 2
      n++
      consecutive = Math.abs(value) >= threshold ? consecutive + 1 : 0
      if (consecutive === 2 && !events[i]) falseEpisodes++
      if (events[i] && consecutive < 2) missed++
      // Solo asociar al primer episodio real y a una detección que se mantenga hasta él.
      if (events[i] && (end < 0 || i < end) && consecutive >= 2 && leadMin === null) {
        const detection = i - consecutive + 2
        leadMin = Math.round((reference[first]!.time_h - reference[detection]!.time_h) * 60)
        if (detection < first) falseEpisodes--
      }
    }
    return { minutes, n, target, rmse: n ? Math.sqrt(squared / n) : null, falseEpisodes,
      missed, undetermined, leadMin, firstEventH: first < 0 ? null : reference[first]!.time_h }
  })
}

/** Formato local propuesto para VIGÍA. Lista explícita, sin parámetros, identidad del caso ni verdad ideal. */
export function observationLines(rows: MeasuredRow[]) {
  return rows.map(({ time_h, radar, status, los_mm, velocity_mm_hr, n_valid, n_velocity }) =>
    JSON.stringify({ time_h, radar, status, los_mm, velocity_mm_hr, n_valid, n_velocity })).join('\n') + '\n'
}

// Casos de prueba separados, congelados y sin ajustar a partir del caso interactivo.
export function reserved(index: number) {
  const cases = [
    { profile: 'estable', mm: 0, seed: 77021, blastMm: 1.6 },
    { profile: 'progresivo', mm: -8, seed: 77033, blastMm: 0 },
    { profile: 'regresivo', mm: 9, seed: 77041, blastMm: 0.6 },
  ] as const
  const c = cases[index]
  if (!c) throw new RangeError('Caso inválido')
  const reference = generateTemporal({ profile: c.profile, step_min: 5, duration_hr: 24, final_enu_mm: [c.mm, 0, 0] })
    .map(r => ({ radar: 'R1', state: 5, time_h: r.time_hr, los_mm: r.displacement_enu_mm[0],
      velocity_mm_hr: r.velocity_enu_mm_hr?.[0] ?? null }))
  const measured = measure(reference, { seed: c.seed, sigmaMm: 0.015, atmosphereMm: 0.08, lossPct: 0.5,
    outageStartH: 7, outageDurationMin: 15, blastH: 12, blastMm: c.blastMm }, [{ id: 'R1', position: [0, 0, 0] }])
  return { reference, measured }
}
