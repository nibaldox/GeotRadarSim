import {useMemo} from 'react'
import {selectModel} from './modelChoice'
import {fmtV,csvV,Metrics,type ViewProps} from './VoightView'
import './ChoiceView.css'

export function ChoiceView({rows,truth,save}:ViewProps){
 const r=useMemo(()=>selectModel(rows),[rows])
 const end=rows[rows.length-1]!.time
 const error=r.fit&&truth!==null?60*(r.fit.failureH-truth):null
 const largest=Math.max(r.fixed??0,r.free??0,1e-10)
 return <section className="vv">
  <header><h3>Selección por validación temporal</h3>
    <button className="btn-compact" onClick={()=>csvV(save,'seleccion',[{cut_h:end,train_n:r.training,validation_n:r.validation,fixed_rmse_mm:r.fixed,free_rmse_mm:r.free,chosen:r.chosen,estimate_h:r.fit?.failureH,alpha:r.fit?.alpha,reference_h:truth,error_min:error}])}>Exportar CSV</button>
  </header>
  <Metrics items={[[ 'Modelo elegido',r.chosen==='free'?'α libre':r.chosen==='fixed'?'α fijo':'Sin emisión'],['Falla estimada',r.fit?fmtV(r.fit.failureH,3)+' h':'—'],['Exponente α',fmtV(r.fit?.alpha??null,3)],['Error firmado',error===null?'—':fmtV(error)+' min']]}/>
  <article className="vv22">
   <header><b>Orden de las lecturas</b><span>Corte en {fmtV(end)} h</span></header>
   <div className="v22split"><div style={{width:r.training/rows.length*100+'%'}}/><div/></div>
   <header><span>Entrenamiento · {r.training}</span><span>Reserva · {r.validation}</span></header>
   <h4>Error en la reserva · RMSE del desplazamiento LOS</h4>
   {(['fixed','free'] as const).map(k=>{
     const value=r[k]
     return <div className="v22line" key={k}>
      <b>{k==='fixed'?'α fijo (2)':'α libre'} {r.chosen===k?'✓':''}</b>
      <div><i style={{width:100*(value??0)/largest+'%',background:r.chosen===k?'#48c4b6':'#869bcc'}}/></div>
      <strong>{value===null?'Sin ajuste':fmtV(value,4)+' mm'}</strong>
     </div>
   })}
  </article>
  <p>Se reserva el último 20 % de las muestras, redondeado hacia arriba. Si ambos ajustes son válidos, se prefiere α libre solo si reduce el RMSE en más del 10 % más un margen numérico de 0,00001 mm. El modelo elegido se vuelve a ajustar con todas las lecturas hasta el corte.</p>
  <p>{r.fit?'Un menor error de desplazamiento en la reserva no garantiza un menor error en la hora de falla.':'Sin emisión. No hay un candidato válido en entrenamiento, reserva y reajuste.'}</p>
 </section>
}
