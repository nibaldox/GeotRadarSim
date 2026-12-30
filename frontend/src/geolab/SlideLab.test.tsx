import {it,vi,expect,afterEach} from 'vitest'
import {cleanup,render,screen,fireEvent} from '@testing-library/react'
import {PitLab} from './PitLab'
vi.mock('./PitScene',()=>({PitScene:()=>null}))
afterEach(cleanup)
it('conserva el material, recalcula contactos y exporta la etapa seleccionada',async()=>{
 const save=vi.fn()
 render(<PitLab save={save}/>)
 const dialog=document.querySelector<HTMLDialogElement>('.pit-dialog')!
 dialog.showModal=()=>dialog.setAttribute('open','')
 const click=(v:string)=>fireEvent.click(screen.getByRole('button',{name:v}))
 click('Falla en rajo 3D')
 click('Dinámica de bloques')
 await screen.findByLabelText('Densidad')
 const change=(key:string,value:number)=>fireEvent.change(screen.getByLabelText(key),{target:{value}})
 change('Densidad',3000)
 click('Geometría')
 click('Dinámica de bloques')
 expect((screen.getByLabelText('Densidad') as HTMLInputElement).value).toBe('3000')
 click('Cuña')
 expect(screen.getByLabelText('Instante').hasAttribute('disabled')).toBe(true)
 change('Manteo J2',33)
 expect(screen.getByLabelText('Instante').hasAttribute('disabled')).toBe(false)
 click('Exportar CSV')
 expect(save).toHaveBeenCalledWith('S89.csv',expect.any(Blob))
 click('Geometría')
 click('Juntas')
 expect((screen.getByLabelText('Manteo J2') as HTMLInputElement).value).toBe('33')
})
