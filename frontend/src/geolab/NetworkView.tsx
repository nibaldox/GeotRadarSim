import {useMemo, useState} from 'react'
import type {AirProps} from './AirView'
import {sites} from './airScene'
import {network, sectorIds} from './network'
import {csvV, fmtV} from './VoightView'
import './NetworkView.css'

const scenario = {seed: 25, sigma: .5, length: 60, tau: 4}
const cuts = [8, 12, 16, 20]
const titles: Record<number, string> = {
  35: 'Separación de la red',
  36: 'Consenso por sectores',
  37: 'Corrección espacial IDW',
  38: 'Sensibilidad por sector',
}
const sectorColors = ['#6bcce4', '#dda9f4', '#f2bd75']
const turquoise = '#69dcbe'
const orange = '#f2a96f'
const muted = '#aebbd0'
const mm = (value: number | null) => value === null ? '—' : `${fmtV(value)} mm`

type Row = ReturnType<typeof network>['rows'][number]
type Sample = Row & {truth: number; air: number | null; error: number | null}
type Line = {
  name: string
  color: string
  value: (sample: Sample) => number | null
  dash?: string
}

const globalMedian: Line = {name: 'Mediana global', color: muted, value: r => r.median, dash: '5 5'}
const bySector: Line = {name: 'Mediana por sectores', color: turquoise, value: r => r.sector}
const idw: Line = {name: 'IDW sectorial', color: turquoise, value: r => r.idw}
const evaluation: Line = {name: 'Atmósfera simulada', color: '#b7a7ef', value: r => r.air, dash: '3 4'}
const diagnosticLines: Line[] = [
  {name: 'Brecha entre grupos', color: orange, value: r => r.gap},
  {name: 'Error LOS con mediana', color: turquoise, value: r => r.error},
  {name: 'Umbral de brecha', color: muted, value: () => 1, dash: '5 5'},
]

function ranges(samples: Sample[], valid: (sample: Sample) => boolean) {
  const runs: Sample[][] = []
  let current: Sample[] | undefined
  for (const sample of samples) {
    if (!valid(sample)) {
      current = undefined
      continue
    }
    if (!current) {
      current = []
      runs.push(current)
    }
    current.push(sample)
  }
  return runs
}

