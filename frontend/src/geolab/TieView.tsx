import {useMemo, useState} from 'react'
import {sites} from './airScene'
import {tie, type TieMode, type TieRow} from './tie'
import {csvV, fmtV, type SaveFile} from './VoightView'
import './TieView.css'

const seed = 25
const sigma = .5
const times = [8, 12, 16, 17, 18, 20]
const speeds = [-.5, 0, .5]
const timeTicks = [0, 4, 8, 12, 16, 20]
const modes: Record<TieMode, string> = {
  full: 'Continua',
  gap: 'Corte · 16–18 h',
  off: 'Desactivada',
}
const witnesses = [[160, 120], [240, 120], [200, 160]] as const
const mm = (value: number | null) => value === null ? '—' : `${fmtV(value)} mm`
const distance = new Intl.NumberFormat('es-CL', {minimumFractionDigits: 6, maximumFractionDigits: 6, useGrouping: false})

type Column = Exclude<keyof TieRow, 'time' | 'flag'>
type Series = {column: Column; label: string; color: string; every: number; dashed?: boolean}
type Stage = 40 | 41 | 42 | 43
const stages: Record<Stage, {title: string; description: string; chart: string; series: Series[]}> = {
  40: {
    title: 'Testigos externos',
    description: 'Tres puntos inmóviles fuera del bloque permiten estimar el desplazamiento común de R1 a R5.',
    chart: 'Movimiento del bloque según radar',
    series: [
      {column: 'motion', label: 'Bloque simulado', color: 'reference', every: 1, dashed: true},
      {column: 'external', label: 'Estimación con testigos', color: 'accent', every: 1},
    ],
  },
  41: {
    title: 'Prisma topográfico',
    description: 'Una base estable mide la distancia a un prisma fijado al bloque y alineado con la LOS del radar.',
    chart: 'Desplazamiento medido por el prisma',
    series: [
      {column: 'motion', label: 'Bloque simulado', color: 'reference', every: 1, dashed: true},
      {column: 'prism', label: 'Prisma', color: 'accent', every: 3},
    ],
  },
  42: {
    title: 'GNSS proyectado a LOS',
    description: 'Una estación sobre el bloque mide Este, Norte y Arriba. La proyección lleva el vector a la misma LOS del radar.',
    chart: 'Proyección GNSS en el tiempo',
    series: [
      {column: 'motion', label: 'Bloque simulado', color: 'reference', every: 1, dashed: true},
      {column: 'gnss', label: 'Proyección GNSS', color: 'accent', every: 6},
    ],
  },
  43: {
    title: 'Fusión multisensor',
    description: 'Prisma y GNSS estiman el movimiento del bloque. El radar usa esa estimación para corregir la señal del objetivo.',
    chart: 'Corrección del radar del objetivo',
    series: [
      {column: 'truth', label: 'Objetivo simulado', color: 'reference', every: 1, dashed: true},
      {column: 'radar', label: 'Radar con mediana de red', color: 'radar', every: 1},
      {column: 'corrected', label: 'Radar corregido', color: 'accent', every: 3},
    ],
  },
}

function seriesRuns(rows: TieRow[], {column, every}: Series) {
  const runs: {time: number; value: number}[][] = []
  let run: (typeof runs)[number] | undefined
  for (let index = 0; index < rows.length; index += every) {
    const row = rows[index]!
    const value = row[column]
    if (value === null) {
      run = undefined
      continue
    }
    if (!run) {
      run = []
      runs.push(run)
    }
    run.push({time: row.time, value})
  }
  return runs
}

