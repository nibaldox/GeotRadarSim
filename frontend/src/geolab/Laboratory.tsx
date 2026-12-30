import { useMemo, useRef, useState } from 'react'
import { observationLines, reserved, score } from './evaluation'
import type { MeasuredRow } from './instrument'
import type { simulateCell } from './simulate'
import './Laboratory.css'

const number = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 4 })
const format = (value: number | null) => value === null ? '—' : number.format(value)

export function Laboratory({ rows, readings, save }: {
  rows: ReturnType<typeof simulateCell>
  readings: MeasuredRow[]
  save: (filename: string, blob: Blob) => void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const ids = useMemo(() => [...new Set(readings.map(r => r.radar))], [readings])
  const [radar, setRadar] = useState(ids[0]!)
  const [which, setWhich] = useState('active')
  const [draft, setDraft] = useState('0.3')
  const limit = Number(draft)
  const valid = limit > 0 && Number.isFinite(limit)
  const data = useMemo(() => which === 'active'
    ? { reference: rows.filter(r => r.radar === radar), measured: readings.filter(r => r.radar === radar) }
    : reserved(Number(which)), [rows, readings, radar, which])
  const results = useMemo(() => valid ? score(data.reference, data.measured, limit) : [], [data, limit, valid])
  const max = Math.max(0.0001, ...results.map(r => r.rmse ?? 0))
  const first = results[0]?.firstEventH ?? null
  const crossing = first === null ? 'Sin cruce ideal' : 'Primer cruce ideal a las ' + format(first) + ' h'
  const id = which === 'active' ? radar : 'reserva-' + (Number(which) + 1)
  return <>
    <button type="button" className="btn-compact primary" onClick={() => modal.current?.showModal()}>Evaluar algoritmos</button>
    <dialog ref={modal} className="geolab-lab" aria-label="Laboratorio de evaluación">
      <header><div><small>GEOLAB · ENSAYO SINTÉTICO</small><h2>Comparación de algoritmos</h2></div>
        <button className="btn-compact" type="button" onClick={() => modal.current?.close()}>Cerrar</button></header>
      <div className="lab-tools">
        <label>Conjunto<select value={which} onChange={e => setWhich(e.target.value)}>
          <option value="active">Escenario actual</option>
          {[0,1,2].map(i => <option key={i} value={i}>Reserva {i + 1}</option>)}
        </select></label>
        {which === 'active' && <label>Radar del ensayo<select value={radar} onChange={e => setRadar(e.target.value)}>
          {ids.map(r => <option key={r}>{r}</option>)}</select></label>}
        <label>Umbral absoluto (mm/hr)<input type="number" min="0" step="any" value={draft}
          onChange={e => setDraft(e.target.value)} /></label>
      </div>
      <p>Estimación causal sobre desplazamiento LOS observado. La referencia es la velocidad ideal de cada intervalo. Una detección requiere dos estimaciones consecutivas en el umbral o sobre él.</p>
      {!valid ? <p role="alert">Ingresa un umbral mayor que cero.</p> : <>
        <div className="lab-state"><strong>{crossing}</strong><span>{data.measured.length} instantes · {data.measured[0]?.radar}</span></div>
        <div className="lab-scroll" tabIndex={0} aria-label="Resultados por método">
          <table><thead><tr><th>Método</th><th>RMSE<br/>mm/hr</th><th>Evaluables</th><th>Anticipación<br/>min</th><th>Episodios<br/>falsos</th><th>Omisiones¹</th><th>Sin<br/>estimación¹</th></tr></thead>
            <tbody>{results.map(r => <tr key={r.minutes}>
              <th>{r.minutes ? 'Regresión ' + r.minutes + ' min' : 'Diferencia'}</th>
              <td>{format(r.rmse)}<i style={{ width: (r.rmse ?? 0) / max * 100 + '%' }} /></td>
              <td>{r.n}/{r.target}</td><td>{r.leadMin === null ? '—' : (r.leadMin > 0 ? '+' : '') + r.leadMin}</td>
              <td>{r.n ? r.falseEpisodes : '—'}</td><td>{r.missed}</td><td>{r.undetermined}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <p>¹ Instantes con cruce ideal. Una anticipación negativa indica retraso. La raya indica que la métrica no aplica o falta una detección asociada. Compara también la cobertura de cada método.</p>
      </>}
      <footer>
        <button type="button" className="btn-compact primary" onClick={() =>
          save('observaciones-' + id + '.jsonl', new Blob([observationLines(data.measured)], { type: 'application/x-ndjson' }))}>Observaciones para VIGÍA</button>
        <button type="button" className="btn-compact" disabled={!valid} onClick={() =>
          save('evaluacion-' + id + '.json', new Blob([JSON.stringify({ id, threshold_mm_hr: limit, persistence_samples: 2, results }, null, 2)], { type: 'application/json' }))}>Informe JSON</button>
      </footer>
      <p>Exportación local. El JSONL solo contiene observaciones. Los casos de reserva son series sintéticas independientes. Sin conexión a sistemas de alarma.</p>
    </dialog>
  </>
}
