import type {Bench} from './bench'
import type {Sample} from './rocks'
import type {PitFrame} from './pitChange'

// Fuente externa. Cada esfera detenida aporta una huella de una celda,
// con el volumen aparente repartido según las cuatro áreas de solape.
export function deposit(b:Bench,s:Sample,swell:number):PitFrame{
 if(!Number.isFinite(swell)||swell<0||swell>60)throw RangeError('Esponjamiento inválido')
 const {grid_cols:cols,grid_rows:rows}=b.coverage
 const delta=new Float64Array(rows*cols)
 let placed=0,exported=0
 for(const rock of s.rocks){
  if(rock.state!=='rest')continue
  const x=(rock.x-b.bounds.min_x)/b.resolution,y=(rock.y-b.bounds.min_y)/b.resolution
  const volume=Math.PI/6*rock.d**3*(1+swell/100)
  if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(volume)||volume<=0)throw RangeError('Fragmento inválido')
  if(x<=-1||x>=cols||y<=-1||y>=rows){exported+=volume;continue}
  for(let i=Math.floor(x);i<=Math.floor(x)+1;i++)for(let j=Math.floor(y);j<=Math.floor(y)+1;j++){
   const part=volume*(1-Math.abs(i-x))*(1-Math.abs(j-y))
   if(!Number.isFinite(b.grid[j]?.[i]))exported+=part
   else{delta[j*cols+i]!+=part/(b.resolution**2);placed+=part}
  }
 }
 const grid=b.grid.map((row,j)=>row.map((z,i)=>z+delta[j*cols+i]!))
 return {grid,delta,hour:s.time/3600,removed:0,placed,exported,progress:s.time/20,initial:new Uint8Array(),states:new Uint8Array()}
}
