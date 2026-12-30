import {fireEvent,render,screen,cleanup} from '@testing-library/react'
import {afterEach,it,expect,vi} from 'vitest'
import {TieLab} from './TieLab'

afterEach(cleanup)
it('mantiene el corte entre instrumentos y no exporta observaciones futuras',async()=>{
 const save=vi.fn()
 render(<TieLab save={save}/>)
 fireEvent.change(screen.getByLabelText('Hora de corte'),{target:{value:'8'}})
 for(const title of ['Testigos','Prisma','GNSS','Fusión']){
  fireEvent.click(screen.getByRole('button',{name:title}))
  expect(screen.getByLabelText<HTMLSelectElement>('Hora de corte').value).toBe('8')
  fireEvent.click(screen.getByText('Exportar CSV'))
  const blob=save.mock.calls[save.mock.calls.length-1]![1] as Blob
  const text=await new Promise<string>(resolve=>{
   const reader=new FileReader()
   reader.onload=()=>resolve(String(reader.result))
   reader.readAsText(blob)
  })
  const rows=text.trim().split(/\r?\n/)
  expect(rows).toHaveLength(98)
  expect(Number(rows[97]!.split(',')[0])).toBe(8)
 }
 fireEvent.click(screen.getByRole('button',{name:'Validación cruzada'}))
 expect(screen.getByText('Exportar CSV').hasAttribute('disabled')).toBe(true)
})
