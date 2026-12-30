// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAoiStore } from '../store/aoiStore'
import { useAnalysisStore } from '../store/analysisStore'
import { useTerrainStore } from '../store/terrainStore'
import type { DTMMetadata, LOSResponse } from '../types/api'
import { ScenarioPanel } from './ScenarioPanel'

const metadata: DTMMetadata = {
  terrain_id: 'sample-pit-test',
  bounds: { min_x: 0, min_y: 0, min_z: 0, max_x: 0, max_y: 0, max_z: 0 },
  resolution: 1,
  grid_rows: 1,
  grid_cols: 1,
}
const terrainKey = { terrain_id: metadata.terrain_id, epoch: 1 }
const position = { x: -10, y: 0, z: 0 }
const result: LOSResponse = {
  shadow_grid: [[false]],
  cell_states: new Uint8Array([5]),
  grid_rows: 1,
  grid_cols: 1,
  resolution: 1,
  coverage_polygon: [],
  coverage_pct: 100,
  completeness_pct: 100,
  visible_area_m2: 1,
  shadow_zones: [],
}

function prepareScenario(activeMetadata = metadata, grid = [[0]], coverage = result) {
  useTerrainStore.setState({ metadata: activeMetadata, grid, terrainKey, loading: false })
  useAnalysisStore.setState({
    terrainKey,
    terrainTransitioning: false,
    history: [{
      selected: true,
      position,
      result: coverage,
      coveragePct: 100,
      timestamp: '2026-01-01T00:00:00Z',
      radarId: 'radar',
      snapshot: {
        terrainKey,
        analysisId: 'analysis',
        sourceAnalysisIds: ['analysis'],
        generation: 1,
        radars: [{
          radarId: 'radar',
          radarModelId: 'test',
          position,
          overrides: {
            rangeMin: null, rangeMax: null, elMin: null, elMax: null,
            azCenter: null, azWidth: null,
          },
        }],
      },
    }],
  })
}

afterEach(() => {
  cleanup()
  useAoiStore.getState().clear()
  useTerrainStore.setState(useTerrainStore.getInitialState())
  useAnalysisStore.setState(useAnalysisStore.getInitialState())
})

