import type {Bench} from './bench'
import {generateSyntheticTerrain} from '../services/terrainEngine'
import type {LOSWorkerInput} from '../workers/losWorker'
import type {Zone,XY,Settings} from './pitBlock'

export type PitFrame={grid:number[][],delta:Float64Array,states:Uint8Array,initial:Uint8Array,progress:number,removed:number,placed:number,exported:number,hour:number}
export function demoPit():Bench{
 const {metadata,grid}=generateSyntheticTerrain(600,500,150,5)
 const {bounds,resolution,grid_cols,grid_rows}=metadata
 return {bounds,resolution,grid,coverage:{grid_cols,grid_rows,cell_states:new Uint8Array(grid_cols*grid_rows)},radar:[300,25,20],base:[0,0,0]}
}
export function preset(b:Bench,side:'N'|'E'|'W'):XY[]{
 const {grid_cols,grid_rows}=b.coverage
 const w=(grid_cols-1)*b.resolution,h=(grid_rows-1)*b.resolution
 return [[235,380],[285,340],[365,370],[370,430],[280,455],[230,425]].map(p=>{
  const u=p[0]!,v=p[1]!
  const x=side==='N'?u*w/600:side==='E'?v*w/500:(500-v)*w/500
  const y=side==='N'?v*h/500:side==='E'?(600-u)*h/600:u*h/600
  return [b.bounds.min_x+x,b.bounds.min_y+y]
 })
}
export function advance(b:Bench,z:Zone,hour:number,runout:number):PitFrame{
 if(!Number.isFinite(hour)||hour<0||hour>24||!Number.isFinite(runout)||runout<0)throw RangeError('Tiempo o recorrido inválido')
 const {grid_rows:rows,grid_cols:cols}=b.coverage
 const progress=(hour/24)**2, r=b.resolution
 const delta=new Float64Array(rows*cols)
 const angle=z.face.aspect*Math.PI/180
 const dx=runout*Math.sin(angle)/r,dy=runout*Math.cos(angle)/r
 let removed=0,placed=0,exported=0
 for(const p of z.cells){
  const h=p.thickness*progress
  if(!h)continue
  delta[p.i]!-=h
  removed+=h*r*r
  const x=p.i%cols+dx,y=Math.floor(p.i/cols)+dy
  const left=Math.floor(x),bottom=Math.floor(y)
  for(let i=left;i<=left+1;i++)for(let j=bottom;j<=bottom+1;j++){
   const part=h*(1-Math.abs(x-i))*(1-Math.abs(y-j))
   if(i<=0||i>=cols-1||j<=0||j>=rows-1||!Number.isFinite(b.grid[j]?.[i])){
    exported+=part*r*r
   }else{
    delta[j*cols+i]!+=part
    placed+=part*r*r
   }
  }
 }
 const grid=b.grid.map((row,j)=>row.map((v,i)=>v+delta[j*cols+i]!))
 return {grid,delta,states:new Uint8Array(),initial:new Uint8Array(),hour,progress,removed,placed,exported}
}

export function request(b:Bench,grid:number[][]):LOSWorkerInput{
 const {min_x,min_y}=b.bounds
 return {grid,resolution:b.resolution,radar_position:[...b.radar],
  bounds:{min_x,min_y,max_x:min_x+(b.coverage.grid_cols-1)*b.resolution,max_y:min_y+(b.coverage.grid_rows-1)*b.resolution},
  engine:'ts',radar_config:{model_id:'pit360',display_name:'Geométrico',manufacturer:'GEOLAB',
   scan_pattern:'SAR360',azimuth_range_deg:null,max_range_m:1e7,min_range_m:0,
   elevation_min_deg:-90,elevation_max_deg:90,h_beam_width_deg:360,v_beam_width_deg:180}}
}
export function records(stage:number,b:Bench,z:Zone,c:Settings,frame:PitFrame,runout:number):object[]{
 const {grid_cols:cols}=b.coverage
 const params={stage,step:b.resolution,hour:frame.hour,runout,shape:c.shape,depth:c.depth,
  strike1:c.j1.strike,dip1:c.j1.dip,strike2:c.j2.strike,dip2:c.j2.dip,friction:c.friction}
 const checks=Object.fromEntries(z.checks.map(x=>[x.kind,x.ok]))
 if(stage<83)return z.cells.map(p=>({...params,...p,slope:z.face.slope,aspect:z.face.aspect,rmse:z.face.rmse,area:z.area,volume:z.volume,...checks}))
 const indices=new Map(z.cells.map(p=>[p.i,p.thickness]))
 return Array.from({length:frame.delta.length},(_,i)=>{
  const col=i%cols,row=Math.floor(i/cols)
  const original=b.grid[row]![col]!,ok=Number.isFinite(original)
  return {stage,i,x:b.bounds.min_x+col*b.resolution,y:b.bounds.min_y+row*b.resolution,
   z:ok?original:null,thickness:indices.get(i)??null,hour:frame.hour,runout,
   delta:ok?frame.delta[i]:null,current:ok?frame.grid[row]![col]:null,
   initial:frame.initial[i]??null,state:frame.states[i]??null}
 })
}

export type Recipe={vertices:XY[],settings:Settings,hour:number,runout:number}
export function encodePit(b:Bench,recipe:Recipe){
 return JSON.stringify({version:1,terrain:{x:b.bounds.min_x,y:b.bounds.min_y,r:b.resolution,radar:b.radar,grid:b.grid},recipe})
}
export function decodePit(b:Bench,text:string):Recipe{
 const doc=JSON.parse(text)
 const ref=doc?.terrain
 if(doc?.version!==1||!ref||ref.x!==b.bounds.min_x||ref.y!==b.bounds.min_y||
  ref.r!==b.resolution||JSON.stringify(ref.radar)!==JSON.stringify(b.radar)||
  JSON.stringify(ref.grid)!==JSON.stringify(b.grid))throw Error('El terreno o el radar no coincide con el ensayo guardado.')
 const {settings:c,hour,vertices,runout}=doc.recipe as Recipe
 const inRange=(v:number,min:number,max:number)=>Number.isInteger(v)&&v>=min&&v<=max
 const joint=(a:Settings['j1'])=>a&&inRange(a.strike,0,355)&&inRange(a.dip,10,80)
 if(!c||!joint(c.j1)||!joint(c.j2)||!inRange(c.friction,10,40)||!inRange(c.depth,5,40)||
 !['plane','wedge','bowl'].includes(c.shape)||!inRange(hour,0,24)||![60,100,140].includes(runout)||
 !Array.isArray(vertices)||vertices.length<3||vertices.length>32||!vertices.every(p=>
 Array.isArray(p)&&p.length===2&&Number.isFinite(p[0])&&p[0]>=b.bounds.min_x&&p[0]<=b.bounds.min_x+b.resolution*(b.coverage.grid_cols-1)&&
 Number.isFinite(p[1])&&p[1]>=b.bounds.min_y&&p[1]<=b.bounds.min_y+b.resolution*(b.coverage.grid_rows-1)))throw Error('Receta fuera de los rangos del laboratorio.')
 return {vertices,settings:c,hour,runout}
}
