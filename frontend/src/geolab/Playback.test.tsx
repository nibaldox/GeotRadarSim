// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { MeasuredRow } from './instrument'
import { pickColors } from './pixelColors'
import type { AnalysisFrame, PixelFrame, PixelPoint, PixelSource, PixelSummaryPoint } from './pixels'
import { Playback } from './Playback'
import { usePlaybackFrame } from './playbackFrame'

const rows = [
  { radar: 'R1', time_h: 0, state: 5, los_mm: 0, velocity_mm_hr: 0 },
  { radar: 'R1', time_h: 12, state: 5, los_mm: 5, velocity_mm_hr: null },
  { radar: 'R1', time_h: 24, state: 5, los_mm: 10, velocity_mm_hr: 1 },
  { radar: 'R2', time_h: 0, state: 4, los_mm: null, velocity_mm_hr: null },
  { radar: 'R2', time_h: 12, state: 4, los_mm: null, velocity_mm_hr: null },
  { radar: 'R2', time_h: 24, state: 4, los_mm: null, velocity_mm_hr: null },
]

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('sincroniza tiempo, cero, vacíos y radar con ambas gráficas y el polígono', () => {
  const { unmount } = render(<Playback rows={rows} title="Área sur" onClose={vi.fn()} area={{ counts: { R1: 2, R2: 0 }, total: 3 }} />)
  const timeline = screen.getByRole('slider', { name: 'Tiempo de reproducción' })
  const displacement = screen.getByRole('slider', { name: /gráfica de desplazamiento/ })
  const velocity = screen.getByRole('slider', { name: /gráfica de velocidad/ })
  expect(displacement.getAttribute('aria-valuetext')).toBe('0 h, 0 mm')
  expect(screen.getByText(/R1 · 2\/3 celdas visibles · Turquesa/)).toBeTruthy()
  vi.spyOn(displacement, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 360, 126))
  fireEvent.pointerMove(displacement, { clientX: 198 })
  expect(screen.getByText('Previsualización')).toBeTruthy()
  expect(usePlaybackFrame.getState().fraction).toBe(0.5)
  fireEvent.pointerLeave(displacement)
  expect(usePlaybackFrame.getState().fraction).toBe(0)
  fireEvent.change(timeline, { target: { value: '1' } })
  expect(velocity.getAttribute('aria-valuetext')).toBe('12 h, sin lectura')
  expect(usePlaybackFrame.getState().fraction).toBe(0.5)
  fireEvent.keyDown(velocity, { key: 'End' })
  expect(displacement.getAttribute('aria-valuetext')).toBe('24 h, 10 mm')
  expect(usePlaybackFrame.getState().fraction).toBe(1)
  fireEvent.change(screen.getByRole('combobox', { name: 'Radar' }), { target: { value: 'R2' } })
  expect(displacement.getAttribute('aria-valuetext')).toBe('24 h, sin lectura')
  expect(usePlaybackFrame.getState().fraction).toBe(0)
  expect(screen.getByText(/R2 · 0\/3 celdas visibles · Sin lectura/)).toBeTruthy()
  fireEvent.change(screen.getByRole('combobox', { name: 'Radar' }), { target: { value: 'R1' } })
  unmount()
  expect(usePlaybackFrame.getState().fraction).toBeNull()
})

