import {it,expect} from 'vitest'
import type {EchoRow} from './echo'
import {scoreEcho,observation,label} from './echoStudy'
const sample:EchoRow={id:0,scan:1,sector:0,time:2,x:2,y:0,z:1,truthMm:9,visible:true,coherence:1,i:1,q:0,phase:0,wrapped:0,trueStep:9,measuredMm:0,velocity:0,cycles:1,status:'ok'}
it('cuenta pares y conserva el cero medido',()=>{
 expect(scoreEcho([{...sample,scan:0},sample,{...sample,trueStep:-1,cycles:0},{...sample,status:'gap',measuredMm:null}])).toEqual({total:3,valid:2,aliased:1,mae:5,rmse:Math.sqrt(41)})
 expect(scoreEcho([]).rmse).toBeNull()
})
it('separa etiquetas y oculta la causa de una sombra',()=>{
 expect(Object.keys(observation(sample))).toEqual(['id','scan','sector','time_s','i','q','phase_rad','coherence','increment_mm','velocity_mm_hr','status'])
 expect(observation({...sample,status:'out'}).status).toBe('shadow')
 expect(label({...sample,time:30}).stage).toBe('collapse')
})
