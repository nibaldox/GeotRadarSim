import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react'
import {
  clampZoneValue, defaultZones, moveZoneVertex, translateZone, zoneBounds,
  zoneCsv, zoneHorizon, zoneSchedule, zoneState,
} from './zones'
import type { ZoneConfig, ZoneDefinition, ZonePhase, ZonePoint, ZoneState, ZoneTiming } from './zones'
import './ZonesView.css'

type Props = {
  save: (filename: string, blob: Blob) => void
  onChange: (config: ZoneConfig) => void
  initial: ZoneConfig
}

type Drag = {
  pointer: number
  id: string
  vertex: number | null
  from: ZonePoint
  vertices: ZonePoint[]
}

const clock = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2 })
const phaseText: Record<ZonePhase, string> = { waiting: 'En espera', moving: 'En movimiento', collapsed: 'Colapsada' }
const pointColor = (index: number): CSSProperties => ({ '--zone-color': `var(--zones-tone-${index % 3})` } as CSSProperties)
const mapLeft = 32
const mapTop = 12
const mapX = (x: number) => mapLeft + x
const mapY = (y: number) => mapTop + zoneBounds.height - y
const dateLabel = (hours: number) => `${clock.format(hours)} h`
const arrowOffsets: Record<string, ZonePoint> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
  ArrowDown: { x: 0, y: -1 }, ArrowUp: { x: 0, y: 1 },
}