it('reproduce, pausa, reinicia, pliega y cierra', () => {
  vi.useFakeTimers()
  const close = vi.fn()
  render(<Playback rows={rows} title="Celda" onClose={close} />)
  fireEvent.click(screen.getByRole('button', { name: 'Reproducir' }))
  act(() => vi.advanceTimersByTime(100))
  const timeline = screen.getByRole('slider', { name: 'Tiempo de reproducción' })
  expect(timeline.getAttribute('aria-valuetext')).toBe('12 h')
  fireEvent.click(screen.getByRole('button', { name: 'Pausar' }))
  act(() => vi.advanceTimersByTime(200))
  expect(timeline.getAttribute('aria-valuetext')).toBe('12 h')
  fireEvent.click(screen.getByRole('button', { name: 'Reiniciar' }))
  expect(timeline.getAttribute('aria-valuetext')).toBe('0 h')
  expect(usePlaybackFrame.getState().fraction).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Plegar' }))
  expect(screen.queryByRole('slider')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar reproducción' }))
  expect(close).toHaveBeenCalledOnce()
})

it('mantiene el relleno mínimo para un área con LOS final nula', () => {
  const zeroFinal = rows.map(row => row.radar === 'R1' && row.time_h === 24 ? { ...row, los_mm: 0 } : row)
  render(<Playback rows={zeroFinal} title="Área sur" onClose={vi.fn()} area={{ counts: { R1: 2 }, total: 3 }} />)
  expect(screen.getByText(/2\/3 celdas visibles · LOS final nula/)).toBeTruthy()
  expect(usePlaybackFrame.getState().fraction).toBe(0)
})

it('previsualiza un campo nodal por el factor temporal aunque el radar no tenga lecturas', () => {
  const weights = new Float32Array([-1, 0, 0.5, 1])
  const area = {
    counts: { R2: 0 },
    total: 3,
    field: { weights, peakMm: 40, factors: [0, 0.25, 1], mode: 'cota' as const },
  }
  const { unmount } = render(<Playback rows={rows.filter(row => row.radar === 'R2')}
    title="Área sur" onClose={vi.fn()} area={area} />)
  const displacement = screen.getByRole('slider', { name: /gráfica de desplazamiento LOS medio/i })
  expect(screen.getByText('40 mm')).toBeTruthy()
  expect(displacement.getAttribute('aria-valuetext')).toBe('0 h, sin lectura')
  expect(usePlaybackFrame.getState()).toEqual({ fraction: null, field: { weights, factor: 0 } })

  vi.spyOn(displacement, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 360, 126))
  fireEvent.pointerMove(displacement, { clientX: 198 })
  expect(screen.getByText(/12 h · 10 mm/)).toBeTruthy()
  expect(usePlaybackFrame.getState().field?.weights).toBe(weights)
  expect(usePlaybackFrame.getState().field?.factor).toBe(0.25)
  fireEvent.pointerLeave(displacement)
  expect(usePlaybackFrame.getState().field?.factor).toBe(0)
  fireEvent.keyDown(displacement, { key: 'End' })
  expect(screen.getByText(/24 h · 40 mm/)).toBeTruthy()
  expect(usePlaybackFrame.getState().field?.factor).toBe(1)
  unmount()
  expect(usePlaybackFrame.getState().field).toBeNull()
})

it('muestra solo 0 mm de magnitud prescrita cuando el vector final es cero', () => {
  const area = {
    counts: { R1: 1 },
    total: 1,
    field: { weights: new Float32Array([1]), peakMm: 0, factors: [0, 0.5, 1], mode: 'interior' as const },
  }
  const { container } = render(<Playback rows={rows} title="Área sur" onClose={vi.fn()} area={area} />)
  fireEvent.change(screen.getByRole('slider', { name: 'Tiempo de reproducción' }), { target: { value: '2' } })
  expect(screen.getByText('Desplazamiento prescrito · 0 mm')).toBeTruthy()
  expect(container.querySelector('.geolab-field-legend-ramp')).toBeNull()
  expect(usePlaybackFrame.getState().field?.factor).toBe(0)
})

it.each([
  ['cuna', 'Deslizamiento en cuña'],
  ['libre', 'Vector libre'],
] as const)('publica un reloj local y cuenta los nodos activos con mecanismo %s, LOS vacía y modo uniforme', (mechanism, label) => {
  const onset = new Float64Array([0, 5 / 60, 12, 0])
  const weights = new Float32Array([1, 0.5, 0.75, -1])
  const field = {
    onset, weights, peakMm: 40, factors: [0, 0.5, 1],
    mechanism, mode: 'uniforme' as const,
    profile: 'progresivo' as const, durationHours: 24,
  }
  const shadowRows = rows.filter(row => row.radar === 'R2')
  const first = shadowRows[0]!
  const samples = [first, { ...first, time_h: 5 / 60 }, ...shadowRows.slice(1)]
  render(<Playback rows={samples} title="Área sur" onClose={vi.fn()}
    area={{ counts: { R2: 0 }, total: 3, field }} />)
  expect(screen.getByText(`${label} · 0 h · 1/3 nodos activados`)).toBeTruthy()
  expect(screen.getByText('Escala de referencia al final del escenario')).toBeTruthy()
  const slider = screen.getByRole('slider', { name: 'Tiempo de reproducción' })
  fireEvent.change(slider, { target: { value: '1' } })
  expect(screen.getByText(/2\/3 nodos activados/)).toBeTruthy()
  expect(usePlaybackFrame.getState().field?.local).toEqual({
    onset, profile: 'progresivo', timeHours: 5 / 60, durationHours: 24,
  })
  fireEvent.change(slider, { target: { value: '2' } })
  expect(screen.getByText(/12 h · 3\/3 nodos activados/)).toBeTruthy()
  expect(screen.queryByText(/Máximo teórico a/)).toBeNull()
})

