import {useState} from 'react'
import type {AirProps} from './AirView'
import {scene} from './airScene'
import {Lines} from './ReferenceView'
import {hour} from './DriftView'
import {recover} from './recovery'
import {csvV,fmtV,Metrics} from './VoightView'
import './RecoveryView.css'

const labels:Record<string,string>={offline:'Sin lectura',collecting:'Reuniendo datos',rejected:'Sin ajuste',recovered:'Reanudado',continuous:'Continuo'}
export function RecoveryView(cfg:AirProps){
 const [returnH,setReturn]=useState(14)
 const [moving,setMotion]=useState(true)
 const {corrected}=scene(cfg,8,moving,31,false,[12,returnH])
 const r=recover(corrected)
 const start=r.startH
 const active=corrected.map(o=>({time:o.time,los:start!==null&&o.time>=start?o.los:null}))
 const cut=cfg.time
 return <>
  <header><h3>Recuperación del pronóstico</h3>
   <button className="btn-compact" onClick={()=>csvV(cfg.save,'recuperacion',corrected.map((o,i)=>({time_h:o.time,corrected_mm:o.los,in_segment:active[i]!.los!==null,cut_h:cut,return_h:returnH,estimate_h:r.failureH,state:r.state,seed:cfg.seed,sigma_mm:cfg.sigma,length_m:cfg.length,tau_h:cfg.tau,reference_h:moving?24:null})))}>Exportar CSV</button>
  </header>
  <div className="air-settings">
   <label>Objetivo<select value={+moving} onChange={e=>setMotion(!!+e.target.value)}><option value={1}>Falla progresiva · 24 h</option><option value={0}>Control lineal</option></select></label>
   <label>Retorno tras corte a las 12 h<select value={returnH} onChange={e=>setReturn(+e.target.value)}>{[13,14,16,18,20].map(n=><option key={n} value={n}>{n} h</option>)}</select></label>
  </div>
  <Metrics items={[[ 'Estado',labels[r.state]!],['Tramo continuo',fmtV(r.spanH)+' h'],['Muestras útiles',String(r.samples)],['Falla estimada',hour(r.failureH)]]}/>
  {r.state==='collecting'&&<p>En espera · {r.samples}/49 lecturas. Faltan {fmtV(4-r.spanH)} h continuas.</p>}
  {r.state==='offline'&&<p>Sin dato al corte. El pronóstico permanece suspendido.</p>}
  <article>
   <div className="r28" aria-label="Ventana de observación de cero a veinte horas">
    <span style={{left:'60%',width:(returnH-12)*5+'%'}}/>
    {start!==null&&<i style={{left:start*5+'%',width:r.spanH*5+'%'}}/>}
    <b style={{left:cut*5+'%'}}/>
   </div>
   <header><span>0 h</span><span>Corte previsto · 12 a {returnH} h</span><span>20 h</span></header>
   <Lines sets={[{name:'Historial corregido · mm',rows:corrected,color:'#98a9d9'},{name:'Tramo activo',rows:active,color:'#4ecdb9'}]}/>
  </article>
  <p>Se requieren 49 lecturas consecutivas a 5 min (4 h). Tras cada pérdida se descarta el tramo anterior para el ajuste. Los huecos quedan sin interpolar.</p>
 </>
}
