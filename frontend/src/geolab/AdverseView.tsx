import {useState} from 'react'
import {useExperiment} from './CalibrationView'
import {csvV,fmtV} from './VoightView'
import type {AirProps} from './AirView'
import type {AdverseRow} from './adverse'
import {advanceForecast} from './asymmetric'
import {evaluateGroup} from './adverseSummary'
import './AdverseView.css'

const names={baseline:'Base',spatial:'Campo espacial',adverse:'Adversa'}
const labels={raw:'Bruta',fixed:'Mediana',adaptive:'Adaptativa',adjusted:'Adaptativa + ajuste 3×'}
export function AdverseView({save}:AirProps){
 const [count,setCount]=useState(1000)
 const [seed,setSeed]=useState(24)
 const [condition,choose]=useState<AdverseRow['cohort']>('adverse')
 const {busy,data:d,run,status,clear}=useExperiment<{rows:AdverseRow[],advanceH:number}>()
 const g=d&&evaluateGroup(d.rows.filter(r=>r.cohort===condition),d.advanceH)
 return <div className="vv23 a30">
  <header><h3>Validación en tres condiciones</h3><span role="status">{status}</span></header>
  <div className="vv-actions">
   <label>Casos por condición<select disabled={busy} value={count} onChange={e=>{clear();setCount(+e.target.value)}}><option value={1000}>1.000</option><option value={500}>500</option></select></label>
   <label>Semilla de prueba<select disabled={busy} value={seed} onChange={e=>{clear();setSeed(+e.target.value)}}>{[24,73,107,142].map(s=><option key={s}>{s}</option>)}</select></label>
   {busy?<button className="btn-compact" onClick={clear}>Cancelar</button>:<button className="btn-compact primary" onClick={()=>run(()=>new Worker(new URL('./adverse.worker.ts',import.meta.url),{type:'module'}),{seed,count})}>Ejecutar ensayo</button>}
   <button className="btn-compact" disabled={!d} onClick={()=>d&&csvV(save,'adverso-'+count,d.rows.map(r=>({...r,runSeed:seed,cutoffH:20,ratio:3,advanceH:d.advanceH,adjusted:advanceForecast(r.adaptive,d.advanceH,20)})))}>Exportar CSV</button>
  </div>
  {d&&g&&<>
   <div className="air-nav">{(['baseline','spatial','adverse'] as const).map(c=><button key={c} aria-pressed={condition===c} onClick={()=>choose(c)}>{names[c]}</button>)}</div>
   <p>{condition==='adverse'?'σ 1 mm · Escalas de 30 m y 2 h · Deriva compartida al 60 % · Hasta 3 referencias móviles':condition==='spatial'?'σ 0,5 mm · Escalas de 60 m y 4 h · Cinco referencias estables':'Sin campo adicional · Cinco referencias estables'} · Corte 20 h</p>
   <p><b>{names[condition]} · Fallas con pronóstico</b> · {g.lost} solo con mediana y {g.gained} solo con adaptativa al comparar ambas. Sin pronóstico no implica estabilidad.</p>
   <article className="a34">
    <div className="row34"><b>Método</b><b>Falsos positivos</b><b>Fallas con emisión</b><b>Tardíos¹</b><b>MAE¹ (min, n={g.common})</b></div>
    {g.methods.map(m=><div className="row34" key={m.key}>
     <b>{labels[m.key]}</b>
     <span data-h="Falsos positivos">{m.fp} / {g.controls}<i style={{width:100*m.fp/g.controls+'%',background:'#f2af69'}}/></span>
     <span data-h="Fallas con emisión">{m.emitted} / {g.failures}<i style={{width:100*m.emitted/g.failures+'%'}}/></span>
     <span data-h="Tardíos¹">{m.pairedLate} / {g.common}</span>
     <span data-h={`MAE¹ (min, n=${g.common})`}>{fmtV(m.pairedMae,1)}</span>
    </div>)}
    <p>¹ Solo en las {g.common} fallas con emisión de todos los métodos. Tardío significa más de un minuto de retraso. MAE es el error absoluto medio.</p>
   </article>
   <p>La hora ajustada adelanta la estimación adaptativa hasta {fmtV(d.advanceH*60,1)} min con coste 3×, sin modificar Voight. Se usa la calibración con ruido blanco.</p>
  </>}
  {!d&&<p>Se repiten los mismos casos con referencias estables, con variación espacial y con deriva parcial y contaminación. El cálculo local puede tardar unos segundos.</p>}
 </div>
}