it('activa y retira los vectores opcionales y comparte el reloj con el mapa', () => {
  const vectors = new Float64Array([1, 0, 0, 0, 1, -1])
  const field = {
    weights: new Float32Array([1, 1]),
    vectors,
    onset: new Float64Array([0, 12]),
    peakMm: 40,
    factors: [0, 0.5, 1],
    mechanism: 'bloques' as const,
    mode: 'uniforme' as const,
    profile: 'lineal' as const,
    durationHours: 24,
  }
  const { unmount } = render(<Playback rows={rows} title="Área sur" onClose={vi.fn()}
    area={{ counts: { R1: 2 }, total: 2, field }} />)
  const checkbox = screen.getByRole('checkbox', { name: 'Vectores' })
  expect(usePlaybackFrame.getState().arrows).toBeUndefined()
  expect(screen.getByText('Gris · pendiente')).toBeTruthy()

  fireEvent.click(checkbox)
  expect(screen.getByText(/escala visual amplificada/)).toBeTruthy()
  fireEvent.change(screen.getByRole('slider', { name: 'Tiempo de reproducción' }), { target: { value: '2' } })
  expect(usePlaybackFrame.getState().arrows?.vectors).toBe(vectors)
  expect(usePlaybackFrame.getState().arrows?.local?.timeHours).toBe(24)

  fireEvent.click(checkbox)
  expect(usePlaybackFrame.getState().arrows).toBeUndefined()
  fireEvent.click(checkbox)
  unmount()
  expect(usePlaybackFrame.getState().arrows).toBeUndefined()
})

it('compara ideal y medido sin unir cortes, conserva el cero válido e informa disponibilidad por radar', () => {
  const measured: MeasuredRow[] = rows.map(row => {
    if (row.radar === 'R2') return { ...row, status: row.time_h === 24 ? 'coherence' : 'geometry' }
    if (row.time_h === 12) return { ...row, status: 'outage', los_mm: null, velocity_mm_hr: null }
    if (row.time_h === 24) return { ...row, status: 'ok', los_mm: 15, velocity_mm_hr: null }
    return { ...row, status: 'ok' }
  })
  render(<Playback rows={rows} measured={measured} title="Área sur" onClose={vi.fn()}
    area={{ counts: { R1: 2, R2: 0 }, total: 3 }} />)
  const displacement = screen.getByRole('slider', { name: /gráfica de desplazamiento/ })
  const velocity = screen.getByRole('slider', { name: /gráfica de velocidad/ })
  const timeline = screen.getByRole('slider', { name: 'Tiempo de reproducción' })
  expect(screen.getByText('2/3 muestras válidas · R1')).toBeTruthy()
  expect(displacement.getAttribute('aria-valuetext')).toBe('0 h, ideal 0 mm, medición 0 mm')
  expect(displacement.querySelectorAll('.geolab-playback-line--measured')).toHaveLength(2)
  expect(displacement.querySelectorAll('.geolab-playback-line--ideal')).toHaveLength(1)

  fireEvent.change(timeline, { target: { value: '1' } })
  expect(screen.getByText(/12 h · Interrupción instrumental/)).toBeTruthy()
  expect(displacement.getAttribute('aria-valuetext')).toBe('12 h, ideal 5 mm, medición Sin lectura')
  expect(displacement.querySelector('.geolab-playback-point--measured')).toBeNull()
  expect(usePlaybackFrame.getState().fraction).toBe(0.5)

  fireEvent.keyDown(velocity, { key: 'End' })
  expect(displacement.getAttribute('aria-valuetext')).toBe('24 h, ideal 10 mm, medición 15 mm')
  expect(velocity.getAttribute('aria-valuetext')).toBe('24 h, ideal 1 mm/hr, medición Sin intervalo')
  expect(screen.getByText(/24 h · Desplazamiento válido · sin velocidad/)).toBeTruthy()
  fireEvent.change(screen.getByRole('combobox', { name: 'Radar' }), { target: { value: 'R2' } })
  expect(screen.getByText('0/3 muestras válidas · R2')).toBeTruthy()
  expect(screen.getByText(/24 h · Coherencia insuficiente/)).toBeTruthy()
  fireEvent.change(timeline, { target: { value: '1' } })
  expect(screen.getByText(/12 h · Sin visibilidad geométrica/)).toBeTruthy()
})