function SeriesChart({rows, time, stage, mode}: {rows: TieRow[]; time: number; stage: Stage; mode: TieMode}) {
  const {chart, series} = stages[stage]
  const lines = series.map(line => ({...line, runs: seriesRuns(rows, line)}))
  const values = lines.flatMap(line => line.runs.flatMap(run => run.map(point => point.value)))
  const low = Math.min(0, ...values)
  const high = Math.max(1, ...values)
  const roughStep = (high - low) / 4
  const scale = 10 ** Math.floor(Math.log10(roughStep))
  const step = ([1, 2, 2.5, 5, 10].find(factor => factor * scale >= roughStep) ?? 10) * scale
  const min = Math.floor(low / step) * step
  const max = Math.ceil(high / step) * step
  const ticks = Array.from({length: Math.round((max - min) / step) + 1}, (_, index) => max - index * step)
  const w = 560
  const h = 190
  const x = (hour: number) => 4 + (w - 8) * hour / 20
  const y = (value: number) => 10 + (h - 20) * (max - value) / (max - min)
  const gapEnd = Math.min(18, time)
  const showGap = mode === 'gap' && time >= 16
  const yLabel = (value: number) => fmtV(Math.abs(value) < 1e-8 ? 0 : value, Number.isInteger(value) ? 0 : step < .5 ? 2 : 1)
  return <section className="tie-panel tie-chart">
    <div className="tie-panel-head">
      <h4>{chart}</h4>
      <span>mm LOS · hasta {time} h</span>
    </div>
    <div className="tie-plot" role="img" aria-label={`${chart}, en milímetros LOS desde el inicio hasta ${time} horas. ${series.map(line => line.label).join(', ')}.${showGap ? ' Interrupción de apoyos desde 16 h hasta antes de 18 h.' : ''}${mode === 'off' ? ' Apoyos desactivados.' : ''}`}>
      <div className="tie-axis-y" aria-hidden="true">
        {ticks.map(tick => <span key={tick} style={{top: `${100 * y(tick) / h}%`}}>{yLabel(tick)}</span>)}
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
        {time < 20 && <rect x={x(time)} y="0" width={x(20) - x(time)} height={h} className="tie-future"/>}
        {showGap && <rect x={x(16)} y="0" width={Math.max(1, x(gapEnd) - x(16))} height={h} className="tie-gap"/>}
        {ticks.map(tick => <line key={tick} x1={x(0)} x2={x(20)} y1={y(tick)} y2={y(tick)} className={Math.abs(tick) < 1e-8 ? 'tie-zero' : 'tie-guide'} vectorEffect="non-scaling-stroke"/>)}
        {timeTicks.map(hour => <line key={hour} x1={x(hour)} x2={x(hour)} y1="0" y2={h} className="tie-guide" vectorEffect="non-scaling-stroke"/>)}
        <line x1={x(time)} x2={x(time)} y1="0" y2={h} className="tie-cursor" vectorEffect="non-scaling-stroke"/>
        {lines.map(line => <g key={line.column} className={`tie-ink-${line.color}`} data-series={line.column}>
          {line.runs.map(run => <g key={run[0]!.time}>
            {run.length > 1 && <polyline points={run.map(point => `${x(point.time)},${y(point.value)}`).join(' ')} fill="none" stroke="currentColor" strokeWidth={line.dashed ? 1.6 : 2} strokeDasharray={line.dashed ? '5 4' : undefined} strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>}
            {(run.length === 1 || line.every > 1) && run.map(point => <circle key={point.time} cx={x(point.time)} cy={y(point.value)} r="2" fill="currentColor"/>)}
          </g>)}
          {rows[rows.length - 1]![line.column] !== null && <circle cx={x(time)} cy={y(rows[rows.length - 1]![line.column]!)} r="3.6" fill="currentColor" className="tie-cut-point" vectorEffect="non-scaling-stroke"/>}
        </g>)}
      </svg>
      <div className="tie-axis-x" aria-hidden="true">
        {timeTicks.map(hour => <span key={hour} style={{left: `${100 * x(hour) / w}%`}}>{hour} h</span>)}
      </div>
    </div>
    <ul className="tie-legend">
      {series.map(line => <li key={line.column}><i className={`tie-ink-${line.color}${line.dashed ? ' tie-dashed' : ''}`}/>{line.label}</li>)}
      {showGap && <li><i className="tie-legend-gap"/>Corte de apoyos</li>}
    </ul>
  </section>
}

function WitnessMap({available}: {available: boolean}) {
  const x = (east: number) => 57 + (east - 160) * 2.25
  const y = (north: number) => 169 - (north - 100) * 2.25
  const perimeter = [0, 2, 4, 1, 3].map(index => {
    const [east, north] = sites[index]!
    return `${x(east)},${y(north)}`
  }).join(' ')
  return <aside className="tie-panel tie-side">
    <div className="tie-panel-head"><h4>Geometría del amarre</h4><span>Plano E–N · m</span></div>
    <svg className="tie-diagram" viewBox="0 0 298 202" role="img" aria-label="Cinco referencias R1 a R5 del bloque. Los testigos inmóviles están al oeste, al este y al norte.">
      {[160, 180, 200, 220, 240].map(east => <line key={east} x1={x(east)} x2={x(east)} y1="23" y2="187" className="tie-guide"/>)}
      {[100, 120, 140, 160].map(north => <line key={north} x1="37" x2="261" y1={y(north)} y2={y(north)} className="tie-guide"/>)}
      <path d="M26 52V34m-4 5 4-5 4 5" className="tie-zero" fill="none"/>
      <text x="26" y="28" textAnchor="middle">N</text>
      <polygon points={perimeter} className="tie-block"/>
      {sites.map(([east, north], index) => <g key={index}>
        <circle cx={x(east)} cy={y(north)} r="4" fill="var(--tie-accent)"/>
        <text x={x(east) + (index === 0 || index === 2 ? -9 : 9)} y={y(north) + 4} textAnchor={index === 0 || index === 2 ? 'end' : 'start'}>R{index + 1}</text>
      </g>)}
      {witnesses.map(([east, north], index) => <g key={index} className={available ? 'tie-witness' : 'tie-witness tie-unavailable'}>
        <rect x={x(east) - 4} y={y(north) - 4} width="8" height="8" rx="1" transform={`rotate(45 ${x(east)} ${y(north)})`}/>
        <text x={x(east)} y={y(north) - 11} textAnchor="middle">T{index + 1}</text>
      </g>)}
    </svg>
    <ul className="tie-map-key">
      <li><i className="tie-map-block"/>Bloque R1–R5</li>
      <li><i className={available ? 'tie-map-witness' : 'tie-map-witness tie-unavailable'}/>Testigos {available ? 'disponibles' : 'sin lectura'}</li>
    </ul>
    <p className="tie-method">Estimación LOS = mediana del bloque − mediana de los testigos.</p>
  </aside>
}

