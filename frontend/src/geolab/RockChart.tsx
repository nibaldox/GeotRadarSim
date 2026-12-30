import { useId, useMemo } from 'react'
import { profile } from './rockTerrain'
import type { Hit, Params, Rock, Run } from './rocks'
import './RockChart.css'

type Point = [number, number]
type Props = { stage: number; p: Params; run: Run; index: number; selected: number }
type Legend = { label: string; color: string; symbol?: 'sphere' | 'trail' | 'contact' | 'bounce' | 'pair' }

const titles: Record<number, string> = {
  96: 'Granulometría por masa',
  97: 'Tamaño de fragmentos',
  98: 'Vuelo balístico',
  99: 'Contactos con el terreno',
  100: 'Rebotes sobre bancos',
  101: 'Rodadura y deslizamiento',
  102: 'Colisiones entre fragmentos',
  103: 'Retención por berma',
}
const colors = {
  fine: '#8ddad0', medium: '#99bdf4', coarse: '#f1bd82',
  curve: '#96e2da', contact: '#ffcc85', bounce: '#d0b9ff',
  slide: '#f4c085', roll: '#d0b9ff', pair: '#faadbc', berm: '#9ad4ad',
}
const sizes: Legend[] = [
  { label: 'Ø < 0,55 m', color: colors.fine, symbol: 'sphere' },
  { label: '0,55 ≤ Ø < 0,90 m', color: colors.medium, symbol: 'sphere' },
  { label: 'Ø ≥ 0,90 m', color: colors.coarse, symbol: 'sphere' },
]
const phase: Record<Rock['state'], string> = {
  waiting: 'En espera', flight: 'En vuelo', slide: 'Deslizamiento',
  roll: 'Rodadura', rest: 'En reposo', out: 'Fuera del perfil',
}
const fmt = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2 })
const num = (v: number) => fmt.format(v)
const mark = (point: Point) => point.join(' ')
const focus = { label: 'Fragmento seleccionado', color: '#f6fbff', symbol: 'sphere' } as const

export function rockDiameterColor(d: number) {
  return d < .55 ? colors.fine : d < .9 ? colors.medium : colors.coarse
}

function LegendList({ items }: { items: Legend[] }) {
  return <ul className="rock-chart__legend">{items.map(({ label, color, symbol }) => <li key={label}>
    <i aria-hidden="true" data-symbol={symbol} style={{ color }}/>{label}
  </li>)}</ul>
}

function Sphere({ rock, at, radius, selected, dimmed, id }: {
  rock: Rock; at: Point; radius: number; selected: boolean; dimmed?: boolean; id: string
}) {
  const [x, y] = at
  return <g className="rock-chart__sphere" data-selected={selected} transform={`translate(${x} ${y})`} opacity={dimmed ? .37 : 1}>
    <title>{`Fragmento ${rock.id + 1} · Ø ${num(rock.d)} m · ${phase[rock.state]}`}</title>
    <circle className="rock-chart__sphere-ring" r={radius + 3.5}/>
    <circle r={radius} fill={rockDiameterColor(rock.d)} stroke="#101d26" strokeWidth=".9"/>
    <circle r={radius} fill={`url(#${id}-sphere)`}/>
  </g>
}

