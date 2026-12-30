import {useState} from 'react'
import {pct,useExperiment} from './CalibrationView'
import {fmtV,Metrics,csvV,type SaveFile} from './VoightView'
import type {ValidationResult} from './validation'
import './ValidationView.css'

const names={ideal:'Ideal',noise:'Ruido blanco',perturbation:'Deriva',interruption:'Interrupción',control:'Sin falla'}
const minutes=(h:number|null)=>h===null?'—':fmtV(Math.abs(h*60)<.05?0:h*60,1)
export function ValidationView({save}:{save:SaveFile}){
 const [count,change]=useState(1000)
 const [seed,choose]=useState(24)
 const {data:d,run,clear,busy,status}=useExperiment<ValidationResult>()
 const control=d?.groups.find(g=>g.group==='control')
 const controls=d?.cases.filter(c=>c.group==='control')??[]
 function subset(sign:number){
  const cases=controls.filter(c=>Math.sign(c.perturbation??0)===sign)
  return cases.filter(c=>c.falsePositive).length+'/'+cases.length
 }
 const failures=d?.groups.filter(g=>g.group!=='control')??[]
 const issued=failures.reduce((n,g)=>n+g.emitted,0)
 const total=failures.reduce((n,g)=>n+g.count,0)
 return <section className="vv vv23 vv24">
  <header><h3>Validación Monte Carlo</h3><span role="status">{status}</span></header>
  <p>Cinco grupos del mismo tamaño · Corte 20 h · Calibración fija al 90 % con σ = 0,05 mm y semilla 23</p>
  <div className="vv-actions">
   <label>Escenarios<select disabled={busy} value={count} onChange={e=>{clear();change(+e.target.value)}}><option value={500}>500</option><option value={1000}>1.000</option></select></label>
   <label>Semilla de prueba<select disabled={busy} value={seed} onChange={e=>{clear();choose(+e.target.value)}}>{[24,73,107,142].map(s=><option key={s}>{s}</option>)}</select></label>
   {busy?<button className="btn-compact" onClick={clear}>Cancelar</button>:<button className="btn-compact primary" onClick={()=>run(()=>new Worker(new URL('./validation.worker.ts',import.meta.url),{type:'module'}),{count,seed})}>Ejecutar ensayo</button>}
   <button className="btn-compact" disabled={!d} onClick={()=>d&&csvV(save,'validacion-'+d.count,d.cases.map(c=>({...c,runSeed:d.seed,cutoffH:d.cutoffH,nominalCoverage:d.nominalCoverage,radiusH:d.radiusH,calibrationSeed:23,lateThresholdH:d.lateThresholdH})))}>Exportar CSV</button>
  </div>
  {d&&control&&<>
   <Metrics items={[[ 'Emisiones con falla',issued+' / '+total],['Abstenciones con falla',String(total-issued)],['Falsos positivos',pct(control.falsePositiveRate)],['Radio calibrado',d.radiusH===null?'—':'± '+fmtV(d.radiusH)+' h']]}/>
   <article>
    <div className="v24row v24head"><b>Escenario</b><b>Emisiones</b><b>MAE (min)</b><b>Sesgo (min)</b><b>Tardíos</b><b>Cobertura</b></div>
    {d.groups.map(g=><div className="v24row" key={g.group}>
     <b>{names[g.group]}</b>
     <div className="v24issued"><div><i style={{width:100*g.forecastRate+'%',background:g.group==='control'?'#ffa971':'#4ac3b6'}}/></div>{g.emitted}/{g.count}</div>
     <span data-title="MAE (min)">{minutes(g.maeH)}</span><span data-title="Sesgo (min)">{minutes(g.biasH)}</span>
     <span data-title="Tardíos">{pct(g.lateRate)}</span><span data-title="Cobertura">{pct(g.coverage)}</span>
    </div>)}
   </article>
   <p><b>Controles sin falla · {control.falsePositiveCount}/{control.count} falsas emisiones.</b> Deriva positiva {subset(1)} · Deriva negativa {subset(-1)} · Sin deriva {subset(0)}. El selector se abstiene si falta alguna lectura.</p>
   <p>El error absoluto medio (MAE), el sesgo, los tardíos (más de 1 min después de la falla) y la cobertura usan las emisiones con falla. Una raya indica que la métrica no se puede calcular.</p>
  </>}
  <p>Ensayo sintético. La deriva añade entre 3 y 12 mm en valor absoluto al corte. La cobertura bajo perturbaciones puede diferir de la nominal. Sin uso operacional.</p>
 </section>
}
