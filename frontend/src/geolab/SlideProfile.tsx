import { useId } from 'react'
import type { Settings, Zone } from './pitBlock'
import type { Material, Mode, Motion } from './slide'
import './SlideProfile.css'

type Props = { stage: number; motion: Motion; m: Material; mode: Mode; z: Zone; c: Settings }
type Point = [number, number]
type Tone = 'plane' | 'motion' | 'reach' | 'terrain'

const radians = Math.PI / 180
const format = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1 })
const modeLabel: Record<Mode, string> = { planar: 'Deslizamiento planar', wedge: 'Deslizamiento en cuña', topple: 'Volcamiento' }
const ink = { plane: '#84dfd1', motion: '#ffca83', reach: '#c1a9f2', weight: '#f6988f', muted: '#a0b0b8' }
const topics: Record<number, string> = {
  86: 'Geometría de la rampa',
  87: 'Fuerzas sobre el bloque',
  88: 'Traslación en la rampa',
  89: 'Perfil y planta de la cuña',
  90: 'Rotación sobre el pie',
  91: 'Fragmentación',
  92: 'Contacto con el pie de la rampa',
  93: 'Depósito aparente',
  94: 'Alcance horizontal',
  95: 'Avance y alcance en perfil',
}

const length = (value: number) => `${format.format(value)} m`
const angle = (value: number) => `${format.format(value)}°`
const points = (items: Point[]) => items.map(point => point.join(',')).join(' ')
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const offset = ([x, y]: Point, dx: number, dy: number): Point => [x + dx, y + dy]

function Label({ at, children, tone, align = 'start' }: {
  at: Point; children: string; tone?: Tone; align?: 'start' | 'middle' | 'end'
}) {
  return <text className="slide-profile__label" x={at[0]} y={at[1]} textAnchor={align} data-tone={tone}>{children}</text>
}

function Vector({ start, end, tone, id }: {
  start: Point; end: Point; tone: keyof typeof ink; id: string
}) {
  return <line className="slide-profile__vector" x1={start[0]} y1={start[1]} x2={end[0]} y2={end[1]}
    stroke={ink[tone]} markerEnd={`url(#${id}-arrow-${tone})`} />
}

function Dimension({ start, end, y, label, tone }: {
  start: Point; end: Point; y: number; label: string; tone: 'plane' | 'reach'
}) {
  const [a, b] = [start[0], end[0]]
  return <g>
    <path d={`M${a} ${start[1] + 4}V${y + 5}M${b} ${end[1] + 4}V${y + 5}`} className="slide-profile__guide" stroke={ink[tone]} opacity=".6" />
    <path d={`M${a} ${y}H${b}M${a - 4} ${y + 4}l8 -8M${b - 4} ${y + 4}l8 -8`} stroke={ink[tone]} strokeWidth="1.8" fill="none" />
    <Label at={[clamp((a + b) / 2, 130, 570), y + 25]} align="middle" tone={tone}>{label}</Label>
  </g>
}

function Plan({ c, motion, id }: { c: Settings; motion: Motion; id: string }) {
  const center: Point = [563, 175]
  function direction(bearing: number, size: number) {
    return offset(center, Math.sin(bearing * radians) * size, -Math.cos(bearing * radians) * size)
  }
  return <g>
    <rect x="456" y="40" width="214" height="258" rx="12" fill="#142732" stroke="#506673" />
    <Label at={[472, 67]}>Planta</Label>
    <circle cx={center[0]} cy={center[1]} r="63" fill="none" stroke="#61808a" strokeDasharray="3 5" />
    <path d={`M500 175H626M563 112V238`} className="slide-profile__grid" />
    <Label at={[563, 105]} align="middle" tone="plane">N</Label>
    <line x1={direction(c.j1.strike + 180, 62)[0]} y1={direction(c.j1.strike + 180, 62)[1]}
      x2={direction(c.j1.strike, 62)[0]} y2={direction(c.j1.strike, 62)[1]} stroke={ink.plane} strokeWidth="2.1" />
    <line x1={direction(c.j2.strike + 180, 62)[0]} y1={direction(c.j2.strike + 180, 62)[1]}
      x2={direction(c.j2.strike, 62)[0]} y2={direction(c.j2.strike, 62)[1]} stroke={ink.reach} strokeWidth="2.1" />
    {motion.dip > 0 && <Vector start={center} end={direction(motion.trend, 58)} tone="motion" id={id} />}
    <circle cx={center[0]} cy={center[1]} r="3.5" fill="#f2ece0" />
    <Label at={[474, 257]} tone="plane">{`J1 ${angle(c.j1.strike)}`}</Label>
    <Label at={[652, 257]} align="end" tone="reach">{`J2 ${angle(c.j2.strike)}`}</Label>
    {motion.dip > 0 && <Label at={[563, 283]} align="middle" tone="motion">{`Eje ${angle(motion.trend)}`}</Label>}
  </g>
}

