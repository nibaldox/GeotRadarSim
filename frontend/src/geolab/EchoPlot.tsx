import { useId, type ReactNode } from 'react'
import type { Bench } from './bench'
import type { EchoConfig, EchoRow } from './echo'
import type { Zone } from './pitBlock'
import './EchoPlot.css'

type Props = { stage: number; rows: EchoRow[]; selected: number; cfg: EchoConfig; b: Bench; z: Zone }
type Sample = { x: number; y: number | null }
type Trace = { label: string; color: string; data: Sample[]; dashed?: boolean; value?: string }
type KeyItem = Omit<Trace, 'data'>
type Limits = readonly [number, number]

const L = 62
const R = 397
const T = 34
const B = 187
const mint = '#8ce7d4'
const sky = '#a2ceff'
const gold = '#ffd18a'
const pink = '#eab8f7'
const gray = '#94a9b9'
const format = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2 })
const n = (value: number) => format.format(Math.abs(value) < .000001 ? 0 : value)
const measure = (value: number | null | undefined, unit = '') => value == null ? '—' : `${n(value)}${unit ? ' ' + unit : ''}`
const scale = (v: number, [min, max]: Limits, a: number, b: number) => a + (b - a) * (v - min) / (max - min)
const last = <T,>(items: readonly T[]) => items[items.length - 1]
const ticks = ([min, max]: Limits) => [min, (3 * min + max) / 4, (min + max) / 2, (min + 3 * max) / 4, max]

function Legend({ items }: { items: KeyItem[] }) {
  return <ul className="echo-plot__legend">{items.map(({ label, color, dashed, value }) => <li key={label}>
    <i aria-hidden="true" className={dashed ? 'is-dashed' : undefined} style={dashed ? { color } : { backgroundColor: color }}/>
    <span>{label}</span>{value !== undefined && <strong>{value}</strong>}
  </li>)}</ul>
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="echo-plot__empty" role="status">{children}</p>
}

function domain(values: number[], floor = 1): Limits {
  const extent = Math.max(floor, ...values.map(Math.abs))
  const magnitude = 10 ** Math.floor(Math.log10(extent))
  const bound = Math.ceil(extent / magnitude) * magnitude
  return [-bound, bound]
}

function path(data: Sample[], x: (v: number) => number, y: (v: number) => number) {
  let connected = false
  return data.map(point => {
    if (point.y === null || !Number.isFinite(point.y)) {
      connected = false
      return ''
    }
    const segment = `${connected ? 'L' : 'M'}${x(point.x)} ${y(point.y)}`
    connected = true
    return segment
  }).join('')
}

function Chart({ traces, xRange, yRange, xTitle, yTitle, cursor, bands = [], yTicks = ticks(yRange), yTickFormat = n, scatter = false }: {
  traces: Trace[]
  xRange: Limits
  yRange: Limits
  xTitle: string
  yTitle: string
  cursor?: number
  bands?: { from: number; to: number; color: string }[]
  yTickFormat?: (value: number) => string
  yTicks?: number[]
  scatter?: boolean
}) {
  const x = (value: number) => scale(value, xRange, L, R)
  const y = (value: number) => scale(value, yRange, B, T)
  return <>
    <svg viewBox="0 0 420 238" role="img" aria-label={`${yTitle} según ${xTitle}. ${traces.map(trace => trace.label).join(', ')}`}>
      <rect x={L} y={T} width={R - L} height={B - T} className="echo-plot__panel" rx="4" />
      {bands.map(({ from, to, color }, i) => {
        const left = Math.max(L, x(from))
        const right = Math.min(R, x(to))
        return left < right && <rect key={i} x={left} y={T} width={right - left} height={B - T} fill={color} opacity=".13" />
      })}
      {ticks(xRange).map(tick => <g key={tick}>
        <line x1={x(tick)} x2={x(tick)} y1={T} y2={B} className={tick === 0 ? 'echo-plot__baseline' : 'echo-plot__grid'} />
        <text x={x(tick)} y={B + 20} textAnchor="middle" className="echo-plot__tick">{n(tick)}</text>
      </g>)}
      {yTicks.map(tick => <g key={tick}>
        <line x1={L} x2={R} y1={y(tick)} y2={y(tick)} className={tick === 0 ? 'echo-plot__baseline' : 'echo-plot__grid'} />
        <text x={L - 7} y={y(tick) + 4} textAnchor="end" className="echo-plot__tick">{yTickFormat(tick)}</text>
      </g>)}
      {cursor !== undefined && <line x1={x(cursor)} x2={x(cursor)} y1={T} y2={B} className="echo-plot__guide" stroke="#d7e9f4"/>}
      {traces.map(trace => <g key={trace.label}>
        {(!scatter || trace.dashed) && <path d={path(trace.data, x, y)} className="echo-plot__line" stroke={trace.color} strokeDasharray={trace.dashed ? '6 5' : undefined}/>}
        {trace.data.map((point, i) => {
          const left = trace.data[i - 1]?.y
          const right = trace.data[i + 1]?.y
          const isolated = left == null && right == null
          if (point.y === null || (scatter ? trace.dashed : point.x !== cursor && !isolated)) return null
          return <circle key={i} cx={x(point.x)} cy={y(point.y)} r={point.x === cursor && !scatter ? 4.3 : 3}
            fill={trace.color} className="echo-plot__node">
            <title>{`${trace.label} · ${n(point.x)} / ${n(point.y)}`}</title>
          </circle>
        })}
      </g>)}
      <text className="echo-plot__label" x={L} y="22">{yTitle}</text>
      <text className="echo-plot__label" x={(L + R) / 2} y="229" textAnchor="middle">{xTitle}</text>
    </svg>
    <Legend items={traces}/>
  </>
}

