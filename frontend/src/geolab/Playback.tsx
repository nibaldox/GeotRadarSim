import { useCallback, useEffect, useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { MeasuredRow } from './instrument'
import { missingColor, pickColors, pixelGradient } from './pixelColors'
import { PixelComparisonControls, pixelLineStyles, type PixelHistory } from './PixelComparison'
import type { AnalysisFrame, PixelFrame, PixelSource, PixelStatus, PixelSummaryPoint } from './pixels'
import type { simulateCell } from './simulate'
import { countActivatedNodes, usePlaybackFrame, type PlaybackField, type PlaybackMechanism } from './playbackFrame'
import { DistributionPanel } from './DistributionPanel'
import { bandColors } from './distribution'
import './Playback.css'

type Rows = ReturnType<typeof simulateCell>
type Metric = 'los_mm' | 'velocity_mm_hr'
type PixelMetric = 'los' | 'velocity' | 'acceleration'
type MapLayer = 'nodal' | PixelMetric
type Props = {
  rows: Rows
  measured?: MeasuredRow[]
  title: string
  onClose: () => void
  area?: { counts: Record<string, number>; total: number; field?: PlaybackField }
  pixels?: PixelSource
  onExportPixels?: (frame: PixelFrame, radar: string, time: number, windowMin?: number) => void
}

const width = 360
const height = 126
const plot = { left: 46, right: 350, top: 10, bottom: 98 }
const metrics: { field: Metric; label: string; unit: string }[] = [
  { field: 'los_mm', label: 'Desplazamiento LOS', unit: 'mm' },
  { field: 'velocity_mm_hr', label: 'Velocidad LOS', unit: 'mm/hr' },
]
const pixelMetrics = {
  los: { label: 'Desplazamiento LOS', unit: 'mm' },
  velocity: { label: 'Velocidad LOS', unit: 'mm/hr' },
  acceleration: { label: 'Aceleración LOS', unit: 'mm/hr²' },
}
const analysisWindows = [0, 15, 60, 180, 360, 720, 1440]
const numberFormat = new Intl.NumberFormat('es-CL', { maximumSignificantDigits: 4 })
const compactFormat = new Intl.NumberFormat('es-CL', { notation: 'compact', maximumSignificantDigits: 3 })
const mechanismLabels: Record<PlaybackMechanism, string> = {
  libre: 'Vector libre',
  planar: 'Deslizamiento planar',
  cuna: 'Deslizamiento en cuña',
  circular: 'Deslizamiento circular',
  volcamiento: 'Volcamiento',
  bloques: 'Movimiento por bloques',
}
const modeLabels: Record<PlaybackField['mode'], string> = {
  uniforme: 'Distribución uniforme',
  interior: 'Gradiente interior',
  cota: 'Gradiente por cota',
}
const measurementStatus: Record<MeasuredRow['status'], string> = {
  ok: 'Medición válida',
  geometry: 'Sin visibilidad geométrica',
  outage: 'Interrupción instrumental',
  coherence: 'Coherencia insuficiente',
  tracking: 'Pérdida de seguimiento',
}
const formatTime = (time: number) => `${numberFormat.format(time)} h`

export function Playback({ rows, measured, title, onClose, area, pixels, onExportPixels }: Props) {
  const titleId = useId()
  const [radar, selectRadar] = useState('')
  const [index, setIndex] = useState(0)
  const [hover, setHover] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const [folded, setFolded] = useState(false)
  const [showVectors, setShowVectors] = useState(false)
  const [mapLayer, setMapLayer] = useState<MapLayer>('los')
  const [bands, setBands] = useState(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const [limits, setLimits] = useState({ los: 5, velocity: 1, acceleration: 1 })
  const [requestedWindow, setRequestedWindow] = useState(0)
  const [selected, setSelected] = useState<number[]>([])
  const [picking, setPicking] = useState(false)
  const [pickError, setPickError] = useState('')
  const series = useMemo(() => {
    const byRadar = new Map<string, Map<number, Rows[number]>>()
    const times = new Set<number>()
    for (const row of rows) {
      times.add(row.time_h)
      const samples = byRadar.get(row.radar) ?? new Map<number, Rows[number]>()
      samples.set(row.time_h, row)
      byRadar.set(row.radar, samples)
    }
    return { byRadar, times: [...times].sort((a, b) => a - b) }
  }, [rows])
  const { times, byRadar } = series
  const radarIds = [...byRadar.keys()]
  const selectedRadar = byRadar.has(radar) ? radar : radarIds[0] ?? ''
  const lastIndex = Math.max(0, times.length - 1)
  const cursor = Math.min(index, lastIndex)
  const preview = Math.min(hover ?? cursor, lastIndex)
  const activeTime = times[cursor] ?? 0
  const previewTime = times[preview] ?? activeTime
  const duration = times[lastIndex] ?? 0
  const playbackActive = playing && cursor < lastIndex
  const samples = byRadar.get(selectedRadar)
  const cadenceMin = ((times[1] ?? 0) - (times[0] ?? 0)) * 60
  const windowIsSupported = (minutes: number) => minutes === 0 || (
    cadenceMin > 0 && Math.abs(minutes / cadenceMin - Math.round(minutes / cadenceMin)) < 1e-7
  )
  const windowMin = pixels?.analyze && windowIsSupported(requestedWindow) ? requestedWindow : 0
  const pixelMetric = pixels && mapLayer !== 'nodal' && (mapLayer !== 'acceleration' || pixels.analyze)
    ? mapLayer : undefined
  const showPixels = pixelMetric !== undefined
  const readPixelFrame = useCallback(() => pixels?.analyze
    ? pixels.analyze(selectedRadar, preview, windowMin)
    : pixels?.frame(selectedRadar, preview), [pixels, selectedRadar, preview, windowMin])
  const pixelFrame = useMemo(() => showPixels && samples ? readPixelFrame() : undefined,
    [showPixels, samples, readPixelFrame])
  const pixelLimit = pixelMetric ? limits[pixelMetric] : undefined
  const picks = useMemo(() => selected.flatMap((flat, slot) => ({ flat, slot })), [selected])
  const histories = useMemo<PixelHistory[]>(() => {
    if (!pixels?.history || !picks.length) return []
    return picks.map(pick => ({ ...pick, points: pixels.history!(selectedRadar, pick.flat, windowMin) }))
  }, [pixels, picks, selectedRadar, windowMin])
  const alignedHistories = useMemo(() => histories.map(({ flat, slot, points }) => {
    const byTime = new Map(points.map(point => [point.time, point]))
    const aligned = times.map(time => byTime.get(time))
    return {
      flat, slot,
      status: aligned.map(point => point?.status),
      los: aligned.map(point => point?.los ?? null),
      velocity: aligned.map(point => point?.velocity ?? null),
      acceleration: aligned.map(point => point?.acceleration ?? null),
    }
  }), [histories, times])
  const comparingPixels = histories.length > 0
  const summary = useWindowedSummary(!folded && !comparingPixels ? pixels : undefined, selectedRadar, windowMin)
  const instrumentRows = measured ?? (pixels?.analyze ? pixels.measured : undefined)
  const comparison = useMemo(() => {
    if (!instrumentRows) return undefined
    const radarSamples = new Map<number, MeasuredRow>()
    for (const row of instrumentRows) {
      if (row.radar === selectedRadar) radarSamples.set(row.time_h, row)
    }
    const aligned = times.map(time => radarSamples.get(time))
    const valid = aligned.reduce((count, sample) =>
      count + Number(sample?.status === 'ok' && sample.los_mm !== null), 0)
    return { aligned, valid }
  }, [instrumentRows, selectedRadar, times])
  const measuredSample = comparison?.aligned[preview]
  const measuredStatus = measuredSample?.status
  const withoutVelocityInterval = measuredSample?.status === 'ok' && measuredSample.los_mm !== null && (
    windowMin ? summary.values?.get(previewTime) === null : measuredSample.velocity_mm_hr === null
  )
  const measuredStatusLabel = withoutVelocityInterval
    ? windowMin ? 'Desplazamiento válido · sin velocidad en ventana' : 'Desplazamiento válido · sin velocidad'
    : measuredStatus ? measurementStatus[measuredStatus] : 'Sin muestra'

  const currentLos = samples?.get(previewTime)?.los_mm
  const finalLos = samples?.get(duration)?.los_mm
  const areaField = area?.field
  const mechanism = areaField?.mechanism ?? 'libre'
  const onset = areaField?.onset
  const usesLocalTiming = useMemo(() =>
    mechanism !== 'libre' || Boolean(onset?.some(value => value > 0)),
  [mechanism, onset])
  const field = areaField && (pixels || usesLocalTiming || areaField.mode !== 'uniforme') ? areaField : undefined
  const weights = field?.weights
  const sortedOnsets = useMemo(() => {
    if (!usesLocalTiming || !weights) return new Float64Array(0)
    const nodes = new Float64Array(weights.reduce((count, weight) => count + Number(weight >= 0), 0))
    let output = 0
    for (const [index, weight] of weights.entries()) {
      if (weight >= 0) nodes[output++] = onset?.[index] ?? 0
    }
    return nodes.sort()
  }, [usesLocalTiming, weights, onset])
  const activated = countActivatedNodes(sortedOnsets, previewTime)
  const profile = field?.peakMm === 0 ? 'estable' : field?.profile ?? 'lineal'
  const durationHours = field?.durationHours ?? duration
  const temporalFactor = areaField?.factors[preview] ?? 0
  const factor = areaField && areaField.peakMm > 0 && Number.isFinite(temporalFactor)
    ? Math.max(0, Math.min(1, temporalFactor))
    : 0
  const fraction = area && !field ? (
    currentLos != null && finalLos ? Math.min(1, Math.abs(currentLos / finalLos)) : 0
  ) : null
  const fillDescription = currentLos == null || finalLos == null ? 'Sin lectura'
    : finalLos === 0 ? 'LOS final nula'
    : 'Turquesa = avance relativo de LOS media'

  const frameTime = usesLocalTiming ? previewTime : 0
  const vectorPeak = areaField?.peakMm ?? 0
  const canShowVectors = areaField?.vectors !== undefined && vectorPeak > 0
  const vectors = showVectors && canShowVectors ? areaField.vectors : undefined
  const canPick = showPixels && Boolean(pixels?.history) && picks.length < pickColors.length
  const onPick = useCallback((flat: number) => {
    if (!Number.isSafeInteger(flat) || flat < 0) {
      setPickError('Ingresa un índice entero a partir de 0.')
      return false
    }
    if (selected.includes(flat)) {
      setPickError(`El píxel ${flat} ya está seleccionado.`)
      return false
    }
    const slot = pickColors.findIndex((_, index) => selected[index] === undefined)
    if (slot < 0) return false
    const frame = pixelFrame ?? pixels?.frame(selectedRadar, preview)
    if (!frame?.indices.includes(flat)) {
      setPickError(`El índice ${flat} queda fuera del área simulada.`)
      return false
    }
    const next = selected.slice()
    next[slot] = flat
    setSelected(next)
    setPickError('')
    if (picks.length + 1 === pickColors.length) setPicking(false)
    return true
  }, [selected, pixelFrame, pixels, selectedRadar, preview, picks.length])

  useEffect(() => {
    const local = usesLocalTiming ? { onset, profile, timeHours: frameTime, durationHours } : undefined
    usePlaybackFrame.setState({
      fraction,
      field: weights ? { weights, factor, ...(local && { local }) } : null,
      arrows: vectors ? { vectors, peakMm: vectorPeak, factor, ...(local && { local }) } : undefined,
      pixels: pixelFrame && pixelMetric && pixelLimit !== undefined
        ? {
          frame: pixelFrame, metric: pixelMetric, limit: pixelLimit, ...(bands && { bands }),
          ...(pixels?.history && { selected, picking: picking && canPick, onPick }),
        }
        : undefined,
    })
  }, [fraction, weights, factor, usesLocalTiming, onset, profile, frameTime, durationHours, vectors, vectorPeak,
    pixelFrame, pixelMetric, pixelLimit, bands, pixels, selected, picking, canPick, onPick])

  useEffect(() => () => usePlaybackFrame.setState({ fraction: null, field: null, arrows: undefined, pixels: undefined }), [])

  useEffect(() => {
    if (!playbackActive) return
    const advance = Math.max(1, Math.round(lastIndex / 120))
    const timer = window.setInterval(() => {
      setIndex(previous => Math.min(previous + advance, lastIndex))
    }, 100)
    return () => window.clearInterval(timer)
  }, [playbackActive, lastIndex])

  function seek(next: number) {
    setIndex(Math.max(0, Math.min(lastIndex, next)))
    setHover(null)
    setPlaying(false)
  }

  function togglePlayback() {
    setHover(null)
    if (cursor === lastIndex) setIndex(0)
    setPlaying(!playbackActive)
  }

  function removePick(slot: number) {
    setSelected(previous => {
      const next = previous.slice()
      // A removed pixel frees its color without changing the other slots.
      delete next[slot]
      return next
    })
    setPickError('')
  }

  return (
    <section className="geolab-playback" data-folded={folded} data-pixel-map={Boolean(pixels)} aria-labelledby={titleId}>
      <header className="geolab-playback-header">
        <div className="geolab-playback-heading">
          <h2 id={titleId}>Reproducción sintética</h2>
          <p title={title}>{title}</p>
          {area && !pixelMetric && (
            <p className="geolab-playback-area">
              {selectedRadar && `${selectedRadar} · `}
              {area.counts[selectedRadar] ?? 0}/{area.total} celdas visibles{!field && ` · ${fillDescription}`}
            </p>
          )}
        </div>
        <button type="button" className="btn-compact" aria-expanded={!folded}
          onClick={() => { setFolded(!folded); setHover(null) }}>
          {folded ? 'Expandir' : 'Plegar'}
        </button>
        <button type="button" className="btn-compact" aria-label="Cerrar reproducción" onClick={onClose}>Cerrar</button>
      </header>
      {!folded && (
        times.length === 0 ? <p className="geolab-playback-empty">Este escenario no tiene muestras.</p> : (
          <>
            <div className="geolab-playback-controls">
              <button type="button" className="btn-compact primary" disabled={!lastIndex} onClick={togglePlayback}>
                {playbackActive ? 'Pausar' : 'Reproducir'}
              </button>
              <button type="button" className="btn-compact" disabled={cursor === 0 && !playbackActive}
                onClick={() => seek(0)}>Reiniciar</button>
              <label className="geolab-playback-radar">
                Radar
                <select value={selectedRadar} onChange={event => { selectRadar(event.target.value); setHover(null) }}>
                  {radarIds.map(id => <option key={id}>{id}</option>)}
                </select>
              </label>
              {canShowVectors && (
                <label className="geolab-playback-radar">
                  <input type="checkbox" checked={showVectors}
                    onChange={event => setShowVectors(event.currentTarget.checked)} /> Vectores
                </label>
              )}
              <label className="geolab-playback-timeline">
                <span>
                  {hover === null ? 'Tiempo' : 'Previsualización'}
                  <output>{formatTime(previewTime)} / {formatTime(duration)}</output>
                </span>
                <input type="range" min={0} max={lastIndex} step={1} value={cursor}
                  disabled={!lastIndex} aria-label="Tiempo de reproducción" aria-valuetext={formatTime(activeTime)}
                  onChange={event => seek(Number(event.target.value))} />
              </label>
            </div>
            {pixels && (
              <div className="geolab-playback-map-controls">
                <label className="geolab-playback-radar">
                  Mapa
                  <select value={mapLayer} onChange={event => {
                    const layer = event.currentTarget.value as MapLayer
                    setMapLayer(layer)
                    if (layer === 'nodal') setPicking(false)
                  }}>
                    <option value="nodal">Magnitud nodal</option>
                    <option value="los">{pixelMetrics.los.label}</option>
                    <option value="velocity">{pixelMetrics.velocity.label}</option>
                    {pixels.analyze && <option value="acceleration">{pixelMetrics.acceleration.label}</option>}
                  </select>
                </label>
                {pixels.analyze && (
                  <label className="geolab-playback-radar">
                    Ventana de cálculo
                    <select value={windowMin} onChange={event => setRequestedWindow(Number(event.currentTarget.value))}>
                      {analysisWindows.map(minutes => (
                        <option key={minutes} value={minutes} disabled={!windowIsSupported(minutes)}>
                          {minutes ? `${minutes} min` : 'Intervalo nativo'}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {onExportPixels && (
                  <button type="button" className="btn-compact"
                    onClick={() => {
                      const frame = pixelFrame ?? readPixelFrame()
                      if (!frame) return
                      if (pixels.analyze) onExportPixels(frame, selectedRadar, previewTime, windowMin)
                      else onExportPixels(frame, selectedRadar, previewTime)
                    }}>
                    Descargar CSV de píxeles
                  </button>
                )}
              </div>
            )}
            {pixels?.analyze && analysisWindows.some(minutes => !windowIsSupported(minutes)) && (
              <p className="geolab-window-note">
                {cadenceMin > 0
                  ? `Cadencia de ${numberFormat.format(cadenceMin)} min. Solo se habilitan ventanas que son múltiplos de la cadencia.`
                  : 'Las ventanas requieren al menos dos muestras.'}
              </p>
            )}
            {pixels?.history && (
              <PixelComparisonControls history={histories} radar={selectedRadar} windowMin={windowMin}
                picking={picking && canPick} canPick={canPick} canAdd={picks.length < pickColors.length}
                error={pickError} onPick={onPick} onRemove={removePick}
                onTogglePicking={() => { setPicking(!picking); setPickError('') }} />
            )}
            {pixelFrame && pixelMetric && pixelLimit !== undefined && (
              <>
                {statsOpen && <DistributionPanel values={pixelMetric === 'acceleration'
                  ? (pixelFrame as PixelFrame & { acceleration: Float64Array }).acceleration : pixelFrame[pixelMetric]}
                  limit={pixelLimit} unit={pixelMetrics[pixelMetric].unit} time={previewTime} radar={selectedRadar}
                  onClose={() => setStatsOpen(false)} />}
                <PixelLegend bands={bands} setBands={setBands} statsOpen={statsOpen} onStats={() => setStatsOpen(!statsOpen)} key={pixelMetric} frame={pixelFrame} metric={pixelMetric} limit={pixelLimit}
                onLimit={limit => setLimits(previous => ({ ...previous, [pixelMetric]: limit }))} />
              </>
            )}
            {vectors && <p className="geolab-vector-note">Flechas muestreadas con escala visual amplificada.</p>}
            {field && !pixelMetric && (
              <div className="geolab-field-legend" aria-label="Escala del campo de desplazamiento prescrito">
                <strong>Magnitud nodal de desplazamiento prescrita · {modeLabels[field.mode]}</strong>
                {field.peakMm > 0 ? (
                  <>
                    <div className="geolab-field-legend-scale">
                      <span>0 mm</span>
                      <span className="geolab-field-legend-ramp" aria-hidden="true" />
                      <span>{numberFormat.format(field.peakMm)} mm</span>
                    </div>
                    {usesLocalTiming ? <span>Escala de referencia al final del escenario</span> : (
                      <span>Máximo teórico a {formatTime(previewTime)} · {numberFormat.format(field.peakMm * factor)} mm</span>
                    )}
                  </>
                ) : <span>Desplazamiento prescrito · 0 mm</span>}
                {usesLocalTiming && (
                  <>
                    <span className="geolab-field-activation">{mechanismLabels[mechanism]} · {formatTime(previewTime)} · {activated}/{sortedOnsets.length} nodos activados</span>
                    <span className="geolab-field-pending">Gris · pendiente</span>
                  </>
                )}
              </div>
            )}
            {comparison && !comparingPixels && (
              <div className="geolab-measurement-summary" aria-label="Disponibilidad instrumental">
                <div className="geolab-measurement-legend">
                  <span className="geolab-measurement-ideal">Ideal</span>
                  <span className="geolab-measurement-observed">
                    Medición sintética{pixels && ' · media de píxeles válidos'}
                  </span>
                </div>
                <span className="geolab-measurement-state" data-status={measuredStatus}>
                  {formatTime(previewTime)} · {measuredStatusLabel}
                </span>
                <span>{comparison.valid}/{times.length} muestras válidas · {selectedRadar}</span>
              </div>
            )}
            <div className="geolab-playback-charts" data-pixel-comparison={comparingPixels}>
              {comparingPixels ? (Object.entries(pixelMetrics) as [PixelMetric, typeof pixelMetrics[PixelMetric]][]).map(([field, metric]) => (
                <PlaybackChart key={field} field={field} {...metric} times={times}
                  values={[]} pixelSeries={alignedHistories.map(({ flat, slot, status, ...values }) => ({
                    flat, slot, values: values[field], status: status[preview],
                  }))}
                  preview={preview} previewTime={previewTime} duration={duration}
                  onPreview={setHover} onSeek={seek} />
              )) : metrics.map(metric => (
                <PlaybackChart key={metric.field} {...metric} times={times}
                  label={area ? `${metric.label} ${metric.field === 'los_mm' ? 'medio' : 'media'}` : metric.label}
                  values={times.map(time => samples?.get(time)?.[metric.field] ?? null)}
                  measuredValues={windowMin > 0 && metric.field === 'velocity_mm_hr'
                    ? times.map(time => summary.values?.get(time) ?? null)
                    : comparison?.aligned.map(sample => sample?.status === 'ok' ? sample[metric.field] : null)}
                  windowedReading={windowMin > 0 && metric.field === 'velocity_mm_hr' ? {
                    minutes: windowMin, status: summary.status,
                  } : undefined}
                  withoutInterval={metric.field === 'velocity_mm_hr' && withoutVelocityInterval}
                  preview={preview} previewTime={previewTime} duration={duration}
                  onPreview={setHover} onSeek={seek} />
              ))}
            </div>
          </>
        )
      )}
    </section>
  )
}

function PixelLegend({ frame, metric, limit, onLimit, bands, setBands, statsOpen, onStats }: {
  bands: boolean
  setBands: (value: boolean) => void
  statsOpen: boolean
  onStats: () => void
  frame: PixelFrame | AnalysisFrame
  metric: PixelMetric
  limit: number
  onLimit: (value: number) => void
}) {
  const [draft, setDraft] = useState(String(limit))
  const { label, unit } = pixelMetrics[metric]
  const values = metric === 'acceleration' ? ('acceleration' in frame ? frame.acceleration : undefined) : frame[metric]
  const valid = useMemo(() => values?.reduce((count, value) => count + Number(Number.isFinite(value)), 0) ?? 0, [values])
  const formattedLimit = numberFormat.format(limit)

  return (
    <div className="geolab-pixel-legend" role="group" aria-label={`Escala de ${label.toLowerCase()} por píxel`}>
      <button type="button" className="btn-compact" aria-pressed={statsOpen} onClick={onStats}>Estadísticas</button>
      <label className="geolab-playback-radar">
        <select aria-label="Paleta del mapa" value={bands ? 'bands' : 'signed'} onChange={e => setBands(e.target.value === 'bands')}>
          <option value="signed">Con signo</option><option value="bands">Por magnitud</option>
        </select>
      </label>
      {bands ? <div className="geo-ranges">
        {['< ' + numberFormat.format(limit / 2), '≥ ' + numberFormat.format(limit / 2) + ' y < ' + formattedLimit, '≥ ' + formattedLimit].map((text, i) =>
          <span key={i}><i style={{ background: bandColors[i] }} />{text}</span>)}
      </div> : <div className="geolab-pixel-scale">
        <div className="geolab-pixel-scale-ticks">
          <span title={metric === 'acceleration' ? 'Disminuye la velocidad LOS' : 'Hacia el radar'}>−{formattedLimit} {unit}</span>
          <span>0</span>
          <span title={metric === 'acceleration' ? 'Aumenta la velocidad LOS' : 'Se aleja del radar'}>+{formattedLimit} {unit}</span>
        </div>
        <span className="geolab-pixel-ramp" style={{ background: pixelGradient }} aria-hidden="true" />
      </div>}
      <label className="geolab-pixel-limit">
        {bands ? 'Umbral' : 'Escala fija ±'}
        <input type="number" aria-label="Límite simétrico LOS" min={0} step="any" value={draft}
          onChange={event => {
            setDraft(event.currentTarget.value)
            const value = event.currentTarget.valueAsNumber
            if (Number.isFinite(value) && value > 0) onLimit(value)
          }}
          onBlur={() => setDraft(String(limit))} />
        {unit}
      </label>
      <div className="geolab-pixel-count">
        <span>{valid}/{frame.indices.length} píxeles válidos</span>
        <span className="geolab-pixel-no-data">
          <span className="geolab-pixel-no-data-swatch" style={{ background: missingColor }} aria-hidden="true" />
          Sin dato
        </span>
      </div>
    </div>
  )
}

type SummaryStatus = 'ready' | 'loading' | 'unavailable'

function useWindowedSummary(source: PixelSource | undefined, radar: string, minutes: number) {
  const [response, setResponse] = useState<{
    source: PixelSource; radar: string; minutes: number; points?: PixelSummaryPoint[]
  }>()
  useEffect(() => {
    if (!source?.summaryAsync || !minutes) return
    const controller = new AbortController()
    source.summaryAsync(radar, minutes, controller.signal).then(
      points => {
        if (!controller.signal.aborted) setResponse({ source, radar, minutes, points })
      },
      () => {
        if (!controller.signal.aborted) setResponse({ source, radar, minutes })
      },
    )
    return () => controller.abort()
  }, [source, radar, minutes])

  return useMemo(() => {
    if (!source || !minutes) return { status: 'unavailable' as SummaryStatus }
    if (source.summaryAsync && (response?.source !== source || response.radar !== radar || response.minutes !== minutes)) {
      return { status: 'loading' as SummaryStatus }
    }
    const points = source.summaryAsync ? response?.points : source.summary?.(radar, minutes)
    if (!points) return { status: 'unavailable' as SummaryStatus }
    return { status: 'ready' as SummaryStatus, values: new Map(points.map(point => [point.time, point.velocity])) }
  }, [source, radar, minutes, response])
}

function PlaybackChart({ field, label, unit, times, values, measuredValues, pixelSeries, windowedReading,
  withoutInterval = false, preview, previewTime, duration, onPreview, onSeek }: {
  field: Metric | PixelMetric
  label: string
  unit: string
  times: number[]
  values: (number | null)[]
  measuredValues?: (number | null)[]
  pixelSeries?: { flat: number; slot: number; values: (number | null)[]; status?: PixelStatus }[]
  windowedReading?: { minutes: number; status: SummaryStatus }
  withoutInterval?: boolean
  preview: number
  previewTime: number
  duration: number
  onPreview: (index: number | null) => void
  onSeek: (index: number) => void
}) {
  let min = 0
  let max = 0
  let hasReadings = false
  const readings = pixelSeries?.map(series => series.values) ?? (measuredValues ? [values, measuredValues] : [values])
  for (const samples of readings) {
    for (const value of samples) {
      if (value === null) continue
      hasReadings = true
      min = Math.min(min, value)
      max = Math.max(max, value)
    }
  }
  if (min === max) {
    min = -1
    max = 1
  }
  const scale = Math.max(Math.abs(min), Math.abs(max)) || 1
  const x = (time: number) => plot.left + (plot.right - plot.left) * (duration ? time / duration : 0)
  const y = (value: number) => plot.bottom - (plot.bottom - plot.top) *
    ((value / scale - min / scale) / (max / scale - min / scale))
  function buildPaths(samples: (number | null)[]) {
    const paths: { d: string; points: number }[] = []
    let path: { d: string; points: number } | undefined
    for (const [index, value] of samples.entries()) {
      const time = times[index]
      if (value === null || time === undefined) {
        path = undefined
        continue
      }
      if (!path) {
        path = { d: `M ${x(time)} ${y(value)}`, points: 1 }
        paths.push(path)
      } else {
        path.d += ` L ${x(time)} ${y(value)}`
        path.points += 1
      }
    }
    return paths
  }

  const current = values[preview] ?? null
  const currentMeasured = measuredValues?.[preview] ?? null
  const formatReading = (value: number | null) => value === null ? 'Sin lectura' : `${numberFormat.format(value)} ${unit}`
  const measuredReading = windowedReading?.status === 'loading' ? 'Calculando…'
    : windowedReading?.status === 'unavailable' ? 'No disponible'
    : withoutInterval ? 'Sin intervalo' : formatReading(currentMeasured)
  const idealLabel = windowedReading ? 'Ideal sin ventana' : 'Ideal'
  const measuredLabel = windowedReading ? `Media medida · ${windowedReading.minutes} min` : 'Medición'
  const selectedReadings = pixelSeries?.map(series => {
    const reading = series.values[preview] ?? null
    const status = series.status && series.status !== 'ok' ? measurementStatus[series.status] : undefined
    return { ...series, reading, display: formatReading(reading), status }
  })
  const cursorX = x(previewTime)

  function pointerIndex(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width) return 0
    const target = duration * ((event.clientX - rect.left) * width / rect.width - plot.left) /
      (plot.right - plot.left)
    let low = 0
    let high = times.length - 1
    while (low < high) {
      const midpoint = Math.floor((low + high) / 2)
      if ((times[midpoint] ?? target) < target) low = midpoint + 1
      else high = midpoint
    }
    const before = times[low - 1]
    const after = times[low]
    return before !== undefined && after !== undefined && target - before < after - target ? low - 1 : low
  }

  function seekWithKeys(event: KeyboardEvent<SVGSVGElement>) {
    const target = {
      ArrowLeft: preview - 1,
      ArrowDown: preview - 1,
      ArrowRight: preview + 1,
      ArrowUp: preview + 1,
      Home: 0,
      End: times.length - 1,
    }[event.key]
    if (target === undefined) return
    event.preventDefault()
    onSeek(target)
  }

  return (
    <figure className={`geolab-playback-chart geolab-playback-chart--${field}`} data-comparison={Boolean(measuredValues)}>
      <figcaption>
        <strong>{label} <span>({unit})</span></strong>
        {selectedReadings ? (
          <div className="geolab-pixel-chart-readings">
            {selectedReadings.map(({ flat, slot, display, status }) => (
              <span key={flat} title={status}>
                <span className="geolab-pick-swatch" style={{ backgroundColor: pickColors[slot] }} aria-hidden="true" />
                <span>#{flat} <strong>{display}</strong></span>
              </span>
            ))}
          </div>
        ) : measuredValues ? (
          <div className="geolab-measurement-readings">
            <span>{idealLabel} <strong>{formatReading(current)}</strong></span>
            <span>{measuredLabel} <strong>{measuredReading}</strong></span>
          </div>
        ) : <span>{formatReading(current)}</span>}
      </figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" tabIndex={0}
        role="slider" aria-label={`Tiempo en gráfica de ${label.toLowerCase()}`}
        aria-valuemin={0} aria-valuemax={duration} aria-valuenow={previewTime}
        aria-valuetext={selectedReadings
          ? `${formatTime(previewTime)}, ${selectedReadings.map(({ flat, display, status }) =>
            `píxel ${flat}: ${display}${status ? ` (${status})` : ''}`).join(', ')}`
          : measuredValues
            ? `${formatTime(previewTime)}, ${idealLabel.toLowerCase()} ${formatReading(current)}, ${measuredLabel.toLowerCase()} ${measuredReading}`
            : `${formatTime(previewTime)}, ${current === null ? 'sin lectura' : formatReading(current)}`}
        onPointerMove={event => onPreview(pointerIndex(event))}
        onPointerLeave={() => onPreview(null)}
        onPointerUp={event => onSeek(pointerIndex(event))}
        onKeyDown={seekWithKeys}>
        {Array.from(new Set([max, 0, min])).map(value => (
          <g key={value} className="geolab-playback-gridline">
            <line x1={plot.left} x2={plot.right} y1={y(value)} y2={y(value)} />
            <text x={plot.left - 6} y={y(value) + 3} textAnchor="end">{compactFormat.format(value)}</text>
          </g>
        ))}
        {duration > 0 && [0, duration / 2, duration].map(time => (
          <text key={time} x={x(time)} y={plot.bottom + 18}
            textAnchor={time === 0 ? 'start' : time === duration ? 'end' : 'middle'}>{formatTime(time)}</text>
        ))}
        {buildPaths(values).map(({ d, points }) => (
          <path key={d} className="geolab-playback-line geolab-playback-line--ideal"
            d={points === 1 ? `${d} l 0.01 0` : d} />
        ))}
        {measuredValues && buildPaths(measuredValues).map(({ d, points }) => (
          <path key={d} className="geolab-playback-line geolab-playback-line--measured"
            d={points === 1 ? `${d} l 0.01 0` : d} />
        ))}
        {selectedReadings?.flatMap(({ flat, slot, values: selectedValues }) => buildPaths(selectedValues).map(({ d, points }) => (
          <path key={`${flat}-${d}`} className="geolab-playback-line geolab-playback-line--pixel"
            data-pixel={flat} strokeDasharray={pixelLineStyles[slot]} style={{ stroke: pickColors[slot] }}
            d={points === 1 ? `${d} l 0.01 0` : d} />
        )))}
        <line className="geolab-playback-cursor" x1={cursorX} x2={cursorX} y1={plot.top} y2={plot.bottom} />
        {current !== null && <circle className="geolab-playback-point geolab-playback-point--ideal" cx={cursorX} cy={y(current)} r={3.75} />}
        {currentMeasured !== null && <circle className="geolab-playback-point geolab-playback-point--measured"
          cx={cursorX} cy={y(currentMeasured)} r={measuredValues && current === currentMeasured ? 2.25 : 3.75} />}
        {selectedReadings?.map(({ flat, slot, reading }) => reading !== null && (
          <circle key={flat} className="geolab-playback-point geolab-playback-point--pixel" data-pixel={flat}
            cx={cursorX} cy={y(reading)} r={3.75} style={{ fill: pickColors[slot] }} />
        ))}
        {!hasReadings && <text x={width / 2} y={height / 2} textAnchor="middle">{
          windowedReading?.status === 'loading' ? 'Calculando media medida…' : 'Sin lecturas para este radar'
        }</text>}
      </svg>
    </figure>
  )
}
