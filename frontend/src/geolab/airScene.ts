import {makeAir} from './airField'
import {compensate} from './compensate'
export const sites=[[180,120],[220,120],[200,140],[200,100],[220,140]] as const
export type Setup={seed:number,sigma:number,length:number,tau:number,time:number}
export function scene(cfg:Setup,drift=8,progressive=false,mask=31,contaminated=false,gap?:[number,number]){
 const field=makeAir(cfg.seed,cfg.sigma,cfg.length,cfg.tau)
 const times=Array.from({length:Math.floor(cfg.time*12)+1},(_,i)=>i/12)
 const air=(x:number,y:number,t:number)=>field(x,y,t)+drift*(t/20)**2
 const truth=times.map(t=>progressive?-18*Math.log1p(-t/24):.65*t)
 const target=times.map((time,i)=>({time,los:gap&&time>=gap[0]&&time<gap[1]?null:truth[i]!+air(200,120,time)}))
 const refs=sites.map(([x,y],i)=>times.map(time=>({time,los:air(x,y,time)+(contaminated&&i===0?.5*time:0)})))
 const corrected=compensate(target,refs.filter((_,i)=>mask&(1<<i)))
 return {target,refs,truth,corrected}
}