function NumberField({ label, value, min, max, step, onChange }: {
  label: string; value: number; min: number; max: number; step: number; onChange: (value: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return <label className="zones-field">
    <span>{label}</span>
    <input type="number" min={min} max={max} step={step} value={draft ?? value}
      onChange={event => {
        const next = event.currentTarget.valueAsNumber
        setDraft(event.currentTarget.value)
        if (Number.isFinite(next) && next >= min && next <= max) onChange(next)
      }}
      onBlur={event => {
        const next = event.currentTarget.valueAsNumber
        if (Number.isFinite(next)) onChange(clampZoneValue(next, min, max))
        setDraft(null)
      }}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
  </label>
}

export function ZonesView({ save, onChange, initial }: Props) {
  const [config, setConfig] = useState(initial)
  const current = useRef(initial)
  const [selected, setSelected] = useState(initial.zones[0]?.id ?? '')
  const [cursor, setCursor] = useState(0)
  const [playing, setPlaying] = useState(false)
  const schedule = useMemo(() => zoneSchedule(config), [config])
  const horizon = useMemo(() => zoneHorizon(config), [config])
  const time = Math.min(cursor, horizon)
  const states = schedule.map(zone => zoneState(zone, time))
  const source = states.find(zone => zone.id === config.sourceId) ?? states[0]
  const selectedIndex = Math.max(0, states.findIndex(zone => zone.id === selected))
  const zone = config.zones[selectedIndex]
  const active = states[selectedIndex]
  const csv = () => save('zonas-sinteticas.csv', new Blob([zoneCsv(config)], { type: 'text/csv;charset=utf-8' }))

  useEffect(() => {
    if (!playing) return
    let previous = performance.now()
    const tick = window.setInterval(() => {
      const now = performance.now()
      const elapsed = (now - previous) / 1000
      previous = now
      setCursor(value => Math.min(horizon, value + elapsed * 4))
    }, 80)
    return () => window.clearInterval(tick)
  }, [playing, horizon])

  useEffect(() => {
    if (playing && time >= horizon) setPlaying(false)
  }, [playing, time, horizon])

  function update(next: ZoneConfig) {
    current.current = next
    setConfig(next)
    onChange(next)
  }

  function editZone(id: string, patch: Partial<ZoneDefinition>) {
    const all = current.current.zones
    const previous = all.find(item => item.id === id)
    if (!previous || Object.entries(patch).every(([key, value]) => previous[key as keyof ZoneDefinition] === value)) return
    update({ ...current.current, zones: all.map(item => item.id === id ? { ...item, ...patch } : item) })
  }

  function seek(next: number) {
    setPlaying(false)
    setCursor(next)
  }

  function togglePlayback() {
    if (!playing && time >= horizon) setCursor(0)
    setPlaying(!playing)
  }

  const distance = active?.distance
  const mode = config.mode
  return <section className="geo-zones" aria-label="Simulación de zonas de falla">
    <div className="zones-toolbar">
      <div className="zones-mode">
        <label className="zones-field"><span>Modo de activación</span>
          <select value={mode} onChange={event => update({ ...current.current, mode: event.target.value as ZoneConfig['mode'] })}>
            <option value="independent">Independiente</option>
            <option value="propagation">Propagación</option>
          </select>
        </label>
        {mode === 'propagation' && source && <>
          <label className="zones-field"><span>Zona de origen</span>
            <select value={source.id} onChange={event => update({ ...current.current, sourceId: event.target.value })}>
              {config.zones.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <NumberField label="Velocidad del frente (m/h)" value={config.frontSpeed} min={2} max={300} step={1}
            onChange={frontSpeed => {
              if (frontSpeed !== current.current.frontSpeed) update({ ...current.current, frontSpeed })
            }} />
        </>}
      </div>
      <div className="zones-actions">
        <button type="button" className="zones-button" onClick={() => { seek(0); setSelected(defaultZones.zones[0]?.id ?? ''); update(defaultZones) }}>
          Restaurar zonas
        </button>
        <button type="button" className="zones-button zones-export" onClick={csv}>Exportar CSV</button>
      </div>
    </div>

    <div className="zones-main">
      <figure className="zones-card zones-plan">
        <figcaption>
          <strong>Planta de fallas</strong>
          <span>Coordenadas locales · m</span>
        </figcaption>
        <ZoneMap states={states} selected={active?.id} select={setSelected}
          front={mode === 'propagation' && source && time >= source.onset
            ? { x: source.x, y: source.y, radius: (time - source.onset) * config.frontSpeed }
            : null}
          sourceId={mode === 'propagation' ? source?.id : undefined}
          move={(id, vertices) => editZone(id, { vertices })} />
        <div className="zones-map-guide">
          <span>Arrastra una zona o sus vértices.</span>
          {mode === 'propagation' && <span className="zones-front-key">Frente de propagación</span>}
        </div>
      </figure>

      <div className="zones-detail">
        {zone && active && <section className="zones-card zones-inspector" aria-label="Ajustes de la zona seleccionada">
          <div className="zones-selector" role="group" aria-label="Seleccionar zona de falla">
            {states.map((item, index) => <button type="button" key={item.id}
              style={pointColor(index)} aria-pressed={item.id === zone.id} onClick={() => setSelected(item.id)}>
              <i className="zones-dot" aria-hidden="true" />{item.label}
            </button>)}
          </div>
          <div className="zones-edit">
            <NumberField key={zone.id + '-onset'} label="Activación desde (h)" value={zone.onset} min={0} max={72} step={.25}
              onChange={onset => editZone(zone.id, { onset })} />
            <NumberField key={zone.id + '-duration'} label="Duración hasta colapso (h)" value={zone.duration} min={1} max={72} step={.25}
              onChange={duration => editZone(zone.id, { duration })} />
            <NumberField key={zone.id + '-amplitude'} label="Desplazamiento guía (mm)" value={zone.amplitude} min={1} max={1000} step={1}
              onChange={amplitude => editZone(zone.id, { amplitude })} />
          </div>
          <p className="zones-effective">
            Activa <button type="button" aria-label={`Ir a la activación de ${active.label}`}
              onClick={() => seek(active.onset)}>{dateLabel(active.onset)}</button>
            <span aria-hidden="true">·</span>
            Colapsa <button type="button" aria-label={`Ir al colapso de ${active.label}`}
              onClick={() => seek(active.collapse)}>{dateLabel(active.collapse)}</button>
            {distance !== null && distance !== undefined && distance > 0 && <>
              <span aria-hidden="true">·</span><span>{clock.format(distance)} m al origen</span>
            </>}
          </p>
        </section>}
        <ZoneChart schedule={schedule} current={states} time={time} horizon={horizon} />
      </div>
    </div>

    <div className="zones-time">
      <div className="zones-player">
        <button type="button" className="zones-button zones-play" onClick={togglePlayback}>
          {playing ? 'Pausar' : 'Reproducir'}
        </button>
        <button type="button" className="zones-button" onClick={() => seek(0)}>Reiniciar</button>
      </div>
      <label className="zones-scrubber">
        <span>Tiempo de simulación <strong>{dateLabel(time)}</strong></span>
        <input type="range" min={0} max={horizon} step={.01} value={time}
          aria-label="Tiempo de simulación" aria-valuetext={dateLabel(time)} onChange={event => seek(Number(event.target.value))} />
        <span className="zones-time-limits" aria-hidden="true"><span>0 h</span><span>{dateLabel(horizon)}</span></span>
      </label>
    </div>
    <p className="zones-note">
      {mode === 'propagation' && 'Cada zona se activa cuando está habilitada y el frente alcanza su centro. '}
      Modelo cinemático sintético. El desplazamiento guía se expresa en mm y la serie termina al colapso.
    </p>
  </section>
}

function ZoneMap({ states, selected, sourceId, front, select, move }: {
  states: ZoneState[]; selected?: string; sourceId?: string; front: (ZonePoint & { radius: number }) | null
  select: (id: string) => void; move: (id: string, vertices: ZonePoint[]) => void
}) {
  const clip = useId()
  const svg = useRef<SVGSVGElement>(null)
  const drag = useRef<Drag | null>(null)
  const selectedZone = states.find(zone => zone.id === selected)
  const pointFor = (event: PointerEvent<SVGElement>): ZonePoint | null => {
    const canvas = svg.current
    const matrix = canvas?.getScreenCTM()
    if (!canvas || !matrix) return null
    const point = canvas.createSVGPoint()
    point.x = event.clientX
    point.y = event.clientY
    const position = point.matrixTransform(matrix.inverse())
    return { x: position.x - mapLeft, y: mapY(0) - position.y }
  }

  function start(event: PointerEvent<SVGElement>, zone: ZoneState, vertex: number | null) {
    if (event.button !== 0 || drag.current) return
    const point = pointFor(event)
    if (!point) return
    event.preventDefault()
    select(zone.id)
    svg.current?.setPointerCapture(event.pointerId)
    drag.current = { pointer: event.pointerId, id: zone.id, vertex, from: point, vertices: zone.vertices }
  }

  function follow(event: PointerEvent<SVGSVGElement>) {
    const held = drag.current
    if (!held || event.pointerId !== held.pointer) return
    const point = pointFor(event)
    if (!point) return
    const dx = Math.round(point.x - held.from.x)
    const dy = Math.round(point.y - held.from.y)
    const from = held.vertex === null ? undefined : held.vertices[held.vertex]
    const vertices = from && held.vertex !== null
      ? moveZoneVertex(held.vertices, held.vertex, { x: from.x + dx, y: from.y + dy })
      : translateZone(held.vertices, dx, dy)
    if (vertices !== held.vertices) move(held.id, vertices)
  }

  function end(event: PointerEvent<SVGSVGElement>) {
    if (drag.current?.pointer === event.pointerId) drag.current = null
  }

  function keyboard(event: KeyboardEvent<SVGElement>, zone: ZoneState, vertex: number | null) {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault()
      select(zone.id)
      return
    }
    const offset = arrowOffsets[event.key]
    if (!offset) return
    event.preventDefault()
    select(zone.id)
    const factor = event.shiftKey ? 5 : 1
    const dx = factor * offset.x
    const dy = factor * offset.y
    const from = vertex === null ? undefined : zone.vertices[vertex]
    move(zone.id, from && vertex !== null
      ? moveZoneVertex(zone.vertices, vertex, { x: from.x + dx, y: from.y + dy })
      : translateZone(zone.vertices, dx, dy))
  }

  const painted = states.filter(zone => zone.id !== selected)
  if (selectedZone) painted.push(selectedZone)
  return <svg className="zones-map" ref={svg} viewBox="0 0 372 222" aria-label="Planta interactiva con zonas sintéticas"
    onPointerMove={follow} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
    <defs>
      <clipPath id={clip}><rect x={mapLeft} y={mapTop} width={zoneBounds.width} height={zoneBounds.height} rx="4" /></clipPath>
    </defs>
    <rect className="zones-map-bg" x={mapLeft} y={mapTop} width={zoneBounds.width} height={zoneBounds.height} rx="4" />
    <g clipPath={`url(#${clip})`} aria-hidden="true">
      {[40, 80, 120, 160, 200, 240, 280].map(x =>
        <line className="zones-grid" key={x} x1={mapX(x)} x2={mapX(x)} y1={mapY(0)} y2={mapTop} />)}
      {[30, 60, 90, 120, 150].map(y =>
        <line className="zones-grid" key={y} x1={mapLeft} x2={mapX(zoneBounds.width)} y1={mapY(y)} y2={mapY(y)} />)}
      {[-40, -24, -8, 8, 24, 40, 56, 72, 88, 104, 120].map(offset =>
        <path key={offset} className="zones-contour" d="M12 201C91 226 112 147 187 133S277 149 309 88S354 42 392 43"
          transform={`translate(0 ${offset})`} />)}
      {front && <circle className="zones-front" cx={mapX(front.x)} cy={mapY(front.y)} r={front.radius} />}
      {front && sourceId && states.filter(zone => zone.id !== sourceId).map(zone =>
        <line className="zones-link" key={zone.id} x1={mapX(front.x)} y1={mapY(front.y)} x2={mapX(zone.x)} y2={mapY(zone.y)} />)}
    </g>
    <g className="zones-axis" aria-hidden="true">
      {[0, 80, 160, 240, 320].map(x => <text key={x} x={mapX(x)} y={206} textAnchor="middle">{x}</text>)}
      {[0, 60, 120, 180].map(y => <text key={y} x={25} y={mapY(y) + 3} textAnchor="end">{y}</text>)}
      <text x="193" y="218" textAnchor="middle">Este</text>
      <text x="349" y="23" textAnchor="end">↑ N</text>
    </g>
    {painted.map(zone => <g key={zone.id} className="zones-shape" data-phase={zone.phase}
      data-selected={zone.id === selected} style={pointColor(states.findIndex(item => item.id === zone.id))}>
      <polygon className="zones-polygon" points={zone.vertices.map(point => `${mapX(point.x)},${mapY(point.y)}`).join(' ')}
        role="button" tabIndex={0} aria-label={`${zone.label} en planta · ${phaseText[zone.phase]}`}
        aria-pressed={zone.id === selected} onClick={() => select(zone.id)} onPointerDown={event => start(event, zone, null)}
        onKeyDown={event => keyboard(event, zone, null)} />
      <circle className="zones-map-label-back" cx={mapX(zone.x)} cy={mapY(zone.y)} r="10" aria-hidden="true" />
      <text className="zones-map-label" x={mapX(zone.x)} y={mapY(zone.y)} aria-hidden="true">
        {zone.phase === 'collapsed' ? '×' : zone.id}
      </text>
      {zone.id === selected && zone.vertices.map((vertex, index) =>
        <g className="zones-handle" key={index} tabIndex={0} role="button" aria-label={`Vértice ${index + 1} de ${zone.label}`}
          onPointerDown={event => start(event, zone, index)} onKeyDown={event => keyboard(event, zone, index)}>
          <circle cx={mapX(vertex.x)} cy={mapY(vertex.y)} r="10" fill="transparent" aria-hidden="true" />
          <circle className="zones-vertex" cx={mapX(vertex.x)} cy={mapY(vertex.y)} r="4.2" aria-hidden="true" />
        </g>)}
    </g>)}
  </svg>
}

function ZoneChart({ schedule, current, time, horizon }: {
  schedule: ZoneTiming[]; current: ZoneState[]; time: number; horizon: number
}) {
  const limit = Math.max(25, Math.ceil(Math.max(0, ...schedule.map(zone => zone.amplitude)) / 25) * 25)
  const x = (hours: number) => 34 + hours / horizon * 300
  const y = (mm: number) => 91 - mm / limit * 73
  return <figure className="zones-card zones-chart">
    <figcaption><strong>Desplazamiento guía</strong><span>mm por zona</span></figcaption>
    <svg viewBox="0 0 350 114" role="img" aria-label="Curvas de desplazamiento por zona y posición del cursor temporal">
      {[0, limit / 2, limit].map(mm => <g key={mm}>
        <text x="28" y={y(mm) + 3} textAnchor="end">{clock.format(mm)}</text>
        <line className="zones-grid" x1={x(0)} x2={x(horizon)} y1={y(mm)} y2={y(mm)} />
      </g>)}
      {[0, horizon / 4, horizon / 2, horizon * .75, horizon].map(tick => <g key={tick}>
        <line className="zones-grid" x1={x(tick)} x2={x(tick)} y1={y(0)} y2={y(limit)} />
        <text x={x(tick)} y="106" textAnchor="middle">{clock.format(tick)} h</text>
      </g>)}
      <line className="zones-cut" x1={x(time)} x2={x(time)} y1={y(0)} y2={y(limit)} />
      {schedule.map((zone, index) => {
        const curve = Array.from({ length: 31 }, (_, step) => {
          const progress = step / 30
          return `L${x(zone.onset + progress * zone.duration)},${y(zone.amplitude * progress ** 3)}`
        }).join(' ')
        const state = current[index]
        return <g key={zone.id} style={pointColor(index)}>
          <path className="zones-curve-zero" d={`M${x(0)},${y(0)} L${x(zone.onset)},${y(0)}`} />
          <path className="zones-curve" d={`M${x(zone.onset)},${y(0)} ${curve}`} />
          <circle className="zones-curve-end" cx={x(zone.collapse)} cy={y(zone.amplitude)} r="3.1" />
          {state?.los !== null && state?.los !== undefined && state.phase === 'moving'
            && <circle className="zones-curve-point" cx={x(time)} cy={y(state.los)} r="3" />}
        </g>
      })}
    </svg>
    <ul className="zones-readings" aria-label="Estado a la hora seleccionada">
      {current.map((zone, index) => <li key={zone.id} style={pointColor(index)}>
        <span><i className="zones-dot" aria-hidden="true" />{zone.label}</span>
        <strong>{zone.los === null ? '—' : `${clock.format(zone.los)} mm`}</strong>
        <small>{phaseText[zone.phase]}</small>
      </li>)}
    </ul>
  </figure>
}
