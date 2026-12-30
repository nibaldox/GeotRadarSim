import {sight} from './dynamic'
import type {Bench} from './bench'

self.onmessage=({data}:{data:{b:Bench,coords:Float64Array}})=>{
 const {b,coords}=data
 const mask=b.coverage.cell_states.map((_,i)=>sight(b,coords,i))
 self.postMessage(mask)
}
