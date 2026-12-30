import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { DistributionPanel } from './DistributionPanel'
import { bandColors } from './distribution'
import { writePixelColors } from './pixelColors'

it('sincroniza el panel con los valores del instante y señala vacíos', () => {
  const onClose = vi.fn()
  const args = { limit: 2, unit: 'mm/hr', time: 6, radar: 'R1', onClose }
  const { rerender } = render(<DistributionPanel {...args} values={Float64Array.of(1, NaN, -2)} />)
  expect(screen.getByText('2 válidos · 1 sin dato')).toBeTruthy()
  rerender(<DistributionPanel {...args} values={Float64Array.of(NaN)} />)
  expect(screen.getAllByText('—')).toHaveLength(4)
  fireEvent.click(screen.getByLabelText('Cerrar estadísticas'))
  expect(onClose).toHaveBeenCalledOnce()
  cleanup()
})
it('mapea las dos fronteras incluidas y mantiene el gris de ausencias', () => {
  const target = new Uint8Array(16)
  writePixelColors(target, Uint32Array.of(0,1,2,3), Float64Array.of(0,-1,2,NaN),2,true)
  const hex = Array.from(target, c => c.toString(16).padStart(2,'0')).join('')
  expect(hex).toBe([...bandColors,'#343942'].map(c=>c.slice(1)+'ff').join(''))
})
