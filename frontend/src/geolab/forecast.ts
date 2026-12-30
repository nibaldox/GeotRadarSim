export type Observation = { time: number; los: number | null }

export type Forecast = {
  points: { time: number; velocity: number | null; inverse: number | null }[]
  failureH: number | null
  slope: number | null
  intercept: number | null
  r2: number | null
  reason: string
  n: number
  startH: number | null
}

// Filtros para el ejercicio sintético. La velocidad está en mm/h y la inversa en h/mm.
const minSpeed = 0.05
const minRelativeDecline = 0.05
const minR2 = 0.8
const minSpeedSamples = 3
const minFitSamples = 5

function windowIntervals(minutes: number, stepH: number) {
  const intervals = Math.ceil(minutes / 60 / stepH - 1e-8)
  return Number.isSafeInteger(intervals) && intervals > 0 ? intervals : Infinity
}

/** Cobertura mínima en horas sin huecos, redondeando cada ventana hacia arriba a la cadencia. */
export function minimumHistoryH(cadenceMin: number, speedMin: number, fitMin: number): number {
  const stepH = cadenceMin / 60
  if (!Number.isFinite(stepH) || stepH <= 0) return Infinity
  const speedIntervals = windowIntervals(speedMin, stepH)
  const fitIntervals = windowIntervals(fitMin, stepH)
  if (speedIntervals + 1 < minSpeedSamples || fitIntervals + 1 < minFitSamples) return Infinity
  return (speedIntervals + fitIntervals) * stepH
}

/**
 * Recibe el prefijo LOS observado de un radar, ordenado por tiempo en horas. Asocia cada
 * pendiente móvil al centro de la ventana, aunque solo se conoce al observar su último dato.
 * El ajuste usa el tramo más reciente que cubre toda la ventana solicitada. El signo debe
 * mantenerse y el R² solo mide el ajuste local de inversas solapadas. El cruce es una
 * extrapolación del modelo sintético y no cuantifica incertidumbre ni confirma un fallo.
 */
