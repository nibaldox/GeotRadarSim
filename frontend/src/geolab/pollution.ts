import {scene,type Setup} from './airScene'
import {pipeline} from './pipeline'
export function pollution(cfg:Setup,count:number,speed:number,moving:boolean){
 if(!Number.isInteger(count)||count<0||count>5||!Number.isFinite(speed))throw RangeError('Configuración no válida')
 const {target,refs,truth}=scene(cfg,4,moving)
 const modified=refs.map((series,k)=>series.map(({time,los})=>({time,los:los!+(k<count?speed*Math.max(0,time-8):0)})))
 const {rows,scores,selected,predictionH}=pipeline(target,modified)
 const last=rows[rows.length-1]!
 const included=scores.filter((r,i)=>i<count&&r.selected&&last.time>8&&speed!==0).length
 return {count,selected,included,predictionH,mask:scores.map(s=>s.selected?'1':'0').join(''),
   error:last.los===null?null:last.los-truth[truth.length-1]!,mad:last.mad,weight:last.weight}
}