function NetworkChart({samples, stage, time}: {samples: Sample[]; stage: number; time: number}) {
  const lines = stage === 35 ? diagnosticLines : [globalMedian, evaluation, stage === 36 ? bySector : idw]
  const band = stage === 38
  const values = samples.flatMap(sample => [
    ...lines.map(line => line.value(sample)),
    ...(band ? [sample.low, sample.high] : []),
  ]).filter((value): value is number => value !== null)
  const min = Math.min(0, ...values)
  const max = Math.max(1, ...values)
  const roughStep = (max - min) / 4
  const scale = 10 ** Math.floor(Math.log10(roughStep))
  const step = ([1, 2, 2.5, 5, 10].find(n => n * scale >= roughStep) ?? 10) * scale
  const lo = Math.floor(min / step) * step
  const hi = Math.ceil(max / step) * step
  const ticks = Array.from({length: Math.round((hi - lo) / step) + 1}, (_, index) => hi - index * step)
  const x = (t: number) => 600 * t / time
  const y = (value: number) => 8 + 154 * (hi - value) / (hi - lo)
  const points = (run: Sample[], value: (row: Sample) => number | null) => run.map(r => `${x(r.time)},${y(value(r)!)}`).join(' ')
  const splitRuns = ranges(samples, r => r.split)
  const bandRuns = band ? ranges(samples, r => r.low !== null && r.high !== null) : []
  const heading = stage === 35 ? 'Diagnóstico temporal' : 'Estimación atmosférica'
  return <article className="net-card net-chart">
    <div className="net-card-heading">
      <h4>{heading}</h4><span>mm LOS · hasta {time} h</span>
    </div>
    <div className="net-plot" role="img" aria-label={`${heading} en milímetros LOS desde 0 hasta ${time} horas. ${lines.map(l => l.name).join(', ')}.${band ? ' Incluye envolvente sectorial.' : ''}${splitRuns.length ? ' La zona sombreada indica separación persistente.' : ''}`}>
      <div className="net-axis-y" aria-hidden="true">
        {ticks.map(tick => <span key={tick} style={{top: `${100 * y(tick) / 170}%`}}>{fmtV(tick, Number.isInteger(tick) ? 0 : step < .5 ? 2 : 1)}</span>)}
      </div>
      <svg className="net-plot-svg" viewBox="0 0 600 170" preserveAspectRatio="none" aria-hidden="true">
        {splitRuns.map(run => {
          const first = run[0]!
          const last = run[run.length - 1]!
          const sampleWidth = x(samples[1]!.time - samples[0]!.time)
          const start = Math.max(0, x(first.time) - sampleWidth / 2)
          const end = Math.min(600, x(last.time) + sampleWidth / 2)
          return <rect key={first.time} x={start} y="0" width={end - start} height="170" className="net-split-fill"/>
        })}
        {ticks.map(tick => <line key={tick} x1="0" x2="600" y1={y(tick)} y2={y(tick)} className="net-guide" vectorEffect="non-scaling-stroke"/>)}
        {bandRuns.map(run => <polygon key={run[0]!.time} className="net-band-fill" points={`${points(run, r => r.high)} ${points([...run].reverse(), r => r.low)}`}/>)}
        {lines.map(line => <g key={line.name}>
          {ranges(samples, r => line.value(r) !== null).map(run => run.length === 1
            ? <circle key={run[0]!.time} cx={x(run[0]!.time)} cy={y(line.value(run[0]!)!)} r="2" fill={line.color}/>
            : <polyline key={run[0]!.time} points={points(run, line.value)} fill="none" stroke={line.color} strokeWidth="2" strokeDasharray={line.dash} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>)}
        </g>)}
        <line x1="598" x2="598" y1="0" y2="170" className="net-cut-line" vectorEffect="non-scaling-stroke"/>
      </svg>
      <div className="net-axis-x" aria-hidden="true">
        {[0, .25, .5, .75, 1].map(fraction => <span key={fraction}>{time * fraction} h</span>)}
      </div>
    </div>
    <ul className="net-legend">
      {lines.map(line => <li key={line.name}><span className={line.dash ? 'net-legend-dash' : 'net-legend-line'} style={{color: line.color}}/>{line.name}</li>)}
      {band && <li><span className="net-legend-band"/>Envolvente sectorial</li>}
      {splitRuns.length > 0 && <li><span className="net-legend-split"/>Separación persistente</li>}
    </ul>
  </article>
}

function SectorMap({mask}: {mask: number}) {
  const map = ([east, north]: readonly [number, number]): [number, number] => [117 + 2.8 * (east - 200), 88 - 2.8 * (north - 120)]
  const [targetX, targetY] = map([200, 120])
  return <svg className="net-map" viewBox="0 0 234 170" role="img" aria-label="Ubicación de las referencias por sector y el objetivo, con el norte arriba.">
    {[-20, 0, 20].map(offset => <g key={offset}>
      <path d={`M${117 + 2.8 * offset} 12V160 M18 ${88 + 2.8 * offset}H215`} className="net-guide" fill="none"/>
    </g>)}
    <path d="M18 34V17m-4 5 4-5 4 5" className="net-north" fill="none"/>
    <text x="18" y="12" textAnchor="middle">N</text>
    {sectorIds.map((sector, index) => sector.map(ref => {
      const [x, y] = map(sites[ref]!)
      const active = !!(mask & (1 << ref))
      const color = active ? sectorColors[index] : muted
      return <g key={ref} opacity={active ? 1 : .48}>
        <line x1={targetX} y1={targetY} x2={x} y2={y} stroke={color} strokeWidth="1.4" strokeDasharray={active ? '3 4' : '1 6'}/>
        <circle cx={x} cy={y} r="6" fill={active ? color : 'none'} stroke={color} strokeWidth="1.5"/>
        <text x={x - 10} y={y + 4} textAnchor="end">R{ref + 1}</text>
      </g>
    }))}
    <rect x={targetX - 4} y={targetY - 4} width="8" height="8" transform={`rotate(45 ${targetX} ${targetY})`} fill="#fff"/>
    <text x={targetX + 10} y={targetY + 17}>Objetivo</text>
  </svg>
}

