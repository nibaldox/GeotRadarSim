import {useEffect,useMemo,useState} from 'react'
import {csvV,fmtV as f,type SaveFile} from './VoightView'
import type {Bench} from './bench'
import type {Zone} from './pitBlock'
import type {FlowParams,FlowRun} from './pitFlow'
import {acquire,ECHO_DEFAULT,type EchoConfig} from './echo'
import {scoreEcho,observation,label} from './echoStudy'
import {EchoPlot} from './EchoPlot'
import './EchoLab.css'

const tabs=['Dispersores','Recorrido','Fase','Ambigüedad','Daño','Colapso','I/Q','Sectores','Error','Datos']
const titles=['Dispersores en el rajo','Trayectoria material','Fase interferométrica','Ambigüedad de fase','Coherencia y daño','Pérdida de señal','Señal compleja','Adquisición secuencial','Medición frente a verdad','Datos para VIGÍA']
const status={ok:'Par válido',gap:'Tras un hueco',reference:'Referencia',low:'Baja coherencia',shadow:'En sombra',out:'Fuera del dominio'}
type Props={b:Bench,z:Zone,p:FlowParams,run:FlowRun,save:SaveFile}
export default function EchoLab({b,z,p,run,save}:Props){
 const [cfg,set]=useState(ECHO_DEFAULT),[stage,go]=useState(116),[index,tick]=useState(14)
 const [playing,play]=useState(false),[chosen,select]=useState<number>()
 const all=useMemo(()=>acquire(b,z,p,run,cfg),[b,z,p,run,cfg])
 const selected=chosen??Math.min(3,p.count-1)
 const end=60/cfg.cadence-1
 const rows=useMemo(()=>all.filter(r=>r.scan<=index),[all,index])
 const after=scoreEcho(rows.filter(x=>x.time>=30))
 const current=rows.filter(r=>r.scan===index)
 const r=current.find(v=>v.id===selected)!
 const score=scoreEcho(rows)
 useEffect(()=>{
  if(!playing)return
  if(index>=end){play(false);return}
  const timer=setTimeout(()=>tick(index+1),450)
  return ()=>clearTimeout(timer)
 },[playing,index,end])
 function update(k:keyof EchoConfig,v:number){
  play(false)
  if(k==='cadence')tick(Math.floor(index*cfg.cadence/v))
  set({...cfg,[k]:v})
 }
 function range(k:keyof EchoConfig,name:string,min:number,max:number,step:number){
  return <label className="pit-slide">{name}<b>{f(cfg[k],step===1?0:step===.005?3:2)}</b>
   <input aria-label={name} type="range" min={min} max={max} step={step} value={cfg[k]} onChange={e=>update(k,+e.target.value)}/></label>
 }
 const field=(name:string,value:string)=><div><dt>{name}</dt><dd>{value}</dd></div>
 const metric=(name:string,value:string,note:string)=><div className="rf-metric">{name}<strong>{value}</strong><span>{note}</span></div>
 const pairs=score.valid+' / '+score.total+' pares válidos'
 const observed=current.filter(x=>x.i!==null).length
 const precursor=range('precursor','Precursor (mm)',0,150,1)
 const wave=range('wavelength','Longitud de onda (mm)',8,40,1)
 const noise=range('noise','Ruido σ I/Q',0,.2,.005)
 const threshold=range('threshold','Umbral de coherencia',.1,.95,.01)
 function panel(){
  switch(stage){
   case 116:return <>{metric('Con señal',observed+' / '+p.count,'Un dispersor por trayectoria')}<dl>{field('Malla',b.resolution+' m')}{field('Volumen',f(z.volume,0)+' m³')}{field('Semilla del lote',String(p.seed))}</dl></>
   case 117:return <>{metric('Cambio de rango real',f(r.truthMm)+' mm','Desde t = 0 · '+status[r.status])}<dl>{field('Este',f(r.x)+' m')}{field('Norte',f(r.y)+' m')}{field('Cota',f(r.z)+' m')}</dl>{precursor}</>
   case 118:return <>{metric('Fase principal',f(r.phase,3)+' rad','Incremento '+f(r.wrapped,3)+' rad')}{wave}{noise}</>
   case 119:return <>{metric('Límite por intervalo','±'+f(cfg.wavelength/4)+' mm','Ciclos ideales omitidos · '+(r.cycles??'—'))}{precursor}{wave}</>
   case 120:return <>{metric('Coherencia sintética',f(r.coherence,3),status[r.status])}{range('damage','Daño máximo',0,1,.01)}{threshold}</>
   case 121:return <>{metric('Bajo el umbral',String(current.filter(x=>x.status==='low').length),'Sin señal · '+(p.count-observed))}{threshold}<p>La liberación comienza a los 30 s. Una interrupción exige una nueva referencia.</p></>
   case 122:return <>{metric('Amplitud I/Q',r.i===null||r.q===null?'—':f(Math.hypot(r.i,r.q),3),'I '+f(r.i,3)+' · Q '+f(r.q,3))}{noise}{range('seed','Semilla de ruido',1,99999,1)}</>
   case 123:return <>{metric('Sector del dispersor',String(r.sector+1)+' / '+cfg.sectors,'Muestreo a '+f(r.time,2)+' s')}<label>Sectores<select value={cfg.sectors} onChange={e=>update('sectors',+e.target.value)}>{[1,2,4].map(v=><option key={v}>{v}</option>)}</select></label></>
   case 124:return <>{metric('RMSE del lote',f(score.rmse)+' mm',pairs)}<dl>{field('MAE',f(score.mae)+' mm')}{field('Pares con ambigüedad',String(score.aliased))}{field('Válidos desde 30 s',after.valid+' / '+after.total)}{field('RMSE desde 30 s',after.valid?f(after.rmse)+' mm':after.total?'Sin pares':'Sin barridos')}</dl>{precursor}</>
   default:return <>{metric('Filas hasta el corte',String(rows.length),pairs)}<p>Solo observaciones para VIGÍA. Reserva las etiquetas y la configuración para evaluación. Clave conjunta de este ensayo · id + scan.</p></>
  }
 }
 function manifest(){
  const config={synthetic:true,version:'1.0',lastScan:index,cfg,p,z,bench:{...b,coverage:{...b.coverage,cell_states:Array.from(b.coverage.cell_states)}}}
  save('ensayo-privado.json',new Blob([JSON.stringify(config)],{type:'application/json'}))
 }
 return <>
 <nav className="bench-nav rf-nav pit-nav echo-tabs" aria-label="Señal radar">{tabs.map((t,i)=>
 <button key={t} type="button" aria-pressed={stage===116+i} onClick={()=>{play(false);go(116+i)}}>{t}</button>)}</nav>
 <div className="bench-layout"><div className="bench-main">
 <div className="rf-bar"><b>{stage}　/　{titles[stage-116]}</b><span>λ {cfg.wavelength} mm · {cfg.sectors} sectores</span></div>
 <EchoPlot {...{stage,rows,selected,cfg,b,z}}/>
 <div className="slide-clock"><button type="button" onClick={()=>{if(index===end)tick(0);play(!playing)}}>{playing?'Pausa':'Reproducir'}</button>
 <input type="range" min={0} max={end} aria-label="Barrido" value={index} onChange={e=>{play(false);tick(+e.target.value)}}/><output>{f(index*cfg.cadence,0)} / 60 s</output></div>
 <div className="bench-line"><span>Inicio del barrido {index+1} de {end+1}</span><span>Liberación a 30 s · LOS positiva al alejarse</span></div>
 </div><aside className="bench-side"><h3>{titles[stage-116]}</h3>{panel()}
 <div className="echo-choices"><label>Dispersor<select value={selected} onChange={e=>select(+e.target.value)}>{run.frames[0]!.items.map(x=><option key={x.id} value={x.id}>#{x.id+1}</option>)}</select></label>
 <label>Cadencia<select value={cfg.cadence} onChange={e=>update('cadence',+e.target.value)}>{[1,2,4].map(x=><option key={x} value={x}>{x} s</option>)}</select></label></div>
 <dl>{field('Muestra #'+(selected+1),f(r.time,2)+' s')}{field('Estado',status[r.status])}{field('Incremento',f(r.measuredMm)+' mm')}{field('Velocidad',f(r.velocity,1)+' mm/hr')}</dl>
 <button type="button" className="bench-export" disabled={playing} onClick={()=>csvV(save,'observaciones',rows.map(observation))}>Observaciones CSV</button>
 {stage===125&&<div className="echo-private"><button type="button" disabled={playing} onClick={()=>csvV(save,'verdad',rows.map(label))}>Verdad CSV</button><button type="button" disabled={playing} onClick={manifest}>Ensayo JSON</button></div>}
 </aside></div>
 <footer>Ensayo sintético · Velocidad aparente de fase envuelta. Sin calibración instrumental ni uso operacional. El CSV incluye los barridos hasta el corte.</footer></>
}
