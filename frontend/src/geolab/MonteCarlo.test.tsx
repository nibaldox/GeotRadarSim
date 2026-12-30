import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MonteCarlo } from './MonteCarlo'

const rows = Array.from({ length: 241 }, (_, index) => {
  const time = index / 12
  return { time, los: 18 * Math.log(1 - time / 24) }
})

afterEach(cleanup)

it('presenta resultados del corte ejecutado, permite exportar y revela la referencia solo al evaluar', () => {
  const save = vi.fn()
  const { rerender } = render(<MonteCarlo rows={rows} truth={null} speed={60} fit={180} save={save} />)
  const execute = screen.getByRole('button', { name: 'Ejecutar simulación' })
  const download = screen.getByRole('button', { name: 'CSV Monte Carlo' })

  expect(download).toBeDisabled()
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Réplicas' }), { target: { value: 10 } })
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Sigma LOS (mm)' }), { target: { value: 0 } })
  fireEvent.click(execute)
  expect(screen.getByText('10 / 10')).toBeInTheDocument()
  expect(screen.getByRole('img', { name: /histograma/i })).toBeInTheDocument()
  expect(screen.queryByText(/Referencia sintética/i)).toBeNull()
  fireEvent.click(download)
  expect(save).toHaveBeenCalledWith('geolab-monte-carlo.csv', expect.any(Blob))

  rerender(<MonteCarlo rows={rows} truth={24} speed={60} fit={180} save={save} />)
  expect(screen.getByText(/Error P50 respecto de la referencia/i)).toBeInTheDocument()
  expect(download).toBeEnabled()
  expect(screen.getByText('10 / 10')).toBeInTheDocument()

  rerender(<MonteCarlo rows={rows.slice(0, -1)} truth={24} speed={60} fit={180} save={save} />)
  expect(screen.getByRole('status')).toHaveTextContent('Vuelve a ejecutar')
  expect(download).toBeDisabled()
})

it('señala parámetros inválidos y permite exportar una corrida de solo abstenciones', () => {
  const gap = [...rows.slice(0, -1), { time: 20, los: null }]
  render(<MonteCarlo rows={gap} truth={null} speed={60} fit={180} save={vi.fn()} />)
  const execute = screen.getByRole('button', { name: 'Ejecutar simulación' })
  const replicas = screen.getByRole('spinbutton', { name: 'Réplicas' })

  fireEvent.change(replicas, { target: { value: 0 } })
  fireEvent.click(execute)
  expect(screen.getByRole('alert')).toHaveTextContent(/Ingresa de 1 a 2000 réplicas/)

  fireEvent.change(replicas, { target: { value: 3 } })
  fireEvent.click(execute)
  expect(screen.getByText('0 / 3')).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('Todas las réplicas se abstuvieron')
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.getByRole('button', { name: 'CSV Monte Carlo' })).toBeEnabled()
})
