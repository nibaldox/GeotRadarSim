import { useId, useMemo } from 'react'
import { backtest, backtestCsv, type BacktestRecord } from './backtestEngine'
import type { Observation } from './forecast'
import './Backtest.css'

const number = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2 })
const signed = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2, signDisplay: 'exceptZero' })

function metric(value: number | null, unit = '', showSign = false) {
  if (value === null) return '—'
  return (showSign ? signed : number).format(value) + (unit ? ` ${unit}` : '')
}

function Evolution({ records, truthH }: { records: BacktestRecord[]; truthH: number | null }) {
  const titleId = useId()
  const descId = useId()
  const width = 680
  const height = 232
  const plot = { left: 56, right: 662, top: 34, bottom: 159 }
  const endH = Math.max(0.5, records[records.length - 1]?.cutH ?? 0)
  const estimates = records.flatMap(({ failureH }) => failureH === null ? [] : [failureH])
  const values = truthH === null ? estimates : [...estimates, truthH]
  const lowH = values.length ? Math.floor(Math.min(...values)) : 0
  const highH = values.length ? Math.max(lowH + 1, Math.ceil(Math.max(...values))) : Math.ceil(endH)
  const x = (cutH: number) => plot.left + cutH / endH * (plot.right - plot.left)
  const y = (failureH: number) => plot.bottom - (failureH - lowH) / (highH - lowH) * (plot.bottom - plot.top)
  const ticks = [0, 0.25, 0.5, 0.75, 1]
  const path = records.flatMap(({ cutH, failureH }, index) => {
    if (failureH === null) return []
    const previous = records[index - 1]
    const command = !previous || previous.failureH === null ? 'M' : 'L'
    return `${command}${x(cutH)},${y(failureH)}`
  }).join(' ')

  return <figure className="backtest-figure">
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={`${titleId} ${descId}`}>
      <title id={titleId}>Evolución del tiempo de falla pronosticado</title>
      <desc id={descId}>La línea conecta los pronósticos emitidos en cortes consecutivos.
        Cada punto gris bajo la gráfica indica una abstención.
        {truthH !== null && ` La línea discontinua marca la falla sintética a las ${metric(truthH, 'h')}.`}</desc>
      <text x={plot.left} y={19}>Hora de falla (h)</text>
      {ticks.map(tick => {
        const value = lowH + (highH - lowH) * tick
        const position = y(value)
        return <g key={tick}>
          <line className="backtest-grid" x1={plot.left} x2={plot.right} y1={position} y2={position} />
          <text x={plot.left - 8} y={position} dominantBaseline="central" textAnchor="end">{number.format(value)}</text>
        </g>
      })}
      <line className="backtest-grid" x1={plot.left} x2={plot.left} y1={plot.top} y2={plot.bottom} />
      {ticks.map(tick => <text key={tick} x={x(endH * tick)} y={202}
        textAnchor={tick === 1 ? 'end' : 'middle'}>{number.format(endH * tick)}</text>)}
      <text x={(plot.left + plot.right) / 2} y={224} textAnchor="middle">Hora de corte (h)</text>
      {truthH !== null && <line className="backtest-truth" x1={plot.left} x2={plot.right} y1={y(truthH)} y2={y(truthH)} />}
      <path className="backtest-estimate" d={path} />
      {records.map(({ cutH, failureH, attempted }) => {
        if (failureH !== null) return <circle className="backtest-point" key={cutH} cx={x(cutH)} cy={y(failureH)} r={3.2} />
        if (attempted) return <circle className="backtest-abstention" key={cutH} cx={x(cutH)} cy={173} r={2.5} />
        return null
      })}
    </svg>
    <figcaption>
      <span><i className="backtest-key-estimate" />Falla estimada</span>
      <span><i className="backtest-key-abstention" />Abstención</span>
      {truthH !== null && <span><i className="backtest-key-truth" />Falla sintética · {metric(truthH, 'h')}</span>}
    </figcaption>
  </figure>
}

export function Backtest({ rows, truth, speedMin, fitMin, save }: {
  rows: readonly Observation[]
  truth: number | null
  speedMin: number
  fitMin: number
  save: (filename: string, blob: Blob) => void
}) {
  const titleId = useId()
  const result = useMemo(() => backtest(rows, truth, speedMin, fitMin), [rows, truth, speedMin, fitMin])
  const { attempts, issued, maeMin, biasMin, firstLeadH, truthH, records } = result
  const excluded = records.length - attempts
  const lastRecord = records[records.length - 1]
  const abstentions = attempts - issued
  const reasons = new Map<string, number>()
  for (const record of records) {
    if (record.attempted && record.failureH === null) reasons.set(record.reason, (reasons.get(record.reason) ?? 0) + 1)
  }

  return <section className="geolab-backtest" aria-labelledby={titleId}>
    <header className="backtest-heading">
      <div>
        <h3 id={titleId}>Evaluación retrospectiva</h3>
        <p>Recalcula el pronóstico cada 30 min y en el último corte con las observaciones disponibles hasta ese instante.</p>
      </div>
      <button type="button" className="btn-compact" disabled={!records.length} onClick={() =>
        save('geolab-backtest.csv', new Blob([backtestCsv(result, speedMin, fitMin)], { type: 'text/csv;charset=utf-8' }))}>
        Descargar CSV
      </button>
    </header>
    <dl className="backtest-metrics">
      <div><dt>Pronósticos / intentos</dt><dd>{issued} / {attempts}</dd></div>
      <div><dt>Abstenciones</dt><dd>{abstentions}</dd></div>
      <div><dt>Error absoluto medio</dt><dd>{metric(maeMin, 'min')}</dd></div>
      <div><dt>Sesgo (estimado − referencia)</dt><dd>{metric(biasMin, 'min', true)}</dd></div>
      <div><dt>Primera anticipación</dt><dd>{metric(firstLeadH, 'h', true)}</dd></div>
    </dl>
    {truthH === null && <p>Sin hora de falla sintética disponible para calcular error, sesgo y anticipación.</p>}
    {truthH !== null && firstLeadH !== null && <p>La primera anticipación mide el tiempo entre la primera emisión y la falla sintética.</p>}
    {lastRecord ? <>
      {attempts === 0 && <p role="status">{lastRecord.reason}</p>}
      {excluded > 0 && <p>{excluded} {excluded === 1 ? 'corte excluido' : 'cortes excluidos'} por historial o configuración de ventanas.</p>}
      <Evolution records={records} truthH={truthH} />
      {abstentions > 0 && <ul className="backtest-reasons" aria-label="Motivos de abstención">
        {[...reasons].map(([reason, count]) => <li key={reason}><strong>{count}</strong> {reason}</li>)}
      </ul>}
      <details className="backtest-details">
        <summary>Detalle por corte ({records.length})</summary>
        <div className="backtest-table" tabIndex={0} role="region" aria-label="Registros del backtest por corte">
          <table>
            <thead><tr><th scope="col">Corte (h)</th><th scope="col">Falla estimada (h)</th><th scope="col">R²</th>
              {truthH !== null && <th scope="col">Error (min)</th>}<th scope="col">Resultado</th></tr></thead>
            <tbody>{records.map(record => <tr key={record.cutH}>
              <th scope="row">{metric(record.cutH)}</th><td>{metric(record.failureH)}</td><td>{metric(record.r2)}</td>
              {truthH !== null && <td>{metric(record.errorMin, '', true)}</td>}
              <td>{record.failureH !== null ? 'Emitido' : record.reason}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details>
    </> : <p role="status">Todavía no hay observaciones en el corte seleccionado.</p>}
  </section>
}
