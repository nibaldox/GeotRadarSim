import {fireEvent,render,screen,cleanup,waitFor} from '@testing-library/react'
import {afterEach,it,expect,vi} from 'vitest'
import {BenchLab} from './BenchLab'
import {demoBench} from './bench'
vi.mock('./BenchScene',()=>({BenchScene:({onPick}:{onPick:(i:number)=>void})=><button onClick={()=>onPick(12)}>Punto de prueba</button>}))
afterEach(cleanup)
it('instala en la grilla activa, evita duplicados y respeta el reloj', async()=>{
 const save=vi.fn()
 const b=demoBench()
 b.coverage.cell_states[12]=4
 render(<BenchLab save={save} terrain={b}/>)
 const dialog=document.querySelector<HTMLDialogElement>('dialog.bench-dialog')!
 dialog.showModal=()=>dialog.setAttribute('open','')
 const click=(name:string)=>fireEvent.click(screen.getByRole('button',{name}))
 click('Instrumentos en 3D')
 fireEvent.change(screen.getByLabelText('Terreno del ensayo'),{target:{value:'1'}})
 await screen.findByText('Punto de prueba')
 click('+ GNSS')
 click('Punto de prueba')
 expect(screen.getByText(/G1 · Nodo 12/)).toBeTruthy()
 click('+ Prisma')
 click('Punto de prueba')
 expect(screen.getByText(/Nodo ocupado/)).toBeTruthy()
 click('Sincronía')
 expect(screen.getByText('Sin lectura')).toBeTruthy()
 fireEvent.change(screen.getByLabelText('Tiempo del talud'),{target:{value:'6'}})
 click('Exportar CSV')
 const reader=new FileReader()
 reader.readAsText(save.mock.calls[0]![1])
 await waitFor(()=>expect(reader.readyState).toBe(2))
 expect(String(reader.result).trim().split('\n')).toHaveLength(14)
 click('Instalación')
 click('Retirar G1')
 expect(screen.getByText('Exportar CSV').hasAttribute('disabled')).toBe(true)
})
