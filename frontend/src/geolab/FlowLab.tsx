import {lazy,Suspense,useEffect,useMemo,useState} from 'react'
import {csvV,fmtV as f,type SaveFile} from './VoightView'
import {useScan} from './PitLab'
import type {Bench} from './bench'
import type {Settings,Zone} from './pitBlock'
import {scanTime} from './debris'
import {FLOW_DEFAULT,flowFrame,runFlow,type FlowParams,type Parcel} from './pitFlow'
import {rangeChange,type Ensemble} from './flowStudy'
import {FlowPlot} from './FlowPlot'
import './FlowLab.css'

const EchoLab=lazy(()=>import('./EchoLab'))
const Scene=lazy(()=>import('./PitScene').then(m=>({default:m.PitScene})))
const tabs=['Origen','Tamaños','Masa','Impactos','Depósito','Rotación','Forma','Alcance','Mapa','Radar']
const titles=['Orígenes en el polígono','Granulometría del lote','Balance de masa','Contacto con la malla','Relieve y depósito','Rotación de una partícula','Geometría triaxial','Alcance por ensayo','Ocupación tras el contacto','Barrido geométrico 360°']
const count=(v:number)=>v.toLocaleString('es-CL',{maximumFractionDigits:0})
const metric=(name:string,value:string,note:string)=><div className="rf-metric">{name}<strong>{value}</strong><span>{note}</span></div>
const list=(o:Record<string,string>)=><dl>{Object.entries(o).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
const volume=(v:number)=>count(v)+' m³'
const tons=(v:number)=>count(v/1000)+' t'
const phase={flight:'En movimiento',rest:'En reposo',out:'Fuera del terreno'}
const tag=(r:Parcel)=>'#'+String(r.id+1).padStart(2,'0')
type Props={b:Bench,z:Zone,c:Settings,save:SaveFile,density:number,swell:number,signal?:boolean}
type Batch={input:object,result?:Ensemble,i:number,error?:boolean}
export default function FlowLab({b,z,c,save,density,swell,signal}:Props){
 const [p,set]=useState<FlowParams>(()=>({...FLOW_DEFAULT,density,swell}))
 const [stage,go]=useState(106),[index,tick]=useState(0),[selectedId,select]=useState(0)
 const [cadence,rate]=useState(2),[playing,play]=useState(false)
 const [n,size]=useState(20),[batch,record]=useState<Batch>(),[retry,repeat]=useState(0)
 const run=useMemo(()=>runFlow(b,z,p),[b,z,p])
 const input=useMemo(()=>({b,z,p,n}),[b,z,p,n])
 const many=!signal&&(stage===113||stage===114)
 const study=batch?.input===input?batch.result??null:null
 const error=batch?.input===input&&batch.error
 useEffect(()=>{
  if(!many||study)return
  let job:Worker|undefined
  const fail=()=>{job?.terminate();record({input,error:true,i:0})}
  try{
   job=new Worker(new URL('./flowWorker.ts',import.meta.url),{type:'module'})
   job.onerror=fail
   job.onmessage=({data})=>{
    if(data.error)return fail()
    record({input,i:data.i??n,result:data.result})
    if(data.result)job?.terminate()
   }
   job.postMessage(input)
  }catch{fail()}
  return ()=>job?.terminate()
 },[input,study,many,n,retry])
 const selected=Math.min(selectedId,p.count-1)
 const time=run.frames[index]!.time
 const observed=stage===115?scanTime(time,cadence)*5:index
 const sample=run.frames[observed]!
 const {items}=sample
 const item=items[selected]!
 const source=useMemo(()=>[109,110,115].includes(stage)?flowFrame(b,z,p,sample):null,[b,z,p,sample,stage])
 const scan=useScan(b,source,!signal&&stage===115)
 const previous=useMemo(()=>stage===115&&observed>0?flowFrame(b,z,p,run.frames[observed-cadence*5]!):null,[b,z,p,stage,run,observed,cadence])
 const last=useScan(b,previous,!signal&&!!previous)
 const frame=useMemo(()=>stage===115&&source&&scan?.states&&scan.initial?{...source,initial:scan.initial,states:scan.states}:source??{
  grid:b.grid,delta:new Float64Array(b.coverage.grid_cols*b.coverage.grid_rows),states:new Uint8Array(),initial:new Uint8Array(),
  removed:0,exported:0,placed:0,hour:0,progress:0},[b,source,stage,scan])
 const observations=useMemo(()=>{
  if(stage!==115||!frame.states.length||(previous&&!last?.states))return null
  let peak:number|null=null,ratePeak:number|null=null,available=0
  const rows=Array.from(frame.states,(state,i)=>{
   const col=i%b.coverage.grid_cols,row=Math.floor(i/b.coverage.grid_cols)
   const current=frame.grid[row]![col]!
   const changeMm=rangeChange(b,i,b.grid[row]![col]!,current,frame.initial[i]!,state)
   const increment=previous&&last?.states?rangeChange(b,i,previous.grid[row]![col]!,current,last.states[i]!,state):null
   const rateMmHr=increment===null?null:increment*3600/cadence
   if(changeMm!==null){available++;if(peak===null||Math.abs(changeMm)>Math.abs(peak))peak=changeMm}
   if(rateMmHr!==null&&(ratePeak===null||Math.abs(rateMmHr)>Math.abs(ratePeak)))ratePeak=rateMmHr
   return {changeMm,rateMmHr,previousState:last?.states?.[i]??null,previousZ:previous&&Number.isFinite(previous.grid[row]![col])?previous.grid[row]![col]:null}
  })
  return {rows,peak,ratePeak,available}
 },[frame,stage,previous,last,b,cadence])
 const timed=[108,109,110,111,115].includes(stage)
 const ready=many?!!study:stage!==115||!!observations
 const total=z.volume*p.density
 const sum=(state:Parcel['state'])=>items.reduce((a,r)=>a+(r.state===state?r.mass:0),0)
 const peak=study?.probability.reduce((a,v)=>Math.max(a,v),0)??0
 const first=run.frames[0]!.items
 function show(s:number){
  const i=[0,0,16,16,150,12,0,150,150,150][s-106]!
  const a=run.frames[i]!.items
  const demo=[...a].sort((u,v)=>s===109?Number(v.state==='flight')-Number(u.state==='flight')||v.hits-u.hits:s===111?Math.abs(v.omega)-Math.abs(u.omega):v.mass-u.mass)[0]!
  go(s);play(false);tick(i);select(demo.id)
 }
 useEffect(()=>{
  if(!playing)return
  if(index>=150){play(false);return}
  const timer=setTimeout(()=>tick(Math.min(150,index+(stage===115?cadence*5:1))),stage===115?900:200)
  return ()=>clearTimeout(timer)
 },[index,playing,stage,cadence])
 function range(k:Exclude<keyof FlowParams,'feedback'>,label:string,min:number,max:number,step:number,unit=''){
  return <label className="pit-slide">{label}<b>{f(p[k],step>=1?0:step>=.1?1:2)} {unit}</b>
   <input type="range" aria-label={label} min={min} max={max} step={step} value={p[k]} onChange={e=>{play(false);set({...p,[k]:+e.target.value})}}/></label>
 }
 const choice=<label>Trayectoria<select aria-label="Trayectoria" value={selected} onChange={e=>select(+e.target.value)}>
 {items.map(r=><option key={r.id} value={r.id}>{tag(r)} · Ø {f(r.d)} m</option>)}</select></label>
 const feedback=<label className="flow-check"><input type="checkbox" checked={p.feedback} onChange={e=>set({...p,feedback:e.target.checked})}/> Contacto con depósitos previos</label>
 const runs=<label>Corridas<select aria-label="Corridas" value={n} onChange={e=>size(+e.target.value)}>{[10,20,50,100].map(k=><option key={k} value={k}>{k}</option>)}</select></label>
 const waiting=<p role="status">{error?'Error en el cálculo.':(batch?.input===input?batch.i:0)+' de '+n+' corridas'} {error&&<button type="button" onClick={()=>repeat(retry+1)}>Reintentar</button>}</p>
 function panel(){
  switch(stage){
   case 106:return <>{metric('Volumen de origen',volume(z.volume),count(z.area)+' m² · '+z.polygon.length+' vértices')}
    {range('count','Trayectorias',12,64,1)}{range('seed','Semilla',1,999,1)}{choice}
    {list({'Nodo de origen':String(item.source),'Volumen representado':volume(item.volume)})}
    <p>Para cambiar el polígono o la base, vuelve a Geometría.</p></>
   case 107:return <>{metric('Partículas equivalentes',count(items.length*item.multiplicity),'Una trayectoria representa '+count(item.multiplicity)+' partículas')}
    {range('size','Escala de diámetro',.4,1,.05,'m')}{range('spread','Exponente de Weibull',1,4,.1)}{choice}
    {list({'Una partícula':f(item.mass/item.multiplicity,1)+' kg','Masa representada':tons(item.mass)})}</>
   case 108:return <>{metric('Masa inicial',tons(total),volume(z.volume)+' de roca compacta')}
    {range('density','Densidad',1500,3500,25,'kg/m³')}
    {list({'En movimiento':tons(sum('flight')),'En reposo':tons(sum('rest')),'Fuera del terreno':tons(sum('out')),'Error de balance':f(Math.abs(total-sum('flight')-sum('rest')-sum('out')),5)+' kg'})}</>
   case 109:return <>{metric('Contactos de '+tag(item),String(item.hits),phase[item.state])}{choice}
    {list({'Cota del centro':f(item.z,1)+' m','Rapidez':f(Math.hypot(item.vx,item.vy,item.vz))+' m/s'})}
    {range('launch','Lanzamiento',1,15,1,'m/s')}{range('restitution','Restitución',0,.8,.01)}{range('friction','Fricción',.15,.8,.01)}<p>Primer impulso, impactos posteriores sobre 1 m/s normal y capturas por depósito.</p></>
   case 110:return <>{metric('Volumen depositado',volume(frame.placed),'Volumen aparente · '+p.swell+' % de esponjamiento')}
    {feedback}{range('swell','Esponjamiento',0,60,1,'%')}
    {list({'Excavación inicial':volume(frame.removed),'En reposo':tons(sum('rest')),'Fuera del terreno':tons(sum('out'))})}
    <p>Un nuevo depósito puede inmovilizar otras partículas en el mismo paso. Desactiva el contacto para comparar.</p></>
   case 111:return <>{metric('Velocidad angular',f(item.omega)+' rad/s',tag(item)+' · '+phase[item.state])}{choice}
    {list({'Ángulo de giro':f(item.angle*180/Math.PI,1)+'°','Inercia individual':f(item.inertia,3)+' kg·m²','Energía de rotación':f(.5*item.inertia*item.omega**2,2)+' J'})}
    <p>Giro sobre el eje transversal de una partícula representativa.</p></>
   case 112:return <>{metric('Diámetro equivalente',f(item.d,3)+' m','Elipsoide de volumen constante')}{choice}
    {range('elongation','Alargamiento',1,2.5,.1)}
    {list({'Semieje a':f(item.a,3)+' m','Semieje b':f(item.b,3)+' m','Semieje c':f(item.c,3)+' m'})}</>
   case 113:return <>{runs}{study?<>{metric('Alcance P90',f(study.p90,1)+' m','Máximo horizontal muestreado por ensayo')}
    {list({'Mediana P50':f(study.p50,1)+' m','Semillas':p.seed+' a '+(p.seed+n-1),'Mayor alcance':f(Math.max(...study.reaches),1)+' m'})}</>:waiting}
    {range('seed','Primera semilla',1,999,1)}
    <p>Se varía la semilla del lote y se mantienen las propiedades. Una salida del terreno limita el recorrido observado.</p></>
   case 114:return <>{runs}{study?<>{metric('Frecuencia máxima',f(peak*100,1)+' %',n+' ensayos · 30 s por ensayo')}
    {list({'Nodos visitados':count(study.counts.filter(v=>v>0).length),'Frecuencia ≥ 50 %':count(study.probability.filter(v=>v>=.5).length)})}</>:waiting}
    <p>Porcentaje de ensayos con presencia después del primer contacto, incluso durante rebotes. Cada ensayo cuenta una vez por nodo.</p></>
   default:{
    const states=frame.states
    const changes=(a:number,d:number)=>count(states.reduce((v,s,i)=>v+Number(frame.initial[i]===a&&s===d),0))
    return <><label>Cadencia<select aria-label="Cadencia" value={cadence} onChange={e=>rate(+e.target.value)}>{[1,2,5].map(k=><option key={k} value={k}>{k} s</option>)}</select></label>
     {ready?<>{metric('Nodos visibles',count(states.filter(v=>v===5).length),'Último barrido a los '+sample.time+' s')}
     {list({'Visibles antes del evento':count(frame.initial.filter(v=>v===5).length),'Pasan a sombra':changes(5,4),'Recuperan visibilidad':changes(4,5),'Con rango comparable':count(observations?.available??0),'Mayor |Δr|':observations?.peak==null?'—':count(Math.abs(observations.peak))+' mm','Mayor |tasa|':observations?.ratePeak==null?'—':count(Math.abs(observations.ratePeak))+' mm/hr'})}</>:<p role="status">{scan?.error||last?.error?'Error de visibilidad. Cambia el instante.':'Calculando barrido…'}</p>}
     <p>Rango a la superficie en cada nodo fijo. Cambio desde el preevento y tasa entre barridos. Sin fase ni seguimiento de rocas.</p></>
   }
  }
 }
 function download(){
  const meta={stage,...p,time,acquired:sample.time,selected,volumeSource:z.volume}
  let rows:object[]
  if(stage===113&&study)rows=study.reaches.map((reach,i)=>({...meta,seed:study.seeds[i],n,reach,p50:study.p50,p90:study.p90}))
  else if([110,114,115].includes(stage))rows=Array.from(frame.delta,(delta,i)=>{
   const col=i%b.coverage.grid_cols,row=Math.floor(i/b.coverage.grid_cols)
   const v=b.grid[row]![col]!,valid=Number.isFinite(v)
   const common={...meta,i,x:b.bounds.min_x+col*b.resolution,y:b.bounds.min_y+row*b.resolution,z:valid?v:null}
   return stage===114?{...common,n,countVisited:valid?study!.counts[i]:null,frequency:valid?study!.probability[i]:null}:
   {...common,delta:valid?delta:null,current:valid?frame.grid[row]![col]:null,initial:frame.initial[i]??null,state:frame.states[i]??null,cadence,...observations?.rows[i]}
  })
  else rows=items.map(r=>({...meta,...r,originX:first[r.id]!.x,originY:first[r.id]!.y,particleMass:r.mass/r.multiplicity}))
  csvV(save,'S'+stage,rows)
 }
 const three=[106,109,110,114,115].includes(stage)
 useEffect(()=>{if(signal)play(false)},[signal])
 if(signal)return <Suspense fallback={<p>Cargando señal…</p>}><EchoLab {...{b,z,p,run,save}}/></Suspense>
 return <>
 <nav className="bench-nav rf-nav pit-nav flow-tabs" aria-label="Fragmentos en el rajo">{tabs.map((t,i)=>
  <button key={t} type="button" aria-pressed={stage===106+i} onClick={()=>show(106+i)}>{t}</button>)}</nav>
 <div className="bench-layout"><div className="bench-main">
 <div className="rf-bar"><b>{stage}　/　{titles[stage-106]}</b><span>{p.count} trayectorias · Semilla {p.seed}</span></div>
 {!ready?<div className="bench-canvas flow-pending">{many?'Muestreo Monte Carlo':'Visibilidad radar'}</div>:three?
 <Suspense fallback={<p>Cargando terreno…</p>}><Scene {...{b,c,stage:stage===115?84:stage,frame,zone:z,edit:false,points:[],onPoint:()=>{}}}
 flow={stage===115?undefined:{items,selected,trail:run.frames.slice(0,index+1).map(x=>x.items[selected]!),probability:study?.probability}}/></Suspense>:
 <FlowPlot {...{stage,p,run,index,selected,study}}/>}
 {timed&&<div className="slide-clock"><button type="button" onClick={()=>{if(index===150)tick(0);play(!playing)}}>{playing?'Pausa':'Reproducir'}</button>
 <input type="range" min="0" max="150" aria-label="Instante" value={index} onChange={e=>{play(false);tick(+e.target.value)}}/><output>{f(time,1)} / 30 s</output></div>}
 <div className="bench-line"><span>Malla {b.resolution} m · {count(z.volume)} m³</span><span>{p.feedback?'Depósito activo':'Terreno fijo'} · {p.density} kg/m³</span></div>
 </div><aside className="bench-side"><h3>{titles[stage-106]}</h3>{panel()}
 <button type="button" className="bench-export" disabled={!ready||playing} onClick={download}>Exportar CSV</button>
 </aside></div>
 <footer>Escenario sintético · Una trayectoria representa varias partículas. Sin interacción directa entre trayectorias ni uso operacional.</footer></>
}
