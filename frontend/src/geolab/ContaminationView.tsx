import {useMemo,useState} from 'react'
import type {AirProps} from './AirView'
import {pollution} from './pollution'
import {csvV,fmtV} from './VoightView'
import './ContaminationView.css'

export function ContaminationView({seed,sigma,length,tau,time,save}:AirProps){
 const [moving,set]=useState(false)
 const [speed,rate]=useState(.5)
 const trials=useMemo(()=>Array.from({length:6},(_,k)=>pollution({seed,sigma,length,tau,time},k,speed,moving)),[seed,sigma,length,tau,time,speed,moving])
 return <section className="a30">
  <header><h3>Contaminación simultánea</h3>
   <button className="btn-compact" onClick={()=>csvV(save,'contaminacion',trials.map(r=>({...r,seed,sigma,length,tau,time,speed,moving,truthH:moving?24:null})))}>Exportar CSV</button>
  </header>
  <div className="air-settings">
   <label>Objetivo<select value={+moving} onChange={e=>set(!!+e.target.value)}><option value="0">Control lineal</option><option value="1">Falla a 24 h</option></select></label>
   <label>Movimiento desde 8 h<select value={speed} onChange={e=>rate(+e.target.value)}>{[-.5,.15,.5,1].map(n=><option key={n} value={n}>{fmtV(n)} mm/hr</option>)}</select></label>
  </div>
  <p>Turquesa · estable admitida　 Naranja · móvil admitida　 × excluida</p><article className="a33">
   <div className="line33"><b>Móviles previstas</b><b>R1 a R5</b><b>Total admitidas</b><b>Error LOS</b><b>Pronóstico</b></div>
   {trials.map(r=><div className="line33" key={r.count}>
    <b>{r.count} de 5 móviles</b>
    <div className="refs33">{[...r.mask].map((m,i)=><span key={i} className={m==='0'?'off':i<r.count&&time>8?'bad':'ok'} aria-label={'R'+(i+1)+(m==='0'?' excluida':i<r.count&&time>8?' móvil admitida':' estable admitida')}>{m==='0'?'×':i+1}</span>)}</div>
    <span data-k="Admitidas">{r.selected} / 5</span><span data-k="Error LOS">{r.error===null?'—':fmtV(r.error)+' mm'}</span><span data-k="Pronóstico">{r.predictionH===null?'Sin emisión':fmtV(r.predictionH)+' h'}</span>
   </div>)}
   <p>Admitir una referencia móvil puede introducir un error común en la corrección.</p>
  </article>
  <p>Las primeras referencias de cada fila se mueven juntas tras las 8 h. El color usa la verdad simulada solo para evaluar el filtro. Una mayoría móvil puede desplazar la mediana y excluir referencias estables.</p>
 </section>
}