export function predict(rows: readonly Observation[], speedMin: number, fitMin: number): Forecast {
  const result: Forecast = {
    points: [], failureH: null, slope: null, intercept: null, r2: null, reason: '', n: 0, startH: null,
  }
  const finish = (reason: string): Forecast => ({ ...result, reason })

  if (![speedMin, fitMin].every(minutes => Number.isFinite(minutes) && minutes > 0)) {
    return finish('Las ventanas deben ser duraciones positivas en minutos.')
  }
  if (rows.some((row, index) => !Number.isFinite(row.time) || (index > 0 && row.time <= rows[index - 1]!.time))) {
    return finish('Los tiempos LOS deben ser finitos y estar en orden estrictamente creciente.')
  }
  if (rows.length < 2) return finish('Ventana de velocidad incompleta.')
  const stepH = rows[1]!.time - rows[0]!.time
  if (!Number.isFinite(stepH)) return finish('La cadencia LOS está fuera de rango.')
  const speedIntervals = windowIntervals(speedMin, stepH)
  const speedSamples = speedIntervals + 1
  const fitIntervals = windowIntervals(fitMin, stepH)
  const fitSamples = fitIntervals + 1
  if (speedSamples < minSpeedSamples) {
    return finish('La ventana de velocidad requiere al menos tres observaciones LOS.')
  }
  if (rows.length < speedSamples) return finish('Ventana de velocidad incompleta.')

  const midpointIndex = speedIntervals / 2
  const indexVariance = speedSamples * (speedSamples ** 2 - 1) / 12
  const stepTolerance = stepH * 1e-6
  let validSamples = 0
  let originLos = 0
  let sumLos = 0
  let sumIndexLos = 0

  for (let end = 0; end < rows.length; end++) {
    const { time, los } = rows[end]!
    const stepChanged = end > 0 && Math.abs(time - rows[end - 1]!.time - stepH) > stepTolerance
    const available = los !== null && Number.isFinite(los)
    if (stepChanged || !available) {
      validSamples = 0
      sumLos = 0
      sumIndexLos = 0
    }
    if (available) {
      if (validSamples === speedSamples) {
        sumLos -= rows[end - speedSamples]!.los! - originLos
        // Al quitar la muestra de índice cero, cada índice restante disminuye en uno.
        sumIndexLos -= sumLos
        validSamples--
      }
      if (validSamples === 0) originLos = los
      const relativeLos = los - originLos
      sumLos += relativeLos
      sumIndexLos += validSamples * relativeLos
      validSamples++
    }
    if (end < speedIntervals) continue

    const spanH = time - rows[end - speedIntervals]!.time
    const complete = validSamples === speedSamples
    const centerH = time - (complete ? spanH / 2 : midpointIndex * stepH)
    const rate = complete ? (sumIndexLos - midpointIndex * sumLos) / indexVariance / (spanH / speedIntervals) : null
    const velocity = rate !== null && Number.isFinite(rate) ? rate : null
    const inverse = velocity !== null && Math.abs(velocity) >= minSpeed ? 1 / Math.abs(velocity) : null
    result.points.push({ time: centerH, velocity, inverse })
  }

  const last = result.points[result.points.length - 1]!
  if (last.velocity === null) return finish('La ventana de velocidad más reciente tiene observaciones faltantes o discontinuas.')
  if (last.inverse === null) return finish('Velocidad LOS demasiado baja para calcular la inversa de forma estable.')
  if (fitSamples < minFitSamples) return finish('La ventana de ajuste requiere al menos cinco velocidades inversas.')

  const direction = Math.sign(last.velocity)
  let start = result.points.length
  let sumTime = 0
  let sumInverse = 0
  while (start > 0 && result.n < fitSamples) {
    const point = result.points[start - 1]!
    if (point.inverse === null || point.velocity === null || Math.sign(point.velocity) !== direction) break
    start--
    result.n++
    sumTime += point.time - last.time
    sumInverse += point.inverse
  }
  if (result.n < fitSamples) return finish('Ventana de ajuste incompleta para una serie LOS continua del mismo signo.')

  result.startH = result.points[start]!.time
  const meanTime = sumTime / result.n
  const meanInverse = sumInverse / result.n
  let timeVariance = 0
  let inverseVariance = 0
  let covariance = 0
  for (let index = start; index < result.points.length; index++) {
    const point = result.points[index]!
    const centeredTime = point.time - last.time - meanTime
    const centeredInverse = point.inverse! - meanInverse
    timeVariance += centeredTime ** 2
    inverseVariance += centeredInverse ** 2
    covariance += centeredTime * centeredInverse
  }
  const slope = covariance / timeVariance
  const intercept = meanInverse - slope * (last.time + meanTime)
  if (!Number.isFinite(slope) || !Number.isFinite(intercept)) return finish('Ajuste de velocidad inversa fuera de rango.')
  result.slope = slope
  result.intercept = intercept
  const r2 = slope * covariance / inverseVariance
  result.r2 = Number.isFinite(r2) ? Math.min(1, r2) : null
  const fittedDecline = -slope * (last.time - result.startH)
  const fittedStart = meanInverse + slope * (result.startH - last.time - meanTime)
  if (slope >= 0 || fittedDecline < minRelativeDecline * fittedStart) {
    return finish('Sin aceleración sostenida en la magnitud de la velocidad LOS.')
  }
  if (result.r2 === null || result.r2 < minR2) return finish('Ajuste insuficiente de velocidad inversa (R² menor que 0,80).')

  const failureH = last.time + meanTime - meanInverse / slope
  if (!Number.isFinite(failureH)) return finish('Cruce con cero fuera de rango.')
  if (failureH <= rows[rows.length - 1]!.time) return finish('El cruce con cero no es posterior al último dato observado.')
  result.failureH = failureH
  return finish('Cruce futuro estimado por extrapolación de la velocidad inversa LOS.')
}