function NetworkDetails({stage, sample, mask}: {stage: number; sample: Sample; mask: number}) {
  if (stage === 35) return <aside className="net-card net-detail">
    <div className="net-card-heading"><h4>Grupos de la mayor brecha</h4></div>
    <strong className="net-groups">{sample.groups ? sample.groups.replace(/,/g, ', ') : 'Sin partición evaluable'}</strong>
    <p>El diagnóstico exige al menos dos referencias por grupo y una brecha mayor que 1 mm durante tres pasos consecutivos.</p>
    <p>El estado sigue la persistencia de cada partición. La estabilidad de ambos grupos queda indeterminada.</p>
  </aside>

  if (stage === 37) return <aside className="net-card net-detail">
    <div className="net-card-heading"><h4>Geometría de la red</h4><span>Plano E–N</span></div>
    <SectorMap mask={mask}/>
    <ul className="net-sector-legend" aria-label="Sectores de las referencias">
      {sectorIds.map((refs, index) => <li key={index} style={{color: sectorColors[index]}}>S{index + 1} · {refs.map(ref => `R${ref + 1}`).join(' + ')}</li>)}
    </ul>
    <p>Peso 1/d² dentro de cada sector. Cada sector aporta un tercio del estimador.</p>
  </aside>

  if (stage === 38) return <aside className="net-card net-detail">
    <div className="net-card-heading"><h4>Lectura de la envolvente</h4></div>
    <ol className="net-steps">
      <li>Calcula el IDW con los tres sectores.</li>
      <li>Repite el cálculo omitiendo S1, S2 y S3 por turno.</li>
      <li>Toma el mínimo y máximo entre los cuatro resultados.</li>
    </ol>
    <p>La amplitud mide sensibilidad a la cobertura sectorial. La envolvente es determinista y carece de significado probabilístico.</p>
  </aside>

  return <aside className="net-card net-detail">
    <div className="net-card-heading"><h4>Medianas de sector</h4><span>Al corte</span></div>
    <ul className="net-sector-list">
      {sectorIds.map((refs, index) => <li key={index}>
        <span className="net-sector-code" style={{color: sectorColors[index]}}>S{index + 1}</span>
        <span>{refs.map(ref => `R${ref + 1}`).join(' + ')}</span>
        <strong>{mm(sample.sectors[index] ?? null)}</strong>
      </li>)}
    </ul>
    <p>La corrección toma la mediana de las tres medianas sectoriales. Cada sector requiere al menos una referencia disponible.</p>
  </aside>
}

export function NetworkView({save, stage}: AirProps & {stage: number}) {
  return <NetworkPanel key={stage} save={save} stage={stage}/>
}

