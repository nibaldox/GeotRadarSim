import {point,sample,type Bench,type Motion} from './bench'

export type Station={id:string,index:number,kind:'P'|'G'}
export const motions:Motion[]=['local','translation','rotation','combined']

/** Distancia relativa de dos materializaciones del terreno. La forma racionalizada
 * evita restar rangos casi iguales cuando el desplazamiento es submilimétrico. */
export function comparePair(b:Bench,a:number,z:number,time:number,mode:Motion,angle:number){
 if(a===z)throw RangeError('Elige dos nodos diferentes')
 const p=point(b,a),q=point(b,z)
 const first=sample(b,a,time,mode,angle),last=sample(b,z,time,mode,angle)
 const x=(q[0]-p[0])*1000,y=(q[1]-p[1])*1000,h=(q[2]-p[2])*1000
 const de=last.e-first.e,dn=last.n-first.n,du=last.u-first.u
 const original=Math.hypot(x,y,h)
 const change=(de*(2*x+de)+dn*(2*y+dn)+du*(2*h+du))/(Math.hypot(x+de,y+dn,h+du)+original)
 return {a,z,time,mode,angle,baseline_m:original/1000,relative_mm:Math.hypot(de,dn,du),change_mm:change,strain_micro:change/original*1e6}
}

export function track(b:Bench,s:Station,until:number,mode:Motion,angle:number){
 const [east_m,north_m,elevation_m]=point(b,s.index)
 if(!Number.isInteger(until)||until<0||until>24)throw RangeError('Hora de corte inválida')
 return Array.from({length:until*2+1},(_,i)=>{
  const r=sample(b,s.index,i/2,mode,angle)
  return {id:s.id,kind:s.kind,east_m,north_m,elevation_m,mode,angle_mrad:angle,
   time_h:r.time,index:s.index,state:r.state,radar_mm:r.los,prism_mm:s.kind==='P'?r.prism:null,
   east_mm:s.kind==='G'?r.e:null,north_mm:s.kind==='G'?r.n:null,up_mm:s.kind==='G'?r.u:null,
   norm_mm:r.length}
 })
}