function PrismDiagram({value}: {value: number | null}) {
  return <aside className="tie-panel tie-side">
    <div className="tie-panel-head"><h4>Enlace de medición</h4><span>Esquema LOS</span></div>
    <svg className="tie-diagram tie-prism-diagram" viewBox="0 0 298 145" role="img" aria-label="Base estable y prisma en el bloque, alineados con la línea de visión. Distancia inicial de 500 metros.">
      <path d="M20 86h258" className="tie-guide" strokeDasharray="3 5"/>
      <path d="M43 80l-8 13h16z" fill="var(--tie-reference)"/>
      <path d="M43 84h207" className={value === null ? 'tie-beam tie-unavailable' : 'tie-beam'} strokeDasharray="5 4"/>
      <path d="M229 84h18m-4-4 4 4-4 4" className="tie-beam" fill="none"/>
      <path d="M253 74l10 10-10 10-10-10z" className="tie-prism-symbol"/>
      <path d="M43 63v-7h210v7" className="tie-zero" fill="none"/>
      <text x="148" y="48" textAnchor="middle">500 m de base</text>
      <text x="43" y="113" textAnchor="middle">Base estable</text>
      <text x="253" y="113" textAnchor="middle">Prisma</text>
    </svg>
    <div className="tie-readout"><span>Distancia al corte</span><strong>{value === null ? '—' : `${distance.format(500 + value / 1000)} m`}</strong></div>
    <p className="tie-method">Una lectura cada 15 min. Ruido de distancia σ = 0,4 mm.</p>
  </aside>
}

function GnssDiagram({row}: {row: TieRow}) {
  const {e, n, u, gnss} = row
  const extent = Math.max(1, Math.abs(e ?? 0), Math.abs(n ?? 0), Math.abs(gnss ?? 0))
  const size = 56 / extent
  const x = (east: number) => 140 + east * size
  const y = (north: number) => 82 - north * size
  return <aside className="tie-panel tie-side">
    <div className="tie-panel-head"><h4>Vector del bloque</h4><span>Plano E–N · mm</span></div>
    <svg className="tie-diagram tie-gnss-diagram" viewBox="0 0 280 166" role="img" aria-label={`Proyección del vector GNSS sobre la LOS horizontal. Este ${mm(e)}, Norte ${mm(n)}, Arriba ${mm(u)}.`}>
      <circle cx="140" cy="82" r="58" className="tie-guide" fill="none"/>
      <circle cx="140" cy="82" r="29" className="tie-guide" fill="none"/>
      <path d="M60 82h162M140 155V11" className="tie-zero" fill="none"/>
      <text x="227" y="86">E</text>
      <text x="150" y="16">N</text>
      <line x1="95" y1="142" x2="185" y2="22" className="tie-beam" strokeDasharray="4 4"/>
      <text x="191" y="25">+LOS</text>
      {e !== null && n !== null && gnss !== null && <>
        <line x1={x(e)} y1={y(n)} x2={x(.6 * gnss)} y2={y(.8 * gnss)} className="tie-zero" strokeDasharray="3 3"/>
        <line x1="140" y1="82" x2={x(e)} y2={y(n)} className="tie-beam" strokeWidth="2.5"/>
        <circle cx={x(e)} cy={y(n)} r="4.1" fill="var(--tie-accent)"/>
        <circle cx={x(.6 * gnss)} cy={y(.8 * gnss)} r="3.5" fill="var(--tie-surface)" className="tie-beam"/>
      </>}
    </svg>
    <dl className="tie-enu">
      {([['Este', e], ['Norte', n], ['Arriba', u]] as const).map(([name, value]) =>
        <div key={name}><dt>{name}</dt><dd>{mm(value)}</dd></div>)}
    </dl>
    <p className="tie-method">LOS = 0,6 × Este + 0,8 × Norte. Muestreo cada 30 min.</p>
  </aside>
}

