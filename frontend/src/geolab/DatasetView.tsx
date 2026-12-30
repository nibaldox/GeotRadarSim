import { useEffect,useRef,useState } from 'react'
import type { generateDataset } from './dataset'
import './DatasetView.css'

const fmt=(n:number)=>n.toLocaleString('es-CL')
export function DatasetView({save}:{save:(filename:string,blob:Blob)=>void}) {
  const [count,setCount]=useState(120)
  const [seed,setSeed]=useState('176')
  const [batch,setBatch]=useState<ReturnType<typeof generateDataset>|null>(null)
  const [state,setState]=useState('idle')
  const worker=useRef<Worker|null>(null)
  useEffect(()=>()=>worker.current?.terminate(),[])
  const busy=state==='busy'
  function stop(status:string) {
    worker.current?.terminate()
    worker.current=null
    setState(status)
  }
  function start() {
    setBatch(null)
    setState('busy')
    try {
      const w=new Worker(new URL('./dataset.worker.ts',import.meta.url),{type:'module'})
      worker.current=w
      w.onerror=()=>stop('error')
      w.onmessage=({data})=>{
        if(w!==worker.current)return
        if(data.error){stop('error');return}
        setBatch(data.batch)
        stop('ready')
      }
      w.postMessage({count,seed:Number(seed)})
    } catch {stop('error')}
  }
  const m=batch?.manifest
  const groups=[['Entrenamiento',m?.splits.train??count*.7,'#52c9bc'],['Validación',m?.splits.validation??count*.15,'#89a9fc'],['Prueba',m?.splits.test??count*.15,'#f5af64']] as const
  return <section className="batch18">
    <h3>Lote sintético para VIGÍA</h3>
    <p>3 radares por escenario · 20 h de observación · Cadencia de 5 min · Horizonte de predicción de 6 h</p>
    <form onSubmit={e=>{e.preventDefault();if(!busy)start()}}>
      <label>Escenarios<select value={count} disabled={busy} onChange={e=>{setCount(+e.target.value);setBatch(null)}}>
        {[40,120,200,400,1000].map(n=><option key={n} value={n}>{fmt(n)}</option>)}</select></label>
      <label>Semilla<input required type="number" min="1" max="2147483647" value={seed} disabled={busy} onChange={e=>{setSeed(e.target.value);setBatch(null)}}/></label>
      <button className="btn-compact primary" disabled={busy}>Generar lote</button>
      {busy && <button type="button" className="btn-compact" onClick={()=>stop('idle')}>Cancelar</button>}
      <strong role="status">{{idle:'Vista previa',busy:'Generando en local…',ready:'Lote listo',error:'Error de generación. Prueba con menos casos.'}[state]}</strong>
    </form>
    <div className="batch-kpi">{[['Escenarios',fmt(count)],['Lecturas previstas',fmt(count*723)],['LOS disponibles',m?fmt(m.rows-m.missing):'—'],['Sin lectura',m?fmt(m.missing):'—']].map(([a,b])=><div key={a}>{a}<b>{b}</b></div>)}</div>
    <article>
      <h4>Distribución por escenario</h4>
      <div className="batch-strip">{groups.map(([key,n,color])=><span key={key} style={{width:n/count*100+'%',background:color}}>{Math.round(n/count*100)}%</span>)}</div>
      {groups.map(([key,n,color])=><div className="batch-group" key={key}><b style={{borderLeft:'4px solid '+color}}>{key}</b><span>{n} casos</span><span>{n/2} fallas</span><span>{n/2} controles</span></div>)}
    </article>
    <p>Cada caso conserva sus tres radares en un solo grupo. Las fallas pueden ocurrir después del horizonte de 6 h. Las etiquetas se exportan por separado.</p>
    <footer>
      <button className="btn-compact" disabled={!batch} onClick={()=>batch&&save('observaciones.jsonl',batch.observations)}>Observaciones JSONL</button>
      <button className="btn-compact" disabled={!batch} onClick={()=>batch&&save('etiquetas.jsonl',batch.labels)}>Etiquetas JSONL</button>
      <button className="btn-compact" disabled={!m} onClick={()=>m&&save('manifiesto.json',new Blob([JSON.stringify(m,null,2)],{type:'application/json'}))}>Manifiesto JSON</button>
    </footer>
    <p>Guarda los archivos antes de cambiar de pestaña. Este ensayo local genera datos sintéticos para pruebas y no entrena modelos.</p>
  </section>
}
