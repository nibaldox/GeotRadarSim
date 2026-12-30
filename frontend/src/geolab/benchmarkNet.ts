import {makeAir} from './airField'
import {sites} from './airScene'
import {networkStep} from './network'

export function benchmarkNet(sigma=.5, length=60, count=1000){
 if(!Number.isInteger(count)||count<1||count>1000)throw RangeError('Número de campos inválido')
 const results=[]
 // Three consecutive scans suffice for the persistence test at the cut.
 for(let seed=25;seed<25+count;seed++){
  const air=makeAir(seed,sigma,length,4)
  const scans=[238,239,240].map(i=>{
   const t=i/12
   const field=(x:number,y:number)=>air(x,y,t)+4*(t/20)**2
   return {t,observed:-18*Math.log1p(-t/24)+field(200,120),refs:sites.map(([x,y])=>field(x,y))}
  })
  for(let k=0;k<=5;k++){
   const state=new Map()
   const rows=scans.map(({t,observed,refs})=>networkStep(t,observed,refs.map((v,i)=>i<k?v+.5*(t-8):v),state))
   const last=rows[2]!
   const actualAir=scans[2]!.observed+18*Math.log1p(-20/24)
   const error=(estimate:number|null)=>estimate===null?null:actualAir-estimate
   results.push({seed,sigma,length,tau:4,k,time_h:20,split:last.split,median_mm:error(last.median),
    sector_mm:error(last.sector),idw_mm:error(last.idw),inside:last.low===null||last.high===null?null:
      actualAir>=last.low-1e-10&&actualAir<=last.high+1e-10})
  }
 }
 return results
}
export type NetCases=ReturnType<typeof benchmarkNet>
export function netSummary(data:NetCases){
 const mae=(xs:(number|null)[])=>{
  const ys=xs.filter(x=>x!==null)
  return ys.length?ys.reduce((sum,x)=>sum+Math.abs(x),0)/ys.length:null
 }
 return Array.from({length:6},(_,k)=>{
  const group=data.filter(r=>r.k===k)
  const accepted=group.filter(r=>r.idw_mm!==null&&r.sector_mm!==null&&r.median_mm!==null)
  return {k,n:group.length,blocked:group.filter(r=>r.split).length,used:accepted.length,
   median:mae(accepted.map(r=>r.median_mm)),sector:mae(accepted.map(r=>r.sector_mm)),
   idw:mae(accepted.map(r=>r.idw_mm)),inside:accepted.filter(r=>r.inside).length}
 })
}
