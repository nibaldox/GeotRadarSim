import {NetworkView} from './NetworkView'
import {BenchmarkNetView} from './BenchmarkNetView'
import {AdverseView} from './AdverseView'
import {ContaminationView} from './ContaminationView'
import {CostView} from './CostView'
import {StabilityView} from './StabilityView'
import {AdaptiveAirView} from './AdaptiveAirView'
import {StressView} from './StressView'
import {RecoveryView} from './RecoveryView'
import {DriftView} from './DriftView'
import {ReferenceView} from './ReferenceView'
import {useMemo,useState} from 'react'
import {makeAir} from './airField'
import {csvV,fmtV,type SaveFile} from './VoightView'
import './AirView.css'

const pages=['Campo','Referencias','Diagnóstico','Recuperación','Prueba masiva','Peso adaptativo','Estabilidad','Coste temporal','Contaminación','Ensayo adverso','Movimiento colectivo','Sectores','Interpolación','Sensibilidad','Comparar redes'] // pages
export type AirProps={seed:number,sigma:number,length:number,tau:number,time:number,save:SaveFile}
export function AirView({save}:{save:SaveFile}){
 const [page,go]=useState(0)
 const [seed,setSeed]=useState(25)
 const [sigma,setSigma]=useState(.5)
 const [length,setLength]=useState(60)
 const [tau,setTau]=useState(4)
 const [time,seek]=useState(20)
 const props={seed,sigma,length,tau,time,save}
 return <section className="vv air">
  <div className="air-nav">{pages.map((name,i)=><button key={name} aria-pressed={page===i} onClick={()=>go(i)}>{name}</button>)}</div>
  {page<10&&page!==4&&page!==9&&page!==7&&<><div className="air-settings">
   <label>Semilla<select value={seed} onChange={e=>setSeed(+e.target.value)}>{[25,61,105,512].map(n=><option key={n}>{n}</option>)}</select></label>
   <label>σ LOS (mm)<select value={sigma} onChange={e=>setSigma(+e.target.value)}>{[0,.15,.5,1].map(n=><option key={n} value={n}>{fmtV(n)}</option>)}</select></label>
   <label>Escala espacial (m)<select value={length} onChange={e=>setLength(+e.target.value)}>{[20,60,120,240].map(n=><option key={n}>{n}</option>)}</select></label>
   <label>Escala temporal (h)<select value={tau} onChange={e=>setTau(+e.target.value)}>{[1,2,4,8].map(n=><option key={n}>{n}</option>)}</select></label>
  </div>
  <label className="air-clock">Desde 0 h<input type="range" min="0" max="20" step="1" value={time} onChange={e=>seek(+e.target.value)} aria-label="Hora atmosférica"/><b>{time} h</b></label></>}
  {page===14?<BenchmarkNetView save={save}/>:page>=10?<NetworkView key={page} {...props} stage={page+25}/>:page===9?<AdverseView {...props}/>:page===8?<ContaminationView {...props}/>:page===7?<CostView {...props}/>:page===6?<StabilityView {...props}/>:page===5?<AdaptiveAirView {...props}/>:page===4?<StressView {...props}/>:page===3?<RecoveryView {...props}/>:page===2?<DriftView {...props}/>:page===1?<ReferenceView {...props}/>:page===0?<Field {...props}/>:null}
  <p className="air-note">Horas desde el inicio. Laboratorio sintético independiente de la malla 3D. LOS positiva al alejarse del radar. Sin uso operacional.</p>
 </section>
}
const colors=['#29499b','#2478bc','#349fc5','#54bec9','#9bdbd3','#e6e9dc','#f6d39e','#f5aa65','#ed794a','#d94843','#a52544']
export function shade(x:number,range:number){
 return colors[Math.min(10,Math.max(0,Math.round(5+5*x/range)))]
}
function Field({seed,sigma,length,tau,time,save}:AirProps){
 const air=useMemo(()=>makeAir(seed,sigma,length,tau),[seed,sigma,length,tau])
 const [selected,pick]=useState(12*41+20)
 const cells=useMemo(()=>Array.from({length:41*25},(_,k)=>{
  const x=k%41*10,y=240-Math.floor(k/41)*10
  return {x_m:x,y_m:y,air_mm:air(x,y,time)}
 }),[air,time])
 const sample=cells[selected]!
 const range=2.5*Math.max(.01,sigma)
 return <>
  <header><h3>Perturbación atmosférica · LOS</h3><button className="btn-compact" onClick={()=>csvV(save,'campo-'+time+'h',cells.map(r=>({...r,time_h:time,seed,sigma_mm:sigma,length_m:length,tau_h:tau})))}>Exportar CSV</button></header>
  <div className="air-grid">
   <article>
    <svg className="air-map" viewBox="0 0 410 250" role="img" aria-label="Campo atmosférico de 41 por 25 nodos. Norte arriba. Selecciona un nodo con el ratón o usa los controles de coordenadas." onClick={e=>{
      const r=e.currentTarget.getBoundingClientRect()
      pick(Math.min(24,Math.floor(25*(e.clientY-r.top)/r.height))*41+Math.min(40,Math.floor(41*(e.clientX-r.left)/r.width)))
    }}>
     {cells.map((c,k)=><rect key={k} x={k%41*10} y={Math.floor(k/41)*10} width="10.1" height="10.1" fill={shade(c.air_mm,range)}/>)}
     <circle cx={sample.x_m+5} cy={245-sample.y_m} r="5" stroke="#fff" strokeWidth="2" fill="#102027"/>
    </svg>
    <div className="air-scale" style={{background:'linear-gradient(to right,'+colors.join(',')+')'}}/>
    <header><span>≤ −{fmtV(range,3)} mm</span><span>0</span><span>≥ {fmtV(range,3)} mm</span></header>
   </article>
   <article><b>Nodo observado</b><h2>{fmtV(sample.air_mm,3)} mm</h2>
    <label>Este · {sample.x_m} m<input type="range" min="0" max="40" value={selected%41} onChange={e=>pick(Math.floor(selected/41)*41+(+e.target.value))}/></label>
    <label>Norte · {sample.y_m} m<input type="range" min="0" max="24" value={sample.y_m/10} onChange={e=>pick((24-Number(e.target.value))*41+selected%41)}/></label>
    <p>1.025 nodos · Paso 10 m · Norte arriba · E 0–400 m · N 0–240 m</p>
    <p>Al aumentar las escalas, la perturbación se parece más entre puntos vecinos y cambia más lentamente en el tiempo.</p>
   </article>
  </div>
 </>
}