function Forces({ at, dip, motion, id }: { at: Point; dip: number; motion: Motion; id: string }) {
  const down: Point = [Math.cos(dip), Math.sin(dip)]
  const normal: Point = [down[1], -down[0]]
  const weight = Math.max(motion.weight, 1)
  const guide = Math.max(motion.drive, motion.resistance, 1)
  const forceLength = (value: number, reference: number) => 28 + 49 * clamp(value / reference, 0, 1)
  const end = (direction: Point, value: number, reference: number): Point =>
    offset(at, direction[0] * forceLength(value, reference), direction[1] * forceLength(value, reference))
  const arrows: { end: Point; tone: keyof typeof ink; label: string; force: number }[] = [
    { end: end([0, 1], motion.weight, weight), tone: 'weight', label: 'P', force: motion.weight },
    { end: end(normal, motion.normal, weight), tone: 'plane', label: 'N', force: motion.normal },
    { end: end(down, motion.drive, guide), tone: 'motion', label: 'T', force: motion.drive },
    { end: end([-down[0], -down[1]], motion.resistance, guide), tone: 'reach', label: 'R', force: motion.resistance },
  ]
  return <g>
    {arrows.filter(arrow => arrow.force > 0).map(arrow => <g key={arrow.label}>
      <Vector start={at} end={arrow.end} tone={arrow.tone} id={id} />
      <text className="slide-profile__label" style={{ fill: ink[arrow.tone] }} x={arrow.end[0] + (arrow.tone === 'reach' ? -9 : 8)}
        y={arrow.end[1] + (arrow.tone === 'plane' || arrow.tone === 'reach' ? -7 : 12)}
        textAnchor={arrow.tone === 'reach' ? 'end' : 'start'}>{arrow.label}</text>
    </g>)}
    <circle cx={at[0]} cy={at[1]} r="4" fill="#f7ead1" />
  </g>
}

function Pivot({ base, motion, m, id }: { base: Point; motion: Motion; m: Material; id: string }) {
  const [x, y] = base
  const height = 125
  const width = height / m.ratio
  const arcStart = offset(base, 0, -height - 19)
  const arcEnd = offset(base, 105, -97)
  return <g>
    <path d={`M${x} ${y + 6}v-${height + 41}`} stroke={ink.muted} className="slide-profile__guide" opacity=".7" />
    {motion.angle !== m.tilt && <rect x={x - width} y={y - height} width={width} height={height}
      transform={`rotate(${m.tilt} ${x} ${y})`} fill="none" stroke={ink.muted} strokeDasharray="6 6" opacity=".58" />}
    <g transform={`rotate(${motion.angle} ${x} ${y})`}>
      <rect x={x - width} y={y - height} width={width} height={height} rx="2"
        fill={`url(#${id}-block)`} stroke={ink.motion} strokeWidth="2.5" />
      <path d={`M${x - width} ${y - height * .74}L${x} ${y - height * .61}M${x - width} ${y - height * .30}L${x} ${y - height * .42}`}
        stroke="#f6bf8d" opacity=".65" fill="none" />
    </g>
    <path d={`M${arcStart.join(' ')}A144 144 0 0 1 ${arcEnd.join(' ')}`} stroke={ink.motion} className="slide-profile__vector"
      markerEnd={`url(#${id}-arrow-motion)`} opacity={motion.active ? '1' : '.5'} />
    <circle cx={x} cy={y} r="6" fill={ink.plane} stroke="#142731" strokeWidth="2" />
    <Label at={offset(base, -11, 29)} align="end" tone="plane">Pivote</Label>
    <Label at={offset(base, 130, -120)} tone="motion">{`Giro ${angle(motion.angle)}`}</Label>
  </g>
}

