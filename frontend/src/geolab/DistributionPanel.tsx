import { useMemo } from 'react'
import { createPortal } from 'react-dom'
import { bandColors, distribution } from './distribution'
import './DistributionPanel.css'

const number = new Intl.NumberFormat('es-CL', { maximumSignificantDigits: 4 })
const format = (n: number | null) => n === null ? '—' : number.format(n)

export function DistributionPanel({ values, limit, unit, time, radar, onClose }: {
  values: Float64Array; limit: number; unit: string; time: number; radar: string; onClose: () => void
}) {
  const stats = useMemo(() => distribution(values, limit), [values, limit])
  const mount = document.querySelector('.main-content')
  const captions = ['< ' + format(limit / 2), format(limit / 2) + ' a < ' + format(limit), '≥ ' + format(limit)]
  const content = (
    <aside className="geo-distribution" aria-label="Estadísticas del polígono">
      <header><strong>Distribución espacial</strong><button type="button" className="btn-compact" aria-label="Cerrar estadísticas" onClick={onClose}>×</button></header>
      <p>{radar} · {format(time)} h · {unit}</p>
      <dl>{[['Media con signo', stats.mean], ['Máx. absoluto', stats.max], ['P90 absoluto', stats.p90], ['P95 absoluto', stats.p95]].map(([label, value]) =>
        <div key={String(label)}><dt>{label}</dt><dd>{format(value as number | null)}</dd></div>)}</dl>
      <strong>Magnitud · {unit}</strong>
      <div className="geo-share">{stats.counts.map((n, i) =>
        <i key={i} style={{ width: (stats.valid ? 100 * n / stats.valid : 0) + '%', background: bandColors[i] }} />)}</div>
      {stats.counts.map((n, i) => <div key={i} className="geo-band-row">
        <i style={{ background: bandColors[i] }} />{captions[i]}<b>{number.format(n)}</b>
      </div>)}
      <p>{stats.valid} válidos · {stats.missing} sin dato</p>
    </aside>
  )
  return mount ? createPortal(content, mount) : content
}
