import type {Bench} from './bench'
import type {Zone} from './pitBlock'
import type {Motion} from './slide'
import {advance,type PitFrame} from './pitChange'

export function scanTime(seconds:number,cadence:number){
 if(!Number.isFinite(seconds)||seconds<0||![1,2,5].includes(cadence))throw RangeError('Reloj de adquisición inválido')
 return Math.floor(seconds/cadence)*cadence
}

// La huella de cada columna se interpola con el mismo núcleo del laboratorio 83.
// El factor de esponjamiento afecta exclusivamente al material transportado.
export function debris(b:Bench,z:Zone,motion:Motion):PitFrame{
 const {x,trend,bulk,seconds}=motion
 if(!Number.isFinite(trend)||!Number.isFinite(bulk)||bulk<0)throw RangeError('Estado de transporte inválido')
 if(!x||!z.volume)return {...advance(b,z,0,0),grid:b.grid.map(row=>row.slice()),hour:seconds/3600}
 const factor=bulk/z.volume
 const frame=advance(b,{...z,face:{...z.face,aspect:trend}},24,x)
 const {delta,grid}=frame
 for(const p of z.cells)delta[p.i]!+=p.thickness
 for(let i=0;i<delta.length;i++)delta[i]!*=factor
 for(const p of z.cells)delta[p.i]!-=p.thickness
 const cols=b.coverage.grid_cols
 for(let j=0;j<grid.length;j++)for(let i=0;i<cols;i++){
  grid[j]![i]=b.grid[j]![i]!+delta[j*cols+i]!
 }
 return {...frame,hour:seconds/3600,placed:frame.placed*factor,exported:frame.exported*factor}
}