const stages: Record<number, string> = {
  116: 'Dispersores en planta',
  117: 'Trayectoria del dispersor',
  118: 'Fase principal del eco',
  119: 'Ambigüedad del incremento',
  120: 'Coherencia del dispersor',
  121: 'Decorrelación de la escena',
  122: 'Eco en el plano I/Q',
  123: 'Barrido por sectores',
  124: 'Incremento verdadero y medido',
  125: 'Composición de las observaciones',
}

const states: Record<Exclude<EchoRow['status'], 'out'>, KeyItem> = {
  ok: { label: 'Medición válida', color: mint },
  reference: { label: 'Referencia', color: sky },
  low: { label: 'Coherencia baja', color: gold },
  shadow: { label: 'Sin eco', color: gray },
  gap: { label: 'Tras un hueco', color: pink },
}

const collapse = [{ from: 30, to: 60, color: '#e29286' }]
const tag = (id: number) => '#' + String(id + 1).padStart(2, '0')
const observationState = (row: EchoRow) => row.status === 'out' ? 'shadow' : row.status

function makeTrace(rows: EchoRow[], key: keyof Pick<EchoRow, 'phase' | 'wrapped' | 'trueStep' | 'measuredMm' | 'coherence'>,
  color: string, label: string, unit: string): Trace {
  return { color, label, value: measure(last(rows)?.[key], unit), data: rows.map(row => ({ x: row.time, y: row[key] })) }
}

function byScan(rows: EchoRow[]) {
  const scans = new Map<number, EchoRow[]>()
  for (const row of rows) {
    const previous = scans.get(row.scan)
    if (previous) previous.push(row)
    else scans.set(row.scan, [row])
  }
  return [...scans.entries()]
}

function timeRange(time: number): Limits {
  return [0, time < 30 ? 30 : 60]
}

