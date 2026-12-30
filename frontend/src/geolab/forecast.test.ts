import { describe, expect, it } from 'vitest'
import { minimumHistoryH, predict, type Observation } from './forecast'

const intervalsPerHour = 12
const speedMin = 60
const fitMin = 180
const syntheticFailureH = 24
const cutoffH = 20

function series(untilH: number, displacement: (time: number) => number): Observation[] {
  return Array.from({ length: Math.round(untilH * intervalsPerHour) + 1 }, (_, index) => {
    const time = index / intervalsPerHour
    return { time, los: displacement(time) }
  })
}

function ideal(time: number): number {
  return -18 * Math.log(syntheticFailureH / (syntheticFailureH - time))
}

function noisySeries(amplitude: number): Observation[] {
  let seed = 1234
  return series(cutoffH, time => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return ideal(time) + amplitude * (2 * seed / 2 ** 32 - 1)
  })
}

describe('pronóstico por velocidad inversa LOS', () => {
  it('extrapola cerca de la falla sintética usando solo el prefijo observado', () => {
    const forecast = predict(series(cutoffH, ideal), speedMin, fitMin)

    expect(forecast.failureH).toBeGreaterThan(cutoffH)
    expect(Math.abs(forecast.failureH! - syntheticFailureH)).toBeLessThan(0.1)
    expect(forecast.r2).toBeGreaterThan(0.999)
    expect(forecast.slope).toBeLessThan(0)
    expect(forecast.intercept! + forecast.slope! * forecast.failureH!).toBeCloseTo(0, 10)
    expect(forecast.n).toBe(37)
    expect(forecast.startH).toBe(16.5)
    expect(forecast.points[0]!.time).toBe(0.5)
    expect(forecast.points[forecast.points.length - 1]!.time).toBe(19.5)
  })

  it('ubica la pendiente en el punto medio, aunque la ventana se conozca al terminar', () => {
    const rows = series(6, time => 40 - 2 * time ** 2)
    const prefix = predict(rows.slice(0, 25), 15, fitMin)
    const complete = predict(rows, 15, fitMin)
    const last = prefix.points[prefix.points.length - 1]!

    expect(prefix.points).toEqual(complete.points.slice(0, prefix.points.length))
    expect(prefix.points[0]).toEqual({ time: 0.125, velocity: expect.closeTo(-0.5, 10), inverse: expect.closeTo(2, 10) })
    expect(last.time).toBe(1.875)
    expect(last.velocity).toBeCloseTo(-4 * last.time, 10)
    expect(prefix.failureH).toBeNull()
  })

  it('mantiene el pronóstico con ruido moderado y se abstiene cuando empeora el R²', () => {
    const moderate = predict(noisySeries(0.2), speedMin, fitMin)
    const strong = predict(noisySeries(0.85), speedMin, fitMin)

    expect(Math.abs(moderate.failureH! - syntheticFailureH)).toBeLessThan(0.3)
    expect(moderate.r2).toBeGreaterThan(0.9)
    expect(strong.failureH).toBeNull()
    expect(strong.r2).toBeLessThan(0.8)
    expect(strong.reason).toMatch(/R²/)
  })

  it('reinicia ambos cálculos tras un hueco sin interpolarlo ni recuperar un ajuste anterior', () => {
    const rows = series(cutoffH, ideal)
    rows[210]!.los = null

    const endedInGap = predict(rows.slice(0, 211), speedMin, fitMin)
    const recovering = predict(rows, speedMin, fitMin)
    const recovered = predict([...rows, ...series(22, ideal).slice(rows.length)], speedMin, fitMin)

    expect(endedInGap.failureH).toBeNull()
    expect(endedInGap.points[endedInGap.points.length - 1]!.inverse).toBeNull()
    expect(recovering.failureH).toBeNull()
    expect(recovering.n).toBe(18)
    expect(recovering.points.filter(point => point.velocity === null)).toHaveLength(13)
    expect(recovered.failureH).toBeGreaterThan(22)
    expect(recovered.startH).toBe(18.5)
  })

  it('trata una marca de tiempo omitida como discontinuidad de la cadencia', () => {
    const rows = series(cutoffH, ideal).filter((_, index) => index !== 210)
    const forecast = predict(rows, speedMin, fitMin)

    expect(forecast.failureH).toBeNull()
    expect(forecast.n).toBe(18)
    expect(forecast.points.filter(point => point.inverse === null)).toHaveLength(12)
  })

  it('exige una ventana de ajuste completa y calcula la cobertura mínima efectiva', () => {
    const rows = series(4, ideal)
    const insufficient = predict(rows.slice(0, -1), speedMin, fitMin)
    const complete = predict(rows, speedMin, fitMin)

    expect(minimumHistoryH(5, speedMin, fitMin)).toBe(4)
    expect(minimumHistoryH(5, 61, 181)).toBeCloseTo(4 + 10 / 60, 10)
    expect(minimumHistoryH(30, speedMin, 60)).toBe(Infinity)
    expect(insufficient.failureH).toBeNull()
    expect(insufficient.n).toBe(36)
    expect(complete.n).toBe(37)
    expect(complete.failureH).toBeGreaterThan(4)
  })

  it('se abstiene con LOS estable, velocidad constante o magnitud decreciente', () => {
    const stable = predict(series(cutoffH, () => 5), speedMin, fitMin)
    const constant = predict(series(cutoffH, time => 2 * time), speedMin, fitMin)
    const decelerating = predict(series(cutoffH, time => 3 * time - time ** 2 / 20), speedMin, fitMin)

    expect(stable.failureH).toBeNull()
    expect(stable.points.every(point => point.velocity === 0 && point.inverse === null)).toBe(true)
    expect(constant.failureH).toBeNull()
    expect(constant.reason).toMatch(/aceleración sostenida/)
    expect(decelerating.failureH).toBeNull()
    expect(decelerating.slope).toBeGreaterThan(0)
  })

  it('usa la magnitud en el alejamiento y no combina velocidades de signo opuesto', () => {
    const away = predict(series(cutoffH, time => -ideal(time)), speedMin, fitMin)
    const reversal = predict(series(cutoffH, time => time <= 18 ? -time : -18 + 2 * (time - 18)), 10, fitMin)

    expect(away.points[0]!.velocity).toBeGreaterThan(0)
    expect(Math.abs(away.failureH! - syntheticFailureH)).toBeLessThan(0.1)
    expect(reversal.points.every(point => point.inverse !== null)).toBe(true)
    expect(reversal.failureH).toBeNull()
    expect(reversal.n).toBeLessThan(37)
    expect(reversal.reason).toMatch(/mismo signo/)
  })

  it('rechaza un cruce anterior al último dato aunque el ajuste tenga un R² alto', () => {
    const forecast = predict(series(cutoffH, time => -80 * (time / cutoffH) ** 11), speedMin, fitMin)

    expect(forecast.r2).toBeGreaterThan(0.9)
    expect(-forecast.intercept! / forecast.slope!).toBeLessThan(cutoffH)
    expect(forecast.failureH).toBeNull()
    expect(forecast.reason).toMatch(/último dato observado/)
  })
})