function FusionDetails({row}: {row: TieRow}) {
  const prismPrecision = row.prism === null ? 0 : 1 / .4 ** 2
  const gnssPrecision = row.gnss === null ? 0 : 1
  const total = prismPrecision + gnssPrecision
  const shares = [
    {label: 'Prisma', precision: prismPrecision, value: row.prism},
    {label: 'GNSS', precision: gnssPrecision, value: row.gnss},
  ]
  return <aside className="tie-panel tie-side">
    <div className="tie-panel-head"><h4>Pesos de la fusión</h4><span>Al corte</span></div>
    <ul className="tie-weights">
      {shares.map(({label, precision, value}) => {
        const weight = total ? 100 * precision / total : 0
        return <li key={label}>
          <div><strong>{label}</strong><span>{value === null ? 'Sin lectura' : mm(value)}</span><b>{total ? `${fmtV(weight, 1)} %` : '—'}</b></div>
          <div className="tie-meter" aria-hidden="true"><i style={{width: `${weight}%`}}/></div>
        </li>
      })}
    </ul>
    <p className="tie-method">Pesos por varianza inversa de las lecturas disponibles en el mismo instante.</p>
    <div className="tie-check"><span>Coherencia con testigos</span>
      <strong data-flag={String(row.flag)}>{row.flag === null ? 'Sin evaluación' : row.flag ? 'Movimiento corroborado' : 'Criterio no cumplido'}</strong>
    </div>
    <p className="tie-method">Se exige |fusión| &gt; 1,5 mm y |residuo| ≤ 1 mm.</p>
  </aside>
}

function metrics(stage: Stage, row: TieRow): [string, string][] {
  switch (stage) {
    case 40: return [['Bloque simulado', mm(row.motion)], ['Estimación con testigos', mm(row.external)], ['Testigos al corte', row.external === null ? '0 de 3' : '3 de 3']]
    case 41: return [['Bloque simulado', mm(row.motion)], ['Cambio de distancia', mm(row.prism)], ['Intervalo del prisma', '15 min']]
    case 42: return [['Bloque simulado', mm(row.motion)], ['Proyección GNSS', mm(row.gnss)], ['Intervalo del GNSS', '30 min']]
    case 43: return [['Fusión LOS', mm(row.fused)], ['Residuo frente a testigos', mm(row.residual)], ['Radar corregido', mm(row.corrected)]]
  }
}

export function TieView({stage, save}: {stage: number; save: SaveFile}) {
  const [time, setTime] = useState(20)
  const [speed, setSpeed] = useState(.5)
  const [mode, setMode] = useState<TieMode>('full')
  const rows = useMemo(() => tie(seed, speed, mode, sigma), [speed, mode])
  const end = Math.round(12 * time)
  const row = rows[end]!
  const visible = rows.slice(0, end + 1)
  if (stage !== 40 && stage !== 41 && stage !== 42 && stage !== 43) return null
  const {title, description} = stages[stage]
  return <div className="tie-view" data-stage={stage}>
    <div className="tie-header">
      <div><h3>{title}</h3><p>{description}</p></div>
      <button className="btn-compact tie-download" type="button" title={`Serie de 0 a ${time} h`} onClick={() => csvV(save, `multisensor-${stage}-${time}h`, visible.map(reading => ({...reading, seed, speed, mode, cut_h: time, sigma_mm: sigma})))}>Exportar CSV</button>
    </div>
    <div className="tie-controls">
      <label htmlFor="tie-time">Hora de corte
        <select id="tie-time" value={time} onChange={event => setTime(Number(event.target.value))}>
          {times.map(hour => <option key={hour} value={hour}>{hour} h</option>)}
        </select>
      </label>
      <label htmlFor="tie-speed">Velocidad del bloque
        <select id="tie-speed" value={speed} onChange={event => setSpeed(Number(event.target.value))}>
          {speeds.map(rate => <option key={rate} value={rate}>{rate === .5 ? '+' : ''}{fmtV(rate, 1).replace('-', '−')} mm/hr</option>)}
        </select>
      </label>
      <label htmlFor="tie-mode">Disponibilidad
        <select id="tie-mode" value={mode} onChange={event => setMode(event.target.value as TieMode)}>
          {(Object.keys(modes) as TieMode[]).map(key => <option key={key} value={key}>{modes[key]}</option>)}
        </select>
      </label>
    </div>
    <dl className="tie-metrics" aria-label={`Lecturas al corte de ${time} h`} aria-live="polite">
      {metrics(stage, row).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
    <div className="tie-content">
      <SeriesChart rows={visible} time={time} stage={stage} mode={mode}/>
      {stage === 40 ? <WitnessMap available={row.external !== null}/> :
        stage === 41 ? <PrismDiagram value={row.prism}/> :
        stage === 42 ? <GnssDiagram row={row}/> :
        <FusionDetails row={row}/>}
    </div>
  </div>
}
