import { useId, useMemo, useState } from 'react'
import { adaptive, adaptiveCsv, type AdaptiveCandidate } from './adaptive'
import type { Observation } from './forecast'
import './AdaptiveView.css'

const number = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2 })
const signed = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1, signDisplay: 'exceptZero' })
const windows = ({ speed, fit }: AdaptiveCandidate) => `${speed} / ${fit}`
const candidateId = ({ speed, fit }: AdaptiveCandidate) => `${speed}-${fit}`
const metric = (value: number | null) => value === null ? '—' : number.format(value)

function Evolution({ candidate }: { candidate: AdaptiveCandidate }) {
  const titleId = useId()
  const descId = useId()
  const { cuts } = candidate
  const estimates = cuts.flatMap(({ failureH }) => failureH === null ? [] : [failureH])
  const firstH = cuts[0]!.cutH
  const lastH = cuts[cuts.length - 1]!.cutH
  const minH = estimates.length ? Math.min(...estimates) : 0
  const maxH = estimates.length ? Math.max(...estimates) : 1
  const padH = Math.max(0.05, (maxH - minH) * 0.12)
  const low = minH - padH
  const high = maxH + padH
  const x = (time: number) => firstH === lastH ? 209 : 48 + (time - firstH) / (lastH - firstH) * 320
  const y = (hour: number) => 104 - (hour - low) / (high - low) * 78
  const path = cuts.flatMap(({ cutH, failureH }, index) => {
    if (failureH === null) return []
    const command = index > 0 && cuts[index - 1]!.failureH !== null ? 'L' : 'M'
    return `${command}${x(cutH)},${y(failureH)}`
  }).join(' ')

  return <figure className="adaptive-chart">
    <svg viewBox="0 0 384 160" role="img" aria-labelledby={titleId} aria-describedby={descId}>
      <title id={titleId}>Evolución de los pronósticos</title>
      <desc id={descId}>{`Ventanas de ${candidate.speed} min para velocidad y ${candidate.fit} min para ajuste. `}
        {cuts.map(({ cutH, failureH }) => `Corte ${metric(cutH)} h ${failureH === null ? 'sin emisión' : `con estimación de ${metric(failureH)} h`}.`).join(' ')}
      </desc>
      <text x={48} y={16}>Hora de falla estimada (h)</text>
      {[0, 0.5, 1].map(fraction => {
        const hour = low + fraction * (high - low)
        const position = y(hour)
        return <g key={fraction}>
          <line className="adaptive-grid" x1={48} x2={368} y1={position} y2={position} />
          {!!estimates.length && <text x={43} y={position} dy=".32em" textAnchor="end">{metric(hour)}</text>}
        </g>
      })}
      {!estimates.length && <text x={208} y={67} textAnchor="middle">Sin emisiones en estos cortes</text>}
      <path className="adaptive-estimate" d={path} />
      {cuts.map(({ cutH, failureH }, index) => <g key={cutH}>
        {failureH === null
          ? <circle className="adaptive-missing" cx={x(cutH)} cy={115} r={3} />
          : <circle className="adaptive-point" cx={x(cutH)} cy={y(failureH)} r={3.5} />}
        <text x={x(cutH)} y={135} textAnchor={cuts.length > 1 && index === cuts.length - 1 ? 'end' : 'middle'}>{metric(cutH)}</text>
      </g>)}
      <text x={208} y={154} textAnchor="middle">Hora de corte (h)</text>
    </svg>
    <figcaption><span><i className="adaptive-key adaptive-key-estimate" />Estimación</span>
      <span><i className="adaptive-key adaptive-key-missing" />Sin emisión</span></figcaption>
  </figure>
}

type Props = {
  rows: readonly Observation[]
  truth: number | null
  save: (filename: string, blob: Blob) => void
  apply: (speed: number, fit: number) => void
}