it('mantiene la primera lectura de desplazamiento aun cuando no hay intervalo para medir velocidad', () => {
  const measured: MeasuredRow[] = [{ ...rows[0]!, status: 'ok', los_mm: 2, velocity_mm_hr: null }]
  render(<Playback rows={rows} measured={measured} title="Celda" onClose={vi.fn()} />)
  expect(screen.getByText(/0 h · Desplazamiento válido · sin velocidad/)).toBeTruthy()
  const displacement = screen.getByRole('slider', { name: /gráfica de desplazamiento/ })
  const velocity = screen.getByRole('slider', { name: /gráfica de velocidad/ })
  expect(displacement.getAttribute('aria-valuetext')).toBe('0 h, ideal 0 mm, medición 2 mm')
  expect(velocity.getAttribute('aria-valuetext')).toBe('0 h, ideal 0 mm/hr, medición Sin intervalo')
})

it('muestra la disponibilidad por píxel y conserva una escala independiente para cada métrica LOS', () => {
  const r1: PixelFrame = {
    indices: new Uint32Array([1, 4]),
    los: new Float64Array([0, NaN]),
    velocity: new Float64Array([NaN, NaN]),
    status: ['ok', 'geometry'],
  }
  const r2: PixelFrame = {
    indices: r1.indices,
    los: new Float64Array([-3, 7]),
    velocity: new Float64Array([-0.3, 0.7]),
    status: ['ok', 'ok'],
  }
  const pixels: PixelSource = {
    frame: vi.fn((radar: string) => radar === 'R1' ? r1 : r2),
    measured: [{ ...rows[0]!, status: 'tracking', los_mm: null }],
  }
  const area = {
    counts: { R1: 1, R2: 2 },
    total: 2,
    field: { weights: new Float32Array([1]), peakMm: 40, factors: [0, 0.5, 1], mode: 'uniforme' as const },
  }
  const { unmount } = render(<Playback rows={rows} measured={pixels.measured} pixels={pixels}
    title="Área sur" onClose={vi.fn()} area={area} />)
  const layer = screen.getByRole('combobox', { name: 'Mapa' })
  expect(layer).toHaveValue('los')
  expect(usePlaybackFrame.getState().pixels).toEqual({ frame: r1, metric: 'los', limit: 5 })
  expect(screen.getByText('1/2 píxeles válidos')).toBeTruthy()
  expect(screen.getByText('Sin dato')).toBeTruthy()
  expect(screen.getByText('−5 mm')).toBeTruthy()
  expect(screen.getByText('+5 mm')).toBeTruthy()
  expect(screen.getByText('Medición sintética · media de píxeles válidos')).toBeTruthy()
  expect(screen.getByText(/Pérdida de seguimiento/)).toBeTruthy()
  expect(screen.queryByText(/Magnitud nodal de desplazamiento prescrita/)).toBeNull()

  const limit = () => screen.getByRole('spinbutton', { name: 'Límite simétrico LOS' })
  fireEvent.change(limit(), { target: { value: '7.5' } })
  expect(usePlaybackFrame.getState().pixels?.limit).toBe(7.5)
  expect(screen.getByText('−7,5 mm')).toBeTruthy()

  fireEvent.change(layer, { target: { value: 'velocity' } })
  expect(usePlaybackFrame.getState().pixels).toEqual({ frame: r1, metric: 'velocity', limit: 1 })
  expect(screen.getByText('0/2 píxeles válidos')).toBeTruthy()
  fireEvent.change(limit(), { target: { value: '0' } })
  fireEvent.blur(limit())
  expect(limit()).toHaveValue(1)
  fireEvent.change(limit(), { target: { value: '2.5' } })

  fireEvent.change(screen.getByRole('combobox', { name: 'Radar' }), { target: { value: 'R2' } })
  expect(usePlaybackFrame.getState().pixels).toEqual({ frame: r2, metric: 'velocity', limit: 2.5 })
  expect(screen.getByText('2/2 píxeles válidos')).toBeTruthy()
  fireEvent.change(layer, { target: { value: 'nodal' } })
  expect(usePlaybackFrame.getState().pixels).toBeUndefined()
  expect(usePlaybackFrame.getState().field?.weights).toBe(area.field.weights)
  expect(screen.getByText(/Magnitud nodal de desplazamiento prescrita · Distribución uniforme/)).toBeTruthy()
  expect(screen.queryByText('Sin dato')).toBeNull()
  fireEvent.change(layer, { target: { value: 'los' } })
  expect(usePlaybackFrame.getState().pixels).toEqual({ frame: r2, metric: 'los', limit: 7.5 })
  unmount()
  expect(usePlaybackFrame.getState().pixels).toBeUndefined()
})

