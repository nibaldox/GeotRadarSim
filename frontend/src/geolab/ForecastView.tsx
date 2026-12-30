import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { Forecast, Observation } from './forecast'
import './ForecastView.css'

type Sample = { time: number; value: number | null }
type Scale = (value: number) => number

const decimal = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2 })
const precision = new Intl.NumberFormat('es-CL', { maximumSignificantDigits: 3 })
const scientific = new Intl.NumberFormat('es-CL', { notation: 'scientific', maximumFractionDigits: 1 })
const signed = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2, signDisplay: 'exceptZero' })
const quality = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 3 })
const chartHeight = 182
const plotTop = 12
const plotBottom = 152
const plotLeft = 55

const hours = (time: number) => `${decimal.format(time)} h`
const number = (value: number) => (value !== 0 && (Math.abs(value) < 0.001 || Math.abs(value) >= 10000)
  ? scientific : precision).format(value)

function reading(value: number | null, unit: string) {
  return value === null ? '—' : `${number(value)} ${unit}`
}

function closestIndex(times: readonly number[], target: number) {
  let low = 0
  let high = times.length - 1
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (times[middle]! < target) low = middle + 1
    else high = middle
  }
  const previous = times[low - 1]
  const next = times[low]
  return previous !== undefined && next !== undefined && target - previous < next - target ? low - 1 : low
}

function seriesPath(samples: readonly Sample[], x: Scale, y: Scale) {
  let segments = ''
  let runLength = 0
  for (const { time, value } of samples) {
    if (value === null || !Number.isFinite(value)) {
      if (runLength === 1) segments += ' h .01'
      runLength = 0
      continue
    }
    segments += ` ${runLength ? 'L' : 'M'} ${x(time).toFixed(2)} ${y(value).toFixed(2)}`
    runLength += 1
  }
  return runLength === 1 ? segments + ' h .01' : segments
}

function positiveTicks(top: number) {
  if (top <= 0) return [0, 0.25, 0.5, 0.75, 1]
  const magnitude = 10 ** Math.floor(Math.log10(top / 4))
  const step = [1, 2, 2.5, 5, 10].find(factor => factor * magnitude >= top / 4)! * magnitude
  return Array.from({ length: Math.ceil(top / step) + 1 }, (_, index) => index * step)
}

function HistoryChart({ label, unit, tone, samples, cursor, start, cutoff }: {
  label: string
  unit: string
  tone: 'los' | 'speed'
  samples: readonly Sample[]
  cursor: number | null
  start: number
  cutoff: number
}) {
  const { x, y, path, times } = useMemo(() => {
    const x: Scale = time => 4 + (time - start) / (cutoff - start || 1) * 252
    let min = Infinity
    let max = -Infinity
    for (const { value } of samples) {
      if (value === null || !Number.isFinite(value)) continue
      min = Math.min(min, value)
      max = Math.max(max, value)
    }
    const y: Scale = value => min === max ? 26 : 48 - (value - min) / (max - min) * 44
    return { x, y, path: seriesPath(samples, x, y), times: samples.map(sample => sample.time) }
  }, [samples, start, cutoff])
  const sample = cursor === null ? undefined : samples[closestIndex(times, cursor)]
  const value = sample?.value ?? null
  return (
    <figure className={`geo-forecast-history geo-forecast-history--${tone}`}>
      <figcaption>
        <span>{label} <span className="geo-forecast-unit">({unit})</span></span>
        <strong>{reading(value, unit)}</strong>
      </figcaption>
      <div className="geo-forecast-history-plot">
        <svg viewBox="0 0 260 52" preserveAspectRatio="none" aria-hidden="true">
          <line className="geo-forecast-grid" x1="4" x2="256" y1="26" y2="26" />
          {path && <path d={path} className="geo-forecast-history-line" />}
          {sample && <line className="geo-forecast-cursor" x1={x(sample.time)} x2={x(sample.time)} y1="3" y2="49" />}
          {sample && value !== null && <circle className="geo-forecast-history-point" cx={x(sample.time)} cy={y(value)} r="3" />}
        </svg>
        {!path && <span className="geo-forecast-empty">Sin lecturas</span>}
      </div>
      <div className="geo-forecast-history-axis">
        <span>{hours(start)}</span>
        {sample && <strong>Lectura · {hours(sample.time)}</strong>}
        <span>{hours(cutoff)}</span>
      </div>
    </figure>
  )
}

