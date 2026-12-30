import {useState} from 'react'
import {useExperiment} from './CalibrationView'
import {csvV,fmtV,type SaveFile} from './VoightView'
import {netSummary,type NetCases} from './benchmarkNet'
import './BenchmarkNetView.css'

export function BenchmarkNetView({save}:{save:SaveFile}){
 const [mode,set]=useState(0)
 const {busy,run,clear,status,data}=useExperiment<NetCases>()
 const params=mode?{sigma:1,length:30}:{sigma:.5,length:60}
 const columns=['Móviles','Bloqueos','Comparables','Mediana','Sectores','IDW','En banda']
 return <div className="vv23 net39">
  <header><h3>Comparación al corte de 20 h</h3><span role="status">{status}</span></header>
  <div className="vv-actions">
   <label>Campo atmosférico<select disabled={busy} value={mode} onChange={e=>{clear();set(+e.target.value)}}>
    <option value={0}>σ 0,5 mm · 60 m</option><option value={1}>σ 1 mm · 30 m</option>
   </select></label>
   {busy?<button className="btn-compact" onClick={clear}>Cancelar</button>:<button className="btn-compact primary" onClick={()=>run(()=>new Worker(new URL('./benchmarkNet.worker.ts',import.meta.url),{type:'module'}),params)}>Ejecutar ensayo</button>}
   <button className="btn-compact" disabled={!data} onClick={()=>data&&csvV(save,'red-'+params.length+'m',data)}>Exportar CSV</button>
  </div>
  <p>1.000 campos por fila · Mismas semillas 25–1.024 · Escala temporal 4 h · Primeras referencias a +0,5 mm/hr desde las 8 h.</p>
  {data&&<article>
   <b>Error absoluto medio de desplazamiento LOS · mm</b>
   <div className="line39">{columns.map(x=><strong key={x}>{x}</strong>)}</div>
   {netSummary(data).map(r=><div className="line39" key={r.k}>
    {[r.k+' de 5',r.blocked,r.used,fmtV(r.median,3),fmtV(r.sector,3),fmtV(r.idw,3),r.used?r.inside+' / '+r.used:'—'].map((v,i)=>
     <span key={i} data-label={columns[i]}>{v}</span>)}
   </div>)}
   <p>Los tres errores usan solo casos con las tres correcciones. «En banda» cuenta cuántas envolventes contienen el valor real entre los casos comparables. El CSV conserva la mediana incluso ante bloqueo.</p>
  </article>}
  <p className="vv-gold">Si las cinco referencias se mueven juntas, la separación interna no cambia. Un resultado sin bloqueo puede ocultar un sesgo común de 6 mm.</p>
 </div>
}
