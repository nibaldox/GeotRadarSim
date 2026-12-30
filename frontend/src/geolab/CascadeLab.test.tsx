import {afterEach,it,expect,vi} from 'vitest'
import {render,cleanup,fireEvent,screen,within} from '@testing-library/react'
import {CascadeLab} from './CascadeLab'
vi.mock('./CascadeScene',()=>({CascadeScene:({pick}:{pick:(v:string)=>void})=><button onClick={()=>pick('B')}>Elegir B</button>}))
afterEach(cleanup)
it('conserva parámetros, diferencia ambos relojes y exporta las diez vistas',async()=>{
 const save=vi.fn()
 render(<CascadeLab save={save}/>)
 const d=document.querySelector<HTMLDialogElement>('.cs-dialog')!
 d.showModal=()=>d.setAttribute('open','')
 fireEvent.click(screen.getByText('Cascada 3D'))
 const tabs=within(d.querySelector('nav')!).getAllByRole('button')
 expect(tabs).toHaveLength(10)
 fireEvent.click(await screen.findByText('Elegir B'))
 fireEvent.change(screen.getByLabelText('Ancho por bloque'),{target:{value:5}})
 tabs.forEach((button,i)=>{
  fireEvent.click(button)
  if(i===1)expect(screen.getByText('120,0 m³')).toBeTruthy()
  if(i===3){
   fireEvent.change(screen.getByLabelText('Horas previas'),{target:{value:-8}})
   expect(screen.getByText('8,0 h antes de A')).toBeTruthy()
   fireEvent.change(screen.getByLabelText('Segundos desde A'),{target:{value:1}})
   expect(screen.getByText('B liberado')).toBeTruthy()
  }
  fireEvent.click(screen.getByText('Exportar CSV'))
  expect(save).toHaveBeenLastCalledWith('S'+(66+i)+'.csv',expect.any(Blob))
 })
 fireEvent.click(screen.getByText('Inicio'))
 expect(screen.getAllByText('0').length).toBeGreaterThanOrEqual(2)
})
