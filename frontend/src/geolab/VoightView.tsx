import {useMemo} from 'react'
import type {Observation} from './forecast'
import {fitVoight} from './voight'
import './VoightView.css'

export type SaveFile=(name:string,blob:Blob)=>void
export type ViewProps={rows:Observation[],truth:number|null,save:SaveFile}
export const fmtV=(x:number|null,d=2)=>x===null||!Number.isFinite(x)?'—':x.toFixed(d).replace('.',',')
export function csvV(save:SaveFile,name:string,items:object[]){
  const keys=Object.keys(items[0]!)
  const value=(x:unknown)=>typeof x==='string'?'"'+x.replace(/"/g,'""')+'"':String(x??'')
  save(name+'.csv',new Blob([[keys.join(','),...items.map(item=>keys.map(k=>value((item as Record<string,unknown>)[k])).join(','))].join('\r\n')+'\r\n'],{type:'text/csv'}))
}
export function Metrics({items}:{items:[string,string][]}){
 return <div className="vv-kpis">{items.map(([k,v])=><div key={k}>{k}<b>{v}</b></div>)}</div>
}
export function VoightView({rows,truth,save}:ViewProps){
 const fit=useMemo(()=>fitVoight(rows),[rows])
 const end=rows[rows.length-1]!.time
 if(!fit)return <div className="vv"><h3>Sin emisión</h3>La serie no permite identificar un ajuste acelerado continuo dentro del dominio del modelo. Revisa el corte, la continuidad y la tendencia.</div>
 const error=truth===null?null:(fit.failureH-truth)*60
 const readings=rows.filter(r=>r.los!==null)
 const limit=end+Math.min((fit.failureH-end)*.8,4)
 const curve=Array.from({length:101},(_,i)=>{const time=end+(limit-end)*i/100;return {time,los:fit.at(time)}})
 const yVals=readings.map(r=>r.los!).concat(curve.map(r=>r.los))
 const lo=Math.min(...yVals),hi=Math.max(...yVals)
 const x=(t:number)=>58+625*t/limit,y=(v:number)=>149-130*(v-lo)/(hi-lo||1)
 const path=(data:Observation[])=>data.map(r=>x(r.time)+','+y(r.los!)).join(' ')
 return <section className="vv">
  <header><h3>Voight generalizado</h3><button className="btn-compact" onClick={()=>csvV(save,'voight',[{cut_h:end,alpha:fit.alpha,p:fit.p,failure_h:fit.failureH,rmse_mm:fit.rmse,reference_h:truth,error_min:error}])}>Exportar CSV</button></header>
  <Metrics items={[[ 'Falla estimada',fmtV(fit.failureH,3)+' h'],['Exponente α',fmtV(fit.alpha,3)],['Potencia p',fmtV(fit.p,3)],['RMSE del ajuste',fmtV(fit.rmse,3)+' mm']]}/>
  <article><header><b>Desplazamiento LOS · mm</b><span>Línea vertical · corte {fmtV(end)} h</span><span>● Observado　<span className="vv-cyan">━ Ajuste</span>　<span className="vv-gold">┄ Proyección</span></span></header>
   <svg viewBox="0 0 715 184" role="img" aria-label="Posiciones observadas y ajuste integrado hasta el corte, con proyección parcial">
    {[0,.5,1].map(f=>{const v=lo+(hi-lo)*f;return <g key={f}><text x="49" y={y(v)+4} textAnchor="end">{fmtV(v,1)}</text><path stroke="currentColor" opacity=".2" d={'M58 '+y(v)+'h625'}/></g>})}
    {[0,.25,.5,.75,1].map(f=><text key={f} x={x(f*limit)} y="174" textAnchor="middle">{fmtV(f*limit,1)} h</text>)}
    <polyline fill="none" stroke="#43c9c1" strokeWidth="3" points={path(readings.map(r=>({time:r.time,los:fit.at(r.time)})))}/>
    {readings.filter((_,i)=>i%Math.ceil(readings.length/40)===0).map(r=><circle key={r.time} cx={x(r.time)} cy={y(r.los!)} r="2" fill="currentColor"/>)}
    <polyline fill="none" stroke="#ffb160" strokeDasharray="6 4" strokeWidth="2.6" points={path(curve)}/>
    <path d={'M'+x(end)+' 12v138'} stroke="currentColor" strokeDasharray="3 4"/>
   </svg>
   {truth!==null&&<b>Referencia {fmtV(truth)} h · Error firmado {fmtV(error)} min</b>}
  </article>
  <p>Para la rapidez u = |v|, du/dt = A uᵅ. Se ajusta el desplazamiento integrado con p = 1/(α − 1). La proyección termina antes de la falla estimada. La referencia se muestra solo en texto.</p>
 </section>
}
