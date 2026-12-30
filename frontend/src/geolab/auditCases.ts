import { adaptive } from './adaptive'

const REFERENCE_H = 24
const SAMPLES_PER_HOUR = 12
const POWERS = [0.8, 1, 1.2]

export function auditCases(cut: number) {
  if (!Number.isInteger(cut) || cut < 12 || cut > 23) {
    throw new RangeError('El corte debe ser una hora entera entre 12 y 23.')
  }

  return POWERS.map(power => {
    const observations = Array.from({ length: cut * SAMPLES_PER_HOUR + 1 }, (_, index) => {
      const time = index / SAMPLES_PER_HOUR
      const q = 1 - time / REFERENCE_H
      const los = power === 1
        ? 18 * Math.log(q)
        : 18 * (q ** (1 - power) - 1) / (1 - power)
      return { time, los }
    })
    const { selected, reason } = adaptive(observations)
    const failureH = selected?.failureH ?? null

    return {
      power,
      failureH,
      errorMin: failureH === null ? null : (failureH - REFERENCE_H) * 60,
      rangeMin: selected?.rangeMin ?? null,
      meanR2: selected?.meanR2 ?? null,
      speed: selected?.speed ?? null,
      fit: selected?.fit ?? null,
      reason: selected?.reason ?? reason,
    }
  })
}

export function auditCsv(rows: ReturnType<typeof auditCases>, cut: number) {
  const header = 'cut_h,power,synthetic_failure_h,speed_window_min,fit_window_min,mean_r2,range_min,failure_h,error_min,reason'
  const lines = rows.map(row => [
    cut, row.power, REFERENCE_H, row.speed, row.fit, row.meanR2, row.rangeMin,
    row.failureH, row.errorMin, `"${row.reason.replace(/"/g, '""')}"`,
  ].join(','))
  return [header, ...lines].join('\r\n') + '\r\n'
}
