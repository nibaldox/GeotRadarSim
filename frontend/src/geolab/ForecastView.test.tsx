import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Forecast, Observation } from './forecast'
import { ForecastView } from './ForecastView'

const rows: Observation[] = [
  { time: 0, los: 0 },
  { time: 1, los: 0.2 },
  { time: 2, los: null },
  { time: 3, los: 0.7 },
  { time: 4, los: 460 },
]

const forecast: Forecast = {
  points: [
    { time: 0.5, velocity: 1 / 5.5, inverse: 5.5 },
    { time: 1.5, velocity: null, inverse: null },
    { time: 2.5, velocity: 1 / 3.5, inverse: 3.5 },
    { time: 3.5, velocity: 400, inverse: 0.0025 },
  ],
  failureH: 6, slope: -1, intercept: 6, r2: 0.937, n: 5, startH: 0.5,
  reason: 'Cruce futuro estimado.',
}

describe('Vista de pronóstico', () => {
  it('muestra las métricas y solo incorpora la referencia cuando recibe la hora revelada', () => {
    const { container, rerender } = render(<ForecastView forecast={forecast} cutoff={3} truth={null} rows={rows} />)
    expect(screen.getByText('Falla estimada').nextElementSibling).toHaveTextContent('6 h')
    expect(screen.getByText('Tiempo restante').nextElementSibling).toHaveTextContent('3 h')
    expect(screen.getByText('R² del ajuste').nextElementSibling).toHaveTextContent('0,937')
    expect(screen.queryByText('Error temporal')).not.toBeInTheDocument()
    expect(container.querySelector('.geo-forecast-truth')).not.toBeInTheDocument()
    const projection = container.querySelector('.geo-forecast-projection')
    const cut = container.querySelector('.geo-forecast-cut')
    expect(Number(projection?.getAttribute('x1'))).toBeLessThan(Number(cut?.getAttribute('x1')))
    expect(projection).toHaveAttribute('y2', '152')

    rerender(<ForecastView forecast={forecast} cutoff={3} truth={5} rows={rows} />)
    expect(screen.getByText('Error temporal').nextElementSibling).toHaveTextContent('+1 h')
    expect(screen.getByText('Referencia · 5 h')).toBeInTheDocument()
    expect(container.querySelector('.geo-forecast-truth')).toBeInTheDocument()
  })

  it('permite inspeccionar las lecturas con el teclado y conserva los huecos de las tres curvas', () => {
    const { container } = render(<ForecastView forecast={forecast} cutoff={3} truth={null} rows={rows} />)
    const chart = screen.getByRole('slider', { name: 'Tiempo en gráfica de velocidad inversa' })
    expect(chart).toHaveAttribute('aria-valuenow', '3')
    expect(screen.getByText('0,7 mm')).toBeInTheDocument()
    expect(screen.getByText('0,286 mm/hr')).toBeInTheDocument()
    expect(screen.getByText('Lectura · 2,5 h')).toBeInTheDocument()
    expect(container.querySelector('.geo-forecast-observed')?.getAttribute('d')?.match(/M /g)).toHaveLength(2)
    const histories = container.querySelectorAll('.geo-forecast-history-line')
    expect(histories).toHaveLength(2)
    for (const path of histories) expect(path.getAttribute('d')?.match(/M /g)).toHaveLength(2)

    fireEvent.keyDown(chart, { key: 'ArrowLeft' })
    expect(chart).toHaveAttribute('aria-valuenow', '2.5')
    fireEvent.keyDown(chart, { key: 'ArrowLeft' })
    expect(chart).toHaveAttribute('aria-valuetext', '1,5 h, lectura —')
    fireEvent.keyDown(chart, { key: 'End' })
    expect(chart).toHaveAttribute('aria-valuetext', '6 h, proyección 0 hr/mm')
    expect(screen.queryByText('460 mm')).not.toBeInTheDocument()
    expect(screen.queryByText('400 mm/hr')).not.toBeInTheDocument()
  })

  it('presenta la razón de abstención aunque exista un ajuste', () => {
    const reason = 'Sin aceleración sostenida en la magnitud de la velocidad LOS.'
    const { container } = render(
      <ForecastView forecast={{ ...forecast, failureH: null, reason }} cutoff={3} truth={5} rows={rows} />,
    )
    expect(screen.getByRole('status')).toHaveTextContent(reason)
    expect(screen.getByText('Falla estimada').nextElementSibling).toHaveTextContent('—')
    expect(container.querySelector('.geo-forecast-fit')).toBeInTheDocument()
    expect(container.querySelector('.geo-forecast-projection')).not.toBeInTheDocument()
    expect(container.querySelector('.geo-forecast-truth')).toBeInTheDocument()
  })
})
