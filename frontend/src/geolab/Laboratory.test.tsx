import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { reserved } from './evaluation'
import { Laboratory } from './Laboratory'
it('separa el informe y las observaciones, permite cambiar de caso y rechaza umbral cero', () => {
  const save = vi.fn()
  const data = reserved(0)
  render(<Laboratory rows={data.reference} readings={data.measured} save={save} />)
  fireEvent.change(screen.getByLabelText('Conjunto'), {target:{value:'1'}})
  fireEvent.click(screen.getByText('Observaciones para VIGÍA'))
  expect(save).toHaveBeenCalledWith('observaciones-reserva-2.jsonl',expect.any(Blob))
  fireEvent.click(screen.getByText('Informe JSON'))
  expect(save).toHaveBeenCalledWith('evaluacion-reserva-2.json',expect.any(Blob))
  fireEvent.change(screen.getByLabelText('Umbral absoluto (mm/hr)'), {target:{value:'0'}})
  expect(screen.getByText('Informe JSON').hasAttribute('disabled')).toBe(true)
  cleanup()
})
