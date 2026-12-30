import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ZonesView } from './ZonesView'
import { defaultZones, zoneSchedule } from './zones'

afterEach(cleanup)

it('edita el modo y los polígonos por teclado y publica el escenario actualizado', () => {
  const onChange = vi.fn()
  render(<ZonesView initial={defaultZones} onChange={onChange} save={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('Modo de activación'), { target: { value: 'independent' } })
  expect(screen.queryByLabelText('Velocidad del frente (m/h)')).toBeNull()
  expect(onChange.mock.lastCall?.[0].mode).toBe('independent')
  fireEvent.keyDown(screen.getByRole('button', { name: 'Zona B en planta · En espera' }), { key: 'ArrowLeft', shiftKey: true })
  expect(screen.getByRole('button', { name: 'Zona B' }).getAttribute('aria-pressed')).toBe('true')
  const moved = onChange.mock.lastCall?.[0].zones[1].vertices[0]
  expect(moved.x).toBe(defaultZones.zones[1]!.vertices[0]!.x - 5)
  fireEvent.keyDown(screen.getByRole('button', { name: 'Vértice 1 de Zona B' }), { key: 'ArrowUp' })
  expect(onChange.mock.lastCall?.[0].zones[1].vertices[0].y).toBe(moved.y + 1)
  fireEvent.change(screen.getByLabelText('Duración hasta colapso (h)'), { target: { value: '28' } })
  expect(onChange.mock.lastCall?.[0].zones[1].duration).toBe(28)
})

it('salta al colapso de una zona y descarga el escenario en CSV', async () => {
  const save = vi.fn()
  render(<ZonesView initial={defaultZones} onChange={vi.fn()} save={save} />)
  fireEvent.click(screen.getByRole('button', { name: 'Zona B' }))
  fireEvent.click(screen.getByRole('button', { name: 'Ir al colapso de Zona B' }))
  const readings = within(screen.getByRole('list', { name: 'Estado a la hora seleccionada' }))
  expect(readings.getAllByText('Colapsada')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'Exportar CSV' }))
  const [filename, blob] = save.mock.lastCall!
  expect(filename).toBe('zonas-sinteticas.csv')
  const text = await new Promise<string>(resolve => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.readAsText(blob)
  })
  const collapse = zoneSchedule(defaultZones)[1]!.collapse
  const row = text.split('\r\n').find(line => line.startsWith(`${collapse},"B",`))
  expect(row?.endsWith(',collapsed,')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Reiniciar' }))
  expect(screen.getByRole('slider', { name: 'Tiempo de simulación' }).getAttribute('aria-valuetext')).toBe('0 h')
  expect(readings.getAllByText('En espera')).toHaveLength(3)
})
