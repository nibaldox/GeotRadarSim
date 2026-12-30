import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { Observation } from './forecast'
import {
  failureHistogram, maxMonteCarloReplicas, maxMonteCarloSeed, monteCarloCsv, runMonteCarlo,
  type MonteCarloResult,
} from './uncertainty'
import './MonteCarlo.css'

type Props = {
  rows: readonly Observation[]
  truth: number | null
  speed: number
  fit: number
  save: (filename: string, blob: Blob) => void
}

const decimal = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 3 })
const count = new Intl.NumberFormat('es-CL')
const percentage = new Intl.NumberFormat('es-CL', { style: 'percent', maximumFractionDigits: 1 })
const signed = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1, signDisplay: 'exceptZero' })
const hours = (value: number | null) => value === null ? '—' : `${decimal.format(value)} h`

function Histogram({ estimates }: { estimates: readonly number[] }) {
  const titleId = useId()
  const descId = useId()
  const svg = useRef<SVGSVGElement>(null)
  const [width, setWidth] = useState(468)

  useEffect(() => {
    const element = svg.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const actualWidth = Math.round(entry?.contentRect.width ?? 0)
      if (actualWidth > 100) setWidth(actualWidth)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const bins = failureHistogram(estimates)
  const first = bins[0]!
  const last = bins[bins.length - 1]!
  const sameHour = first.start === last.end
  const top = 25
  const bottom = 117
  const left = 39
  const right = width - 10
  const plotWidth = right - left
  const binWidth = plotWidth / bins.length
  const peak = Math.max(...bins.map(bin => bin.count))
  const middle = Math.round(peak / 2)
  const yTicks = middle === peak ? [0, peak] : [0, middle, peak]
  const xTicks = sameHour ? [0.5] : width < 340 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]
  const step = (last.end - first.start) / (xTicks.length - 1)
  const fractionDigits = sameHour ? 3 : Math.max(0, Math.min(10, Math.ceil(-Math.log10(step)) + 1))
  const axisHours = new Intl.NumberFormat('es-CL', { maximumFractionDigits: fractionDigits })
  const y = (amount: number) => bottom - amount / peak * (bottom - top)

  return <figure className="geolab-montecarlo-histogram">
    <svg ref={svg} viewBox={`0 0 ${width} 158`} role="img" aria-labelledby={`${titleId} ${descId}`}>
      <title id={titleId}>Histograma del tiempo de falla estimado</title>
      <desc id={descId}>{count.format(estimates.length)} pronósticos emitidos
        {sameHour ? ` a ${hours(first.start)}.` : ` entre ${hours(first.start)} y ${hours(last.end)}.`}</desc>
      <text x={left} y={13}>Réplicas emitidas</text>
      {yTicks.map(tick => <g key={tick}>
        <line x1={left} x2={right} y1={y(tick)} y2={y(tick)} />
        <text x={left - 6} y={y(tick)} textAnchor="end" dominantBaseline="central">{count.format(tick)}</text>
      </g>)}
      {bins.map(({ start, end, count: amount }, index) => {
        if (amount === 0) return null
        const barWidth = sameHour ? Math.min(62, binWidth / 2) : binWidth - 3
        return <rect key={index} x={left + (index + 0.5) * binWidth - barWidth / 2} y={y(amount)}
          width={barWidth} height={bottom - y(amount)} rx="2">
          <title>{sameHour ? hours(start) : `${axisHours.format(start)}–${axisHours.format(end)} h`} · {count.format(amount)}</title>
        </rect>
      })}
      {xTicks.map(fraction => {
        const value = first.start * (1 - fraction) + last.end * fraction
        const anchor = fraction === 0 ? 'start' : fraction === 1 ? 'end' : 'middle'
        return <text key={fraction} x={left + fraction * plotWidth} y="134" textAnchor={anchor}>{axisHours.format(value)}</text>
      })}
      <text x={(left + right) / 2} y="153" textAnchor="middle">Hora de falla estimada (h)</text>
    </svg>
  </figure>
}

export function MonteCarlo({ rows, truth, speed, fit, save }: Props) {
  const titleId = useId()
  const [sigma, setSigma] = useState('0.1')
  const [seed, setSeed] = useState('42')
  const [replicas, setReplicas] = useState('500')
  const [error, setError] = useState('')
  const [run, setRun] = useState<{ rows: readonly Observation[]; result: MonteCarloResult } | null>(null)
  const sigmaMm = sigma.trim() ? Number(sigma) : NaN
  const seedValue = seed.trim() ? Number(seed) : NaN
  const replicaCount = replicas.trim() ? Number(replicas) : NaN
  const options = run?.result.options
  const current = run !== null && run.rows === rows && options?.speedMin === speed && options.fitMin === fit &&
    options.sigmaMm === sigmaMm && options.seed === seedValue && options.replicas === replicaCount
  const result = current ? run.result : null
  const referenceH = truth !== null && Number.isFinite(truth) ? truth : null
  const reasons = new Map<string, number>()
  if (result) {
    for (const { failureH, reason } of result.records) {
      if (failureH === null) reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
    }
  }

  function execute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    try {
      const result = runMonteCarlo(rows, { sigmaMm, seed: seedValue, replicas: replicaCount, speedMin: speed, fitMin: fit })
      setRun({ rows, result })
    } catch (cause) {
      setRun(null)
      setError(cause instanceof RangeError ? cause.message : 'No se pudo completar la simulación.')
    }
  }

  return <section className="geolab-montecarlo" aria-labelledby={titleId}>
    <h3 id={titleId}>Sensibilidad al ruido LOS</h3>
    <p>Añade ruido gaussiano independiente de media cero a cada lectura disponible hasta el corte. Sigma es su desviación estándar en milímetros.</p>
    <form className="geolab-montecarlo-controls" noValidate onSubmit={execute}>
      <label>Sigma LOS (mm)<input type="number" value={sigma} min="0" step="any" required
        onChange={event => { setSigma(event.currentTarget.value); setError('') }} /></label>
      <label>Semilla<input type="number" value={seed} min="0" max={maxMonteCarloSeed} step="1" required
        onChange={event => { setSeed(event.currentTarget.value); setError('') }} /></label>
      <label>Réplicas<input type="number" value={replicas} min="1" max={maxMonteCarloReplicas} step="1" required
        onChange={event => { setReplicas(event.currentTarget.value); setError('') }} /></label>
      <button type="submit" className="btn-compact primary" disabled={!rows.length}>Ejecutar simulación</button>
      <button type="button" className="btn-compact" disabled={!result} onClick={() => {
        if (result) save('geolab-monte-carlo.csv', new Blob([monteCarloCsv(result, referenceH)], { type: 'text/csv;charset=utf-8' }))
      }}>CSV Monte Carlo</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {!error && !result && <p role="status">
      {!rows.length ? 'Elige un corte que contenga lecturas LOS.' : run ? 'Vuelve a ejecutar para aplicar los cambios.' :
        'Ejecuta la simulación para ver la distribución y las abstenciones.'}
    </p>}
    {result && <>
      <div className="geolab-montecarlo-summary">
        <dl className="geolab-montecarlo-rates" aria-label="Réplicas">
          <div><dt>Pronósticos emitidos</dt><dd>{count.format(result.issued)} / {count.format(result.options.replicas)}</dd>
            <small>{percentage.format(result.issued / result.options.replicas)}</small></div>
          <div><dt>Abstenciones</dt><dd>{count.format(result.abstentions)}</dd>
            <small>{percentage.format(result.abstentions / result.options.replicas)}</small></div>
        </dl>
        <dl className="geolab-montecarlo-percentiles" aria-label="Percentiles de la hora de falla estimada">
          <div><dt>P05</dt><dd>{hours(result.p05)}</dd></div>
          <div><dt>P50</dt><dd>{hours(result.p50)}</dd></div>
          <div><dt>P95</dt><dd>{hours(result.p95)}</dd></div>
        </dl>
      </div>
      <p>Los percentiles describen la dispersión por el ruido añadido entre los pronósticos emitidos. Son percentiles empíricos sin calibración de cobertura.</p>
      {result.issued > 0 ? <Histogram estimates={result.estimates} /> :
        <p role="status">Todas las réplicas se abstuvieron. No hay horas de falla estimadas para graficar.</p>}
      {referenceH !== null && <p className="geolab-montecarlo-reference">
        Referencia sintética <strong>{hours(referenceH)}</strong>
        {result.p50 !== null && <> · Error P50 respecto de la referencia <strong>{signed.format((result.p50 - referenceH) * 60)} min</strong></>}
      </p>}
      {reasons.size > 0 && <details className="geolab-montecarlo-reasons">
        <summary>Motivos de abstención</summary>
        <ul>{[...reasons].sort((a, b) => b[1] - a[1]).map(([reason, total]) =>
          <li key={reason}><strong>{count.format(total)}</strong> · {reason}</li>)}</ul>
      </details>}
    </>}
  </section>
}