export function ForecastView({ forecast, cutoff, truth, rows }: {
  forecast: Forecast
  cutoff: number
  truth: number | null
  rows: readonly Observation[]
}) {
  const svg = useRef<SVGSVGElement>(null)
  const plotId = useId()
  const [width, setWidth] = useState(600)
  const [chosen, setChosen] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const { failureH, slope, intercept, r2, reason, n, startH } = forecast
  const plotRight = width - 14

  useEffect(() => {
    const element = svg.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const actualWidth = Math.round(entry?.contentRect.width ?? 0)
      if (actualWidth > plotLeft + 30) setWidth(actualWidth)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const los = useMemo(() => rows.filter(row => row.time <= cutoff)
    .map(row => ({ time: row.time, value: row.los })), [rows, cutoff])
  const points = useMemo(() => forecast.points.filter(point => point.time <= cutoff), [forecast.points, cutoff])
  const speeds = useMemo(() => points.map(({ time, velocity }) => ({ time, value: velocity })), [points])
  const start = Math.min(los[0]?.time ?? cutoff, points[0]?.time ?? cutoff)
  const end = Math.max(cutoff, failureH ?? cutoff, truth ?? cutoff)
  const domainStart = start === end ? start - 1 : start
  const plotStart = Math.min(domainStart, truth ?? domainStart)
  const x = (time: number) => plotLeft + (time - plotStart) / (end - plotStart) * (plotRight - plotLeft)
  const cursor = Math.min(end, Math.max(plotStart, hover ?? chosen ?? cutoff))

  const fitStart = startH !== null && slope !== null && intercept !== null ? slope * startH + intercept : null
  const lastFitTime = points[points.length - 1]?.time ?? cutoff
  const fitEnd = fitStart !== null ? slope! * lastFitTime + intercept! : null
  const { ticks, inversePath } = useMemo(() => {
    let top = Math.max(0, fitStart ?? 0, fitEnd ?? 0)
    const observed = points.map(({ time, inverse }) => {
      if (inverse !== null && Number.isFinite(inverse)) top = Math.max(top, inverse)
      return { time, value: inverse }
    })
    const ticks = positiveTicks(top)
    const upper = ticks[ticks.length - 1]!
    const path = seriesPath(observed,
      time => plotLeft + (time - plotStart) / (end - plotStart) * (plotRight - plotLeft),
      value => plotBottom - value / upper * (plotBottom - plotTop))
    return { ticks, inversePath: path }
  }, [points, fitStart, fitEnd, plotStart, end, plotRight])
  const y = (value: number) => plotBottom - value / ticks[ticks.length - 1]! * (plotBottom - plotTop)

  const stops = useMemo(() => [...new Set([...points.map(point => point.time), cutoff,
    ...(failureH === null ? [] : [failureH]), ...(truth === null ? [] : [truth])])].sort((a, b) => a - b),
  [points, cutoff, failureH, truth])
  const pointTimes = useMemo(() => points.map(point => point.time), [points])
  const observation = cursor <= cutoff ? points[closestIndex(pointTimes, cursor)] : undefined
  const showProjection = failureH !== null && fitEnd !== null
  const projected = cursor > cutoff && showProjection && cursor <= failureH
  const currentInverse = projected ? Math.max(0, slope! * cursor + intercept!) : observation?.inverse ?? null
  const cursorName = projected ? 'Proyección' : 'Lectura'
  const readingTime = observation?.time ?? cursor

  function pointerTime(event: PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    if (!bounds.width) return cutoff
    const fraction = ((event.clientX - bounds.left) * width / bounds.width - plotLeft) / (plotRight - plotLeft)
    const time = plotStart + Math.min(1, Math.max(0, fraction)) * (end - plotStart)
    return time > cutoff ? time : stops[closestIndex(stops, time)] ?? cutoff
  }

  function seek(event: KeyboardEvent<SVGSVGElement>) {
    let index: number
    const step = closestIndex(stops, cursor)
    switch (event.key) {
      case 'Home': index = 0; break
      case 'End': index = stops.length - 1; break
      case 'ArrowLeft':
      case 'ArrowDown': index = step - 1; break
      case 'ArrowRight':
      case 'ArrowUp': index = step + 1; break
      default: return
    }
    event.preventDefault()
    setHover(null)
    setChosen(stops[Math.min(stops.length - 1, Math.max(0, index))] ?? cutoff)
  }

  const timeTickCount = width < 410 ? 2 : 4
  const timeTicks = Array.from({ length: timeTickCount + 1 },
    (_, index) => plotStart + (end - plotStart) * index / timeTickCount)

  return (
    <div className="geo-forecast">
      <dl className="geo-forecast-metrics" data-reference={truth !== null}>
        <div className="geo-forecast-metric geo-forecast-metric--estimate">
          <dt>Falla estimada</dt>
          <dd>{failureH === null ? '—' : hours(failureH)}</dd>
        </div>
        <div className="geo-forecast-metric">
          <dt>Tiempo restante</dt>
          <dd>{failureH === null ? '—' : hours(failureH - cutoff)}</dd>
        </div>
        <div className="geo-forecast-metric">
          <dt>R² del ajuste</dt>
          <dd>{r2 === null ? '—' : quality.format(r2)} <span>{n} puntos</span></dd>
        </div>
        {truth !== null && <div className="geo-forecast-metric">
          <dt>Error temporal</dt>
          <dd>{failureH === null ? '—' : `${signed.format(failureH - truth)} h`}</dd>
          <span className="geo-forecast-reference">Referencia · {hours(truth)}</span>
        </div>}
      </dl>
      {failureH === null && <div className="geo-forecast-status" role="status">
        <strong>Sin pronóstico</strong>
        <span>{reason}</span>
      </div>}
      <div className="geo-forecast-charts">
        <figure className="geo-forecast-main">
          <figcaption>
            <strong>Velocidad inversa <span className="geo-forecast-unit">(hr/mm)</span></strong>
            <span className="geo-forecast-reading">
              {hours(readingTime)} <span aria-hidden="true">·</span> {projected && 'Proyección '}{reading(currentInverse, 'hr/mm')}
            </span>
          </figcaption>
          <div className="geo-forecast-plot">
            <svg ref={svg} viewBox={`0 0 ${width} ${chartHeight}`} preserveAspectRatio="none"
              role="slider" tabIndex={0} aria-label="Tiempo en gráfica de velocidad inversa"
              aria-valuemin={plotStart} aria-valuemax={end} aria-valuenow={cursor}
              aria-valuetext={`${hours(cursor)}, ${cursorName.toLowerCase()} ${reading(currentInverse, 'hr/mm')}`}
              onKeyDown={seek} onPointerMove={event => setHover(pointerTime(event))}
              onPointerLeave={() => setHover(null)}
              onPointerDown={event => setChosen(pointerTime(event))}>
              <defs>
                <clipPath id={plotId}>
                  <rect x={plotLeft - 4} y={plotTop - 4} width={plotRight - plotLeft + 8} height={plotBottom - plotTop + 8} />
                </clipPath>
              </defs>
              {showProjection && <rect className="geo-forecast-zone" x={x(cutoff)} y={plotTop}
                width={x(failureH) - x(cutoff)} height={plotBottom - plotTop} />}
              {ticks.map(value => <g key={value}>
                <line className="geo-forecast-grid" x1={plotLeft} x2={plotRight} y1={y(value)} y2={y(value)} />
                <text x={plotLeft - 7} y={y(value) + 4} textAnchor="end">{number(value)}</text>
              </g>)}
              {timeTicks.map((time, index) => <text key={time} x={x(time)} y={plotBottom + 21}
                textAnchor={index === 0 ? 'start' : index === timeTickCount ? 'end' : 'middle'}>{hours(time)}</text>)}
              <g clipPath={`url(#${plotId})`}>
                {inversePath && <path className="geo-forecast-observed" d={inversePath} />}
                {fitStart !== null && fitEnd !== null && startH !== null && <line className="geo-forecast-fit"
                  x1={x(startH)} x2={x(lastFitTime)} y1={y(fitStart)} y2={y(fitEnd)} />}
                {showProjection && <line className="geo-forecast-projection" x1={x(lastFitTime)} x2={x(failureH)}
                  y1={y(fitEnd)} y2={y(0)} />}
                <line className="geo-forecast-cut" x1={x(cutoff)} x2={x(cutoff)} y1={plotTop} y2={plotBottom} />
                {truth !== null && <line className="geo-forecast-truth" x1={x(truth)} x2={x(truth)} y1={plotTop} y2={plotBottom} />}
                {failureH !== null && <circle className="geo-forecast-failure" cx={x(failureH)} cy={y(0)} r="4" />}
                {cursor !== cutoff && cursor !== truth && <line className="geo-forecast-cursor"
                  x1={x(cursor)} x2={x(cursor)} y1={plotTop} y2={plotBottom} />}
                {currentInverse !== null && <circle className={projected ? 'geo-forecast-failure' : 'geo-forecast-current'}
                  cx={x(readingTime)} cy={y(currentInverse)} r="3.4" />}
              </g>
            </svg>
            {!inversePath && <span className="geo-forecast-empty">Sin lecturas de velocidad inversa</span>}
          </div>
          <ul className="geo-forecast-legend" aria-label="Leyenda">
            <li><i className="geo-forecast-key--observed" />Observado</li>
            {fitStart !== null && <li><i className="geo-forecast-key--fit" />Ajuste lineal</li>}
            {showProjection && <li><i className="geo-forecast-key--projection" />Proyección</li>}
            <li><i className="geo-forecast-key--cut" />Corte · {hours(cutoff)}</li>
            {truth !== null && <li><i className="geo-forecast-key--truth" />Falla de referencia</li>}
          </ul>
        </figure>
        <div className="geo-forecast-histories">
          <HistoryChart label="Desplazamiento LOS" unit="mm" tone="los" samples={los}
            cursor={cursor <= cutoff ? cursor : null} start={start} cutoff={cutoff} />
          <HistoryChart label="Velocidad" unit="mm/hr" tone="speed" samples={speeds}
            cursor={cursor <= cutoff ? cursor : null} start={start} cutoff={cutoff} />
        </div>
      </div>
    </div>
  )
}
