import { useId } from 'react'
import type { Ensemble } from './flowStudy'
import type { FlowParams, FlowRun, Parcel } from './pitFlow'
import './FlowPlot.css'

type Props = { stage: number; p: FlowParams; run: FlowRun; index: number; selected: number; study: Ensemble | null }
type LegendItem = { color: string; label: string; value?: string }
const L = 66, R = 600, T = 44, B = 245
const width = R - L
const mint = '#8ce7d4', sky = '#a2ceff', gold = '#ffd18a', pink = '#eab8f7'
const format = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2 })
const n = (value: number) => format.format(value)
const ramp = (value: number, min: number, max: number) => L + width * (value - min) / (max - min)
const rise = (value: number, min: number, max: number, top = T, bottom = B) => bottom - (bottom - top) * (value - min) / (max - min)
const titles: Record<number, string> = {
  107: 'Granulometría acumulada por masa', 108: 'Masa por estado de las parcelas',
  111: 'Rotación del fragmento elegido', 112: 'Ejes del fragmento triaxial', 113: 'Distribución del alcance máximo',
}

function Legend({ items }: { items: LegendItem[] }) {
  return <ul className="flow-plot__legend">{items.map(({ color, label, value }) => <li key={label}>
    <i style={{ backgroundColor: color }} aria-hidden="true"/><span>{label}</span>{value && <strong>{value}</strong>}
  </li>)}</ul>
}

function VerticalGrid({ ticks, y }: { ticks: number[]; y: (value: number) => number }) {
  return ticks.map(tick => <g key={tick}>
    <path className="flow-plot__grid" d={`M${L} ${y(tick)}H${R}`} />
    <text className="flow-plot__tick" x={L - 10} y={y(tick) + 5} textAnchor="end">{n(tick)}</text>
  </g>)
}

function HorizontalGrid({ ticks, x, top = T, bottom = B }: { ticks: number[]; x: (value: number) => number; top?: number; bottom?: number }) {
  return ticks.map(tick => <g key={tick}>
    <path className="flow-plot__grid" d={`M${x(tick)} ${top}V${bottom}`} />
    <text className="flow-plot__tick" x={x(tick)} y={bottom + 22} textAnchor="middle">{n(tick)}</text>
  </g>)
}

function Granulometry({ items }: { items: Parcel[] }) {
  const sorted = [...items].sort((a, b) => a.d - b.d)
  const total = items.reduce((sum, item) => sum + item.mass, 0)
  const minimum = Math.min(.25, sorted[0]?.d ?? .25)
  const maximum = Math.max(1.5, sorted[sorted.length - 1]?.d ?? 1.5)
  const x = (d: number) => ramp(d, minimum, maximum)
  const y = (fraction: number) => rise(fraction, 0, 100)
  let running = 0
  const data = sorted.map(item => ({ d: item.d, percent: total ? (running += item.mass) / total * 100 : 0 }))
  const quantiles = [[10, sky], [50, gold], [90, pink]] as const
  const markers = quantiles.flatMap(([percent, color]) => {
    const observation = data.find(item => item.percent >= percent)
    return observation ? [{ percent, color, d: observation.d }] : []
  })
  const curve = `M${L} ${B}${data.map(item => `H${x(item.d)}V${y(item.percent)}`).join('')}H${R}`
  return <>
    <svg viewBox="0 0 630 307" role="img" aria-label="Curva escalonada de porcentaje pasante de masa respecto del diámetro equivalente">
      <VerticalGrid ticks={[0, 25, 50, 75, 100]} y={y} />
      <HorizontalGrid ticks={[.25, .5, .75, 1, 1.25, 1.5]} x={x} />
      <text className="flow-plot__label" x={L} y="29">Pasante por masa (%)</text>
      <text className="flow-plot__label" x={(L + R) / 2} y="294" textAnchor="middle">Diámetro equivalente (m)</text>
      {data.length > 0 && <><path d={`${curve}V${B}H${L}Z`} fill={mint} opacity=".15" />
        <path className="flow-plot__line" d={curve} stroke={mint} /></>}
      {markers.map(({ percent, d, color }) => <g key={percent}>
        <path d={`M${L} ${y(percent)}H${x(d)}V${B}`} className="flow-plot__guide" stroke={color} />
        <circle cx={x(d)} cy={y(percent)} r="5" fill={color}><title>{`D${percent} · ${n(d)} m`}</title></circle>
      </g>)}
    </svg>
    <Legend items={markers.map(({ percent, d, color }) => ({ label: `D${percent}`, color, value: `${n(d)} m` }))} />
  </>
}

const states = [
  { key: 'flight', label: 'En movimiento', color: sky },
  { key: 'rest', label: 'En reposo', color: mint },
  { key: 'out', label: 'Fuera del terreno', color: pink },
] as const