function Distribution({ rocks, id }: { rocks: Rock[]; id: string }) {
  const left = 81, right = 658, top = 42, bottom = 301
  const x = (d: number) => left + (d - .25) / 1.25 * (right - left)
  const y = (percentage: number) => bottom - percentage / 100 * (bottom - top)
  const byDiameter = [...rocks].sort((a, b) => a.d - b.d)
  const mass = byDiameter.reduce((sum, rock) => sum + rock.mass, 0)
  let cumulativeMass = 0
  const curve: { d: number; percentage: number }[] = []
  for (const rock of byDiameter) {
    cumulativeMass += rock.mass
    const percentage = mass > 0 ? cumulativeMass / mass * 100 : 0
    const previous = curve[curve.length - 1]
    if (previous?.d === rock.d) previous.percentage = percentage
    else curve.push({ d: rock.d, percentage })
  }
  const d50 = curve.find(point => point.percentage >= 50)
  const path = `M${left} ${bottom}${curve.map(point => `H${x(point.d)}V${y(point.percentage)}`).join('')}H${right}`
  return <>
    <defs>
      <linearGradient id={`${id}-mass`} x1="0" x2="0" y1="0" y2="1">
        <stop stopColor={colors.curve} stopOpacity=".37"/>
        <stop offset="1" stopColor={colors.curve} stopOpacity=".06"/>
      </linearGradient>
    </defs>
    {[0, 20, 40, 60, 80, 100].map(v => <g key={v}>
      <path className="rock-chart__grid" d={`M${left} ${y(v)}H${right}`}/>
      <text className="rock-chart__tick" x={left - 12} y={y(v) + 5} textAnchor="end">{v}</text>
    </g>)}
    {[.25, .5, .75, 1, 1.25, 1.5].map(d => <g key={d}>
      <path className="rock-chart__grid" d={`M${x(d)} ${top}V${bottom}`}/>
      <text className="rock-chart__tick" x={x(d)} y={bottom + 23} textAnchor="middle">{num(d)}</text>
    </g>)}
    <path className="rock-chart__axis" d={`M${left} ${top}V${bottom}H${right}`}/>
    {!!curve.length && <>
      <path d={`${path}V${bottom}H${left}Z`} fill={`url(#${id}-mass)`}/>
      <path className="rock-chart__trail" d={path} stroke={colors.curve} strokeWidth="2.6"/>
    </>}
    {d50 && <>
      <path d={`M${left} ${y(50)}H${x(d50.d)}V${bottom}`} stroke={colors.bounce} fill="none" strokeDasharray="5 5" strokeWidth="1.5"/>
      <circle cx={x(d50.d)} cy={y(50)} r="4" fill={colors.bounce}/>
      <text className="rock-chart__label" x={Math.min(right - 78, Math.max(left + 72, x(d50.d)))} y={y(50) - 12} textAnchor="middle">
        {`D50 · ${num(d50.d)} m`}
      </text>
    </>}
    <text className="rock-chart__label" x={left} y="28">Pasante por masa (%)</text>
    <text className="rock-chart__label" x={(left + right) / 2} y="353" textAnchor="middle">Diámetro (m)</text>
  </>
}

function Catalog({ rocks, selected, id }: { rocks: Rock[]; selected: number; id: string }) {
  const sorted = [...rocks].sort((a, b) => a.d - b.d || a.id - b.id)
  const columns = Math.min(8, Math.ceil(Math.sqrt(sorted.length * 1.27))) || 1
  const rows = Math.ceil(sorted.length / columns)
  const left = 58, right = 642, top = 65, bottom = 312
  const pitchX = (right - left) / columns
  const pitchY = Math.min(61, (bottom - top) / Math.max(rows - 1, 1))
  const startY = (top + bottom - (rows - 1) * pitchY) / 2
  return <>
    <path d={`M${left} 46H${right}`} stroke="#8aa7b3" strokeOpacity=".35"/>
    <text className="rock-chart__label" x={left} y="29">Diámetro ascendente</text>
    {sorted.map((rock, i) => {
      const n = Math.min(columns, sorted.length - Math.floor(i / columns) * columns)
      const center = left + (right - left - n * pitchX) / 2
      return <Sphere key={rock.id} rock={rock} id={id} selected={selected === rock.id} radius={rock.d * 14}
        at={[center + (i % columns + .5) * pitchX, startY + Math.floor(i / columns) * pitchY]}/>
    })}
    <text className="rock-chart__tick" textAnchor="middle" x="350" y="354">Tamaño relativo al diámetro</text>
  </>
}

function EventMark({ hit, at, stage, selected }: { hit: Hit; at: Point; stage: number; selected: number }) {
  const isSelected = hit.id === selected || hit.other === selected
  const [x, y] = at
  const color = stage === 102 ? colors.pair : stage === 100 ? colors.bounce : colors.contact
  return <g transform={`translate(${x} ${y})`} opacity={isSelected ? 1 : .68}>
    <title>{`${num(hit.time)} s · fragmento ${hit.id + 1}${hit.other === null ? '' : ` y ${hit.other + 1}`} · normal ${num(hit.before)} → ${num(hit.after)} m/s`}</title>
    {stage === 102 ? <path d="M0 -5 5 0 0 5 -5 0Z" fill={color} stroke="#192e3c" strokeWidth=".9"/>
      : stage === 100 ? <path d="M-5 3 0 -5 5 3" fill="none" stroke={color} strokeWidth="2"/>
      : <circle r={isSelected ? 4 : 3} fill="none" stroke={color} strokeWidth={isSelected ? 2 : 1.5}/>}
  </g>
}

