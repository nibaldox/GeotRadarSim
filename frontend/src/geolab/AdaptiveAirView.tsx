import {useState} from 'react'
import type {AirProps} from './AirView'
import {scene} from './airScene'
import {adaptAir} from './adaptAir'
import {fmtV,Metrics,csvV} from './VoightView'
import {Lines} from './ReferenceView'
import './AdaptiveAirView.css'

export function AdaptiveAirView(cfg:AirProps){
 const [drift,set]=useState(4)
 const {target,refs,truth,corrected}=scene(cfg,drift)
 const weighted=adaptAir(target,refs)
 const last=weighted[weighted.length-1]!
 const rmse=(rows:typeof target)=>fmtV(Math.sqrt(rows.reduce((sum,r,i)=>sum+(r.los!-truth[i]!)**2,0)/rows.length),3)+' mm'
 return <div className="a30">
  <header><h3>Compensación adaptativa</h3>
   <label>Deriva a 20 h <select aria-label="Deriva a 20 h" value={drift} onChange={e=>set(+e.target.value)}>{[-8,0,4,8,12].map(v=><option key={v} value={v}>{v} mm</option>)}</select></label>
   <button className="btn-compact" onClick={()=>csvV(cfg.save,'peso',weighted.map((r,i)=>({time_h:r.time,seed:cfg.seed,sigma_mm:cfg.sigma,length_m:cfg.length,tau_h:cfg.tau,drift20_mm:drift,raw_mm:target[i]!.los,median_mm:r.air,mad_mm:r.mad,weight:r.weight,fixed_mm:corrected[i]!.los,adaptive_mm:r.los,truth_mm:truth[i]})))}>Exportar CSV</button>
  </header>
  <Metrics items={[[ 'Peso al corte',fmtV(last.weight!*100,1)+' %'],['RMSE bruto',rmse(target)],['RMSE mediana',rmse(corrected)],['RMSE adaptativo',rmse(weighted)]]}/>
  <article>
   <Lines sets={[{name:'LOS bruta · mm',rows:target,color:'#efb465'},{name:'Corrección total',rows:corrected,color:'#9fa5fc'},{name:'Adaptativa',rows:weighted,color:'#44c9ba'}]}/>
   <div className="strip30" role="img" aria-label="Peso aplicado por instante, de cero a cien por ciento">{weighted.map(r=><i key={r.time} style={{height:100*r.weight!+'%'}} title={fmtV(r.time)+' h · '+fmtV(100*r.weight!,1)+' %'}/>)}</div>
   <header><span>0 h</span><span>Peso aplicado · 0 a 100 %</span><span>{cfg.time} h</span></header>
  </article>
  <p>El peso baja cuando la señal común es pequeña frente a la dispersión de cinco referencias. Se usan hasta 12 muestras disponibles al corte. El error se mide contra el movimiento lineal conocido de 0,65 mm/hr.</p>
 </div>
}