function Balance({ items }: { items: Parcel[] }) {
  const mass = items.reduce((sum, item) => sum + item.mass, 0)
  let offset = L
  const sections = states.map(state => {
    const value = items.filter(item => item.state === state.key).reduce((sum, item) => sum + item.mass, 0)
    const size = mass > 0 ? value / mass * width : 0
    const section = { ...state, value, size, x: offset }
    offset += size
    return section
  })
  const id = useId()
  return <>
    <svg viewBox="0 0 630 236" role="img" aria-label={`Lote de ${n(mass / 1000)} toneladas repartido entre ${sections.map(section => `${section.label} ${n(section.value / 1000)} toneladas`).join(', ')}`}>
      <defs><clipPath id={id}><rect x={L} y="95" width={width} height="47" rx="8" /></clipPath></defs>
      <text className="flow-plot__label" x={L} y="34">Masa total de la fuente</text>
      <text className="flow-plot__highlight" x={L} y="73">{n(mass / 1000)} t</text>
      <rect x={L} y="95" width={width} height="47" rx="8" className="flow-plot__well" />
      <g clipPath={`url(#${id})`}>
        {sections.map(section => section.size > 0 && <g key={section.key}>
          <rect x={section.x} y="95" width={section.size} height="47" fill={section.color} />
          <title>{`${section.label} · ${n(section.value / 1000)} t`}</title>
          {section.size >= 56 && <text x={section.x + section.size / 2} y="124" textAnchor="middle" className="flow-plot__contrast">
            {n(section.size / width * 100)} %
          </text>}
        </g>)}
      </g>
      <HorizontalGrid ticks={[0, 25, 50, 75, 100]} x={value => ramp(value, 0, 100)} top={148} bottom={159} />
      <text className="flow-plot__label" x={(L + R) / 2} y="215" textAnchor="middle">Fracción de la masa (%)</text>
    </svg>
    <Legend items={sections.map(section => ({ label: section.label, color: section.color, value: `${n(section.value / 1000)} t` }))} />
  </>
}

function Rotation({ run, index, selected }: Pick<Props, 'run' | 'index' | 'selected'>) {
  const samples = run.frames.slice(0, index + 1).flatMap(sample => {
    const item = sample.items.find(parcel => parcel.id === selected)
    return item ? [{ time: sample.time, item }] : []
  })
  const latest = samples[samples.length - 1]
  const end = Math.max(4, Math.ceil((latest?.time ?? 0) / 4) * 4)
  const x = (time: number) => ramp(time, 0, end)
  const tracks = [
    { key: 'angle', color: mint, label: 'Ángulo (rad, módulo 2π)', top: 47, bottom: 118 },
    { key: 'omega', color: gold, label: 'Velocidad angular (rad/s)', top: 176, bottom: 247 },
  ] as const
  return <>
    <svg viewBox="0 0 630 307" role="img" aria-label="Series del ángulo y la velocidad angular hasta el instante seleccionado">
      <HorizontalGrid ticks={[0, end / 4, end / 2, end * .75, end]} x={x} top={T} bottom={247} />
      {tracks.map(({ key, color, label, top, bottom }) => {
        const values = samples.map(sample => sample.item[key])
        const min = Math.floor(Math.min(0, ...values))
        const max = Math.max(min + 1, Math.ceil(Math.max(0, ...values)))
        const y = (value: number) => rise(value, min, max, top, bottom)
        const points = samples.map(sample => `${x(sample.time)},${y(sample.item[key])}`).join(' ')
        return <g key={key}>
          <text className="flow-plot__label" x={L} y={top - 13}>{label}</text>
          <rect x={L} y={top} width={width} height={bottom - top} className="flow-plot__panel" />
          <VerticalGrid ticks={[min, max]} y={y} />
          {min < 0 && max > 0 && <path className="flow-plot__grid" d={`M${L} ${y(0)}H${R}`} />}
          {samples.length > 1 && <polyline className="flow-plot__line" points={points} stroke={color} />}
          {latest && <circle cx={x(latest.time)} cy={y(latest.item[key])} r="5" fill={color} />}
        </g>
      })}
      <text className="flow-plot__label" x={(L + R) / 2} y="294" textAnchor="middle">Tiempo (s)</text>
    </svg>
    {latest && <Legend items={tracks.map(({ key, color, label }) => ({ label, color, value: n(latest.item[key]) }))} />}
  </>
}