function Plan({ rocks, trail, selected, maxX, id }: {
  rocks: Rock[]; trail: Rock[]; selected: number; maxX: number; id: string
}) {
  const left = 501, right = 675, top = 64, bottom = 235
  const scale = Math.min((right - left - 32) / maxX, (bottom - top - 63) / 40)
  const x0 = (left + right - maxX * scale) / 2
  const y0 = (top + 38 + bottom - 25 + 40 * scale) / 2
  const from = (rock: Rock): Point => [x0 + rock.x * scale, y0 - rock.y * scale]
  const visible = rocks.filter(rock => rock.state !== 'out')
  const chosen = visible.find(rock => rock.id === selected)
  const line = trail.map((rock, i) => `${i ? 'L' : 'M'}${mark(from(rock))}`).join('')
  return <g>
    <rect x={left} y={top} width={right - left} height={bottom - top} rx="10" className="rock-chart__inset"/>
    <text className="rock-chart__label" x={left + 13} y={top + 24}>Planta</text>
    <rect className="rock-chart__grid" x={x0} y={y0 - 40 * scale} width={maxX * scale} height={40 * scale}/>
    <path className="rock-chart__grid" d={`M${x0} ${y0 - 20 * scale}h${maxX * scale}M${x0 + maxX * scale / 2} ${y0}v${-40 * scale}`}/>
    <text className="rock-chart__tick" x={x0 + 3} y={y0 - 40 * scale + 17}>N</text>
    <text className="rock-chart__tick" x={x0 + maxX * scale - 5} y={y0 + 18} textAnchor="end">E</text>
    {visible.filter(rock => rock.id !== selected).map(rock => <Sphere key={rock.id} {...{ rock, id }}
      at={from(rock)} radius={Math.max(1.6, rock.d * scale / 2)} selected={false} dimmed={rock.state === 'waiting'}/>)}
    {trail.length > 1 && <path d={line} className="rock-chart__trail" stroke={colors.curve} strokeWidth="1.8"/>}
    {chosen && <Sphere rock={chosen} id={id} at={from(chosen)} selected radius={Math.max(2, chosen.d * scale / 2)}/>}
  </g>
}

