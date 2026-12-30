import type {Bench} from './bench'

export function profile(width:number):[number,number][]{
 if(!Number.isInteger(width)||width<3||width>10)throw RangeError('Ancho de berma inválido')
 return [[0,36],[10,36],[18,24],[18+width,24],[26+width,12],[26+2*width,12],[34+2*width,0],[100,0]]
}

export function height(x:number,width:number){
 if(!Number.isFinite(x)||x<0||x>100)return NaN
 return 36-1.5*(Math.min(8,Math.max(0,x-10))+Math.min(8,Math.max(0,x-18-width))+Math.min(8,Math.max(0,x-26-2*width)))
}

export function rockBench(width:number):Bench{
 profile(width)
 const row=Array.from({length:101},(_,x)=>height(x,width))
 return {grid:Array.from({length:41},()=>row.slice()),resolution:1,bounds:{min_x:0,min_y:0},radar:[90,20,2],base:[0,0,0],
 coverage:{grid_cols:101,grid_rows:41,cell_states:new Uint8Array(4141)}}
}
