import {cascade,type Config,type Block,type Id,type Vec} from './cascade'
import {sight} from './dynamic'
import type {Bench} from './bench'

export type Surface={
 size:number,cols:number,rows:number,x0:number,y0:number,
 initial:number[],current:number[],mask:number[],before:number[],radar:Vec
}
const cols=40,rows=46,x0=-19.5,y0=-13.5,size=1
const east=(i:number)=>x0+i%cols
const north=(i:number)=>y0+Math.floor(i/cols)
const span=(a:number,b:number,w:number)=>Math.max(0,Math.min(a+.5,b+w/2)-Math.max(a-.5,b-w/2))

// El raster es un promedio de ocupación sólida por m². Representa cotas
// topográficas cuando el bloque está apoyado, no una envolvente en vuelo.
function elevations(c:Config,blocks:Block[]){
 return Array.from({length:cols*rows},(_,i)=>{
  const x=east(i),y=north(i)
  const ground=y< -4?21:y<0?15:0
  return ground+blocks.reduce((sum,b)=>sum+6*span(x,b.x,c.width)*span(y,b.y,4),0)
 })
}

function coverage(z:number[],radar:Vec){
 const coords=new Float64Array(3*z.length)
 const grid=Array.from({length:rows},(_,j)=>z.slice(j*cols,(j+1)*cols))
 const b:Bench={grid,bounds:{min_x:x0,min_y:y0},resolution:size,radar,base:radar,
  coverage:{grid_rows:rows,grid_cols:cols,cell_states:new Uint8Array(z.length).fill(5)}}
 z.forEach((h,i)=>coords.set([east(i),north(i),h],3*i))
 return z.map((_,i)=>sight(b,coords,i))
}
export function surface(c:Config,blocks:Block[],radarZ:number,scan:boolean):Surface{
 if(!Number.isFinite(radarZ)||radarZ<=0)throw RangeError('Cota de radar inválida')
 const radar:Vec=[0,29,radarZ]
 const initial=elevations(c,cascade(c,-18)),current=elevations(c,blocks)
 const before=scan?coverage(initial,radar):[]
 const mask=scan?coverage(current,radar):[]
 return {size,cols,rows,x0,y0,initial,current,mask,before,radar}
}

export function records(stage:number,c:Config,t:number,blocks:Block[],model:Surface,active:Id):object[]{
 const base={stage,...c,t,active,radarZ:model.radar[2]}
 if(stage<74)return blocks.flatMap<object>(({path,...b})=>stage===72
  ?path.map(([px,py,pz],k)=>({...base,...b,k,px,py,pz}))
  :[{...base,...b}])
 return model.current.map((current,i)=>{
  const initial=model.initial[i]!
  const data={...base,i,east:east(i),north:north(i),initial,current,delta:current-initial}
  return stage===75?{...data,before:model.before[i],mask:model.mask[i]}:data
 })
}

// Las juntas iniciales son superficies verticales finitas dentro de la corona.
export function joints(c:Config):{axis:'E'|'N',offset:number,area:number}[]{
 return [...[-1.5,-.5,.5,1.5].map(v=>({axis:'E' as const,offset:v*c.width,area:24})),
  {axis:'N',offset:-4,area:c.width*18}]
}