function TerrainPlot({ stage, p, run, index, selected, rocks, id }: Props & { rocks: Rock[]; id: string }) {
  const terrain = useMemo(() => profile(p.width), [p.width])
  const top = 42, bottom = 303
  const maxX = useMemo(() => {
    const bankEnd = terrain[terrain.length - 2]?.[0] ?? 26
    let extent = bankEnd + 12
    for (const frame of run.frames) for (const rock of frame.rocks) {
      if (rock.state !== 'out') extent = Math.max(extent, rock.x + rock.d / 2)
    }
    return Math.min(100, Math.ceil(extent / 10) * 10)
  }, [run, terrain])
  const maxZ = useMemo(() => {
    let extent = 40
    for (const frame of run.frames) for (const rock of frame.rocks) extent = Math.max(extent, rock.z + rock.d / 2)
    return Math.ceil(extent / 6) * 6
  }, [run])
  const scale = Math.min(418 / maxX, (bottom - top) / maxZ)
  const left = 65
  const x = (v: number) => left + v * scale
  const y = (v: number) => bottom - v * scale
  const from = (a: number, b: number): Point => [x(a), y(b)]
  const visibleTerrain = terrain.map(([tx, tz]): Point => from(Math.min(tx, maxX), tz))
  const ground = `M${visibleTerrain.map(mark).join('L')}`
  const sectionEnd = x(maxX)
  const time = run.frames[index]?.time ?? 0
  const activeRock = rocks.find(rock => rock.id === selected)
  const xStep = maxX >= 80 ? 20 : 10
  const zStep = maxZ >= 54 ? 12 : 6
  const selectedTrail = run.frames.slice(0, index + 1).flatMap(frame => {
    const rock = frame.rocks.find(candidate => candidate.id === selected)
    return rock && rock.state !== 'waiting' && rock.state !== 'out' ? [rock] : []
  })
  const selectedPath = selectedTrail.map((rock, i) => `${i === 0 ? 'M' : 'L'}${mark(from(rock.x, rock.z))}`).join('')
  const events = run.hits.filter(hit => hit.time <= time + 1e-9 && (
    stage === 102 ? hit.other !== null : stage === 100 ? hit.other === null && hit.after > .01 : stage === 99 && hit.other === null
  ))
  const benches = terrain.slice(1, -1).flatMap(([tx, tz], i) => {
    const previous = terrain[i]
    if (!previous || previous[1] !== tz) return []
    return [{ a: previous[0], b: tx, z: tz }]
  }).slice(1)
  const velocity = activeRock && stage === 98 && activeRock.state === 'flight' ? activeRock : null
  const velocityScale = velocity ? Math.min(scale * .65, 58 / (Math.hypot(velocity.vx, velocity.vz) || 1)) : 0
  return <>
    <defs>
      <clipPath id={`${id}-section`}><rect x={left - 12} y="15" width={sectionEnd - left + 24} height={bottom + 4}/></clipPath>
      <linearGradient id={`${id}-earth`} x2="0" y2="1">
        <stop stopColor="#77604f"/><stop offset="1" stopColor="#34404a"/>
      </linearGradient>
      <pattern id={`${id}-strata`} width="92" height="30" patternUnits="userSpaceOnUse">
        <path d="M-3 7 15 4 34 9 54 6 77 11 95 8M-3 25 15 22 36 26 57 22 74 25 95 24" fill="none" stroke="#d9bfa1" strokeOpacity=".23"/>
      </pattern>
      <marker id={`${id}-velocity`} viewBox="0 0 7 7" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
        <path d="M0 0 7 3.5 0 7 2 3.5Z" fill={colors.contact}/>
      </marker>
    </defs>
    {Array.from({ length: Math.floor(maxX / xStep) + 1 }, (_, i) => i * xStep).map(v => <g key={v}>
      <path className="rock-chart__grid" d={`M${x(v)} ${y(maxZ)}V${bottom}`}/>
      <text className="rock-chart__tick" x={x(v)} y={bottom + 24} textAnchor="middle">{v}</text>
    </g>)}
    {Array.from({ length: Math.floor(maxZ / zStep) + 1 }, (_, i) => i * zStep).map(v => <g key={v}>
      <path className="rock-chart__grid" d={`M${left} ${y(v)}H${sectionEnd}`}/>
      <text className="rock-chart__tick" x={left - 16} y={y(v) + 5} textAnchor="end">{v}</text>
    </g>)}
    <path className="rock-chart__axis" d={`M${left} ${y(maxZ)}V${bottom}H${sectionEnd}`}/>
    <path d={`${ground}V${bottom}H${left}Z`} fill={`url(#${id}-earth)`}/>
    <path d={`${ground}V${bottom}H${left}Z`} fill={`url(#${id}-strata)`}/>
    <path className="rock-chart__ground" d={ground}/>
    <g clipPath={`url(#${id}-section)`}>
      {stage === 103 && benches.map((b, i) => <g key={b.a}>
        <path d={`M${x(b.a)} ${y(b.z)}H${x(b.b)}`} stroke={colors.berm} strokeWidth="5" strokeLinecap="round"/>
        <text className="rock-chart__label rock-chart__label--accent" x={x((b.a + b.b) / 2)} y={y(b.z) + 20} textAnchor="middle">{`B${i + 1}`}</text>
      </g>)}
      {selectedTrail.length > 1 && <path d={selectedPath} className="rock-chart__trail" stroke={colors.curve} strokeWidth={stage === 101 ? 1.5 : 2.3} opacity={stage === 101 ? .54 : .93}/>}
      {stage === 101 && selectedTrail.slice(1).map((rock, i) => {
        const previous = selectedTrail[i]
        return previous && previous.state === rock.state && (rock.state === 'slide' || rock.state === 'roll') && <path key={i}
          d={`M${mark(from(previous.x, previous.z))}L${mark(from(rock.x, rock.z))}`} className="rock-chart__trail"
          stroke={rock.state === 'slide' ? colors.slide : colors.roll} strokeWidth="3.2"/>
      })}
      {events.map((hit, i) => <EventMark key={i} hit={hit} at={from(hit.x, hit.z)} {...{ stage, selected }}/>) }
      {rocks.filter(rock => rock.state !== 'out' && rock.id !== selected).map(rock => <Sphere key={rock.id} {...{ rock, id }}
        at={from(rock.x, rock.z)} radius={Math.max(2, rock.d / 2 * scale)} selected={false}
        dimmed={rock.state === 'waiting' || (stage === 103 && (rock.state !== 'rest' || (rock.place !== 'B1' && rock.place !== 'B2')))}/>) }
      {velocity && <path d={`M${mark(from(velocity.x, velocity.z))}l${velocity.vx * velocityScale} ${-velocity.vz * velocityScale}`}
        stroke={colors.contact} strokeWidth="2" markerEnd={`url(#${id}-velocity)`}/>}
      {activeRock && activeRock.state !== 'out' && <Sphere rock={activeRock} {...{ id }} at={from(activeRock.x, activeRock.z)} selected radius={Math.max(2.5, activeRock.d / 2 * scale)}/>}
    </g>
    <Plan {...{ rocks, selected, maxX, id }} trail={selectedTrail}/>
    <text className="rock-chart__label" x={left} y={y(maxZ) - 12}>Cota (m)</text>
    <text className="rock-chart__label" x={(left + sectionEnd) / 2} y="355" textAnchor="middle">Distancia horizontal (m)</text>
  </>
}

