import type {Bench} from './bench'
import type {Zone} from './pitBlock'
import {runFlow,type FlowParams,type FlowRun} from './pitFlow'

export type Ensemble={reaches:number[],counts:Uint32Array,probability:Float64Array,p50:number,p90:number,seeds:number[]}

export function summarizeFlow(b:Bench,run:FlowRun){
 const {grid_cols:cols,grid_rows:rows}=b.coverage
 const seen=new Set<number>()
 const origins=run.frames[0]!.items
 let reach=0
 for(const s of run.frames)for(const r of s.items){
  const origin=origins[r.id]!
  reach=Math.max(reach,Math.hypot(r.x-origin.x,r.y-origin.y))
  if(r.hits<=0||r.state==='out')continue
  const i=Math.round((r.x-b.bounds.min_x)/b.resolution),j=Math.round((r.y-b.bounds.min_y)/b.resolution)
  if(i>=0&&j>=0&&i<cols&&j<rows&&Number.isFinite(b.grid[j]?.[i]))seen.add(j*cols+i)
 }
 return {reach,seen}
}

export function ensemble(b:Bench,z:Zone,p:FlowParams,n:number,progress?:(i:number)=>void):Ensemble{
 if(!Number.isInteger(n)||n<10||n>100)throw RangeError('Se requieren de 10 a 100 corridas')
 if(!Number.isInteger(p.seed)||p.seed<1||p.seed+n-1>99999999)throw RangeError('Semillas fuera de rango')
 const counts=new Uint32Array(b.coverage.grid_cols*b.coverage.grid_rows)
 const reaches:number[]=[],seeds:number[]=[]
 for(let i=0;i<n;i++){
  const seed=p.seed+i
  const {reach,seen}=summarizeFlow(b,runFlow(b,z,{...p,seed}))
  for(const cell of seen)counts[cell]!++
  seeds.push(seed);reaches.push(reach)
  progress?.(i+1)
 }
 const sorted=[...reaches].sort((a,b)=>a-b)
 return {seeds,reaches,counts,probability:Float64Array.from(counts,c=>c/n),p50:sorted[Math.ceil(.5*n)-1]!,p90:sorted[Math.ceil(.9*n)-1]!}
}

// Distancia a la superficie en la misma coordenada EN, no a un blanco material.
export function rangeChange(b:Bench,i:number,fromZ:number,toZ:number,fromState:number,toState:number):number|null{
 if(fromState!==5||toState!==5||!Number.isFinite(fromZ)||!Number.isFinite(toZ))return null
 const cols=b.coverage.grid_cols
 if(!Number.isInteger(i)||i<0||i>=cols*b.coverage.grid_rows)return null
 const x=b.bounds.min_x+i%cols*b.resolution-b.radar[0]
 const y=b.bounds.min_y+Math.floor(i/cols)*b.resolution-b.radar[1]
 return 1000*(Math.hypot(x,y,toZ-b.radar[2])-Math.hypot(x,y,fromZ-b.radar[2]))
}