it('mantiene el mapa y el CSV de píxeles sincronizados con el radar y el instante de reproducción', () => {
  vi.useFakeTimers()
  const frames: PixelFrame[] = [0, 1, 2].map(index => ({
    indices: new Uint32Array([4]),
    los: new Float64Array([index]),
    velocity: new Float64Array([index === 0 ? NaN : 1]),
    status: ['ok'],
  }))
  const pixels: PixelSource = { frame: vi.fn((_radar, index) => frames[index]!), measured: [] }
  const exportPixels = vi.fn()
  render(<Playback rows={rows} pixels={pixels} onExportPixels={exportPixels} title="Área sur" onClose={vi.fn()} />)
  const chart = screen.getByRole('slider', { name: /gráfica de desplazamiento/ })
  vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 360, 126))
  fireEvent.pointerMove(chart, { clientX: 198 })
  expect(usePlaybackFrame.getState().pixels?.frame).toBe(frames[1])
  fireEvent.pointerLeave(chart)
  expect(usePlaybackFrame.getState().pixels?.frame).toBe(frames[0])

  fireEvent.click(screen.getByRole('button', { name: 'Reproducir' }))
  act(() => vi.advanceTimersByTime(100))
  expect(usePlaybackFrame.getState().pixels?.frame).toBe(frames[1])
  fireEvent.click(screen.getByRole('button', { name: 'Pausar' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'Radar' }), { target: { value: 'R2' } })
  expect(pixels.frame).toHaveBeenLastCalledWith('R2', 1)
  fireEvent.click(screen.getByRole('button', { name: 'Descargar CSV de píxeles' }))
  expect(exportPixels).toHaveBeenLastCalledWith(frames[1], 'R2', 12)
  fireEvent.change(screen.getByRole('combobox', { name: 'Mapa' }), { target: { value: 'nodal' } })
  fireEvent.keyDown(chart, { key: 'End' })
  fireEvent.click(screen.getByRole('button', { name: 'Descargar CSV de píxeles' }))
  expect(exportPixels).toHaveBeenLastCalledWith(frames[2], 'R2', 24)
})

const analysisRows = rows.map(row => ({ ...row, time_h: row.time_h / 72 }))
const analysisFrame: AnalysisFrame = {
  indices: new Uint32Array([4, 7, 9, 12]),
  los: new Float64Array([0, 3, 6, 9]),
  velocity: new Float64Array([0, 1, 2, 3]),
  acceleration: new Float64Array([0, 10, 20, 30]),
  status: ['ok', 'ok', 'ok', 'ok'],
}
const points = (flat: number): PixelPoint[] => [
  { time: 0, los: 0, velocity: null, acceleration: null, status: 'ok' },
  { time: 1 / 6, los: null, velocity: null, acceleration: null, status: 'outage' },
  { time: 1 / 3, los: flat, velocity: 2, acceleration: 3, status: 'ok' },
]

