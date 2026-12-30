import {cleanup,fireEvent,render,screen,within} from '@testing-library/react'
import {afterEach,it,expect,vi} from 'vitest'
import {RuptureLab} from './RuptureLab'
afterEach(cleanup)
it('abre las once vistas de la misma sección y descarga cortes de cada una',()=>{
 const save=vi.fn()
 render(<RuptureLab save={save}/>)
 const d=document.querySelector<HTMLDialogElement>('.rf-dialog')!
 d.showModal=()=>d.setAttribute('open','')
 fireEvent.click(screen.getByText('Fractura y caída'))
 const nav=within(d.querySelector('nav')!)
 const buttons=nav.getAllByRole('button')
 expect(buttons).toHaveLength(11)
 buttons.forEach((b,i)=>{
  fireEvent.click(b)
  fireEvent.click(within(d).getByText('Exportar CSV'))
  expect(save).toHaveBeenLastCalledWith('S'+(55+i)+'.csv',expect.any(Blob))
 })
 fireEvent.change(screen.getByLabelText('Hora del proceso'),{target:{value:'11'}})
 expect(d.querySelectorAll('.rf-events button')).toHaveLength(1)
 fireEvent.click(within(d.querySelector('.rf-clock')!).getByText('Impacto'))
 expect(d.querySelectorAll('.rf-events button')).toHaveLength(4)
})
