import {RockLab} from './RockLab'
import {PitLab} from './PitLab'
import type {Bench} from './bench'
import {BenchLab} from './BenchLab'
import { useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useAoiStore } from '../store/aoiStore'
import { useAnalysisStore, type TerrainKey } from '../store/analysisStore'
import { useTerrainStore } from '../store/terrainStore'
import type { DTMMetadata } from '../types/api'
import { entryIdentity } from '../utils/analysisIdentity'
import { AoiError } from '../utils/aoi/aoiPolygon'
import { measure, type InstrumentConfig, type MeasuredRow } from './instrument'
import { DEFAULT_MECHANISM, type ActivationOrigin, type Mechanism } from './mechanisms'
import { createPixels, type PixelSource, type PixelFrame } from './pixels'
import { Laboratory } from './Laboratory'
import { Playback } from './Playback'
import { simulateCell } from './simulate'
import { simulateArea, type SpatialMode } from './simulateArea'
import { FailureLab } from './FailureLab'
import { failureMarginH, type TemporalProfile } from './temporal'
import './ScenarioPanel.css'

const profileLabels: Record<TemporalProfile, string> = {
  estable: 'Estable',
  lineal: 'Lineal',
  progresivo: 'Progresivo',
  regresivo: 'Regresivo',
  falla: 'Falla progresiva',
}

const mechanismLabels: Record<Mechanism, string> = {
  libre: 'Libre',
  planar: 'Planar',
  cuna: 'Cuña',
  circular: 'Circular',
  volcamiento: 'Volcamiento',
  bloques: 'Bloques',
}

const mechanismHelp: Record<Mechanism, string> = {
  libre: 'Desplazamiento paralelo al vector guía.',
  planar: 'Traslación sobre un plano inclinado en la dirección de avance.',
  cuna: 'Descenso con convergencia de los flancos hacia el eje central.',
  circular: 'Movimiento tangencial a un arco vertical que varía de cabeza a pie.',
  volcamiento: 'Movimiento tangencial al giro de un bloque en torno a su pie.',
  bloques: 'Tres bandas transversales se desplazan en direcciones distintas.',
}

const DURATION_HOURS = 24
const CADENCES = [1, 2, 5, 10, 15, 30]
const instrumentControls: { name: keyof InstrumentConfig; label: string; initial: number; max?: number; step?: number }[] = [
  { name: 'seed', label: 'Semilla', initial: 42, max: Number.MAX_SAFE_INTEGER, step: 1 },
  { name: 'sigmaMm', label: 'Ruido σ (mm)', initial: 0.02 },
  { name: 'atmosphereMm', label: 'Atmósfera (mm)', initial: 0.25 },
  { name: 'lossPct', label: 'Pérdida de coherencia (%)', initial: 3, max: 100 },
  { name: 'outageStartH', label: 'Inicio del corte (h)', initial: 8, max: DURATION_HOURS },
  { name: 'outageDurationMin', label: 'Duración del corte (min)', initial: 60 },
  { name: 'blastH', label: 'Instante de tronadura (h)', initial: 14, max: DURATION_HOURS },
  { name: 'blastMm', label: 'Amplitud de tronadura (mm)', initial: 1.2 },
]

const stateLabels: Record<number, string> = {
  0: 'Sin datos de terreno',
  1: 'Fuera de alcance',
  2: 'Fuera del campo de visión',
  3: 'Visibilidad indeterminada',
  4: 'En sombra',
  5: 'Visible',
}

type ScenarioRadar = Parameters<typeof simulateCell>[1][number]
type ScenarioRows = ReturnType<typeof simulateCell>

type AreaResult = ReturnType<typeof simulateArea>
type ScenarioOutput = {
  rows: ScenarioRows
  measured?: MeasuredRow[]
  pixels?: PixelSource
  area?: AreaResult
  polygon?: Parameters<typeof simulateArea>[2]
}
type ScenarioResult = ScenarioOutput & { parameters: {
  collapse_h?: number
  duration_hr: number
  step_min: number
  profile: TemporalProfile
  final_enu_mm: readonly [number, number, number]
  resolution: number
  radars: Pick<ScenarioRadar, 'id' | 'position'>[]
  instrument?: InstrumentConfig
  acquisition?: { model: 'dtm-pixel-v1'; maxStepMm: number }
  target: { row: number; col: number } | {
    vertices: { x: number; y: number }[]
    spatialMode: SpatialMode
    mechanism: Mechanism
    origin: ActivationOrigin
    delayHours: number
  }
} }

