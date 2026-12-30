import {cleanup,fireEvent,screen,render,within} from '@testing-library/react'
import {it,vi,expect,afterEach} from 'vitest'
import {PitLab} from './PitLab'
import {demoPit} from './pitChange'
vi.mock('./PitScene',()=>({PitScene:({onPoint}:{onPoint:(p:number[])=>void})=><>{[[100,100],[150,200],[200,100]].map((v,i)=><button key={i} onClick={()=>onPoint(v)}>P{i}</button>)}</>}))
afterEach(cleanup)
it('edita sin exportar el borrador y conserva la zona mientras se parametriza',async()=>{
 const save=vi.fn()
 render(<PitLab terrain={demoPit()} save={save}/>)
 const d=document.querySelector<HTMLDialogElement>('.pit-dialog')!
 d.showModal=()=>d.setAttribute('open','')
 const click=(s:string)=>fireEvent.click(screen.getByText(s))
 click('Falla en rajo 3D')
 await screen.findByText('P0')
 click('Dibujar polígono')
 expect(screen.getByText('Exportar CSV').hasAttribute('disabled')).toBe(true)
 click('P0');click('P1');click('P2');click('Aplicar zona')
 expect(screen.getByText(/3 vértices/)).toBeTruthy()
 const tabs=within(d.querySelector('nav')!).getAllByRole('button')
 expect(tabs).toHaveLength(10)
 for(const [i,b] of tabs.slice(0,8).entries()){
  fireEvent.click(b)
  click('Exportar CSV')
  expect(save).toHaveBeenLastCalledWith('S'+(76+i)+'.csv',expect.any(Blob))
 }
 fireEvent.click(tabs[8]!)
 expect(screen.getByText('Exportar CSV').hasAttribute('disabled')).toBe(true)
 fireEvent.change(screen.getByLabelText('Rajo del ensayo'),{target:{value:'active'}})
 expect(screen.getByText(/Malla activa/)).toBeTruthy()
})
