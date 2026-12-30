import {makeAir} from './airField'
import {point,type Bench} from './bench'
import type {Station} from './benchCompare'
import {sight,vectorAt,type Config} from './dynamic'

// Una realización por nodo, hora y canal. Cambiar de estación o escala visual
// no modifica la muestra de ruido que corresponde a la misma observación.
function normal(seed:number,index:number,time:number,channel:number){
 let h=Math.imul(seed^0x9e3779b9,0x85ebca6b)
 h^=h>>>16
 for(const v of [index,Math.round(time*3600),channel]){
  h=Math.imul(h^v,0x85ebca6b)
  h^=h>>>16
 }
 function uniform(){
  h=(h+0x6d2b79f5)|0
  let x=Math.imul(h^(h>>>15),h|1)
  x^=x+Math.imul(x^(x>>>7),x|61)
  return (((x^(x>>>14))>>>0)+.5)/4294967296
 }
 return Math.sqrt(-2*Math.log(uniform()))*Math.cos(2*Math.PI*uniform())
}

export function readings(b:Bench,stations:Station[],c:Config,coords:Float64Array,seed:number,sigma:number,noise:boolean){
 if(!Number.isInteger(seed)||seed<0||seed>0xffffffff)throw RangeError('Semilla fuera del intervalo de 32 bits')
 const air=makeAir(seed,sigma,60,4)
 return stations.map(({index,id,kind})=>{
  const [x,y,z]=point(b,index)
  const [e,n,u]=vectorAt(b,index,c)
  const state=sight(b,coords,index)
  const dx=x-b.radar[0],dy=y-b.radar[1],dz=z-b.radar[2]
  const d=Math.hypot(dx,dy,dz)
  const los=state===5&&d>0?(dx*e+dy*n+dz*u)/d:null
  const atmosphere=los===null?null:air(x-b.bounds.min_x,y-b.bounds.min_y,c.time)
  const jitter=(ch:number,std:number)=>noise?std*normal(seed,index,c.time,ch):0
  const radarNoise=los===null?null:jitter(0,.1)
  const px=x-b.base[0],py=y-b.base[1],pz=z-b.base[2]
  const range=Math.hypot(px,py,pz)
  const delta=kind==='P'&&range>0?
   (2*(px*e+py*n+pz*u)+(e*e+n*n+u*u)/1000)/(range+Math.hypot(px+e/1000,py+n/1000,pz+u/1000)):null
  return {id,index,kind,...c,seed,sigma,noise,east_m:x,north_m:y,up_m:z,e_mm:e,n_mm:n,u_mm:u,
   magnitude_mm:Math.hypot(e,n,u),initial:b.coverage.cell_states[index]!,state,los_mm:los,
   atmosphere_mm:atmosphere,noise_mm:radarNoise,radar_mm:los===null?null:los+atmosphere!+radarNoise!,
   prism_ideal_mm:delta,prism_mm:delta===null?null:delta+jitter(1,.4),
   gnss_e_mm:kind==='G'?e+jitter(2,1):null,gnss_n_mm:kind==='G'?n+jitter(3,1):null,
   gnss_u_mm:kind==='G'?u+jitter(4,2):null}
 })
}