function NetworkPanel({save, stage}: Pick<AirProps, 'save'> & {stage: number}) {
  const [moving, setMoving] = useState(stage === 35 ? 3 : 1)
  const [time, setTime] = useState(20)
  const [mask, setMask] = useState(31)
  const samples = useMemo(() => {
    const {rows, truth} = network({...scenario, time}, moving, mask)
    return rows.map((row, index) => {
      const displacement = truth[index]!
      const air = row.raw === null ? null : row.raw - displacement
      return {...row, truth: displacement, air, error: row.median === null || air === null ? null : air - row.median}
    })
  }, [mask, moving, time])
  const last = samples[samples.length - 1]!
  const active = sites.filter((_, index) => mask & (1 << index)).length
  const activeSectors = sectorIds.filter(group => group.some(ref => mask & (1 << ref))).length
  const estimate = stage === 36 ? last.sector : last.idw
  const splitLabel = active < 4 ? 'Separación no evaluable' : 'Sin separación persistente'
  const label = last.split ? 'Separación persistente'
    : stage >= 36 && activeSectors < 3 ? 'Cobertura sectorial incompleta' : splitLabel
  const status = last.split || active < 4 || activeSectors < 3
  const movementLabel = moving === 0 ? 'Escenario con referencias inmóviles.'
    : moving === 1 ? 'R1 comienza a moverse después de 8 h.'
    : `R1 a R${moving} comienzan a moverse después de 8 h.`
  const detail = stage === 35 ? movementLabel
    : last.split ? 'Corrección sectorial suspendida por desacuerdo persistente entre referencias.'
    : activeSectors < 3 ? 'La corrección requiere observaciones en los tres sectores.'
    : 'Correcciones atmosféricas estimadas en milímetros LOS.'
  const kpis = stage === 35 ? [
    ['Brecha al corte', mm(last.gap)], ['Mediana global', mm(last.median)],
    ['Error LOS con mediana', mm(last.error)], ['Atmósfera simulada', mm(last.air)],
  ] : stage === 38 ? [
    ['IDW con tres sectores', mm(last.idw)], ['Límite inferior', mm(last.low)],
    ['Límite superior', mm(last.high)], ['Amplitud', mm(last.low === null || last.high === null ? null : last.high - last.low)],
  ] : [
    [stage === 36 ? 'Mediana por sectores' : 'IDW sectorial', mm(estimate)],
    ['Mediana global', mm(last.median)], ['Sectores disponibles', `${activeSectors} / 3`],
    ['Error LOS corregido', mm(estimate === null || last.air === null ? null : last.air - estimate)],
  ]

  const exportCsv = () => csvV(save, `red-${stage}-${time}h`, samples.map(row => ({
    time_h: row.time,
    cut_h: time,
    seed: scenario.seed,
    sigma_mm: scenario.sigma,
    length_m: scenario.length,
    tau_h: scenario.tau,
    moving_refs: moving,
    mask,
    raw_los_mm: row.raw,
    simulated_displacement_mm: row.truth,
    simulated_air_mm: row.air,
    median_air_mm: row.median,
    median_corrected_los_mm: row.raw === null || row.median === null ? null : row.raw - row.median,
    median_los_error_mm: row.error,
    gap_mm: row.gap,
    persistent_split: row.split,
    group_partition: row.groups,
    ...(stage >= 36 ? {
      sector_1_air_mm: row.sectors[0],
      sector_2_air_mm: row.sectors[1],
      sector_3_air_mm: row.sectors[2],
      sector_median_air_mm: row.sector,
      sector_corrected_los_mm: row.raw === null || row.sector === null ? null : row.raw - row.sector,
      sector_los_error_mm: row.air === null || row.sector === null ? null : row.air - row.sector,
    } : {}),
    ...(stage >= 37 ? {
      idw_air_mm: row.idw,
      idw_corrected_los_mm: row.raw === null || row.idw === null ? null : row.raw - row.idw,
      idw_los_error_mm: row.air === null || row.idw === null ? null : row.air - row.idw,
    } : {}),
    ...(stage === 38 ? {sensitivity_low_air_mm: row.low, sensitivity_high_air_mm: row.high} : {}),
  })))

  return <section className="net-panel">
    <header className="net-header">
      <h3>{titles[stage]}</h3>
      <button type="button" className="btn-compact" onClick={exportCsv}>Exportar CSV</button>
    </header>

    <div className="net-controls">
      <label>Referencias móviles
        <select value={moving} onChange={event => setMoving(Number(event.target.value))}>
          {[0, 1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value} de 5</option>)}
        </select>
      </label>
      <label>Corte temporal
        <select value={time} onChange={event => setTime(Number(event.target.value))}>
          {cuts.map(value => <option key={value} value={value}>{value} h</option>)}
        </select>
      </label>
      {stage >= 36 && <fieldset className="net-mask">
        <legend>Referencias disponibles</legend>
        <div>
          {sites.map((_, index) => <label key={index} className="net-ref">
            <input type="checkbox" checked={!!(mask & (1 << index))} onChange={() => setMask(previous => previous ^ (1 << index))}/>
            <span>R{index + 1}</span>
          </label>)}
        </div>
      </fieldset>}
    </div>

    <div className="net-status" data-level={status ? 'attention' : 'normal'} role="status">
      <strong>{label}</strong><span>{detail}</span>
    </div>
    <dl className="net-kpis" aria-label={`Resultados al corte de ${time} horas`}>
      {kpis.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
    <div className="net-content">
      <NetworkChart samples={samples} stage={stage} time={time}/>
      <NetworkDetails stage={stage} sample={last} mask={mask}/>
    </div>
    <p className="net-footnote">
      {stage === 35
        ? 'El error LOS es el desplazamiento corregido con la mediana menos el desplazamiento simulado. Equivale a restar la mediana de la atmósfera simulada.'
        : 'El desplazamiento corregido se obtiene restando la estimación atmosférica al LOS observado. El error LOS resta el desplazamiento simulado al corregido.'}
    </p>
  </section>
}