function downloadCsv({ rows, area }: ScenarioOutput) {
  const lines = rows.map(({ time_h, radar, state, los_mm, velocity_mm_hr }) => {
    const fields = [time_h, radar, state, los_mm ?? '', velocity_mm_hr ?? '']
    if (area) fields.push(area.counts[radar] ?? 0, area.total)
    return fields.join(',')
  })
  const columns = 'time_h,radar,state,los_mm,velocity_mm_hr' + (area ? ',n_visible,n_total' : '')
  saveCsv('geolab-' + (area ? 'poligono' : 'escenario') + '-sintetico.csv', [columns, ...lines])
}

function downloadInstrumentCsv(rows: MeasuredRow[], area?: AreaResult) {
  const columns = 'time_h,radar,state,status,los_mm,velocity_mm_hr' + (area ? ',n_visible,n_total,n_valid,n_velocity' : '')
  const lines = rows.map(({ time_h, radar, state, status, los_mm, velocity_mm_hr, n_valid, n_velocity }) => {
    const fields = [time_h, radar, state, status, los_mm ?? '', velocity_mm_hr ?? '']
    if (area) fields.push(area.counts[radar] ?? 0, area.total, n_valid ?? '', n_velocity ?? '')
    return fields.join(',')
  })
  saveCsv('geolab-instrumental-sintetico.csv', [columns, ...lines])
}

function downloadPixels(frame: PixelFrame & { acceleration?: Float64Array }, radar: string, time: number, windowMin: number, metadata: DTMMetadata, grid: number[][]) {
  const { bounds, resolution, grid_cols } = metadata
  const lines = ['time_h,radar,fila,columna,x_m,y_m,z_m,status,los_mm,velocity_mm_hr,acceleration_mm_hr2,window_min,pixel_id']
  frame.indices.forEach((index, i) => {
    const row = Math.floor(index / grid_cols)
    const col = index % grid_cols
    lines.push([time, radar, row, col, bounds.min_x + col * resolution, bounds.min_y + row * resolution,
      grid[row]![col], frame.status[i], Number.isFinite(frame.los[i]) ? frame.los[i] : '',
      Number.isFinite(frame.velocity[i]) ? frame.velocity[i] : '',
      Number.isFinite(frame.acceleration?.[i]) ? frame.acceleration?.[i] : '', windowMin, index].join(','))
  })
  saveCsv(`geolab-pixeles-${radar}-${Math.round(time * 60)}min-v${windowMin}.csv`, lines)
}

function downloadFieldCsv(area: AreaResult, metadata: DTMMetadata, grid: number[][], radars: ScenarioRadar[]) {
  const { bounds, resolution, grid_cols } = metadata
  const { weights, vectors, onset, mechanism, profile } = area.field
  const lines = [[
    'fila', 'columna', 'x_m', 'y_m', 'z_m', 'peso', 'este_mm', 'norte_mm', 'arriba_mm',
    'magnitud_mm', 'activacion_h', 'mecanismo', 'perfil', ...radars.map(({ id }) => `estado_${id}`),
  ].join(',')]
  for (const [index, weight] of weights.entries()) {
    if (weight < 0) continue
    const row = Math.floor(index / grid_cols)
    const col = index % grid_cols
    const east = vectors[3 * index]!
    const north = vectors[3 * index + 1]!
    const up = vectors[3 * index + 2]!
    lines.push([row, col, bounds.min_x + col * resolution, bounds.min_y + row * resolution,
      grid[row]![col]!, weight, east, north, up, Math.hypot(east, north, up),
      onset[index], mechanism, profile, ...radars.map(({ coverage }) => coverage.cell_states[index]),
    ].join(','))
  }
  saveCsv('geolab-desplazamiento-nodal-final.csv', lines)
}

function saveCsv(filename: string, lines: string[]) {
  const csv = lines.join('\r\n') + '\r\n'
  saveFile(filename, new Blob([csv], { type: 'text/csv;charset=utf-8' }))
}