it('selecciona en el talud y por índice, conserva los colores al quitar y sincroniza las curvas con huecos', () => {
  const pixels: PixelSource = {
    frame: vi.fn(() => analysisFrame),
    analyze: vi.fn(() => analysisFrame),
    history: vi.fn((_radar, flat) => points(flat)),
    measured: [],
  }
  render(<Playback rows={analysisRows} pixels={pixels} title="Área sur" onClose={vi.fn()} />)
  const selectOnTerrain = screen.getByRole('button', { name: 'Seleccionar en talud' })
  const flatInput = screen.getByRole('spinbutton', { name: 'Índice plano DTM' })
  const add = screen.getByRole('button', { name: 'Añadir píxel' })
  expect(selectOnTerrain).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(selectOnTerrain)
  expect(usePlaybackFrame.getState().pixels?.picking).toBe(true)
  act(() => { usePlaybackFrame.getState().pixels?.onPick?.(4) })
  expect(screen.getByText('1/3 seleccionados')).toBeTruthy()

  fireEvent.change(flatInput, { target: { value: '99' } })
  fireEvent.click(add)
  expect(screen.getByRole('alert')).toHaveTextContent('queda fuera del área simulada')
  fireEvent.change(flatInput, { target: { value: '7' } })
  fireEvent.click(add)
  act(() => { usePlaybackFrame.getState().pixels?.onPick?.(9) })
  expect(selectOnTerrain).toBeDisabled()
  expect(flatInput).toBeDisabled()
  expect(usePlaybackFrame.getState().pixels?.selected).toEqual([4, 7, 9])
  expect(usePlaybackFrame.getState().pixels?.picking).toBe(false)

  const los = screen.getByRole('slider', { name: 'Tiempo en gráfica de desplazamiento los' })
  const velocity = screen.getByRole('slider', { name: 'Tiempo en gráfica de velocidad los' })
  const acceleration = screen.getByRole('slider', { name: 'Tiempo en gráfica de aceleración los' })
  const expectedStyle = document.createElement('span').style
  expectedStyle.color = pickColors[2]
  expect(los.querySelectorAll('path[data-pixel="9"]')).toHaveLength(2)
  expect(los.querySelector<SVGPathElement>('path[data-pixel="9"]')?.style.stroke).toBe(expectedStyle.color)
  fireEvent.click(screen.getByRole('button', { name: 'Quitar píxel 7' }))
  expect(usePlaybackFrame.getState().pixels?.selected?.[1]).toBeUndefined()
  expect(usePlaybackFrame.getState().pixels?.selected?.[2]).toBe(9)
  expect(los.querySelector<SVGPathElement>('path[data-pixel="9"]')?.style.stroke).toBe(expectedStyle.color)
  expect(los.querySelector('path[data-pixel="7"]')).toBeNull()

  fireEvent.keyDown(acceleration, { key: 'ArrowRight' })
  expect(los.getAttribute('aria-valuetext')).toContain('píxel 9: Sin lectura (Interrupción instrumental)')
  expect(los.querySelector('circle[data-pixel="9"]')).toBeNull()
  fireEvent.keyDown(velocity, { key: 'End' })
  expect(acceleration.getAttribute('aria-valuetext')).toContain('píxel 9: 3 mm/hr²')
  expect(los.getAttribute('aria-valuetext')).toContain('píxel 9: 9 mm')

  fireEvent.change(screen.getByRole('combobox', { name: 'Mapa' }), { target: { value: 'nodal' } })
  expect(selectOnTerrain).toBeDisabled()
  expect(usePlaybackFrame.getState().pixels).toBeUndefined()
  fireEvent.change(screen.getByRole('combobox', { name: 'Radar' }), { target: { value: 'R2' } })
  expect(pixels.history).toHaveBeenLastCalledWith('R2', 9, 0)
})