function Fragments({ at, count, rotation }: { at: Point; count: number; rotation: number }) {
  const columns = Math.min(8, Math.ceil(Math.sqrt(count * 1.5)))
  return <g transform={`translate(${at.join(' ')}) rotate(${rotation})`}>{Array.from({ length: count }, (_, i) => {
    const col = i % columns
    const row = Math.floor(i / columns)
    const x = col * 9 + ((i * 7) % 6)
    const y = -7 - row * 7 - ((i * 3) % 4)
    const r = 3.2 + ((i * 7) % 5) * .52
    return <polygon key={i} points={points([[x - r, y], [x - r * .3, y - r], [x + r * .48, y - r * .67], [x + r, y], [x + r * .17, y + r * .55]])}
      fill={i % 3 ? '#ab7855' : '#d99b64'} stroke="#ffca8a" strokeWidth=".85" />
  })}</g>
}

export function SlideProfile({ stage, motion, m, mode, z, c }: Props) {
  const id = useId()
  const plan = stage === 89 && mode === 'wedge'
  const topple = mode === 'topple'
  const dip = clamp(motion.dip || (mode === 'planar' ? c.j1.dip : z.face.slope), 0, 90) * radians
  const rampX = m.length * Math.cos(dip)
  const rampZ = m.length * Math.sin(dip)
  const baseline = 309
  const originX = plan ? 76 : 104
  const edgeX = plan ? 415 : 640
  const resting = motion.active && motion.seconds >= motion.endTime
  const atFoot = motion.active && motion.seconds >= motion.impactTime
  const showReach = stage >= 94 && motion.active && motion.reach > 0 && !topple
  const extent = Math.max(rampX, motion.x, showReach ? motion.reach : 0, 1)
  const scale = Math.min((edgeX - originX - 24) / extent, 189 / Math.max(rampZ, motion.drop, 1))
  const from = ([x, drop]: Point): Point => [originX + x * scale, baseline + (drop - rampZ) * scale]
  const start = from([0, 0])
  const foot = from([rampX, rampZ])
  const current = from([motion.x, motion.drop])
  const crest: Point = [topple ? 290 : start[0], topple ? baseline - 15 : start[1]]
  const pivot: Point = [crest[0], crest[1]]
  const ground = topple
    ? `M12 ${crest[1]}H${crest[0]}L${crest[0] + 30} ${baseline}H688`
    : `M12 ${crest[1]}H${crest[0]}L${foot.join(' ')}H${plan ? 441 : 688}`
  const blockWidth = plan ? 51 : 65
  const blockHeight = plan ? 32 : 43
  const block = `M0 0L5 ${10 - blockHeight}L${blockWidth - 16} ${-blockHeight}L${blockWidth} ${10 - blockHeight}L${blockWidth - 3} 0Z`
  const clock = motion.active ? `${format.format(motion.seconds)} s · ${resting ? 'En reposo' : motion.seconds === 0 ? 'Inicio' : topple ? 'En rotación' : atFoot ? 'En piso' : 'En rampa'}` : 'En reposo'
  const haveFragments = stage >= 91 && !topple && motion.pieces > 1
  const showDeposit = stage >= 93 && haveFragments && resting
  const showTravel = stage >= 88 && !topple && motion.x > 0
  const sectionEnd = plan ? 441 : 688
  const deposits = Math.max(30, Math.min(80, 40 * (motion.bulk / Math.max(1, z.volume))))
  const depositCenter = clamp(current[0] + 18, foot[0] + 9, 662)
  const depositLeft = Math.max(foot[0], depositCenter - deposits / 2)
  const depositRight = Math.min(680, depositCenter + deposits / 2)
  const depositHeight = 13 + 17 * Math.max(0, motion.bulk / Math.max(1, z.volume) - 1)
  const deposit = points(([[0, 0], [.13, .32], [.27, .28], [.4, .88], [.56, 1], [.73, .57], [.85, .65], [1, 0]] as Point[])
    .map(([x, y]) => [depositLeft + x * (depositRight - depositLeft), baseline - y * depositHeight]))
  const lastDrop = from([motion.reach, rampZ])
  const showGuide = mode === 'planar' || motion.dip > 0
  const tick = extent > 200 ? 50 : extent > 90 ? 25 : extent > 40 ? 10 : 5
  const blockAngle = atFoot ? 0 : dip / radians
  const forceAnchor = offset(start, 31 * Math.cos(dip) + 20 * Math.sin(dip), 31 * Math.sin(dip) - 20 * Math.cos(dip))
  const labelX = clamp(foot[0] + 19, 125, edgeX - 49)
  const showBlock = !topple && !haveFragments

  return <figure className="slide-profile" data-stage={stage} data-mode={mode} data-active={motion.active}>
    <div className="slide-profile__bar">
      <strong>{topics[stage] ?? 'Perfil del deslizamiento'}</strong>
      <span className="slide-profile__status">{clock}</span>
    </div>
    <svg className="slide-profile__plot" viewBox="0 0 700 410" role="img" aria-labelledby={`${id}-title ${id}-desc`}>
      <title id={`${id}-title`}>{modeLabel[mode]} · perfil esquemático</title>
      <desc id={`${id}-desc`}>{topple
        ? `Bloque sobre un pivote. Giro actual ${angle(motion.angle)}.`
        : `Avance horizontal ${length(motion.x)}, descenso ${length(motion.drop)}, alcance final ${length(motion.reach)}.`}
        {plan ? ` Rumbos J1 ${angle(c.j1.strike)}, J2 ${angle(c.j2.strike)}. Eje de la cuña ${angle(motion.trend)}.` : ''}
        {haveFragments ? ` ${motion.pieces} fragmentos representados.` : ''}</desc>
      <defs>
        <linearGradient id={`${id}-rock`} x2=".2" y2="1">
          <stop stopColor="#765b45" /><stop offset=".58" stopColor="#4c4037" /><stop offset="1" stopColor="#29313a" />
        </linearGradient>
        <linearGradient id={`${id}-block`} x2=".2" y2="1">
          <stop stopColor="#d2a374" /><stop offset=".62" stopColor="#9d663d" /><stop offset="1" stopColor="#68462e" />
        </linearGradient>
        <pattern id={`${id}-rock-texture`} width="128" height="75" patternUnits="userSpaceOnUse">
          <path d="M-5 12 18 7 42 16 67 12 93 23 131 20M-5 46 21 37 43 46 61 43 89 53 113 48 131 54M-5 66 21 62 45 66 76 63 97 73 133 69"
            fill="none" stroke="#c2a483" strokeWidth="1" opacity=".29" />
          <path d="M15 -5 20 14 12 29 21 37 18 55 25 69 23 79M55 -3 49 13 57 30 51 48 59 63 55 80M101 -4 94 22 109 36 104 53 111 71 107 80"
            fill="none" stroke="#1c2126" strokeWidth="1.4" opacity=".49" />
          <path d="M24 19 42 16 54 29 38 35 30 32ZM68 43 88 52 80 58 64 54ZM104 53 121 56 128 69 111 69Z"
            fill="#dcc29e" opacity=".09" />
        </pattern>
        <pattern id={`${id}-deposit`} width="8" height="8" patternUnits="userSpaceOnUse">
          <path d="M-2 2 2-2M0 8 8 0M6 10 10 6" stroke="#ffcf95" strokeWidth="1" opacity=".55" />
        </pattern>
        {Object.entries(ink).map(([name, color]) => <marker key={name} id={`${id}-arrow-${name}`}
          markerWidth="7" markerHeight="7" refX="5.8" refY="3.5" orient="auto" viewBox="0 0 7 7">
          <path d="M0 .2 7 3.5 0 6.8 1.7 3.5Z" fill={color} />
        </marker>)}
      </defs>

      <path d={`${ground}V398H12Z`} fill={`url(#${id}-rock)`} />
      <path d={`${ground}V398H12Z`} fill={`url(#${id}-rock-texture)`} />
      {!topple && <g>
        {[83, 139, 195, 251, baseline].map(y => <path key={y} d={`M36 ${y}H${sectionEnd}`} className="slide-profile__grid" />)}
        {Array.from({ length: Math.floor(extent / tick) + 1 }, (_, i) => {
          const x = from([i * tick, 0])[0]
          return <g key={i}>
            <path d={`M${x} 88V${baseline + 9}`} className="slide-profile__grid" />
            {stage !== 87 && <text x={x} y={baseline + 27} textAnchor="middle" className="slide-profile__tick">{i * tick}</text>}
          </g>
        })}
        {stage !== 87 && <text x={sectionEnd - 8} y={baseline + 27} textAnchor="end" className="slide-profile__tick">m</text>}
      </g>}
      <path d={ground} className="slide-profile__rock-edge" />
      {topple
        ? <Pivot base={pivot} motion={motion} m={m} id={id} />
        : <>
          {showGuide && <path d={`M${start.join(' ')}L${foot.join(' ')}`} className="slide-profile__feature" opacity={stage <= 90 ? '1' : '.55'} />}
          <circle cx={foot[0]} cy={foot[1]} r={stage === 92 ? 6 : 4} fill={stage === 92 && atFoot ? ink.motion : ink.plane} stroke="#172b35" strokeWidth="1.5" />
          {stage === 86 && <>
            <Label at={[20, clamp(start[1] + 30, 151, 333)]}>Corona</Label>
            <Label at={[clamp((start[0] + foot[0]) / 2, 145, 578), clamp((start[1] + foot[1]) / 2 - 20, 107, 279)]}
              tone="plane">{`Rampa ${length(m.length)}`}</Label>
            <Label at={[clamp(foot[0] - 24, 144, 545), baseline + 63]} tone="plane">{`Buzamiento ${angle(dip / radians)}`}</Label>
          </>}
          {showTravel && <>
            <path d={`M${start.join(' ')}L${atFoot ? `${foot.join(' ')}L` : ''}${current.join(' ')}`}
              className="slide-profile__guide" stroke={ink.motion} style={{ strokeWidth: 3 }} />
            <path d={block} fill="none" stroke={ink.motion} strokeDasharray="5 6" opacity=".5"
              transform={`translate(${start.join(' ')}) rotate(${dip / radians})`} />
          </>}
          {showBlock && <g transform={`translate(${current.join(' ')}) rotate(${blockAngle})`}>
            <path d={block} fill={`url(#${id}-block)`} stroke={ink.motion} strokeWidth="2.1" />
            <path d={`M6 ${-blockHeight + 13}l16 9 ${blockWidth - 43} -6 13 5M6 -7l16 -5 ${blockWidth - 42} 5 14 -10`}
              fill="none" stroke="#fad4ab" opacity=".56" />
          </g>}
          {stage === 87 && <Forces at={forceAnchor} dip={dip} motion={motion} id={id} />}
          {stage === 88 && showTravel && <Label at={[clamp(current[0] + 22, 137, 544), clamp(current[1] - 27, 77, 281)]} tone="motion">
            {`Avance ${length(motion.x)}`}
          </Label>}
          {stage === 92 && atFoot && <g transform={`translate(${foot.join(' ')})`}>
            <path d="M-27 -15l-13 -12M-16 -26l-5 -18M-5 -27l4 -13M10 -19l13 -13" stroke={ink.motion} strokeWidth="2" strokeLinecap="round" opacity=".88" />
          </g>}
          {showDeposit && <g>
            <polygon points={deposit} fill="#a17150" stroke={ink.motion} strokeWidth="1.5" />
            <polygon points={deposit} fill={`url(#${id}-deposit)`} />
          </g>}
          {haveFragments && <Fragments at={current} count={motion.pieces} rotation={blockAngle} />}
          <Label at={[labelX, baseline - (stage === 92 && atFoot ? 51 : 26)]} align="middle" tone={stage === 92 ? 'motion' : 'plane'}>Pie de rampa</Label>
          {stage === 91 && haveFragments && <Label at={[clamp(current[0], 154, 554), current[1] - 77]} align="middle" tone="motion">
            {`${motion.pieces} fragmentos`}
          </Label>}
          {stage === 93 && showDeposit && <Label at={[clamp(depositCenter, 173, 553), baseline - 78]} align="middle" tone="motion">Depósito aparente</Label>}
          {showReach && <Dimension start={start} end={lastDrop} y={365}
            label={`Alcance final ${length(motion.reach)}`} tone="reach" />}
          {plan && <Plan c={c} motion={motion} id={id} />}
        </>}
    </svg>

    <figcaption className="slide-profile__caption">
      <ul className="slide-profile__legend" aria-label="Leyenda">
        <li><i data-tone="terrain" aria-hidden="true" /> Macizo</li>
        {(topple || showGuide) && <li><i data-tone="plane" aria-hidden="true" /> {topple ? 'Pivote' : mode === 'wedge' ? 'Eje de la cuña en perfil' : 'Plano de deslizamiento'}</li>}
        <li><i data-tone="motion" aria-hidden="true" /> {haveFragments ? 'Fragmentos' : 'Bloque'}</li>
        {stage === 87 && <li>P peso · N normal · T motriz · R resistencia · flechas esquemáticas</li>}
        {showReach && <li><i data-tone="reach" aria-hidden="true" /> Proyección final</li>}
      </ul>
    </figcaption>
  </figure>
}
