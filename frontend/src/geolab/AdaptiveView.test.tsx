import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { adaptive } from './adaptive'
import { AdaptiveView } from './AdaptiveView'
import { failureCase } from './failureCases'

afterEach(cleanup)

it('conserva las ventanas al revelar la referencia y las aplica si hay evidencia', () => {
  const save = vi.fn()
  const apply = vi.fn()
  const { observed } = failureCase('noise')
  const rows = observed.filter(({ time }) => time <= 20)
  const { rerender } = render(<AdaptiveView rows={rows} truth={null} save={save} apply={apply} />)
  const recommendation = screen.getByText(/^Ventanas recomendadas/)
  const selected = adaptive(rows).selected

  expect(selected).toBeTruthy()
  expect(screen.queryByText(/Error frente a/)).toBeNull()
  rerender(<AdaptiveView rows={rows} truth={24} save={save} apply={apply} />)
  expect(screen.getByText(/^Ventanas recomendadas/)).toBe(recommendation)
  expect(screen.getByText('Error frente a 24 h')).toBeTruthy()
  expect(screen.getByRole('img', { name: 'Evolución de los pronósticos' })).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Ventanas del gráfico'), { target: { value: '30-60' } })
  expect(screen.getByText(/Ventanas de 30 min para velocidad y 60 min para ajuste/)).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Aplicar ventanas' }))
  expect(apply).toHaveBeenCalledWith(selected?.speed, selected?.fit)
  fireEvent.click(screen.getByRole('button', { name: 'Descargar selección CSV' }))
  expect(save).toHaveBeenCalledWith('geolab-adaptativo.csv', expect.any(Blob))
})

it('desactiva la aplicación cuando el corte no sustenta una recomendación', () => {
  const apply = vi.fn()
  const { observed } = failureCase('linear')
  render(<AdaptiveView rows={observed} truth={null} save={vi.fn()} apply={apply} />)

  expect(screen.getByText('Sin recomendación')).toBeTruthy()
  const button = screen.getByRole('button', { name: 'Aplicar ventanas' })
  expect(button).toBeDisabled()
  fireEvent.click(button)
  expect(apply).not.toHaveBeenCalled()
})