export function AdaptiveView({ rows, truth, save, apply }: Props) {
  const titleId = useId()
  const result = useMemo(() => adaptive(rows), [rows])
  const { selected, candidates, reason, cutCount } = result
  const [inspected, setInspected] = useState('')
  const automatic = selected ?? candidates[0]
  const inspectedCandidate = candidates.find(candidate => candidateId(candidate) === inspected)
  const current = inspectedCandidate ?? automatic
  const reference = truth !== null && Number.isFinite(truth) ? truth : null

  return <section className="geolab-adaptive" aria-labelledby={titleId}>
    <header className="adaptive-heading">
      <div>
        <h3 id={titleId}>Selección adaptativa de ventanas</h3>
        <p>Compara hasta cinco cortes LOS. Un pronóstico estable con R² alto puede adelantarse o atrasarse respecto del colapso.</p>
      </div>
      <div className="adaptive-actions">
        <button type="button" className="btn-compact primary" disabled={!selected}
          onClick={() => selected && apply(selected.speed, selected.fit)}>Aplicar ventanas</button>
        <button type="button" className="btn-compact" disabled={!candidates.length}
          onClick={() => save('geolab-adaptativo.csv', new Blob([adaptiveCsv(result, reference)], { type: 'text/csv;charset=utf-8' }))}>
          Descargar selección CSV
        </button>
      </div>
    </header>
    <div className="adaptive-summary" aria-live="polite">
      <h4>{selected ? `Ventanas recomendadas · ${windows(selected)} min` : 'Sin recomendación'}</h4>
      <p>{reason}{selected && ` ${selected.issued} de ${cutCount} cortes con emisión.`}</p>
      {selected && <dl>
        <div><dt>Falla estimada</dt><dd>{metric(selected.failureH)} h</dd></div>
        <div><dt>Variación entre cortes</dt><dd>{metric(selected.rangeMin)} min</dd></div>
        <div><dt>R² medio</dt><dd>{metric(selected.meanR2)}</dd></div>
        {reference !== null && <div><dt>Error frente a {metric(reference)} h</dt>
          <dd>{signed.format((selected.failureH - reference) * 60)} min</dd></div>}
      </dl>}
    </div>
    {current && automatic && <>
      <div className="adaptive-body">
        <section className="adaptive-plot-panel" aria-label="Estimaciones por corte">
          <label>Ventanas del gráfico
            <select value={inspectedCandidate ? inspected : ''} onChange={event => setInspected(event.target.value)}>
              <option value="">Automático · {windows(automatic)} min</option>
              {candidates.map(candidate => <option key={candidateId(candidate)} value={candidateId(candidate)}>
                {windows(candidate)} min
              </option>)}
            </select>
          </label>
          <Evolution candidate={current} />
        </section>
        <div className="adaptive-table" tabIndex={0} role="region" aria-label="Comparación de ventanas">
          <table>
            <caption>Comparación de ventanas</caption>
            <thead><tr>
              <th scope="col">Vel. / ajuste (min)</th><th scope="col">Emisiones</th><th scope="col">Variación (min)</th>
              <th scope="col">R² medio</th><th scope="col">Resultado</th>
            </tr></thead>
            <tbody>{candidates.map(candidate => {
              const recommended = candidate.score !== null && candidateId(candidate) === (selected && candidateId(selected))
              return <tr key={candidateId(candidate)} className={recommended ? 'adaptive-selected' : undefined}>
                <th scope="row">{windows(candidate)}</th>
                <td data-label="Emisiones">{candidate.issued}/{cutCount}</td>
                <td data-label="Variación (min)">{metric(candidate.rangeMin)}</td>
                <td data-label="R² medio">{metric(candidate.meanR2)}</td>
                <td data-label="Resultado">{recommended ? 'Recomendada' : candidate.reason}</td>
              </tr>
            })}</tbody>
          </table>
        </div>
      </div>
      <details className="adaptive-method">
        <summary>Criterios de selección</summary>
        <p>Cada cálculo usa las lecturas disponibles en su corte. Los cortes se separan al menos 30 min. Se requieren
          una estimación en el corte actual y al menos tres emisiones que cubran el 80 % de los cortes evaluados.</p>
        <p>La variación es la diferencia entre la mayor y la menor hora estimada. El límite equivale al 20 % de
          la anticipación actual, dentro de un mínimo de 30 min y un máximo de 90 min. Entre combinaciones aptas,
          se favorecen menor variación relativa al límite, mayor cobertura y mayor R² medio.</p>
      </details>
    </>}
  </section>
}
