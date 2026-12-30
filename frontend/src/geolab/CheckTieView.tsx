import {useState} from 'react'
import {useExperiment} from './CalibrationView'
import {csvV,fmtV,type SaveFile} from './VoightView'
import {summarizeTie,type CheckRows} from './checkTie'
import './CheckTieView.css'

const headers=['Bloque a 20 h','Detecciones','Casos comunes','Radar','Siempre','Con criterio']
export function CheckTieView({save}:{save:SaveFile}){
 const [sigma,set]=useState(.5)
 const {busy,run,clear,status,data}=useExperiment<CheckRows>()
 const groups=data&&summarizeTie(data)
 return <div className="vv23 check44">
  <header><h3>Movimiento común de las cinco referencias</h3><span role="status">{status}</span></header>
  <div className="vv-actions">
   <label>Atmósfera del radar<select disabled={busy} value={sigma} onChange={e=>{clear();set(+e.target.value)}}>
    <option value={.5}>σ 0,5 mm</option><option value={1}>σ 1,0 mm</option>
   </select></label>
   {busy?<button className="btn-compact" onClick={clear}>Cancelar</button>:<button className="btn-compact primary" onClick={()=>run(()=>new Worker(new URL('./checkTie.worker.ts',import.meta.url),{type:'module'}),{sigma})}>Ejecutar ensayo</button>}
   <button className="btn-compact" disabled={!data} onClick={()=>data&&csvV(save,'multisensor-'+(10*sigma),data)}>Exportar CSV</button>
  </div>
  <p>Mismas 200 semillas por escenario · Velocidad de 0 o ±0,5 mm/hr desde las 8 h · Observaciones simultáneas a las 20 h.</p>
  {groups&&<article>
   <header><b>Error absoluto medio del objetivo · mm LOS</b><span>Menor es mejor</span></header>
   <div className="tr44">{headers.map(title=><strong key={title}>{title}</strong>)}</div>
   {groups.map(g=><div className="tr44" key={g.speed}>
    <b>{g.speed===0?'Control':g.speed>0?'+6 mm':'−6 mm'}</b>
    <span data-label={g.speed?'Detecciones':'Falsos positivos'}>{g.flagged} / {g.available}</span>
    <span data-label="Casos comunes">{g.used} / {g.n}</span>
    {[g.radar,g.corrected,g.gated].map((v,i)=><span key={i} data-label={headers[3+i]}>{fmtV(v,3)}<i style={{width:Math.min(100,(v??0)/6.5*100)+'%'}}/></span>)}
   </div>)}
   <p className="vv-gold">Las detecciones en el control son falsos positivos. Una discrepancia entre fuentes puede impedir detectar movimiento real.</p>
  </article>}
  <p><b>Siempre</b> suma al radar el movimiento estimado por prisma y GNSS. <b>Con criterio</b> solo lo suma si su magnitud supera 1,5 mm y difiere de los testigos externos en 1 mm o menos.</p>
  <p>Las tres columnas de error comparten los mismos casos. Se evalúa desplazamiento al corte con un bloque rígido y bases estables.</p>
 </div>
}
