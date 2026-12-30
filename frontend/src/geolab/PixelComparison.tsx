import { useState } from 'react'
import { pickColors } from './pixelColors'
import type { PixelPoint } from './pixels'

export type PixelHistory = { flat: number; slot: number; points: PixelPoint[] }

export const pixelLineStyles = [undefined, '5 2', '2 3']

type Props = {
  history: PixelHistory[]
  radar: string
  windowMin: number
  picking: boolean
  canPick: boolean
  canAdd: boolean
  error: string
  onPick: (flat: number) => boolean
  onRemove: (slot: number) => void
  onTogglePicking: () => void
}

export function PixelComparisonControls({ history, radar, windowMin, picking, canPick, canAdd,
  error, onPick, onRemove, onTogglePicking }: Props) {
  const [draft, setDraft] = useState('')
  return (
    <div className="geolab-pixel-comparison" role="group" aria-label="Comparación de píxeles">
      <div className="geolab-pick-actions">
        <button type="button" className="btn-compact" aria-pressed={picking} disabled={!canPick} onClick={onTogglePicking}>
          Seleccionar en talud
        </button>
        <form className="geolab-pick-form" onSubmit={event => {
          event.preventDefault()
          if (onPick(draft.trim() ? Number(draft) : NaN)) setDraft('')
        }}>
          <label className="geolab-pixel-limit">
            Índice plano DTM
            <input type="number" min={0} step={1} value={draft} disabled={!canAdd}
              onChange={event => setDraft(event.currentTarget.value)} />
          </label>
          <button type="submit" className="btn-compact" disabled={!canAdd || !draft.trim()}>Añadir píxel</button>
        </form>
        <span className="geolab-pick-count" aria-live="polite">{history.length}/{pickColors.length} seleccionados</span>
      </div>
      {error && <p className="geolab-pick-error" role="alert">{error}</p>}
      {picking && <p className="geolab-window-note" role="status">Haz clic en un píxel del área del talud para añadirlo.</p>}
      {history.length > 0 && (
        <div className="geolab-pick-selection">
          <ul aria-label="Píxeles seleccionados">
            {history.map(({ flat, slot }) => (
              <li key={flat}>
                <span className="geolab-pick-swatch" style={{ backgroundColor: pickColors[slot] }} aria-hidden="true" />
                <span>#{flat}</span>
                <button type="button" aria-label={`Quitar píxel ${flat}`} onClick={() => onRemove(slot)}>×</button>
              </li>
            ))}
          </ul>
          <button type="button" className="btn-compact" onClick={() => downloadHistory(history, radar, windowMin)}>
            Descargar CSV histórico
          </button>
        </div>
      )}
    </div>
  )
}

function downloadHistory(history: PixelHistory[], radar: string, windowMin: number) {
  const quotedRadar = `"${radar.replace(/"/g, '""')}"`
  const filenameRadar = radar.replace(/[^a-zA-Z0-9_-]/g, '-')
  const lines = ['time_h,radar,indice_dtm,ventana_min,status,los_mm,velocity_mm_hr,acceleration_mm_hr2']
  for (const { flat, points } of history) {
    for (const { time, status, los, velocity, acceleration } of points) {
      lines.push([time, quotedRadar, flat, windowMin, status, los ?? '', velocity ?? '', acceleration ?? ''].join(','))
    }
  }
  const csv = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(csv)
  const link = document.createElement('a')
  link.href = url
  link.download = `geolab-pixeles-historico-${filenameRadar}-${windowMin ? `${windowMin}min` : 'nativo'}.csv`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
