import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Backtest } from './Backtest'

afterEach(cleanup)

it('solo revela la referencia cuando está disponible y permite guardar el registro de cortes', () => {
  const save = vi.fn()
  const rows = Array.from({ length: 37 }, (_, index) => ({ time: index / 12, los: index / 10 }))
  const { rerender } = render(<Backtest rows={rows} truth={null} speedMin={20} fitMin={40} save={save} />)

  expect(screen.getByText('Sin hora de falla sintética disponible para calcular error, sesgo y anticipación.')).toBeTruthy()
  expect(screen.queryByText('Falla sintética · 9 h')).toBeNull()
  expect(screen.getByText('Detalle por corte (7)')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Descargar CSV' }))
  expect(save).toHaveBeenCalledWith('geolab-backtest.csv', expect.any(Blob))

  rerender(<Backtest rows={rows} truth={9} speedMin={20} fitMin={40} save={save} />)
  expect(screen.getByText('Falla sintética · 9 h')).toBeTruthy()
  expect(screen.getByRole('img', { name: /evolución del tiempo de falla pronosticado/i })).toBeTruthy()
})