it('calcula la media en la ventana compatible y mantiene su escala y CSV de aceleración independientes', async () => {
  const pending: { signal?: AbortSignal; resolve: (points: PixelSummaryPoint[]) => void }[] = []
  const pixels: PixelSource = {
    frame: vi.fn(() => analysisFrame),
    analyze: vi.fn(() => analysisFrame),
    summaryAsync: vi.fn<NonNullable<PixelSource['summaryAsync']>>((_radar, _minutes, signal) =>
      new Promise(resolve => { pending.push({ signal, resolve }) })),
    measured: [],
  }
  const exportPixels = vi.fn()
  render(<Playback rows={analysisRows} pixels={pixels} onExportPixels={exportPixels} title="Área sur" onClose={vi.fn()} />)
  expect(screen.getByRole('option', { name: '15 min' })).toBeDisabled()
  expect(screen.getByRole('option', { name: '60 min' })).toBeEnabled()
  expect(screen.getByText(/Cadencia de 10 min/)).toBeTruthy()
  fireEvent.change(screen.getByRole('combobox', { name: 'Ventana de cálculo' }), { target: { value: '60' } })
  expect(screen.getByText('Calculando…')).toBeTruthy()
  expect(pixels.analyze).toHaveBeenLastCalledWith('R1', 0, 60)
  fireEvent.change(screen.getByRole('combobox', { name: 'Ventana de cálculo' }), { target: { value: '180' } })
  expect(pending[0]?.signal?.aborted).toBe(true)
  await act(async () => { pending[1]?.resolve([{ time: 0, velocity: 8, acceleration: 2 }]) })
  const velocity = screen.getByRole('slider', { name: 'Tiempo en gráfica de velocidad los' })
  expect(velocity.getAttribute('aria-valuetext')).toContain('ideal sin ventana 0 mm/hr, media medida · 180 min 8 mm/hr')

  fireEvent.change(screen.getByRole('combobox', { name: 'Mapa' }), { target: { value: 'acceleration' } })
  expect(screen.getByRole('group', { name: 'Escala de aceleración los por píxel' })).toBeTruthy()
  const limit = screen.getByRole('spinbutton', { name: 'Límite simétrico LOS' })
  fireEvent.change(limit, { target: { value: '2' } })
  expect(usePlaybackFrame.getState().pixels?.metric).toBe('acceleration')
  expect(usePlaybackFrame.getState().pixels?.limit).toBe(2)
  fireEvent.change(screen.getByRole('combobox', { name: 'Mapa' }), { target: { value: 'velocity' } })
  expect(usePlaybackFrame.getState().pixels?.limit).toBe(1)
  fireEvent.click(screen.getByRole('button', { name: 'Descargar CSV de píxeles' }))
  expect(exportPixels).toHaveBeenLastCalledWith(analysisFrame, 'R1', 0, 180)
})

it('descarga cada instante del historial con el índice, el radar, la ventana y campos vacíos para el corte', async () => {
  vi.useFakeTimers()
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:geolab')
  const revokeObjectURL = vi.fn()
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
  let filename: string | undefined
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    filename = this.download
  })
  const pixels: PixelSource = {
    frame: () => analysisFrame,
    analyze: () => analysisFrame,
    history: vi.fn((_radar, flat) => points(flat)),
    measured: [],
  }
  render(<Playback rows={analysisRows} pixels={pixels} title="Área sur" onClose={vi.fn()} />)
  fireEvent.change(screen.getByRole('combobox', { name: 'Ventana de cálculo' }), { target: { value: '60' } })
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Índice plano DTM' }), { target: { value: '4' } })
  fireEvent.click(screen.getByRole('button', { name: 'Añadir píxel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Descargar CSV histórico' }))
  expect(pixels.history).toHaveBeenLastCalledWith('R1', 4, 60)
  expect(filename).toBe('geolab-pixeles-historico-R1-60min.csv')
  const blob = createObjectURL.mock.calls[0]?.[0]
  expect(blob).toBeTruthy()
  act(() => vi.advanceTimersByTime(1000))
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:geolab')
  vi.useRealTimers()
  const csv = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reject
    reader.readAsText(blob!)
  })
  expect(csv).toBe([
    'time_h,radar,indice_dtm,ventana_min,status,los_mm,velocity_mm_hr,acceleration_mm_hr2',
    '0,"R1",4,60,ok,0,,',
    `${1 / 6},"R1",4,60,outage,,,`,
    `${1 / 3},"R1",4,60,ok,4,2,3`,
    '',
  ].join('\r\n'))
})