function Geometry({ item }: { item: Parcel }) {
  const id = useId()
  const scale = 76 / Math.max(item.a, item.b, item.c, Number.EPSILON)
  const views = [
    { x: 164, title: 'Plano de avance', axis: 'c', side: item.c, color: gold },
    { x: 466, title: 'Planta local', axis: 'b', side: item.b, color: pink },
  ]
  const cy = 148, a = item.a * scale
  return <>
    <svg viewBox="0 0 630 304" role="img" aria-label={`Fragmento elipsoidal con semiejes a ${n(item.a)}, b ${n(item.b)} y c ${n(item.c)} metros`}>
      <defs><radialGradient id={id} cx="34%" cy="32%" r="73%">
        <stop stopColor="#86d2c7" stopOpacity=".76"/><stop offset="1" stopColor="#254962" stopOpacity=".88"/>
      </radialGradient></defs>
      {views.map(({ x, title, axis, side, color }) => {
        const radius = side * scale
        return <g key={axis}>
          <rect className="flow-plot__panel" x={x - 136} y="29" width="272" height="245" rx="12" />
          <text x={x} y="55" textAnchor="middle" className="flow-plot__label">{title}</text>
          <ellipse cx={x} cy={cy} rx={a} ry={radius} fill={`url(#${id})`} stroke={mint} strokeWidth="1.7" />
          <path className="flow-plot__guide" d={`M${x} ${cy + radius + 5}V${cy - radius - 8}M${x - a - 7} ${cy}H${x + a + 8}`} stroke="#d9eff3" />
          <path d={`M${x} ${cy}h${a}`} stroke={mint} strokeWidth="2.8" />
          <path d={`M${x} ${cy}v${-radius}`} stroke={color} strokeWidth="2.8" />
          <circle cx={x} cy={cy} r="3.6" fill="#e9faf8" />
          <circle cx={x + a} cy={cy} r="3.6" fill={mint} />
          <circle cx={x} cy={cy - radius} r="3.6" fill={color} />
          <text className="flow-plot__axis-label" x={x + a + 13} y={cy + 6} fill={mint}>a</text>
          <text className="flow-plot__axis-label" x={x + 10} y={cy - radius + 11} fill={color}>{axis}</text>
          <text className="flow-plot__tick" x={x} y="254" textAnchor="middle">{`2a · ${n(2 * item.a)} m   /   2${axis} · ${n(2 * side)} m`}</text>
        </g>
      })}
    </svg>
    <Legend items={[{ label: 'Semieje a', color: mint, value: `${n(item.a)} m` }, { label: 'Semieje b', color: pink, value: `${n(item.b)} m` },
      { label: 'Semieje c', color: gold, value: `${n(item.c)} m` }]} />
  </>
}

function Distribution({ study }: { study: Ensemble }) {
  const size = study.reaches.length
  const upper = Math.max(10, Math.ceil(Math.max(0, ...study.reaches) / 10) * 10)
  const intervals = Math.min(12, Math.max(5, Math.ceil(Math.sqrt(size))))
  const stride = upper / intervals
  const histogram = Array<number>(intervals).fill(0)
  for (const reach of study.reaches) {
    const bin = Math.min(intervals - 1, Math.floor(reach / stride))
    histogram[bin] = histogram[bin]! + 1
  }
  const maximum = Math.max(4, Math.ceil(Math.max(...histogram) / 4) * 4)
  const x = (value: number) => ramp(value, 0, upper)
  const y = (value: number) => rise(value, 0, maximum)
  const percentiles = [{ label: 'P50', color: gold, value: study.p50 }, { label: 'P90', color: pink, value: study.p90 }]
  return <>
    <svg viewBox="0 0 630 307" role="img" aria-label={`Histograma de alcance máximo horizontal en ${size} corridas, P50 ${n(study.p50)} metros y P90 ${n(study.p90)} metros`}>
      <VerticalGrid ticks={[0, maximum / 4, maximum / 2, maximum * .75, maximum]} y={y} />
      <HorizontalGrid ticks={[0, upper / 4, upper / 2, upper * .75, upper]} x={x} />
      {histogram.map((count, i) => <rect key={i} x={x(i * stride) + 2} y={y(count)} width={width / intervals - 4}
        height={B - y(count)} rx="2" className="flow-plot__histogram">
        <title>{`${n(i * stride)}–${n((i + 1) * stride)} m · ${count} corridas`}</title>
      </rect>)}
      {percentiles.map(({ label, color, value }, i) => <g key={label}>
        <path d={`M${x(value)} ${T}V${B}`} stroke={color} className="flow-plot__guide" />
        <circle cx={x(value)} cy={T + 8 * i} r="4.5" fill={color} />
      </g>)}
      <text className="flow-plot__label" x={L} y="28">Corridas</text>
      <text className="flow-plot__label" x={(L + R) / 2} y="294" textAnchor="middle">Alcance máximo horizontal (m)</text>
    </svg>
    <Legend items={percentiles.map(({ label, color, value }) => ({ label, color, value: `${n(value)} m` }))} />
  </>
}

export function FlowPlot({ stage, run, index, selected, study }: Props) {
  const sample = run.frames[index]
  const fragment = sample?.items.find(item => item.id === selected)
  const items = sample?.items ?? []
  return <figure className="flow-plot" aria-label={titles[stage]}>
    <figcaption><strong>{titles[stage]}</strong>
      {(stage === 111 || stage === 112) && fragment && <span>Parcela {String(fragment.id + 1).padStart(2, '0')}</span>}
      {stage === 113 && study && <span>{study.reaches.length} corridas</span>}
    </figcaption>
    {stage === 107 && <Granulometry items={items} />}
    {stage === 108 && <Balance items={items} />}
    {stage === 111 && <Rotation {...{ run, index, selected }} />}
    {stage === 112 && fragment && <Geometry item={fragment} />}
    {stage === 113 && (study ? <Distribution study={study} /> : <p role="status">Calculando distribución…</p>)}
  </figure>
}