function saveFile(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function formatReading(value: number | null) {
  return value === null
    ? 'Sin lectura'
    : value.toLocaleString('es-CL', { maximumSignificantDigits: 6 })
}

function NodeInspector({ field, metadata }: { field: AreaResult['field']; metadata: DTMMetadata }) {
  const { grid_rows, grid_cols } = metadata
  const { weights, vectors, onset } = field
  const [firstIndex] = useState(() => weights.findIndex(weight => weight >= 0))
  const [row, setRow] = useState(String(Math.floor(firstIndex / grid_cols)))
  const [col, setCol] = useState(String(firstIndex % grid_cols))
  const rowIndex = Number(row)
  const colIndex = Number(col)
  const index = rowIndex * grid_cols + colIndex
  const valid = row !== '' && col !== '' && Number.isInteger(rowIndex) && Number.isInteger(colIndex) &&
    rowIndex >= 0 && rowIndex < grid_rows && colIndex >= 0 && colIndex < grid_cols && weights[index]! >= 0

  return (
    <fieldset className="scenario-node">
      <legend>Inspección nodal</legend>
      <div className="scenario-coordinates">
        <label>Fila del nodo
          <input type="number" min={0} max={grid_rows - 1} step={1} value={row}
            onChange={event => setRow(event.currentTarget.value)} />
        </label>
        <label>Columna del nodo
          <input type="number" min={0} max={grid_cols - 1} step={1} value={col}
            onChange={event => setCol(event.currentTarget.value)} />
        </label>
      </div>
      <p aria-live="polite">{valid ? <>
        Inicio {formatReading(onset[index]!)} h · ENU final (mm) · Este {formatReading(vectors[3 * index]!)}
        {' · '}Norte {formatReading(vectors[3 * index + 1]!)} · Arriba {formatReading(vectors[3 * index + 2]!)}
      </> : 'Selecciona una fila y columna con un nodo válido dentro del polígono.'}</p>
    </fieldset>
  )
}

export function ScenarioPanel({ onShowViewer }: { onShowViewer?: () => void } = {}) {
  const grid = useTerrainStore(state => state.grid)
  const metadata = useTerrainStore(state => state.metadata)
  const terrainKey = useTerrainStore(state => state.terrainKey)
  const history = useAnalysisStore(state => state.history)
  const terrainTransitioning = useAnalysisStore(state => state.terrainTransitioning)
  const selected = history.flatMap((entry, index) => entry.selected
    ? [{ entry, index, identity: entryIdentity(entry) }]
    : [])
  const identityNumbers = new Set(selected.map(({ identity }) => identity?.number))
  const usedIds = new Set<string>()
  const radars = selected.flatMap(({ entry, index, identity }): ScenarioRadar[] => {
    const snapshot = entry.snapshot
    if (!terrainKey || !snapshot || snapshot.analysisId === null || snapshot.radars.length !== 1 ||
        snapshot.terrainKey.terrain_id !== terrainKey.terrain_id ||
        snapshot.terrainKey.epoch !== terrainKey.epoch) return []
    const radar = snapshot.radars[0]
    if (!radar) return []
    const number = identity?.number ?? index + 1
    const label = `R${number}`
    let id = label
    let occurrence = 2
    // Si un índice legado coincide con una identidad guardada, la identidad conserva su etiqueta.
    if (!identity && identityNumbers.has(number)) id = `${label} (${occurrence++})`
    while (usedIds.has(id)) id = `${label} (${occurrence++})`
    usedIds.add(id)
    const { x, y, z } = radar.position
    return [{
      terrain_id: terrainKey.terrain_id,
      id,
      position: [x, y, z],
      coverage: entry.result,
    }]
  })

  let unavailable: string | undefined
  if (terrainTransitioning) unavailable = 'Espera a que termine el cambio de terreno.'
  else if (!metadata || !grid || !terrainKey || metadata.terrain_id !== terrainKey.terrain_id) {
    unavailable = 'Carga un terreno sintético para comenzar.'
  } else if (!/^(sample-pit-|synthetic-)/.test(terrainKey.terrain_id)) {
    unavailable = 'Usa el botón Terreno sintético para cargar el terreno de ejemplo.'
  } else if (selected.length === 0) {
    unavailable = 'Selecciona al menos un análisis individual de cobertura en el historial.'
  } else if (radars.length !== selected.length) {
    unavailable = 'Selecciona solo análisis individuales con posición registrada y del terreno activo.'
  }

  const contextKey = JSON.stringify([
    terrainKey, selected.map(({ entry }) => entry.snapshot?.analysisId), radars.map(({ id }) => id),
  ])

  const labTerrain:Bench|undefined=!unavailable && metadata && grid && radars[0] && radars[0].coverage.resolution===metadata.resolution ? {
          grid, bounds:metadata.bounds,resolution:metadata.resolution,
          radar:radars[0].position,coverage:radars[0].coverage,
          base:[metadata.bounds.min_x,metadata.bounds.min_y-100,metadata.bounds.max_z+20]
        } : undefined

  return (
    <details className="scenario-panel">
      <summary>Escenario sintético de movimiento</summary>
      <p>Simula el desplazamiento de una celda o un polígono con perfiles de hasta 36 h.</p>
      <BenchLab key={'bench'+contextKey} save={saveFile} terrain={labTerrain}/>
      <RockLab save={saveFile}/>
      <PitLab key={'pit'+contextKey} save={saveFile} terrain={labTerrain}/>
      {unavailable && <FailureLab save={saveFile} />}
      {unavailable || !metadata || !grid || !terrainKey ? <p role="status">{unavailable}</p> : (
        <ScenarioForm key={contextKey} metadata={metadata} grid={grid}
          radars={radars} terrainKey={terrainKey} onShowViewer={onShowViewer} />
      )}
    </details>
  )
}

function ScenarioForm({ metadata, grid, radars, terrainKey, onShowViewer }: {
  metadata: DTMMetadata
  grid: number[][]
  radars: ScenarioRadar[]
  terrainKey: TerrainKey
  onShowViewer?: () => void
}) {
  const aoi = useAoiStore()
  const [mode, setMode] = useState<'cell' | 'area'>('cell')
  const [spatialMode, setSpatialMode] = useState<SpatialMode>('uniforme')
  const [mechanism, setMechanism] = useState(DEFAULT_MECHANISM.mechanism)
  const [profile, setProfile] = useState<TemporalProfile>('lineal')
  const [collapse, setCollapse] = useState(24)
  const duration = profile === 'falla' ? collapse - failureMarginH : DURATION_HOURS
  const [stepMinutes, setStepMinutes] = useState(5)
  const [instrumentActive, setInstrumentActive] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [saved, setResult] = useState<ScenarioResult | null>(null)
  const [playbackOpen, setPlaybackOpen] = useState(false)
  const [error, setError] = useState('')
  const { grid_rows, grid_cols } = metadata
  const aoiCurrent = aoi.terrainKey?.terrain_id === terrainKey.terrain_id &&
    aoi.terrainKey.epoch === terrainKey.epoch
  const polygon = aoiCurrent && !aoi.drawing ? aoi.polygon : null
  const result = saved?.area && saved.polygon !== polygon ? null : saved
  const playbackTarget = result && typeof document !== 'undefined' ? document.querySelector('.main-content') : null

  function clearResult() {
    setResult(null)
    setPlaybackOpen(false)
    setError('')
  }

  function openPlayback() {
    setPlaybackOpen(true)
    onShowViewer?.()
  }

  function runScenario(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    clearResult()
    if (!confirmed) return
    const values = new FormData(event.currentTarget)
    try {
      const final_enu_mm = profile === 'estable' ? [0, 0, 0] as const : [
        Number(values.get('E')),
        Number(values.get('N')),
        Number(values.get('U')),
      ] as const
      const config = { profile, duration_hr: duration, collapse_h: profile === 'falla' ? collapse : undefined, step_min: stepMinutes, final_enu_mm }
      const terrain = { ...metadata, grid }
      let outcome: ScenarioOutput
      let target: ScenarioResult['parameters']['target']
      if (mode === 'area') {
        if (!polygon) {
          setError('Cierra un polígono en el terreno activo para simular.')
          return
        }
        const settings = {
          mechanism,
          delayHours: Number(values.get('delayHours')),
          origin: values.get('origin') as ActivationOrigin,
        }
        const area = simulateArea(terrain, radars, polygon, config, spatialMode, settings)
        target = { vertices: polygon.vertices.map(({ x, y }) => ({ x, y })), spatialMode, ...settings }
        outcome = { rows: area.rows, area, polygon }
      } else {
        const row = Number(values.get('row'))
        const col = Number(values.get('col'))
        if (!Number.isInteger(row) || row < 0 || row >= grid_rows ||
            !Number.isInteger(col) || col < 0 || col >= grid_cols) {
          setError('Ingresa una fila y columna válidas para la grilla.')
          return
        }
        outcome = { rows: simulateCell(terrain, radars, row * grid_cols + col, config) }
        target = { row, col }
      }
      let instrument: InstrumentConfig | undefined
      let acquisition: ScenarioResult['parameters']['acquisition']
      if (instrumentActive) {
        instrument = Object.fromEntries(
          instrumentControls.map(({ name }) => [name, Number(values.get(name))]),
        ) as InstrumentConfig
        if (outcome.area) {
          acquisition = { model: 'dtm-pixel-v1', maxStepMm: Number(values.get('maxStepMm')) }
          outcome.pixels = createPixels(terrain, radars, outcome.area, instrument, acquisition.maxStepMm)
          outcome.measured = outcome.pixels.measured
        } else {
          outcome.measured = measure(outcome.rows, instrument, radars)
        }
      }
      setResult({ ...outcome, parameters: {
        ...config,
        resolution: metadata.resolution,
        radars: radars.map(({ id, position }) => ({ id, position })),
        instrument,
        acquisition,
        target,
      } })
      openPlayback()
    } catch (cause) {
      if (cause instanceof AoiError && cause.code === 'AOI_NO_VALID_CELLS') {
        setError('El polígono no contiene nodos con datos válidos de terreno.')
      } else if (cause instanceof AoiError && cause.code === 'AOI_OUTSIDE_TERRAIN') {
        setError('El polígono está fuera del terreno.')
      } else {
        setError(cause instanceof Error ? cause.message : 'No se pudo simular el escenario.')
      }
    }
  }

  return (
    <>
      <FailureLab key={result ? 'run' : 'demo'} save={saveFile} source={result?.measured} pixels={result?.pixels}
        reference={result?.parameters.collapse_h ?? null} />
      <form onSubmit={runScenario} onChange={clearResult}>
        <fieldset className="scenario-mode">
          <legend>Objetivo de simulación</legend>
          <label><input type="radio" name="scenario-target" checked={mode === 'cell'}
            onChange={() => setMode('cell')} /> Celda</label>
          <label><input type="radio" name="scenario-target" checked={mode === 'area'}
            onChange={() => setMode('area')} /> Polígono</label>
        </fieldset>
        {mode === 'cell' ? (
          <>
            <p>Índices desde 0. La grilla tiene {grid_rows} filas y {grid_cols} columnas.</p>
            <div className="scenario-coordinates">
              <label>Fila <input name="row" type="number" min={0} max={grid_rows - 1} step={1} required /></label>
              <label>Columna <input name="col" type="number" min={0} max={grid_cols - 1} step={1} required /></label>
            </div>
          </>
        ) : (
          <div className="scenario-aoi">
            <label>Distribución espacial
              <select value={spatialMode} aria-describedby="scenario-spatial-help"
                onChange={event => setSpatialMode(event.currentTarget.value as SpatialMode)}>
                <option value="uniforme">Uniforme</option>
                <option value="interior">Interior</option>
                <option value="cota">Por cota</option>
              </select>
            </label>
            <p id="scenario-spatial-help">
              {spatialMode === 'uniforme' ? 'Todos los nodos del polígono reciben la misma amplitud final.'
                : spatialMode === 'interior' ? 'La amplitud es cero en el borde y aumenta hacia el nodo más alejado del contorno.'
                  : 'La amplitud es máxima en la cota más baja y cero en la más alta.'}
            </p>
            <label>Mecanismo
              <select value={mechanism} aria-describedby="scenario-mechanism-help"
                onChange={event => setMechanism(event.currentTarget.value as Mechanism)}>
                {Object.entries(mechanismLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <p id="scenario-mechanism-help">
              {mechanismHelp[mechanism]} Cinemática sintética. La magnitud del vector guía ENU fija la amplitud pico.
              {mechanism !== 'libre' && ' Con una guía vertical, el avance se orienta al Este.'}
            </p>
            <div className="scenario-coordinates">
              <label>Origen de propagación
                <select name="origin" defaultValue={DEFAULT_MECHANISM.origin} aria-describedby="scenario-delay-help">
                  <option value="alto">Cota alta</option>
                  <option value="bajo">Cota baja</option>
                  <option value="interior">Interior</option>
                </select>
              </label>
              <label>Retardo máximo (h)
                <input name="delayHours" type="number" min={0} max={duration - stepMinutes / 60} step="any"
                  defaultValue={DEFAULT_MECHANISM.delayHours} required aria-describedby="scenario-delay-help" />
              </label>
            </div>
            <p id="scenario-delay-help">
              Inicio en el siguiente paso de {stepMinutes} min, con tope en el retardo máximo.
              El perfil local termina a las {duration} h.
            </p>
            {!aoiCurrent && aoi.polygon && <p role="status">El polígono pertenece a otro terreno.</p>}
            {(!aoi.polygon && !aoi.drawing) && <p>Agrega vértices sobre el terreno para delimitar el área.</p>}
            {aoiCurrent && (aoi.drawing || polygon) &&
              <p aria-live="polite">{aoi.vertices.length} vértices{aoi.drawing ? ' · Dibujando' : ''}</p>}
            <div className="scenario-actions">
              {!aoi.polygon && !aoi.drawing && (
                <button type="button" className="btn-compact" onClick={() => {
                  clearResult()
                  aoi.startDrawing()
                  if (useAoiStore.getState().drawing) onShowViewer?.()
                }}>Dibujar polígono</button>
              )}
              {aoiCurrent && aoi.drawing && (
                <button type="button" className="btn-compact" disabled={aoi.vertices.length < 3}
                  onClick={() => {
                    clearResult()
                    aoi.closePolygon()
                  }}>Cerrar polígono</button>
              )}
              {(aoi.polygon || aoi.drawing) && (
                <button type="button" className="btn-compact" onClick={() => {
                  clearResult()
                  aoi.clear()
                }}>Borrar polígono</button>
              )}
            </div>
            {aoiCurrent && aoi.error && <p role="alert">{aoi.error}</p>}
          </div>
        )}
        <label>
          Perfil temporal{' '}
          <select value={profile} onChange={event => setProfile(event.currentTarget.value as TemporalProfile)}>
            {Object.entries(profileLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {profile === 'falla' && <>
          <label>Colapso programado (h)
            <select value={collapse} onChange={e => setCollapse(Number(e.target.value))}>
              {[12,18,24,30,36].map(h => <option key={h} value={h}>{h}</option>)}
            </select>
          </label>
          <p>El vector final corresponde a las {duration} h. La serie termina 30 minutos antes del colapso sintético. Activa el instrumento para pronosticar con las lecturas del radar.</p>
        </>}
        <fieldset className="scenario-enu" disabled={profile === 'estable'}>
          <legend>{mode === 'area' ? 'Vector guía ENU (mm)' : 'Desplazamiento final ENU (mm)'}</legend>
          {(['E', 'N', 'U'] as const).map((axis, index) => (
            <label key={axis}>
              {['Este', 'Norte', 'Arriba'][index]}{' '}
              <input key={profile === 'estable' ? 'estable' : 'movimiento'} name={axis}
                type="number" step="any" defaultValue={0} required />
            </label>
          ))}
        </fieldset>
        <label>Cadencia (min)
          <select value={stepMinutes} onChange={event => setStepMinutes(Number(event.currentTarget.value))}>
            {CADENCES.map(minutes => <option key={minutes} value={minutes}>{minutes}</option>)}
          </select>
        </label>
        <label className="scenario-confirmation">
          <input name="instrument" type="checkbox" checked={instrumentActive}
            onChange={event => setInstrumentActive(event.currentTarget.checked)} />
          Simular instrumento
        </label>
        {instrumentActive && (
          <fieldset className="scenario-instrument">
            <legend>{mode === 'area' ? 'Adquisición por píxel' : 'Parámetros del instrumento'}</legend>
            {instrumentControls.map(({ name, label, initial, max, step }) => (
              <label key={name}>{label}
                <input name={name} type="number" min={name === 'blastMm' ? undefined : 0}
                  max={max === DURATION_HOURS ? Math.max(duration, DURATION_HOURS) : max} step={step ?? 'any'} defaultValue={initial} required />
              </label>
            ))}
            {mode === 'area' && (
              <label className="scenario-tracking">Salto máximo entre lecturas (mm)
                <input name="maxStepMm" type="number" min="0" step="any" defaultValue="2" required />
                <span>0 desactiva la pérdida de seguimiento.</span>
              </label>
            )}
          </fieldset>
        )}
        <label className="scenario-confirmation">
          <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.currentTarget.checked)} required />{' '}
          Confirmo que usaré este escenario solo con datos sintéticos.
        </label>
        <button type="submit" className="btn-compact primary" disabled={!confirmed || (mode === 'area' && !polygon)}>
          {mode === 'area' ? 'Simular polígono' : 'Simular celda'}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {result && (
        <section aria-label="Resultados del escenario sintético">
          <h4>Resultado ideal a las {result.parameters.duration_hr} h</h4>
          <p>LOS positiva indica movimiento que se aleja del radar.</p>
          {result.area && (
            <p>Amplitud pico ENU {formatReading(result.area.field.peakMm)} mm. El campo nodal representa
              el desplazamiento sintético del terreno y es independiente de la cobertura de los radares.</p>
          )}
          <ul>
            {result.rows.slice(-radars.length).map((row, index) => (
              <li key={row.radar}>
                <strong>{row.radar}</strong> ({radars[index]?.position.join(', ')} m)
                {' · '}{stateLabels[row.state] ?? 'Estado desconocido'}
                {result.area && (
                  <> · {result.area.counts[row.radar]} de {result.area.total} nodos visibles</>
                )}
                <br />
                {result.area ? 'LOS media firmada' : 'LOS'} {formatReading(row.los_mm)}{row.los_mm !== null && ' mm'}
                {' · '}{result.area ? 'Velocidad LOS media' : 'Velocidad LOS'} {formatReading(row.velocity_mm_hr)}
                {row.velocity_mm_hr !== null && ' mm/hr'}
              </li>
            ))}
          </ul>
          {result.area && <NodeInspector field={result.area.field} metadata={metadata} />}
          <div className="scenario-actions">
            {result.measured && <Laboratory rows={result.rows} readings={result.measured} save={saveFile} />}
            <button type="button" className="btn-compact" title="Observaciones LOS ideales por radar"
              onClick={() => downloadCsv(result)}>Descargar CSV ideal</button>
            {result.measured && (
              <button type="button" className="btn-compact" onClick={() => {
                if (result.measured) downloadInstrumentCsv(result.measured, result.area)
              }}>Descargar CSV instrumental</button>
            )}
            <button type="button" className="btn-compact" onClick={() => {
              const json = JSON.stringify(result.parameters, null, 2) + '\n'
              saveFile('geolab-parametros-sinteticos.json', new Blob([json], { type: 'application/json' }))
            }}>Parámetros JSON</button>
            {result.area && (
              <button type="button" className="btn-compact" title="Estados por radar en el CSV · 5 indica un nodo visible" onClick={() => {
                if (result.area) downloadFieldCsv(result.area, metadata, grid, radars)
              }}>Descargar CSV nodal final</button>
            )}
            {playbackTarget && !playbackOpen && (
              <button type="button" className="btn-compact" onClick={openPlayback}>
                Abrir reproducción
              </button>
            )}
          </div>
          {playbackTarget && playbackOpen && createPortal(
            <Playback
              rows={result.rows}
              measured={result.measured}
              pixels={result.pixels}
              onExportPixels={(frame, radar, time, windowMin = 0) => downloadPixels(frame, radar, time, windowMin, metadata, grid)}
              area={result.area ?? undefined}
              title={result.area ? 'Polígono · Movimiento sintético' : 'Celda · Movimiento sintético'}
              onClose={() => setPlaybackOpen(false)}
            />,
            playbackTarget,
          )}
        </section>
      )}
    </>
  )
}
