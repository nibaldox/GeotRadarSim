import {useState} from 'react'
import type {AirProps} from './AirView'
import {scene} from './airScene'
import {pipeline} from './pipeline'
import {fmtV,csvV} from './VoightView'
import './StabilityView.css'

export function StabilityView(cfg:AirProps){
 const [mode,change]=useState('move')
 const {target,refs}=scene(cfg,4,false)
 const readings=refs.map((row,i)=>row.map(({time,los})=>({time,los:i!==0?los:mode==='gap'&&time>=18?null:los!+(mode==='move'?.5*Math.max(0,time-8):0)})))
 const r=pipeline(target,readings)
 const last=r.rows[r.rows.length-1]!
 return <section className="a30">
  <header><h3>Estabilidad relativa</h3>
   <label>R1<select aria-label="Condición de R1" value={mode} onChange={e=>change(e.target.value)}><option value="stable">Estable</option><option value="move">Móvil desde 8 h</option><option value="gap">Corte desde 18 h</option></select></label>
   <button className="btn-compact" onClick={()=>csvV(cfg.save,'estabilidad',r.scores.map((s,i)=>({ref:i+1,cut_h:cfg.time,mode,seed:cfg.seed,sigma_mm:cfg.sigma,length_m:cfg.length,tau_h:cfg.tau,availability:s.available,rms_mm:s.deviation,selected:s.selected,weight:last.weight,corrected_mm:last.los})))}>Exportar CSV</button>
  </header>
  <article className="s31">
   <header><b>{r.selected} de 5 referencias admitidas</b><span>Umbral RMS · 0,75 mm</span></header>
   {r.scores.map((s,i)=><div className="s31row" key={i}><b>R{i+1}</b>
    <span>{fmtV(s.available*100,0)} % útil</span>
    <div><i style={{width:100*Math.min(1,(s.deviation??0)/1.5)+'%',background:s.selected?'#51c7b7':'#efab65'}}/></div>
    <strong>{s.deviation===null?'Sin dato':fmtV(s.deviation,3)+' mm'}</strong>
    <span>{s.selected?'Admitida':'Excluida'}</span></div>)}
   <p>RMS frente a la mediana simultánea · Escala 0 a 1,5 mm. La barra se satura sobre 1,5 mm.</p>
  </article>
  <p>{last.los===null?'Sin corrección. Se necesitan tres referencias admitidas.':'Peso al corte '+fmtV(100*last.weight!,1)+' % · LOS corregida '+fmtV(last.los,3)+' mm.'}</p>
  <p>Últimas 24 muestras · Mínimo 12 residuos, disponibilidad útil ≥ 80 % y lectura actual válida. Una mayoría en movimiento puede sesgar el filtro.</p>
 </section>
}
