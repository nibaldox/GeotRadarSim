import {afterEach,it,expect,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import {RockLab} from './RockLab'

afterEach(cleanup)
it('separa barridos y trayectoria y permite reiniciar el lote',async()=>{
 const save=vi.fn()
 render(<RockLab save={save}/>)
 const dialog=document.querySelector<HTMLDialogElement>('.rock-dialog')!
 dialog.showModal=()=>dialog.setAttribute('open','')
 const click=(name:string)=>fireEvent.click(screen.getByRole('button',{name}))
 click('Caída de rocas')
 click('Exportar CSV')
 expect(save).toHaveBeenCalledWith('S96.csv',expect.any(Blob))
 click('Choques')
 fireEvent.click(screen.getByLabelText('Activar choques'))
 expect(dialog.querySelector('.rf-metric strong')?.textContent).toBe('0')
 click('Radar')
 expect(screen.getByRole('button',{name:'Exportar CSV'}).hasAttribute('disabled')).toBe(true)
 fireEvent.change(screen.getByLabelText('Instante'),{target:{value:65}})
 expect(screen.getByText(/Barrido a los 6 s/)).toBeTruthy()
 click('Reiniciar')
 expect(screen.getByLabelText('Cantidad')).toHaveProperty('value','36')
},15000)
