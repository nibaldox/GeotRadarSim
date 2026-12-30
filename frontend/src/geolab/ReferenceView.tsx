import {useState} from 'react'
import type {AirProps} from './AirView'
import {scene,sites} from './airScene'
import type {Observation} from './forecast'
import {csvV,fmtV} from './VoightView'
import './ReferenceView.css'
export function Lines({sets}:{sets:{name:string,color:string,rows:Observation[]}[]}){
 const values=sets.flatMap(s=>s.rows.flatMap(o=>o.los===null?[]:[o.los]))
 const lo=Math.min(...values,0),hi=Math.max(...values,1)
 const end=Math.max(1,...sets.flatMap(s=>s.rows.map(r=>r.time)))
 const x=(t:number)=>54+620*t/end,y=(v:number)=>145-125*(v-lo)/(hi-lo)
 return <><header>{sets.map(s=><b key={s.name} style={{borderLeft:'5px solid '+s.color,paddingLeft:5}}>{s.name}</b>)}</header>
 <svg viewBox="0 0 710 182" role="img" aria-label="Desplazamiento LOS en mm por hora de simulación">
 {[lo,(lo+hi)/2,hi].map(v=><g key={v}><text x="46" y={y(v)+4} textAnchor="end">{fmtV(v,1)}</text><path stroke="currentColor" opacity=".2" d={'M54 '+y(v)+'h620'}/></g>)}
 {[0,.25,.5,.75,1].map(t=><text key={t} x={x(t*end)} y="174" textAnchor="middle">{fmtV(end*t,2)} h</text>)}
 {sets.map(s=><path key={s.name} stroke={s.color} fill="none" strokeWidth="3" d={s.rows.map((r,i)=>r.los===null?'':(s.rows[i-1]?.los==null?'M':'L')+x(r.time)+','+y(r.los)).join(' ')}/>)}
 </svg></>
}
export function ReferenceView(cfg:AirProps){
 const [mask,change]=useState(31)
 const [bad,flag]=useState(false)
 const {target,corrected,refs,truth}=scene(cfg,8,false,mask,bad)
 const end=corrected.length-1, last=corrected[end]!
 const rms=(rows:Observation[])=>fmtV(Math.sqrt(rows.reduce((s,r,i)=>s+(r.los!-truth[i]!)**2,0)/rows.length),3)
 return <>
 <header><h3>Compensación por mediana</h3><button className="btn-compact" onClick={()=>csvV(cfg.save,'referencias',corrected.map((r,i)=>({time_h:r.time,seed:cfg.seed,sigma_mm:cfg.sigma,length_m:cfg.length,tau_h:cfg.tau,raw_mm:target[i]!.los,air_mm:r.air,mad_mm:r.mad,corrected_mm:r.los,true_mm:truth[i],n:r.n,mask,contaminated:bad,...Object.fromEntries(refs.map((a,j)=>['R'+(j+1)+'_mm',a[i]!.los]))})))}>Exportar CSV</button></header>
 <div className="ref26">
  <article><b>Referencias · coordenadas en m</b>
   {sites.map(([x,y],i)=><label key={x+','+y}><input type="checkbox" checked={!!(mask&(1<<i))} onChange={()=>change(mask^(1<<i))}/> R{i+1} ({x}, {y}) <strong>{fmtV(refs[i]![end]!.los)} mm</strong></label>)}
   <label><input type="checkbox" checked={bad} onChange={e=>flag(e.target.checked)}/> Mover R1 a 0,5 mm/hr</label>
  </article>
  <article><Lines sets={[{name:'Bruta · mm',color:'#f4ab62',rows:target},{name:'Común',color:'#91aaf6',rows:corrected.map(r=>({time:r.time,los:r.air}))},{name:'Corregida',color:'#54cdbb',rows:corrected}]}/>
   <p>{last.air===null?'Sin corrección. Selecciona al menos tres referencias.':'Componente común '+fmtV(last.air)+' mm · MAD '+fmtV(last.mad,3)+' mm'}</p>
  </article>
 </div>
 <p>RMSE frente al movimiento simulado · Bruta {rms(target)} mm · Corregida {last.air===null?'—':rms(corrected)+' mm'}</p>
 <p>Objetivo (200, 120) a 0,65 mm/hr. Deriva compartida de +8 mm a las 20 h, además del campo espacial. MAD mide la dispersión absoluta mediana entre referencias.</p>
 </>
}
