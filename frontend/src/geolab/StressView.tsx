import {useState} from 'react'
import {useExperiment} from './CalibrationView'
import {csvV,fmtV} from './VoightView'
import type {AirProps} from './AirView'
import type {PairedCase,PairedCohort} from './paired'
import {pairStats} from './pairStats'
import './StressView.css'

export function StressView({save}:AirProps){
 const [count,setCount]=useState(1000)
 const [seed,setSeed]=useState(24)
 const [cohort,switchTo]=useState<PairedCohort>('baseline')
 const {data,run,clear,status,busy}=useExperiment<PairedCase[]>()
 const m=data&&pairStats(data,cohort)
 const parts=(['ideal','noise','perturbation'] as const).map((group,i)=>({
  title:['Ideal de origen','Ruido blanco','Deriva cuadrática'][i],stats:pairStats((data??[]).filter(r=>r.group===group),cohort)
 }))
 return <div className="vv23 stress29">
  <header><h3>Validación pareada de la compensación</h3><span role="status">{status}</span></header>
  <p>Mismos casos en dos condiciones · Corte de 20 h · Cinco referencias estables con ruido propio de 0,05 mm</p>
  <div className="vv-actions">
   <label>Casos por condición<select value={count} disabled={busy} onChange={e=>{clear();setCount(+e.target.value)}}><option value="1000">1.000</option><option value="500">500</option></select></label>
   <label>Semilla del lote<select value={seed} disabled={busy} onChange={e=>{clear();setSeed(+e.target.value)}}>{[24,73,107,142].map(s=><option key={s}>{s}</option>)}</select></label>
   {busy?<button className="btn-compact" onClick={clear}>Cancelar</button>:<button className="btn-compact primary" onClick={()=>run(()=>new Worker(new URL('./pairs.worker.ts',import.meta.url),{type:'module'}),{seed,count})}>Ejecutar ensayo</button>}
   <button className="btn-compact" disabled={!data} onClick={()=>data&&csvV(save,'pares-'+count,data.map(({parameters,...c})=>({...c,runSeed:seed,p:parameters.p,amplitude:parameters.amplitude,noiseSigma:parameters.noiseSigma,interruptionH:parameters.interruptionH,lastObservationH:parameters.lastObservationH,fieldSigma:c.cohort==='baseline'?0:.5,scaleM:60,tauH:4,cutH:20})))}>Exportar CSV</button>
  </div>
  {m&&<>
   <div className="air-nav">
    <button aria-pressed={cohort==='baseline'} onClick={()=>switchTo('baseline')}>Base del sprint 24</button>
    <button aria-pressed={cohort==='spatial'} onClick={()=>switchTo('spatial')}>Con campo espacial</button>
   </div>
   <article>
    <header><b>{cohort==='baseline'?'Objetivo original':'Campo adicional · σ 0,5 mm · 60 m · 4 h'}</b><span><b style={{borderLeft:"8px solid #edaa6a"}}> Bruta</b> → <b style={{borderLeft:"8px solid #47c5b6"}}> Corregida</b></span></header>
    {([['Falsos positivos',m.controls,m.raw.fp,m.final.fp],['Pronósticos en fallas',m.failures,m.raw.emitted,m.final.emitted]] as const).map(([title,total,a,b])=>
     <div className="pair29" key={title}><b>{title}</b><div><i style={{width:100*a/total+'%'}}/><i style={{width:100*b/total+'%'}}/></div><strong>{a} → {b} / {total}</strong></div>)}
    <p>Fallas con emisión en ambos métodos · {m.shared}. Error absoluto medio en ese conjunto · {fmtV(m.rawError,1)} → {fmtV(m.finalError,1)} min.</p>
   </article>
   <div className="vv-kpis">
    <div>Emisiones perdidas<b>{m.lost}</b></div><div>Nuevas emisiones<b>{m.gained}</b></div>
    <div>Fallas sin emisión<b>{m.failures-m.final.emitted} / {m.failures}</b></div>
    <div>Emisiones tras corte<b>{m.resumed} / {m.gaps}</b></div>
   </div>
   <details className="breakdown29"><summary>Coste por grupo y pronósticos tardíos</summary>
    <p>Error absoluto medio en minutos sobre casos con dos emisiones, antes y después de compensar.</p>
    {parts.map(({title,stats:s})=><p key={title}><b>{title}</b> · {s.shared} casos · {fmtV(s.rawError)} → {fmtV(s.finalError)} min</p>)}
    <p>Tardíos por más de un minuto · {m.raw.late}/{m.raw.emitted} → {m.final.late}/{m.final.emitted} emisiones con falla.</p>
   </details>
   {cohort==='baseline'&&<p><b>La compensación puede empeorar el ajuste.</b> En los casos ideales añade ruido de las referencias. Revisa el desglose por grupo.</p>}
   <p>Se cuentan como perdidas o nuevas solo las emisiones en casos con falla. Los cortes del lote terminan tarde o siguen activos. El tramo útil no alcanza las 4 h exigidas.</p>
  </>}
  <p>Las referencias comparten la deriva cuadrática del objetivo por construcción. La segunda condición añade variación espacial. El CSV conserva ambas condiciones por caso.</p>
 </div>
}
