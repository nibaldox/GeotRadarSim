import {useState} from 'react'
import type {AirProps} from './AirView'
import {scene} from './airScene'
import {discriminate} from './discriminate'
import {Lines} from './ReferenceView'
import {csvV,fmtV,Metrics} from './VoightView'

export function hour(h:number|null){return h===null?'Sin emisión':fmtV(h,2)+' h'}
const messages={
 insufficient:'Datos insuficientes para comparar.',
 common:'La emisión desaparece al descontar la señal común. Es compatible con deriva compartida.',
 persists:'La emisión persiste tras la corrección. Revisar la aceleración local y la calidad de las referencias.',
 emerges:'La emisión aparece solo después de compensar. Revisar si la señal común ocultaba la aceleración.',
 none:'Ninguna serie produce pronóstico. Esto no acredita estabilidad.'
}
export function DriftView(cfg:AirProps){
 const [progressive,switchCase]=useState(false)
 const [drift,choose]=useState(8)
 const {target,corrected}=scene(cfg,drift,progressive)
 const {original,adjusted,outcome}=discriminate(target,corrected)
 const last=corrected[corrected.length-1]!
 return <>
  <header><h3>Movimiento local y señal común</h3><button className="btn-compact" onClick={()=>csvV(cfg.save,'diagnostico',[{cut_h:cfg.time,seed:cfg.seed,sigma_mm:cfg.sigma,length_m:cfg.length,tau_h:cfg.tau,drift20_mm:drift,raw_h:original,adjusted_h:adjusted,outcome,reference_h:progressive?24:null}])}>Exportar CSV</button></header>
  <div className="air-settings">
   <label>Movimiento del objetivo<select value={+progressive} onChange={e=>switchCase(!!+e.target.value)}><option value={0}>Control lineal</option><option value={1}>Falla progresiva · 24 h</option></select></label>
   <label>Deriva a las 20 h (mm)<select value={drift} onChange={e=>choose(+e.target.value)}>{[-8,0,4,8,12].map(d=><option key={d}>{d}</option>)}</select></label>
  </div>
  <Metrics items={[[ 'Pronóstico bruto',hour(original)],['Tras compensar',hour(adjusted)],['Común al corte',fmtV(last.air)+' mm'],['MAD · 5 referencias',fmtV(last.mad,3)+' mm']]}/>
  <article>
   <Lines sets={[{name:'Bruta · mm',rows:target,color:'#ffb467'},{name:'Común',rows:corrected.map(r=>({time:r.time,los:r.air})),color:'#939ee6'},{name:'Corregida',rows:corrected,color:'#42cbb3'}]}/>
   <b role="status">{messages[outcome]}</b>
  </article>
  <p>Se compara el selector de Voight antes y después de restar la mediana de cinco referencias estables. La comparación por sí sola no identifica la causa física.</p>
 </>
}
