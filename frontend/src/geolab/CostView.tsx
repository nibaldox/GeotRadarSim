import {useState} from 'react'
import type {AirProps} from './AirView'
import {csvV,fmtV} from './VoightView'
import {useExperiment} from './CalibrationView'
import type {calibrateCost} from './asymmetric'
import './CostView.css'

export function CostView({save}:AirProps){
 const [ratio,choose]=useState(3)
 const {data:d,clear,run,status,busy}=useExperiment<ReturnType<typeof calibrateCost>>()
 const rows=d?.rows.filter(r=>r.split==='evaluation'&&r.predictionH!==null)??[]
 const metric=(key:'errorH'|'adjustedErrorH')=>{
  const errors=rows.map(r=>r[key]!*60)
  return [errors.filter(x=>x>1).length,errors.filter(x=>x< -1).length,
    errors.reduce((s,x)=>s+Math.abs(x),0)/errors.length,
    rows.reduce((s,r)=>s+(key==='errorH'?r.baseLoss!:r.adjustedLoss!),0)/errors.length]
 }
 const a=metric('errorH'),b=metric('adjustedErrorH')
 return <section className="a30 vv23">
  <header><h3>Penalización del retraso</h3><span role="status">{status}</span></header>
  <p>100 casos para calibrar y otros 100 para evaluar · Ruido 0,05 mm · Corte 20 h · Semilla 32</p>
  <div className="vv-actions">
   <label>Coste de 1 min tardío<select disabled={busy} value={ratio} onChange={e=>{clear();choose(+e.target.value)}}>{[1,2,3,5,10].map(n=><option key={n} value={n}>{n} × el coste de anticipar</option>)}</select></label>
   {busy?<button className="btn-compact" onClick={clear}>Cancelar</button>:<button className="btn-compact primary" onClick={()=>run(()=>new Worker(new URL('./cost.worker.ts',import.meta.url),{type:'module'}),{ratio})}>Ejecutar ensayo</button>}
   <button className="btn-compact" disabled={!d} onClick={()=>d&&csvV(save,'coste-'+ratio,d.rows.map(r=>({...r,ratio,advanceH:d.advanceH,cutoffH:d.cutoffH})))}>Exportar CSV</button>
  </div>
  {d&&<article className="cost32">
   <header><b>Adelanto calculado · {fmtV(d.advanceH*60,1)} min</b><span>{rows.length} de 100 emisiones en evaluación</span></header>
   <div className="c32row"><b>Resultado</b><strong>Original</strong><strong>Ajustado</strong></div>
   {['Tardíos > 1 min','Anticipados > 1 min','Error absoluto medio (min)','Pérdida media ponderada (min)'].map((name,i)=><div key={name} className="c32row">
    <span>{name}</span>
    {[a,b].map((values,j)=><span key={j}>{fmtV(values[i]!,i<2?0:1)}<i style={{width:100*values[i]!/Math.max(.000001,a[i]!,b[i]!)+'%',background:j?'#56cabb':'#eeb677'}}/></span>)}
   </div>)}
   <p>Las barras se comparan dentro de cada fila. El coste pondera todos los retrasos. El recuento excluye diferencias de hasta un minuto.</p>
  </article>}
  <p>Se adelanta el punto de evaluación usando el cuantil {fmtV(100*ratio/(1+ratio),1)} % del error firmado de calibración, sin retroceder antes del corte. El pronóstico físico de Voight se conserva por separado.</p>
 </section>
}
