import {useMemo} from 'react'
import {compareModels} from './comparison'
import {fmtV,csvV,type ViewProps} from './VoightView'
import './ModelsView.css'

export function ModelsView({rows,truth,save}:ViewProps){
 const list=useMemo(()=>compareModels(rows),[rows])
 const end=rows[rows.length-1]!.time
 const max=Math.max(end+1,truth??0,...list.map(r=>r.failureH??0))+.25
 const start=Math.min(truth??end,end)
 const pos=(h:number)=>100*(h-start)/(max-start)+'%'
 return <section className="vv">
  <header><h3>Comparación al mismo corte</h3>
   <button className="btn-compact" onClick={()=>csvV(save,'comparacion',list.map(m=>({model:m.model,cut_h:end,estimate_h:m.failureH,alpha:m.alpha,rmse_mm:m.rmse,reference_h:truth,error_min:truth!==null&&m.failureH!==null?(m.failureH-truth)*60:null,reason:m.reason})))}>Exportar CSV</button>
  </header>
  <article className="vv21">
    <header><b>Hora de falla estimada</b><span>{truth!==null?'Referencia '+fmtV(truth)+' h · línea vertical':'Tiempo desde el inicio'}</span></header>
    {list.map((m,i)=><div className="m21" key={m.model}>
     <b>{m.model}</b>
     <div className="m21-bar">{m.failureH!==null&&<i style={{width:pos(m.failureH),background:['#95a9ec','#ffaf65','#4fc9bc'][i]}}/>}
     {truth!==null&&<em style={{left:pos(truth)}}/>}</div>
     <strong>{m.failureH!==null?fmtV(m.failureH,3)+' h':'Sin emisión'}</strong>
    </div>)}
    <div className="m21"><span></span><header><span>{fmtV(start,1)} h</span><span>{fmtV(max,1)} h</span></header></div>
  </article>
  <div className="m21-grid">{list.map(m=><article key={m.model}>
   <b>{m.model}</b>
   {m.failureH===null?<p>{m.reason}</p>:<>
    {truth!==null&&<div>Error firmado <b>{fmtV((m.failureH-truth)*60)} min</b></div>}
    <div>α <b>{fmtV(m.alpha,3)}</b></div>
    {m.rmse!==null?<div>RMSE LOS <b>{fmtV(m.rmse,3)} mm</b></div>:<div>Ventanas <b>60 / 180 min</b></div>}
   </>}
  </article>)}</div>
  <p>La inversa lineal ajusta 1/|v| en ventanas móviles. Las dos variantes de Voight ajustan el desplazamiento de todo el prefijo. Un error positivo indica un pronóstico tardío.</p>
 </section>
}
