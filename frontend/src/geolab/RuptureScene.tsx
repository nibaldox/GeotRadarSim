import { useEffect, useId, useRef, useState } from 'react'
import { rupture, type Setup, type State } from './rupture'
import './RuptureScene.css'

type Props = {
  c: Setup
  s: State
  stage: number
  radar: [number, number]
  reference: boolean
  step?: number
}

type Point = [number, number]
type DimensionProps = { from: Point; to: Point; label: string; tone?: string; lift?: number }

const number = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2 })
const length = (value: number) => `${number.format(value)} m`

function path(points: Point[]) {
  return points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`).join(' ')
}

function Dimension({ from, to, label, tone, lift = 0 }: DimensionProps) {
  const vertical = from[0] === to[0]
  const [dx, dy] = vertical ? [5, 0] : [0, 5]
  return <g className="rupture-scene__dimension" data-tone={tone}>
    <path d={`${path([from, to])} ${path([[from[0] - dx, from[1] - dy], [from[0] + dx, from[1] + dy]])} ${path([[to[0] - dx, to[1] - dy], [to[0] + dx, to[1] + dy]])}`} />
    <text x={(from[0] + to[0]) / 2 + (vertical ? 7 : 0)} y={(from[1] + to[1]) / 2 - (vertical ? lift : 8)}
      textAnchor={vertical ? 'start' : 'middle'} dominantBaseline={vertical ? 'middle' : 'auto'}>{label}</text>
  </g>
}

function SceneSwitch({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: string }) {
  return <button type="button" className="rupture-scene__switch" aria-pressed={pressed} onClick={onClick}>
    <span aria-hidden="true" />{children}
  </button>
}

function LegendItem({ tone, children }: { tone: string; children: string }) {
  return <li><i data-tone={tone} aria-hidden="true" />{children}</li>
}

export function RuptureScene({ c, s, stage, radar, reference, step = .25 }: Props) {
  const id = useId()
  const plot = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(780)
  const [dimensions, setDimensions] = useState(true)
  const [trace, setTrace] = useState(true)
  useEffect(() => {
    const node = plot.current
    if (!node) return
    function resize(value: number) {
      if (value > 0) setWidth(Math.round(value))
    }
    resize(node.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => { if (entry) resize(entry.contentRect.width) })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const small = width < 490
  const height = Math.round(Math.min(400, Math.max(290, width * .48)))
  const inset = small ? 20 : 34
  const top = small ? 42 : 40
  const footer = 48
  const leftDomain = -c.D - Math.max(c.H * .47, 5)
  const hasRadar = stage === 58 || stage === 63 || stage === 64
  const impact = rupture(c, 18, s.flight)
  const rightDomain = Math.max(impact.gap + (small ? 5 : 6.5), hasRadar ? radar[0] + (small ? 3.8 : 4.7) : 0)
  const ceiling = Math.max(c.H + c.B, hasRadar ? radar[1] : 0, stage === 63 ? 20 : 0)
  const scale = Math.min((width - 2 * inset) / (rightDomain - leftDomain), (height - top - footer) / ceiling)
  const left = (width - (rightDomain - leftDomain) * scale) / 2
  const floor = Math.min(height - footer, (height + ceiling * scale) / 2)
  const x = (y: number) => left + (y - leftDomain) * scale
  const z = (elevation: number) => floor - elevation * scale
  const point = (y: number, elevation: number): Point => [x(y), z(elevation)]
  const edge = x(0)
  const rear = x(-c.D)
  const bench = z(c.H)
  const crest = z(c.H + c.B)
  const blockLeft = x(s.y)
  const blockRight = x(s.y + c.D)
  const blockTop = z(s.z + c.B)
  const blockBase = z(s.z)
  const blockWidth = c.D * scale
  const blockHeight = c.B * scale
  const fractureEnd = z(c.H + c.B - s.depth)
  const [targetX, targetY] = point(s.y + c.D, s.z + c.B / 2)
  const [radarX, radarY] = point(...radar)
  const canTrace = s.hour >= 18 || stage === 57 || stage === 61 || stage === 62
  const flightVisible = trace && canTrace
  const progress = s.hour >= 18 ? Math.min(s.sec, s.flight) : 0
  const sampleEnd = Math.min(s.sec, Math.ceil(s.flight / step) * step)
  const readings = stage === 64 && s.hour >= 18 && trace
    ? Array.from({ length: Math.floor(sampleEnd / step + 1e-9) + 1 }, (_, i) => rupture(c, 18, i * step)) : []
  const showReach = stage === 62 && s.phase === 'rest' && dimensions
  const showEnergy = stage === 61 && dimensions && s.z > 0
  const showGap = stage === 56 && dimensions && s.hour >= 12 && s.hour < 18 && s.gap > 0
  const showFracture = s.depth > 0
  const markFracture = showFracture && stage === 55 && dimensions
  const volumeChange = stage === 60 && s.fill > 0
  const gridInterval = scale >= 8 ? 2 : 5
  const verticalGrid = Math.ceil(ceiling / gridInterval)
  const horizontalGrid = Math.floor(rightDomain / gridInterval) - Math.ceil(leftDomain / gridInterval) + 1

  function flightPath(until: number) {
    return path(Array.from({ length: 25 }, (_, i) => {
      const frame = rupture(c, 18, until * i / 24)
      return point(frame.y + c.D / 2, frame.z + c.B / 2)
    }))
  }

  const groundPath = path([[0, crest], [rear, crest], [rear, bench], [edge, bench], [edge, floor], [width, floor], [width, height], [0, height]]) + ' Z'
  const axisX = width - (small ? 41 : 53)
  const axisY = hasRadar ? 55 : floor - (small ? 37 : 52)
  const gapLabelY = crest - (small ? 13 : 16)
  const contactLeft = x(impact.y)
  const contactRight = x(impact.gap)
  const launched = s.hour >= 18
  const landed = s.phase === 'rest'
  const showEvents = stage === 65
  const axisPath = `M${axisX - 17},${axisY}h34m-4,-3 4,3-4,3 M${axisX - 17},${axisY}v-34m-3,4 3,-4 3,4`

  return <figure className="rupture-scene" data-stage={stage}>
    <div className="rupture-scene__header">
      <h3>Sección y–z</h3>
      <div role="group" aria-label="Capas del visor" className="rupture-scene__switches">
        <SceneSwitch pressed={dimensions} onClick={() => setDimensions(value => !value)}>Cotas</SceneSwitch>
        {canTrace && <SceneSwitch pressed={trace} onClick={() => setTrace(value => !value)}>Trayectoria</SceneSwitch>}
      </div>
    </div>
    <div className="rupture-scene__plot" ref={plot} style={{ aspectRatio: `${width} / ${height}` }}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={`${id}-title ${id}-description`}>
        <title id={`${id}-title`}>Sección transversal del banco y bloque sintético</title>
        <desc id={`${id}-description`}>{`El frente del banco está en y igual a 0 y el piso en z igual a 0. La cara trasera del bloque está en y ${length(s.y)} y su base a ${length(s.z)} del piso. La sección usa la misma escala horizontal y vertical. El ancho transversal es ${length(c.W)}.`}</desc>
        <defs>
          <linearGradient id={`${id}-rock-fill`} x2="0" y2="1">
            <stop stopColor="#755b45" /><stop offset=".68" stopColor="#41372e" /><stop offset="1" stopColor="#252529" />
          </linearGradient>
          <linearGradient id={`${id}-block-fill`} x2=".8" y2="1">
            <stop stopColor="#a96835" /><stop offset=".56" stopColor="#80512e" /><stop offset="1" stopColor="#573c2c" />
          </linearGradient>
          <pattern id={`${id}-rock-texture`} width="158" height="92" patternUnits="userSpaceOnUse">
            <path d="M-19 5 15 9 42 5 73 14 99 12 129 24 170 19M-10 40 18 37 43 44 67 39 96 49 124 44 168 54M-14 75 9 73 41 80 66 72 89 75 112 69 144 78 169 74" fill="none" stroke="#ddbc91" strokeWidth=".9" opacity=".23" />
            <path d="M-8 7 6 11 18 39 11 55 28 77 22 96M53 -5 47 17 67 39 56 56 66 72 61 95M94 -8 99 12 89 27 96 49 82 61 89 75 82 93M132 -9 123 10 129 24 117 38 124 44 141 63 144 78 139 93" fill="none" stroke="#17151a" strokeWidth="1.5" opacity=".55" />
            <path d="M16 12 39 8 52 16 45 24 27 23Z M71 42 94 52 82 58 64 54Z M105 16 130 28 120 35 100 30Z M19 55 34 61 29 72 24 75Z M118 73 143 82 141 91 114 86Z" fill="#edc99b" opacity=".08" />
            <path d="M35 31h5m25-10h3m60 14h4M20 62h3m22-10h5m47 10h4m9 23h5m30-54h3M63 83h4m-23 4h3" fill="none" stroke="#e1bf92" strokeWidth="1.2" strokeLinecap="round" opacity=".36" />
          </pattern>
          <pattern id={`${id}-cut`} width="6" height="6" patternUnits="userSpaceOnUse">
            <path d="M0 6 6 0" stroke="#ff9eac" strokeWidth="1.1" />
          </pattern>
          <pattern id={`${id}-fill`} width="6" height="6" patternUnits="userSpaceOnUse">
            <path d="M0 0 6 6" stroke="#7ce1ce" strokeWidth="1.15" />
          </pattern>
          <clipPath id={`${id}-ground`}><path d={groundPath} /></clipPath>
          <clipPath id={`${id}-plot-clip`}><rect width={width} height={height} /></clipPath>
        </defs>

        <g className="rupture-scene__grid" clipPath={`url(#${id}-plot-clip)`}>
          {Array.from({ length: verticalGrid }, (_, i) => {
            const elevation = (i + 1) * gridInterval
            return <line key={elevation} x1="0" x2={width} y1={z(elevation)} y2={z(elevation)} />
          })}
          {Array.from({ length: horizontalGrid }, (_, i) => {
            const distance = (Math.ceil(leftDomain / gridInterval) + i) * gridInterval
            return <line key={distance} x1={x(distance)} x2={x(distance)} y1="0" y2={floor} />
          })}
        </g>
        <path d={groundPath} fill={`url(#${id}-rock-fill)`} />
        <g clipPath={`url(#${id}-ground)`} className="rupture-scene__strata">
          {[.06, .29, .61, .79, 1.03].map((fraction, i) => {
            const y = crest + (floor - crest) * fraction
            return <path key={fraction} strokeWidth={i % 2 ? 2 : 4}
              d={`M0 ${y} C${width * .16} ${y + 8} ${width * .33} ${y - 15} ${width * .49} ${y + 9} S${width * .82} ${y + 12} ${width} ${y + 4}`} />
          })}
          <rect width={width} height={height} fill={`url(#${id}-rock-texture)`} />
        </g>
        <path d={path([[0, crest], [rear, crest], [rear, bench], [edge, bench], [edge, floor], [width, floor]])} className="rupture-scene__terrain-edge" />

        {reference && <rect className="rupture-scene__reference" x={rear} y={crest} width={blockWidth} height={blockHeight} />}
        {flightVisible && <g>
          <path d={flightPath(s.flight)} className="rupture-scene__flight-plan" />
          {progress > 0 && <path d={flightPath(progress)} className="rupture-scene__flight-history" />}
        </g>}
        {volumeChange && <rect className="rupture-scene__cut" x={rear} y={crest} width={Math.min(c.D, s.gap) * scale} height={blockHeight}
          fill={`url(#${id}-cut)`}><title>Sección del volumen liberado</title></rect>}

        <g className="rupture-scene__block" data-phase={s.phase}>
          <rect x={blockLeft} y={blockTop} width={blockWidth} height={blockHeight} fill={`url(#${id}-block-fill)`} />
          <rect x={blockLeft} y={blockTop} width={blockWidth} height={blockHeight} fill={`url(#${id}-rock-texture)`} stroke="none" />
          <path className="rupture-scene__block-shine" d={`M${blockLeft + 2},${blockTop + 2}H${blockRight - 2}M${blockRight - 2},${blockTop + 2}V${blockBase - 2}`} />
        </g>
        {volumeChange && <rect className="rupture-scene__fill" x={Math.max(edge, blockLeft)} y={blockTop} width={Math.min(c.D, s.gap) * scale}
          height={blockHeight} fill={`url(#${id}-fill)`}><title>Sección del volumen ocupado en la nueva posición</title></rect>}
        {stage === 62 && flightVisible && <g className="rupture-scene__contact" transform={`translate(${contactRight} ${floor})`}>
          <title>Contacto con el piso en el borde frontal</title><circle r="5" /><path d="M-10 0H10M0 -10V10" />
        </g>}

        {showFracture && <g className="rupture-scene__fracture">
          <path d={path([[rear, crest], [rear + .9, crest + (fractureEnd - crest) * .26],
            [rear - 1.25, crest + (fractureEnd - crest) * .58], [rear + .7, crest + (fractureEnd - crest) * .78], [rear, fractureEnd]])} />
          {markFracture && <circle cx={rear} cy={fractureEnd} r="3" />}
        </g>}

        {hasRadar && <g className="rupture-scene__radar">
          {stage === 63 && [2, 8, 20].filter(value => value !== radar[1]).map(value =>
            <g key={value} className="rupture-scene__radar-alt">
              <title>Radar alternativo a cota {length(value)}</title>
              <line x1={radarX} y1={z(value)} x2={targetX} y2={targetY} />
              <circle cx={radarX} cy={z(value)} r="3" />
              <text x={radarX - 8} y={z(value) - 6} textAnchor="end">{length(value)}</text>
            </g>)}
          <line x1={radarX} y1={radarY} x2={targetX} y2={targetY} />
          <circle cx={targetX} cy={targetY} r="3.7" />
          <g transform={`translate(${radarX} ${radarY})`} className="rupture-scene__radar-icon">
            <circle r="7" /><path d="M-3 -3 4 0-3 3ZM0 7v6m-5 0h10" />
          </g>
          <text x={radarX} y={radarY - 12} textAnchor="middle">{stage === 63 ? `Radar ${length(radar[1])}` : 'Radar'}</text>
        </g>}

        {readings.map((frame, index) => {
          const [px, py] = point(frame.y + c.D, frame.z + c.B / 2)
          return <circle className="rupture-scene__sample" key={index} cx={px} cy={py} r="2.8">
            <title>{number.format(index * step)} s{frame.phase === 'rest' ? ' · Las muestras en reposo comparten esta posición' : ''}</title>
          </circle>
        })}

        {dimensions && <g>
          <Dimension from={[Math.max(25, left + 9), bench]} to={[Math.max(25, left + 9), floor]} label={`H ${length(c.H)}`} />
          <Dimension from={[blockLeft, blockTop + (showGap ? 17 : -13)]} to={[blockRight, blockTop + (showGap ? 17 : -13)]} label={`D ${length(c.D)}`} />
          <Dimension from={[blockRight + 10, blockTop]} to={[blockRight + 10, blockBase]} label={`B ${length(c.B)}`} lift={hasRadar ? 12 : 0} />
          {markFracture && <g className="rupture-scene__fracture-note">
            <path d={`M${rear - 5} ${fractureEnd} H${Math.max(10, rear - 23)} L${Math.max(10, rear - 29)} ${fractureEnd - 7}`} />
            <text x={Math.max(10, rear - 32)} y={fractureEnd - 11} textAnchor={rear > 140 ? 'end' : 'middle'}>
              {small ? length(s.depth) : `Grieta · ${length(s.depth)}`}
            </text>
          </g>}
          {showGap && <Dimension from={[rear, gapLabelY]} to={[blockLeft, gapLabelY]} label={`Apertura ${length(s.gap)}`} tone="fracture" />}
          {showEnergy && <Dimension from={[Math.max(edge + 12, blockLeft - 13), blockBase]} to={[Math.max(edge + 12, blockLeft - 13), floor]}
            label={`z ${length(s.z)}`} tone="energy" />}
          {showReach && <g>
            <Dimension from={[edge, floor + 20]} to={[contactLeft, floor + 20]} label={`Trasero ${length(impact.y)}`} tone="reach" />
            <Dimension from={[edge, floor + 38]} to={[contactRight, floor + 38]} label={`Frontal ${length(impact.gap)}`} tone="reach" />
          </g>}
        </g>}

        <g className="rupture-scene__axis" aria-hidden="true">
          <path d={axisPath} />
          <text x={axisX + 23} y={axisY + 4}>y</text>
          <text x={axisX - 17} y={axisY - 42} textAnchor="middle">z</text>
          <text x={edge - 7} y={bench + 16} textAnchor="end">Plataforma</text>
          <text x={edge - 7} y={floor + (showReach ? -8 : 16)} textAnchor="end">y = 0</text>
          <path d={`M${edge} ${floor - 4}v9`} />
          <text x={width - 12} y={floor + 16} textAnchor="end">z = 0</text>
        </g>
        {showEvents && <g className="rupture-scene__events">
          <g transform={`translate(${rear} ${crest})`}><title>0 h · Inicio de la fractura</title><circle r="11" /><text y=".5">1</text></g>
          {s.hour >= 12 && <g transform={`translate(${rear} ${bench})`}><title>12 h · Inicio del deslizamiento</title><circle r="11" /><text y=".5">2</text></g>}
          {launched && <g transform={`translate(${x(c.D / 2)} ${z(c.H + c.B / 2)})`}><title>18 h · Separación</title><circle r="11" /><text y=".5">3</text></g>}
          {landed && <g transform={`translate(${x(impact.y + c.D / 2)} ${z(c.B / 2)})`}><title>Impacto y detención</title><circle r="11" /><text y=".5">4</text></g>}
        </g>}
      </svg>
    </div>
    <figcaption className="rupture-scene__caption">
      <ul className="rupture-scene__legend" aria-label="Leyenda de la sección">
        <LegendItem tone="terrain">Macizo</LegendItem>
        <LegendItem tone="block">Bloque</LegendItem>
        {showFracture && <LegendItem tone="fracture">Grieta</LegendItem>}
        {reference && <LegendItem tone="reference">Perfil inicial</LegendItem>}
        {flightVisible && <LegendItem tone="flight">Trayectoria del centro</LegendItem>}
        {hasRadar && <LegendItem tone="radar">Visual radar</LegendItem>}
        {stage === 63 && <LegendItem tone="alternative">Visuales alternativas</LegendItem>}
        {volumeChange && <><LegendItem tone="cut">Volumen liberado</LegendItem><LegendItem tone="fill">Volumen ocupado</LegendItem></>}
        {readings.length > 0 && <LegendItem tone="sample">Instantes de muestreo</LegendItem>}
        {showEvents && <LegendItem tone="event">Hitos del escenario</LegendItem>}
      </ul>
      {dimensions && <span className="rupture-scene__width">W {length(c.W)} en x</span>}
    </figcaption>
  </figure>
}