export function RockChart({ stage, p, run, index, selected }: Props) {
  const id = useId()
  const frameIndex = stage <= 97 ? 0 : Math.max(0, Math.min(index, run.frames.length - 1))
  const frame = run.frames[frameIndex]
  const rocks = frame?.rocks ?? []
  const current = rocks.find(rock => rock.id === selected)
  const time = frame?.time ?? 0
  const status = stage <= 97 ? `${rocks.length} fragmentos` : `${num(time)} s${current ? ` · ${phase[current.state]}` : ''}`
  const legend: Legend[] = stage === 96 ? [
    { label: 'Fracción acumulada por masa', color: colors.curve, symbol: 'trail' },
    { label: 'Mediana por masa', color: colors.bounce, symbol: 'trail' },
  ] : stage === 97 ? [...sizes, focus] : [
    { label: 'Perfil del terreno', color: '#bda384' },
    { label: 'Trayectoria seleccionada', color: colors.curve, symbol: 'trail' },
    ...(stage === 98 ? [{ label: 'Velocidad en vuelo', color: colors.contact, symbol: 'trail' } as const] : []),
    ...(stage === 99 ? [{ label: 'Contacto con terreno', color: colors.contact, symbol: 'contact' } as const] : []),
    ...(stage === 100 ? [{ label: 'Rebote', color: colors.bounce, symbol: 'bounce' } as const] : []),
    ...(stage === 101 ? [{ label: 'Deslizamiento', color: colors.slide, symbol: 'trail' }, { label: 'Rodadura', color: colors.roll, symbol: 'trail' }] as const : []),
    ...(stage === 102 ? [{ label: 'Choque entre fragmentos', color: colors.pair, symbol: 'pair' } as const] : []),
    ...(stage === 103 ? [{ label: 'Bermas B1 y B2', color: colors.berm, symbol: 'trail' } as const] : []),
  ]
  return <figure className="rock-chart" data-stage={stage}>
    <div className="rock-chart__bar"><strong>{titles[stage]}</strong><span className="rock-chart__status">{status}</span></div>
    <svg className="rock-chart__plot" viewBox="0 0 700 370" role="img" aria-labelledby={`${id}-title ${id}-desc`}>
      <title id={`${id}-title`}>{titles[stage]}</title>
      <desc id={`${id}-desc`}>{stage === 96 ? 'Curva acumulada respecto de la masa total.' : stage === 97 ? 'Fragmentos esféricos ordenados por diámetro.' : 'Perfil de distancia horizontal y cota, con un recuadro en planta de las coordenadas Este y Norte.'}
        {stage > 96 && current ? ` Selección: fragmento ${current.id + 1}, diámetro ${num(current.d)} m y masa ${num(current.mass)} kg.` : ''}</desc>
      <defs><radialGradient id={`${id}-sphere`} cx="30%" cy="25%" r="75%">
        <stop stopColor="#fff" stopOpacity=".63"/><stop offset=".43" stopColor="#fff" stopOpacity="0"/>
        <stop offset="1" stopColor="#152637" stopOpacity=".59"/>
      </radialGradient></defs>
      {stage === 96 ? <Distribution {...{ rocks, id }}/> : stage === 97 ? <Catalog {...{ rocks, selected, id }}/>
        : <TerrainPlot {...{ stage, p, run, selected, rocks, id }} index={frameIndex}/>}
    </svg>
    <figcaption className="rock-chart__footer"><LegendList items={legend}/></figcaption>
  </figure>
}