function Plan({ rows, trail, selected, b, z }: Pick<Props, 'rows' | 'selected' | 'b' | 'z'> & { trail?: EchoRow[] }) {
  const clip = useId()
  const originX = b.bounds.min_x
  const originY = b.bounds.min_y
  const coordinates = [...rows, ...(trail ?? [])].map(row => [row.x, row.y])
  const points = (trail ? coordinates : [...coordinates, ...z.polygon]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
  if (points.length === 0) return <Empty>Sin posiciones disponibles.</Empty>
  const east = points.map(point => point[0]!)
  const north = points.map(point => point[1]!)
  const centerEast = (Math.min(...east) + Math.max(...east)) / 2
  const centerNorth = (Math.min(...north) + Math.max(...north)) / 2
  const scaleFloor = trail ? .1 : b.resolution
  const unit = Math.min((R - L) / Math.max(scaleFloor, Math.max(...east) - Math.min(...east)),
    (B - T) / Math.max(scaleFloor, Math.max(...north) - Math.min(...north))) * .85
  const x = (value: number) => (L + R) / 2 + (value - centerEast) * unit
  const y = (value: number) => (T + B) / 2 - (value - centerNorth) * unit
  const chosen = last(trail ?? []) ?? rows.find(row => row.id === selected)
  const first = trail?.[0]
  const ordering = [...rows].sort((a, b) => Number(a.id === selected) - Number(b.id === selected))
  const baseTicks = (min: number, max: number) => ticks([min, max]).slice(1, 4)
  const legend = trail
    ? [{ label: 'Recorrido material', color: mint }, { label: 'Posición inicial', color: gold }, { label: 'Posición al corte', color: sky }]
    : [...new Set(rows.map(observationState))].map(state => states[state])

  return <>
    <svg viewBox="0 0 420 238" role="img" aria-label={trail
      ? `Trayectoria material ${tag(selected)} en coordenadas locales Este y Norte`
      : `Posición en planta de ${rows.length} dispersores, con el dispersor ${tag(selected)} destacado`}>
      <rect x={L} y={T} width={R - L} height={B - T} className="echo-plot__panel" rx="4"/>
      {baseTicks(centerEast - (R - L) / (2 * unit), centerEast + (R - L) / (2 * unit)).map(tick => <g key={tick}>
        <path className="echo-plot__grid" d={`M${x(tick)} ${T}V${B}`}/>
        <text className="echo-plot__tick" x={x(tick)} y={B + 20} textAnchor="middle">{n(tick - originX)}</text>
      </g>)}
      {baseTicks(centerNorth - (B - T) / (2 * unit), centerNorth + (B - T) / (2 * unit)).map(tick => <g key={tick}>
        <path className="echo-plot__grid" d={`M${L} ${y(tick)}H${R}`}/>
        <text className="echo-plot__tick" x={L - 7} y={y(tick) + 4} textAnchor="end">{n(tick - originY)}</text>
      </g>)}
      <defs><clipPath id={clip}><rect x={L} y={T} width={R - L} height={B - T} rx="4"/></clipPath></defs>
      <polygon clipPath={`url(#${clip})`} points={z.polygon.map(([e, northing]) => `${x(e)},${y(northing)}`).join(' ')} fill="#567891" fillOpacity=".2"
        stroke="#83abc5" strokeDasharray="5 4"><title>Polígono de origen</title></polygon>
      {trail && <>
        <polyline points={trail.map(row => `${x(row.x)},${y(row.y)}`).join(' ')} className="echo-plot__line" stroke={mint}/>
        {first && <circle cx={x(first.x)} cy={y(first.y)} r="4.3" fill={gold} className="echo-plot__node"><title>Posición inicial</title></circle>}
      </>}
      {ordering.map(row => <circle key={row.id} cx={x(row.x)} cy={y(row.y)} r={row.id === selected ? 5.4 : 3.7}
        fill={states[observationState(row)].color} className="echo-plot__node">
        <title>{`${tag(row.id)} · ${states[observationState(row)].label} · ${n(row.time)} s`}</title>
      </circle>)}
      {chosen && <>
        {trail && <circle cx={x(chosen.x)} cy={y(chosen.y)} r="4" fill={sky} className="echo-plot__node"/>}
        <circle cx={x(chosen.x)} cy={y(chosen.y)} r="8" className="echo-plot__selected" />
      </>}
      <text className="echo-plot__label" x={L} y="22">Norte local (m)</text>
      <text className="echo-plot__label" x={(L + R) / 2} y="229" textAnchor="middle">Este local (m)</text>
    </svg>
    <Legend items={[...legend, { label: 'Polígono de origen', color: '#83abc5', dashed: true }]}/>
  </>
}

function Phase({ rows }: { rows: EchoRow[] }) {
  const now = last(rows)!.time
  const traces = [
    makeTrace(rows, 'phase', mint, 'Fase instantánea', 'rad'),
    makeTrace(rows, 'wrapped', gold, 'Fase incremental', 'rad'),
  ]
  return <Chart traces={traces} xRange={timeRange(now)} yRange={[-Math.PI, Math.PI]} xTitle="Tiempo (s)" yTitle="Fase (rad)"
    yTicks={[-Math.PI, 0, Math.PI]} yTickFormat={value => value === 0 ? '0' : value > 0 ? 'π' : '−π'}
    cursor={now} bands={collapse} scatter/>
}

function Increment({ rows, wavelength, ambiguity }: { rows: EchoRow[]; wavelength: number; ambiguity: boolean }) {
  const now = last(rows)!.time
  const xRange = timeRange(now)
  const truth = makeTrace(rows, 'trueStep', sky, 'Verdad material', 'mm')
  const echo = makeTrace(rows, 'measuredMm', mint, 'Incremento medido', 'mm')
  const maxMeasured = wavelength / 4
  const yRange = domain(truth.data.flatMap(point => point.y === null ? [] : [point.y]), maxMeasured)
  const split = yRange[1] > 5 * maxMeasured
  const guides: Trace[] = ambiguity ? [-maxMeasured, maxMeasured].map((limit, i) => ({
    label: i === 0 ? '−λ/4' : '+λ/4', color: gold, dashed: true, value: measure(limit, 'mm'),
    data: [{ x: xRange[0], y: limit }, { x: xRange[1], y: limit }],
  })) : []
  const comparable = rows.filter(row => row.cycles !== null)
  const ambiguous = comparable.filter(row => row.cycles !== 0).length
  const aliases = ambiguity && <p className="echo-plot__note">
    Intervalos con ambigüedad ideal <strong>{n(ambiguous)} / {n(comparable.length)}</strong>
  </p>
  const standard = { xRange, xTitle: 'Tiempo (s)', cursor: now, bands: collapse }

  if (split) return <div className="echo-plot__pair">
    <div><Chart {...standard} yRange={yRange} yTitle="Verdad material (mm)" traces={[truth]}/></div>
    <div><Chart {...standard} yRange={[-maxMeasured, maxMeasured]} yTitle="Incremento medido (mm)" traces={[echo, ...guides]}/></div>
    {aliases}
  </div>

  return <>
    <Chart {...standard} yRange={yRange} yTitle="Incremento LOS (mm)" traces={[truth, echo, ...guides]}/>
    {aliases}
  </>
}

function Coherence({ rows, threshold }: { rows: EchoRow[]; threshold: number }) {
  const now = last(rows)!.time
  const xRange = timeRange(now)
  return <Chart traces={[
    makeTrace(rows, 'coherence', mint, 'Coherencia sintética', ''),
    { label: 'Umbral', color: gold, dashed: true, value: n(threshold), data: [{ x: 0, y: threshold }, { x: xRange[1], y: threshold }] },
  ]} xRange={xRange} yRange={[0, 1]} xTitle="Tiempo (s)" yTitle="Coherencia" cursor={now} bands={collapse}/>
}

function Decorrelation({ rows, cfg }: Pick<Props, 'rows' | 'cfg'>) {
  const scans = byScan(rows)
  const cursor = last(scans)![0] * cfg.cadence
  const groups = [
    { label: 'Sobre el umbral', color: mint, includes: (row: EchoRow) => row.coherence !== null && row.coherence >= cfg.threshold },
    { label: 'Bajo el umbral', color: gold, includes: (row: EchoRow) => row.coherence !== null && row.coherence < cfg.threshold },
    { label: 'Sin eco', color: gray, includes: (row: EchoRow) => row.coherence === null },
  ]
  const traces = groups.map(({ label, color, includes }) => {
    const data = scans.map(([scan, samples]) => ({ x: scan * cfg.cadence, y: 100 * samples.filter(includes).length / samples.length }))
    return { label, color, data, value: measure(last(data)?.y, '%') }
  })
  return <Chart traces={traces} xRange={timeRange(cursor)} yRange={[0, 100]} xTitle="Inicio de barrido (s)"
    yTitle="Dispersores (%)" cursor={cursor} bands={collapse}/>
}

function Quadrature({ rows }: { rows: EchoRow[] }) {
  const latest = last(rows)!
  const amplitude = Math.max(1, ...rows.map(row => Math.hypot(row.i ?? 0, row.q ?? 0)))
  const bound = Math.ceil(amplitude * 2) / 2
  const cx = 213
  const cy = 110
  const distance = 73
  const x = (value: number) => cx + value / bound * distance
  const y = (value: number) => cy - value / bound * distance
  const pathData = rows.map(row => ({ x: row.i ?? 0, y: row.i === null ? null : row.q }))
  const hasCurrent = latest.i !== null && latest.q !== null

  return <>
    <svg viewBox="0 0 420 228" role="img" aria-label="Componentes I y Q del eco complejo con vector del instante actual">
      {[.5, 1].map(ratio => <circle key={ratio} cx={cx} cy={cy} r={distance * ratio} className="echo-plot__grid"/>)}
      <path d={`M${cx - distance - 15} ${cy}h${2 * distance + 30} M${cx} ${cy - distance - 15}v${2 * distance + 30}`}
        className="echo-plot__baseline"/>
      <text className="echo-plot__tick" x={x(-bound) - 12} y={cy + 5} textAnchor="end">{n(-bound)}</text>
      <text className="echo-plot__tick" x={x(bound) + 12} y={cy + 5}>{n(bound)}</text>
      <text className="echo-plot__tick" x={cx - 8} y={y(bound) - 9} textAnchor="end">{n(bound)}</text>
      <text className="echo-plot__tick" x={cx - 8} y={y(-bound) + 18} textAnchor="end">{n(-bound)}</text>
      <path d={path(pathData, x, y)} className="echo-plot__line" stroke={sky} opacity=".62"/>
      {rows.map(row => row.i !== null && row.q !== null && <circle key={row.scan} cx={x(row.i)} cy={y(row.q)}
        r={row === latest ? 5.5 : 2.8} fill={row === latest ? mint : sky} className="echo-plot__node">
        <title>{`${n(row.time)} s · I ${n(row.i)} · Q ${n(row.q)}`}</title>
      </circle>)}
      {hasCurrent && <path d={`M${cx} ${cy}L${x(latest.i!)} ${y(latest.q!)}`} className="echo-plot__line" stroke={mint}/>}
      <text className="echo-plot__label" x={cx + distance + 44} y={cy + 5}>I</text>
      <text className="echo-plot__label" x={cx + 10} y="26">Q</text>
      <text className="echo-plot__tick" x={cx} y="214" textAnchor="middle">Amplitud relativa</text>
    </svg>
    <Legend items={[{ label: 'Historial de ecos', color: sky }, { label: 'I al corte', color: mint, value: measure(latest.i) },
      { label: 'Q al corte', color: mint, value: measure(latest.q) }]}/>
  </>
}

function Sectors({ rows, cfg }: Pick<Props, 'rows' | 'cfg'>) {
  const shown = byScan(rows).slice(-5)
  const first = shown[0]![0] * cfg.cadence
  const current = last(shown)![0] * cfg.cadence
  const limit = current + cfg.cadence
  const sectors = Array.from({ length: cfg.sectors }, (_, i) => i)
  const x = (time: number) => scale(time, [first, limit], L + 7, R - 7)
  const height = (B - T) / sectors.length
  return <>
    <svg viewBox="0 0 420 238" role="img" aria-label={`Adquisición de ${sectors.length} sectores en ${shown.length} barridos. Cada punto indica el horario de un sector`}>
      <rect x={L} y={T} width={R - L} height={B - T} className="echo-plot__panel" rx="4"/>
      <rect x={x(current) - 7} y={T} width={R - x(current) + 7} height={B - T} fill={mint} opacity=".13"/>
      {sectors.map(sector => <g key={sector}>
        <line className="echo-plot__grid" x1={L} x2={R} y1={T + height * (sector + 1)} y2={T + height * (sector + 1)}/>
        <text className="echo-plot__tick" x={L - 8} y={T + height * (sector + .5) + 4} textAnchor="end">S{sector + 1}</text>
      </g>)}
      {[...shown.map(([scan]) => scan * cfg.cadence), limit].map(time => <g key={time}>
        <path className="echo-plot__grid" d={`M${x(time)} ${T}V${B}`}/>
        <text className="echo-plot__tick" x={x(time)} y={B + 20} textAnchor="middle">{n(time)}</text>
      </g>)}
      {shown.flatMap(([scan, samples]) => sectors.map(sector => {
        const group = samples.filter(row => row.sector === sector)
        const captured = group[0]
        const time = captured?.time ?? scan * cfg.cadence + sector * cfg.cadence / cfg.sectors
        const echoes = group.filter(row => row.i !== null && row.q !== null).length
        return <circle key={`${scan}-${sector}`} cx={x(time)} cy={T + height * (sector + .5)} r="5.5"
          fill={echoes > 0 ? mint : 'none'} stroke={echoes > 0 ? '#14232d' : gray} strokeWidth="1.5">
          <title>{`Sector ${sector + 1} · ${n(time)} s · ${echoes} de ${group.length} con eco`}</title>
        </circle>
      }))}
      <text className="echo-plot__label" x={L} y="22">Sector</text>
      <text className="echo-plot__label" x={(L + R) / 2} y="229" textAnchor="middle">Tiempo de adquisición (s)</text>
    </svg>
    <Legend items={[{ label: 'Con eco', color: mint }, { label: 'Sin eco disponible', color: gray },
      { label: 'Barrido al corte', color: '#466b70', value: measure(current, 's') }]}/>
  </>
}

function Dataset({ rows }: { rows: EchoRow[] }) {
  const keys = Object.keys(states) as (keyof typeof states)[]
  const buckets = keys.map(key => ({
    ...states[key],
    count: rows.filter(row => observationState(row) === key).length,
  }))
  const left = 135
  const right = 373
  return <>
    <svg viewBox="0 0 420 224" role="img" aria-label={`Conjunto de ${rows.length} observaciones. ${buckets.map(bucket => `${bucket.label}: ${bucket.count}`).join(', ')}`}>
      <text className="echo-plot__label" x={left} y="22">Fracción del conjunto (%)</text>
      {buckets.map(({ label, color, count }, i) => {
        const top = 40 + i * 30
        const fraction = count / rows.length
        return <g key={label}>
          <text className="echo-plot__tick" x={left - 9} y={top + 13} textAnchor="end">{label}</text>
          <rect x={left} y={top} width={right - left} height="17" rx="4" className="echo-plot__panel"/>
          {count > 0 && <rect x={left} y={top} width={(right - left) * fraction} height="17" rx="4" fill={color}/>}
          <text className="echo-plot__tick" x="410" y={top + 13} textAnchor="end">{n(100 * fraction)}</text>
          <title>{`${label} · ${n(count)} filas`}</title>
        </g>
      })}
      {[0, 25, 50, 75, 100].map(tick => <text key={tick} className="echo-plot__tick" textAnchor="middle"
        x={scale(tick, [0, 100], left, right)} y="209">{tick}</text>)}
    </svg>
    <Legend items={buckets.map(({ label, color, count }) => ({ label, color, value: n(count) }))}/>
  </>
}

export function EchoPlot({ stage, rows, selected, cfg, b, z }: Props) {
  const chosen = rows.filter(row => row.id === selected)
  const recent = last(chosen)
  const scan = last(rows)?.scan
  const scanTime = scan === undefined ? undefined : scan * cfg.cadence
  const local = [117, 118, 119, 120, 122, 124].includes(stage)
  const byStage = () => {
    if (!rows.length) return <Empty>Esperando datos del primer barrido…</Empty>
    if (local && !recent) return <Empty>Sin muestras para este dispersor.</Empty>
    switch (stage) {
      case 116: return <Plan rows={rows.filter(row => row.scan === scan)} {...{ b, z, selected }}/>
      case 117: return <Plan rows={[]} trail={chosen} {...{ b, z, selected }}/>
      case 118: return <Phase rows={chosen}/>
      case 119: return <Increment rows={chosen} wavelength={cfg.wavelength} ambiguity/>
      case 120: return <Coherence rows={chosen} threshold={cfg.threshold}/>
      case 121: return <Decorrelation {...{ rows, cfg }}/>
      case 122: return <Quadrature rows={chosen}/>
      case 123: return <Sectors {...{ rows, cfg }}/>
      case 124: return <Increment rows={chosen} wavelength={cfg.wavelength} ambiguity={false}/>
      case 125: return <Dataset rows={rows}/>
      default: return null
    }
  }
  return <figure className="echo-plot" aria-label={stages[stage]}>
    <figcaption>
      <strong>{stages[stage]}</strong>
      {local && recent && <span>Dispersor {tag(selected)} · {n(recent.time)} s</span>}
      {!local && stage !== 125 && scanTime !== undefined && <span>Barrido a los {n(scanTime)} s</span>}
      {stage === 125 && rows.length > 0 && <span>{n(rows.length)} observaciones</span>}
    </figcaption>
    {byStage()}
  </figure>
}
