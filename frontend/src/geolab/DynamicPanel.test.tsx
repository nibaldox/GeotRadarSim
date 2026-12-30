import {fireEvent,render,screen,cleanup} from '@testing-library/react'
import {afterEach,it,expect,vi} from 'vitest'
import {BenchLab} from './BenchLab'
vi.mock('./BenchScene',()=>({BenchScene:({dynamic}:{dynamic?:{scale:number}})=><span>Escala {dynamic?.scale}</span>}))
afterEach(cleanup)
it('la amplificación no altera la descarga ni el tiempo, y separar ruido de atmósfera es posible',async()=>{
 const save=vi.fn()
 render(<BenchLab save={save}/>)
 const dialog=document.querySelector<HTMLDialogElement>('dialog.bench-dialog')!
 dialog.showModal=()=>dialog.setAttribute('open','')
 const click=(name:string)=>fireEvent.click(screen.getByRole('button',{name}))
 const csv=async()=>{
  click('Exportar CSV')
  const blob=save.mock.calls[save.mock.calls.length-1]![1] as Blob
  return new Promise<string>(resolve=>{
   const reader=new FileReader()
   reader.onload=()=>resolve(String(reader.result))
   reader.readAsText(blob)
  })
 }
 click('Instrumentos en 3D')
 click('Malla')
 const before=await csv()
 click('×1')
 await screen.findByText('Escala 1')
 expect(await csv()).toBe(before)
 click('Ruido')
 const observed=await csv()
 fireEvent.click(screen.getByRole('checkbox'))
 const air=await csv()
 expect(air).not.toBe(observed)
 fireEvent.change(screen.getByLabelText('Atmósfera σ'),{target:{value:'0'}})
 expect(await csv()).not.toBe(air)
})