describe('ScenarioPanel', () => {
  it('exporta el mapa con celdas ocultas y conserva los conteos instrumentales y el umbral', async () => {
    prepareScenario({
      ...metadata, grid_rows: 2, grid_cols: 2, bounds: { ...metadata.bounds, max_x: 1, max_y: 1 },
    }, [[0, 0], [0, 0]], {
      ...result, grid_rows: 2, grid_cols: 2, shadow_grid: [[false, false], [false, true]],
      cell_states: new Uint8Array([5, 5, 5, 4]),
    })
    const aoi = useAoiStore.getState()
    aoi.startDrawing()
    for (const vertex of [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]) aoi.addVertex(vertex)
    aoi.closePolygon()
    render(<main className="main-content"><ScenarioPanel /></main>)
    fireEvent.click(screen.getByText('Escenario sintético de movimiento'))
    fireEvent.click(screen.getByRole('radio', { name: 'Polígono' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Simular instrumento' }))
    fireEvent.change(screen.getByLabelText('Pérdida de coherencia (%)'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirmo/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Simular polígono' }))
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pixels')
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      for (const name of [/CSV de píxeles/i, /CSV instrumental/, /Parámetros JSON/]) {
        fireEvent.click(screen.getByRole('button', { name }))
      }
      const [map, summary, json] = await Promise.all(url.mock.calls.map(([file]) => (file as Blob).text()))
      expect(map!.trim().split('\r\n')).toHaveLength(5)
      expect(map).toContain('0,R1,1,1,1,1,0,geometry,,')
      expect(summary!.split('\r\n')[1]).toMatch(/,3,4,3,0$/)
      expect(JSON.parse(json!).acquisition).toEqual({ model: 'dtm-pixel-v1', maxStepMm: 2 })
    } finally {
      url.mockRestore()
      click.mockRestore()
    }
    fireEvent.change(screen.getByLabelText(/Salto máximo/), { target: { value: '0' } })
    expect(screen.queryByRole('slider', { name: 'Tiempo de reproducción' })).toBeNull()
  })

  it('exporta mediciones instrumentales y parámetros reproducibles para la cadencia elegida', async () => {
    prepareScenario()
    render(<ScenarioPanel />)
    fireEvent.click(screen.getByText('Escenario sintético de movimiento'))
    fireEvent.change(screen.getByLabelText('Fila'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('Columna'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('Este'), { target: { value: '24' } })
    fireEvent.change(screen.getByLabelText('Cadencia (min)'), { target: { value: '30' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Simular instrumento' }))
    fireEvent.change(screen.getByLabelText('Pérdida de coherencia (%)'), { target: { value: '100' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirmo/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Simular celda' }))
    expect(screen.getByText(/Resultado ideal a las 24 h/)).toBeTruthy()
    expect(screen.getByText(/LOS 24 mm · Velocidad LOS 1 mm\/hr/)).toBeTruthy()

    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:scenario-test')
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Descargar CSV instrumental' }))
      fireEvent.click(screen.getByRole('button', { name: 'Parámetros JSON' }))
      const [csv, json] = createObjectURL.mock.calls.map(([blob]) => blob)
      if (!(csv instanceof Blob) || !(json instanceof Blob)) throw new Error('Faltan los archivos de exportación')
      const lines = (await csv.text()).trim().split('\r\n')
      expect(lines).toHaveLength(50)
      expect(lines[0]).toBe('time_h,radar,state,status,los_mm,velocity_mm_hr')
      expect(lines[2]).toBe('0.5,R1,5,coherence,,')
      expect(JSON.parse(await json.text())).toMatchObject({
        step_min: 30, final_enu_mm: [24, 0, 0], target: { row: 0, col: 0 },
        instrument: { seed: 42, lossPct: 100 }, radars: [{ id: 'R1', position: [-10, 0, 0] }],
      })
    } finally {
      createObjectURL.mockRestore()
      click.mockRestore()
    }
    fireEvent.change(screen.getByLabelText('Semilla'), { target: { value: '1' } })
    expect(screen.queryByRole('button', { name: 'Descargar CSV instrumental' })).toBeNull()
  })

  it('simula con confirmación y descarta la salida si cambia la época del terreno', () => {
    prepareScenario()
    render(<ScenarioPanel />)
    fireEvent.click(screen.getByText('Escenario sintético de movimiento'))
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Simular celda' })
    expect(submit.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Fila'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('Columna'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('Este'), { target: { value: '24' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirmo/ }))
    fireEvent.click(submit)
    expect(screen.getByText(/LOS 24 mm · Velocidad LOS 1 mm\/hr/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Descargar CSV ideal' })).toBeTruthy()

    act(() => useTerrainStore.setState({ terrainKey: { ...terrainKey, epoch: 2 } }))
    expect(screen.queryByRole('button', { name: 'Descargar CSV ideal' })).toBeNull()
    expect(screen.getByRole('status').textContent).toMatch(/terreno activo/)
  })

  it('simula el AOI, mantiene su resultado durante la reproducción y lo invalida al editar', () => {
    prepareScenario({
      ...metadata,
      grid_rows: 2,
      grid_cols: 2,
      bounds: { ...metadata.bounds, max_x: 1, max_y: 1 },
    }, [[0, 0], [0, 0]], {
      ...result,
      grid_rows: 2,
      grid_cols: 2,
      shadow_grid: [[false, false], [false, true]],
      cell_states: new Uint8Array([5, 5, 5, 4]),
    })
    const showViewer = vi.fn()
    render(<main className="main-content"><ScenarioPanel onShowViewer={showViewer} /></main>)
    fireEvent.click(screen.getByText('Escenario sintético de movimiento'))
    fireEvent.click(screen.getByRole('radio', { name: 'Polígono' }))
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Simular polígono' })
    expect(submit.disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Dibujar polígono' }))
    expect(showViewer).toHaveBeenCalledTimes(1)
    const close = screen.getByRole<HTMLButtonElement>('button', { name: 'Cerrar polígono' })
    expect(close.disabled).toBe(true)
    act(() => {
      const { addVertex } = useAoiStore.getState()
      for (const vertex of [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]) {
        addVertex(vertex)
      }
    })
    expect(screen.getByText(/4 vértices/)).toBeTruthy()
    expect(close.disabled).toBe(false)
    fireEvent.click(close)
    fireEvent.change(screen.getByLabelText('Este'), { target: { value: '24' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirmo/ }))
    fireEvent.click(submit)

    expect(showViewer).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/3 de 4 nodos visibles/)).toBeTruthy()
    expect(screen.getByText(/Amplitud pico ENU 24 mm/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Descargar CSV nodal final' })).toBeTruthy()
    expect(screen.getByText(/LOS media firmada 23,9603 mm/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Descargar CSV ideal' })).toBeTruthy()
    const slider = screen.getByRole('slider', { name: 'Tiempo de reproducción' })
    fireEvent.change(slider, { target: { value: '144' } })
    expect(screen.getByRole('button', { name: 'Descargar CSV ideal' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar reproducción' }))
    fireEvent.click(screen.getByRole('button', { name: 'Abrir reproducción' }))
    expect(showViewer).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('slider', { name: 'Tiempo de reproducción' })).toBeTruthy()

    act(() => useAoiStore.getState().moveVertex(2, { x: 0.8, y: 1 }))
    expect(screen.queryByRole('button', { name: 'Descargar CSV ideal' })).toBeNull()
    expect(screen.queryByRole('slider', { name: 'Tiempo de reproducción' })).toBeNull()
    fireEvent.click(submit)
    expect(screen.getByRole('button', { name: 'Descargar CSV ideal' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Distribución espacial'), { target: { value: 'cota' } })
    expect(screen.queryByRole('button', { name: 'Descargar CSV nodal final' })).toBeNull()
    fireEvent.click(submit)
    expect(screen.getByRole('alert').textContent).toMatch(/cotas distintas/)
    fireEvent.change(screen.getByLabelText('Este'), { target: { value: '48' } })
    expect(screen.queryByRole('button', { name: 'Descargar CSV ideal' })).toBeNull()
  })

  it('usa las identidades del historial y distingue una colisión con un índice legado', () => {
    prepareScenario()
    const base = useAnalysisStore.getState().history[0]!
    const snapshot = base.snapshot!
    const identified = {
      ...base,
      snapshot: {
        ...snapshot,
        analysisId: 'analysis-identified',
        radars: [{ ...snapshot.radars[0]!, identity: { number: 3, color: '#ff4444' } }],
      },
    }
    const unselected = { ...base, selected: false }
    const firstLegacy = { ...base, snapshot: { ...snapshot, analysisId: 'analysis-legacy-2' } }
    useAnalysisStore.setState({ history: [unselected, firstLegacy, base, identified] })

    render(<main className="main-content"><ScenarioPanel /></main>)
    fireEvent.click(screen.getByText('Escenario sintético de movimiento'))
    fireEvent.change(screen.getByLabelText('Fila'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('Columna'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirmo/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Simular celda' }))
    const radarOptions = screen.getAllByRole('option').filter(option => /^R\d/.test(option.textContent ?? ''))
    expect(radarOptions.map(option => option.textContent)).toEqual(['R2', 'R3 (2)', 'R3'])
  })

  it('inspecciona y exporta vectores, activaciones y estados de cobertura de una propagación planar', async () => {
    prepareScenario({
      ...metadata,
      grid_rows: 2,
      grid_cols: 2,
      bounds: { ...metadata.bounds, max_x: 1, max_y: 1, max_z: 1 },
    }, [[0, 0], [1, 1]], {
      ...result,
      grid_rows: 2,
      grid_cols: 2,
      shadow_grid: [[false, false], [false, true]],
      cell_states: new Uint8Array([5, 5, 5, 4]),
    })
    act(() => {
      const aoi = useAoiStore.getState()
      aoi.startDrawing()
      for (const vertex of [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]) {
        aoi.addVertex(vertex)
      }
      aoi.closePolygon()
    })
    render(<ScenarioPanel />)
    fireEvent.click(screen.getByText('Escenario sintético de movimiento'))
    fireEvent.click(screen.getByRole('radio', { name: 'Polígono' }))
    fireEvent.change(screen.getByLabelText('Mecanismo'), { target: { value: 'planar' } })
    fireEvent.change(screen.getByLabelText('Origen de propagación'), { target: { value: 'bajo' } })
    fireEvent.change(screen.getByLabelText('Retardo máximo (h)'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('Este'), { target: { value: '24' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirmo/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Simular polígono' }))

    expect(screen.getByText(/Inicio 0 h · ENU final/).textContent).toMatch(/Arriba -10,7331/)
    fireEvent.change(screen.getByLabelText('Fila del nodo'), { target: { value: '1' } })
    fireEvent.change(screen.getByLabelText('Columna del nodo'), { target: { value: '1' } })
    expect(screen.getByText(/Inicio 2 h · ENU final/).textContent).toMatch(/Este 21,4663 · Norte 0/)
    fireEvent.change(screen.getByLabelText('Columna del nodo'), { target: { value: '2' } })
    expect(screen.getByText(/Selecciona una fila y columna/)).toBeTruthy()

    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:scenario-test')
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    function exportedText(index: number) {
      const exported = createObjectURL.mock.calls[index]?.[0]
      if (!(exported instanceof Blob)) throw new Error('No se generó el CSV')
      return exported.text()
    }
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Descargar CSV nodal final' }))
      const csv = await exportedText(0)
      const lines = csv.trim().split('\r\n')
      expect(lines[0]).toBe('fila,columna,x_m,y_m,z_m,peso,este_mm,norte_mm,arriba_mm,magnitud_mm,activacion_h,mecanismo,perfil,estado_R1')
      const shadowed = lines[4]!.split(',')
      expect(Number(shadowed[6])).toBeCloseTo(24 / Math.sqrt(1.25))
      expect(Number(shadowed[8])).toBeCloseTo(-12 / Math.sqrt(1.25))
      expect(Number(shadowed[9])).toBeCloseTo(24)
      expect(shadowed.slice(10)).toEqual(['2', 'planar', 'lineal', '4'])

      fireEvent.click(screen.getByRole('button', { name: 'Descargar CSV ideal' }))
      const observations = await exportedText(1)
      expect(observations.split('\r\n')[0]).toBe('time_h,radar,state,los_mm,velocity_mm_hr,n_visible,n_total')
    } finally {
      createObjectURL.mockRestore()
      click.mockRestore()
    }
    fireEvent.change(screen.getByLabelText('Retardo máximo (h)'), { target: { value: '3' } })
    expect(screen.queryByText('Inspección nodal')).toBeNull()
  })
})
