import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FailureLab } from './FailureLab'
import { failureCase } from './failureCases'

afterEach(cleanup)
function openLab() {
  const dialog = document.querySelector<HTMLDialogElement>('.failure-dialog')!
  dialog.showModal = () => dialog.setAttribute('open','')
  fireEvent.click(screen.getByText('Pronóstico de falla'))
}
function read(blob:Blob) {
  return new Promise<string>(resolve=>{
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.readAsText(blob)
  })
}
it('corta el flujo observado y revela la referencia sin modificar la estimación', async()=>{
  const save=vi.fn()
  render(<FailureLab save={save}/>)
  openLab()
  fireEvent.change(screen.getByLabelText('Corte del pronóstico'),{target:{value:'216'}})
  fireEvent.click(screen.getByText('Lecturas JSONL'))
  const lines=(await read(save.mock.calls[0]![1])).trim().split('\n')
  expect(lines).toHaveLength(217)
  expect(Object.keys(JSON.parse(lines[216]!))).toEqual(['time_h','los_mm'])
  fireEvent.click(screen.getByText('Pronóstico JSON'))
  const hidden=JSON.parse(await read(save.mock.calls[1]![1]))
  expect(hidden.cutoff_h).toBe(18)
  expect(hidden.reference_h).toBeUndefined()
  fireEvent.click(screen.getByLabelText('Ver referencia'))
  fireEvent.click(screen.getByText('Pronóstico JSON'))
  expect(JSON.parse(await read(save.mock.calls[2]![1]))).toEqual({...hidden,reference_h:24})
})
it('distingue radares, controles sin referencia y lectura inválida',()=>{
  const source=['R1','R2'].flatMap(radar=>failureCase('noise').observed.map(r=>({
    radar, time_h:r.time, los_mm:r.los,velocity_mm_hr:null,state:5,status:'ok' as const,
  })))
  render(<FailureLab source={source} save={vi.fn()}/>)
  openLab()
  fireEvent.change(screen.getByLabelText('Radar del pronóstico'),{target:{value:'R2'}})
  expect(screen.getByLabelText<HTMLSelectElement>('Radar del pronóstico').value).toBe('R2')
  fireEvent.change(screen.getByLabelText('Serie LOS'),{target:{value:'stable'}})
  expect(screen.getByLabelText<HTMLInputElement>('Ver referencia').disabled).toBe(true)
  expect(screen.getByText(/demasiado baja/)).toBeTruthy()
})
