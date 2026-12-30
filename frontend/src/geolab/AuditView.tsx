import {useMemo,useState} from 'react'
import {auditCases,auditCsv} from './auditCases'
import './AuditView.css'

function fmt(x:number,places=2) {return x.toFixed(places).replace('.',',')}
export function AuditView({save}:{save:(name:string,blob:Blob)=>void}) {
  const [cut,setCut]=useState(20)
  const rows=useMemo(()=>auditCases(cut),[cut])
  const scale=200
  return <section className="audit19">
    <header><div><h3>Sesgo del pronóstico</h3>
      <span>Colapso programado a las 24 h · Sin ruido · Muestreo cada 5 min</span></div>
      <button className="btn-compact" type="button" onClick={()=>save('sesgo-'+cut+'h.csv',new Blob([auditCsv(rows,cut)],{type:'text/csv'}))}>Descargar CSV</button>
    </header>
    <label>Corte <b>{cut} h</b><input aria-label="Corte de auditoría" type="range" min="12" max="23" value={cut} onChange={e=>setCut(+e.target.value)}/><span>{cut===23?'Falta':'Faltan'} {24-cut} h</span></label>
    <article>
      <h4>Error firmado en minutos</h4>
      <div className="a19-row"><span>Exponente</span><div className="a19-label"><span>−{scale}</span><b>0</b><span>+{scale}</span></div><span>Error</span></div>
      {rows.map(r=>{
        const e=r.errorMin
        const width=Math.abs(e??0)*50/scale
        return <div className="a19-row" key={r.power}>
          <b>p = {fmt(r.power,1)}</b>
          <div className="a19-track" aria-hidden="true">
            {e!==null&&<i style={{left:(e<0?50-width:50)+'%',width:width+'%',background:e<0?'#58c9d7':'#ffb16b'}}/>}
          </div><strong>{e===null?'Sin emisión':(e>0?'+':'')+fmt(e)}</strong></div>
      })}
      <div className="a19-key"><span>← Anticipado</span><span>Tardío →</span></div>
    </article>
    <div className="a19-cards">{rows.map(r=><article key={r.power}>
      <h4>Exponente {fmt(r.power,1)}</h4>
      <strong>{r.failureH===null?'Sin emisión':fmt(r.failureH,3)+' h'}</strong>
      {r.meanR2!==null&&r.rangeMin!==null ? <>
        <div>R² medio <b>{r.meanR2>0.999999?'≈ 1':fmt(r.meanR2,6)}</b></div>
        <div>Variación <b>{fmt(r.rangeMin)} min</b></div>
        <div>Ventanas <b>{r.speed} / {r.fit} min</b></div>
      </>:<p>{r.reason}</p>}
    </article>)}</div>
    <p>Las ventanas corresponden a velocidad y ajuste inverso. La variación mide el rango de pronósticos recientes. El error compara la última estimación con las 24 h.</p>
    <details><summary>¿Por qué puede fallar un ajuste con R² alto?</summary>
      <p>En estas series ideales, la velocidad inversa es proporcional a (24 − t)ᵖ. Solo es una recta si p = 1. Las ventanas superpuestas pueden dar pronósticos similares y aun así extrapolar mal el cruce con cero. El selector recibe únicamente las lecturas hasta el corte.</p>
    </details>
    <p>Ensayo sintético de sensibilidad al exponente. Sin validez para decisiones operacionales.</p>
  </section>
}
