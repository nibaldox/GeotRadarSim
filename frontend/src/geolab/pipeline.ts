import type {Observation} from './forecast'
import {stableRefs} from './stableRefs'
import {adaptAir} from './adaptAir'
import {recover} from './recovery'

export function pipeline(target:readonly Observation[],refs:readonly (readonly Observation[])[]){
 const {scores,filtered}=stableRefs(refs)
 const rows=adaptAir(target,filtered)
 const result=recover(rows)
 return {predictionH:result.failureH,selected:scores.filter(s=>s.selected).length,scores,rows,result}
}
