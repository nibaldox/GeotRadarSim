import {rupture,type Setup,type State} from './rupture'

export const elevations=[2,8,20]
export type Radar=[number,number]

// Índice de retención sintético. No simula fase, speckle ni rebotes.
export function signal(c:Setup,s:State,radar:Radar,exposure:number,threshold:number){
 if(radar.length!==2||!Number.isFinite(radar[0])||!Number.isFinite(radar[1])||!Number.isFinite(exposure)||exposure<=0||
    !Number.isFinite(threshold)||threshold<0||threshold>1)throw RangeError('Parámetros de adquisición')
 const [y,z]=radar
 const range=Math.hypot(y-s.gap,z-s.z-c.B/2)
 const delta=(range-Math.hypot(y,z-c.H-c.B/2))*1000
 const prev=s.hour===18&&s.sec>=exposure
  ?rupture(c,18,s.sec-exposure)
  :rupture(c,Math.max(0,s.hour-(exposure-s.sec)/3600),0)
 const travel=Math.hypot(s.gap-prev.gap,s.z-prev.z)
 const gamma=Math.exp(-travel/.1)
 if(![range,delta,travel,gamma].every(Number.isFinite))throw RangeError("Señal no finita")
 return {range,delta,travel,gamma,reading:gamma>=threshold?delta:null}
}

export function profile(c:Setup,s:State){
 const edges=[...new Set([-c.D,s.y,0,s.gap])].sort((a,b)=>a-b)
 return edges.slice(1).map((right,i)=>{
  const left=edges[i]!
  const block=left>=s.y&&right<=s.gap
  const base=right<=0?c.H:0
  return {left,right,before:right<=0?c.H+c.B:0,after:block?s.z+c.B:base,
   voidHeight:block?s.z-base:0}
 })
}

export function reach(c:Setup){
 return [1,3,5].map(speed=>{
  const impact=rupture({...c,v0:speed},18,0).flight
  return {speed,impact,back:speed*impact,front:speed*impact+c.D}
 })
}

export function samples(c:Setup,s:State,radar:Radar,exposure:number,threshold:number,step:number){
 if(!Number.isFinite(step)||step<=0||s.sec/step>10000)throw RangeError('Intervalo de adquisición')
 if(s.hour<18)return []
 return Array.from({length:Math.floor(s.sec/step+1e-10)+1},(_,k)=>{
  const t=Math.min(s.sec,k*step)
  return {t,...signal(c,rupture(c,18,t),radar,exposure,threshold)}
 })
}

export function events(c:Setup,s:State){
 const list:[string,number,number][]=[['Inicio',0,0],['Grieta completa',12,0],['Liberación',18,0],['Impacto',18,s.flight]]
 return list.filter(([,h,t])=>s.hour>h||(s.hour===h&&s.sec>=t)).map(([event,hour,sec])=>{
  const {gap,z}=rupture(c,hour,sec)
  return {event,hour,sec,gap,z}
 })
}

function prefix(key:string,obj:object){
 return Object.fromEntries(Object.entries(obj).map(([k,v])=>[key+k,v]))
}
export function cuts(stage:number,c:Setup,s:State,radar:Radar,exposure:number,threshold:number,step:number){
 const base={stage,...c,radarY:radar[0],radarZ:radar[1],exposure,threshold,step,...s,...signal(c,s,radar,exposure,threshold)}
 let rows:object[]=[]
 switch(stage){
  case 59:rows=profile(c,s);break
  case 62:rows=reach(c);break
  case 63:rows=elevations.map(altZ=>({altZ,...prefix('alt_',signal(c,s,[radar[0],altZ],exposure,threshold))}));break
  case 64:rows=samples(c,s,radar,exposure,threshold,step).map(x=>prefix('sample_',x));break
  case 65:rows=events(c,s).map(x=>prefix('event_',x));break
 }
 return (rows.length?rows:[{}]).map(x=>({...base,...x}))
}
