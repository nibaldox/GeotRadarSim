import {useEffect,useRef,useState} from 'react'
import type {CalibrationResult} from './calibration'
import {csvV,fmtV,Metrics,type SaveFile} from './VoightView'
import './CalibrationView.css'

export function useExperiment<T>(){
 const [data,set]=useState<T|null>(null)
 const [status,msg]=useState('')
 const ref=useRef<Worker|null>(null)
 useEffect(()=>()=>ref.current?.terminate(),[])
 function clear(){ref.current?.terminate();ref.current=null;set(null);msg('')}
 function run(factory:()=>Worker,params:object){
  clear()
  msg('Calculando…')
  const fail=()=>{clear();msg('Error de cálculo. Revisa los parámetros.')}
  try{
   const w=factory()
   ref.current=w
   w.onmessage=e=>{if(ref.current===w){set(e.data);msg('Ensayo completo');w.terminate();ref.current=null}}
   w.onerror=()=>{if(ref.current===w)fail()}
   w.postMessage(params)
  }catch{fail()}
 }
 return {data,status,clear,run,busy:status==='Calculando…'}
}
export const pct=(fraction:number|null)=>fraction===null?'—':fmtV(fraction*100,1)+' %'
export function CalibrationView({save}:{save:SaveFile}){
 const [coverage,goal]=useState(.90)
 const [noiseSigma,noise]=useState(.05)
 const [seed,choose]=useState(23)
 const [index,focus]=useState(0)
 const {data:d,run,status,clear,busy}=useExperiment<CalibrationResult>()
 const evaluation=d?.cases.filter(c=>c.split==='evaluation')??[]
 const item=evaluation[index]
 return <section className="vv vv23">
  <header><h3>Calibración de intervalos</h3><span role="status">{status}</span></header>
  <p>100 casos de calibración y 100 de evaluación · Corte 20 h · Colapsos entre 22 y 32 h</p>
  <div className="vv-actions">
   <label>Cobertura objetivo<select disabled={busy} value={coverage} onChange={e=>{clear();goal(+e.target.value)}}>{[.8,.9,.95].map(v=><option value={v} key={v}>{v*100} %</option>)}</select></label>
   <label>Ruido σ (mm)<select disabled={busy} value={noiseSigma} onChange={e=>{clear();noise(+e.target.value)}}>{[.01,.05,.1,.2].map(v=><option value={v} key={v}>{fmtV(v)}</option>)}</select></label>
   <label>Semilla<select disabled={busy} value={seed} onChange={e=>{clear();choose(+e.target.value)}}>{[23,84,176,342].map(v=><option key={v}>{v}</option>)}</select></label>
   {busy?<button className="btn-compact" onClick={clear}>Cancelar</button>:<button className="btn-compact primary" onClick={()=>{focus(0);run(()=>new Worker(new URL('./calibration.worker.ts',import.meta.url),{type:'module'}),{seed,noiseSigma,coverage})}}>Ejecutar ensayo</button>}
   <button className="btn-compact" disabled={!d} onClick={()=>d&&csvV(save,'calibracion',d.cases.map(c=>({...c,runSeed:d.seed,cutoffH:d.cutoffH,nominalCoverage:d.nominalCoverage,radiusH:d.radiusH})))}>Exportar CSV</button>
  </div>
  {d&&item&&<>
   <Metrics items={[[ 'Cobertura observada',pct(d.empiricalCoverage)],['Radio calibrado',d.radiusH===null?'—':'± '+fmtV(d.radiusH)+' h'],['Emisiones de prueba',d.evaluationEmitted+' / 100'],['Abstenciones',String(d.evaluationAbstentions)]]}/>
   <article>
    <header><b>Evaluación independiente</b><span>{d.radiusH===null?'Sin radio finito':d.evaluationCovered+' de '+d.evaluationEmitted+' emisiones cubiertas'}</span></header>
    <div className="v23grid">{evaluation.map((c,i)=><button key={c.id} type="button" aria-pressed={i===index} aria-label={'Caso '+(i+1)+(c.covered===null?' sin intervalo':c.covered?' cubierto':' fuera')} onClick={()=>focus(i)} data-result={String(c.covered)}>{c.covered===false?'×':c.covered===null?'–':''}</button>)}</div>
    <header><span>Turquesa · Cubierto</span><span>× Fuera del intervalo</span><span>– Sin intervalo</span></header>
    <p><b>Caso {index+1}</b> · Colapso {fmtV(item.failureH)} h · {item.predictionH===null?'Sin emisión':'Estimación '+fmtV(item.predictionH)+' h'} · {item.lowerH===null?'Sin intervalo':'Intervalo '+fmtV(item.lowerH)+' – '+fmtV(item.upperH)+' h'}</p>
   </article>
   <p>El radio usa {d.calibrationEmitted} emisiones de calibración y el cuantil de orden ⌈(n + 1) × {fmtV(coverage)}⌉ del error absoluto. Solo se evalúa la cobertura entre emisiones con intervalo.</p>
  </>}
  <p>Se aplica el selector temporal a escenarios sintéticos con ruido blanco. La cobertura de este ensayo no se transfiere a otras condiciones ni habilita decisiones operacionales.</p>
 </section>
}
