import {lazy,Suspense,useEffect,useMemo,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {DEFAULT_MATERIAL} from './slide'
import type {Bench} from './bench'
import {zone,PIT_DEFAULT,type Settings,type XY} from './pitBlock'
import {advance,request,demoPit,records,preset,encodePit,decodePit,type PitFrame} from './pitChange'
import {csvV,fmtV as f,type SaveFile} from './VoightView'
import './PitLab.css'

const Flow=lazy(()=>import('./FlowLab'))
const Dynamics=lazy(()=>import('./SlideLab'))
const Scene=lazy(()=>import('./PitScene').then(m=>({default:m.PitScene})))
const views=[
 ['Zona','Selección sobre el rajo'],['Talud','Geometría local'],['Juntas','Orientación de las juntas'],
 ['Bloque','Delimitación irregular'],['Volumen','Integración por columnas'],
 ['Cinemática','Filtros cinemáticos'],['Base','Superficie de falla'],
 ['Evolución','Transferencia progresiva'],['Radar','Visibilidad en el rajo'],['Reconstrucción','Balance del escenario']
] as const
const kinds={planar:'Planar',wedge:'Cuña',topple:'Volcamiento'}
const shapes={plane:'Plano J1',bowl:'Paraboloide',wedge:'Cuña J1 y J2'}
const degrees=(v:number|null)=>v===null?'—':f(v,1)+'°'
const count=(v:number)=>v.toLocaleString('es-CL',{maximumFractionDigits:0})
const volume=(v:number)=>count(v)+' m³'
const metric=(label:string,value:string,note:string)=><div className="rf-metric">{label}<strong>{value}</strong><span>{note}</span></div>
const list=(o:Record<string,string>)=><dl>{Object.entries(o).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
type Props={terrain?:Bench,save:SaveFile}
type Scan={source:PitFrame,initial?:Uint8Array,states?:Uint8Array,error?:boolean}
export function useScan(b:Bench,source:PitFrame|null,enabled:boolean){
 const [scan,set]=useState<Scan>()
 useEffect(()=>{
  if(!enabled||!source)return
  let worker:Worker|undefined
  let alive=true
  const fail=()=>{worker?.terminate();if(alive)set({source,error:true})}
  const timer=setTimeout(()=>{
   try{
    const job=new Worker(new URL('../workers/losWorker.ts',import.meta.url),{type:'module'})
    worker=job
    let initial:Uint8Array|undefined
    job.onerror=fail
    job.onmessage=({data})=>{
     if(!alive)return
     const states=data.cell_states
     if(data.error||!(states instanceof Uint8Array)||states.length!==source.delta.length)return fail()
     if(!initial){initial=states;job.postMessage(request(b,source.grid));return}
     set({source,initial,states})
     job.terminate()
    }
    job.postMessage(request(b,b.grid))
   }catch{fail()}
  },130)
  return ()=>{alive=false;clearTimeout(timer);worker?.terminate()}
 },[b,source,enabled])
 return enabled&&scan?.source===source?scan:undefined
}

export function PitLab({terrain,save}:Props){
 const ref=useRef<HTMLDialogElement>(null)
 const [opened,open]=useState(false)
 return <><button type="button" className="btn-compact primary pit-open" onClick={()=>{open(true);ref.current?.showModal()}}>Falla en rajo 3D</button>
 {createPortal(<dialog className="bench-dialog rf-dialog pit-dialog" ref={ref} aria-label="Falla en rajo 3D" onClose={()=>open(false)}>
 {opened&&<Lab terrain={terrain} save={save} close={()=>ref.current?.close()}/>}</dialog>,document.body)}</>
}
function Lab({terrain,save,close}:Props&{close:()=>void}){
 const demo=useMemo(demoPit,[])
 const [active,set]=useState(false)
 const b=active&&terrain?terrain:demo
 return <>
 <header className="bench-head"><div><small>GEOLAB　/　ESTRUCTURAS</small><h2>Falla en rajo 3D</h2></div>
 <select aria-label="Rajo del ensayo" value={b===demo?'demo':'active'} onChange={e=>set(e.target.value==='active')}>
 <option value="demo">Rajo de ejemplo</option><option value="active" disabled={!terrain}>Rajo activo · primer radar</option></select>
 <button type="button" onClick={close}>Cerrar</button></header>
 <Study key={b===demo?'demo':'active'} b={b} save={save} demo={b===demo}/>
 </>
}
function Study({b,save,demo}:{b:Bench,save:SaveFile,demo:boolean}){
 const [material,update]=useState(DEFAULT_MATERIAL)
 const [dynamic,toggle]=useState<'geometry'|'slide'|'flow'|'echo'>('geometry')
 const [stage,go]=useState(76),[c,set]=useState<Settings>(PIT_DEFAULT)
 const [points,draw]=useState<XY[]>([]),[edit,arm]=useState(false)
 const [vertices,select]=useState(()=>preset(b,'N'))
 const [hour,clock]=useState(0),[runout,distance]=useState(100)
 const [message,notify]=useState('')
 const file=useRef<HTMLInputElement>(null)
 const result=useMemo(()=>{try{return zone(b,vertices,c)}catch{return null}},[b,c,vertices])
 const source=useMemo(()=>result?advance(b,result,hour,runout):null,[b,result,hour,runout])
 const presets=<div className="bench-chips">{(['N','E','W'] as const).map((side,i)=><button type="button" key={side} onClick={()=>{select(preset(b,side));arm(false);draw([]);notify('')}}>{['Norte','Este','Oeste'][i]}</button>)}</div>
 return <>
 <div className="study-switch"><button type="button" aria-pressed={dynamic==='geometry'} onClick={()=>toggle('geometry')}>Geometría</button>
 <button type="button" disabled={!result||!result.volume||edit} aria-pressed={dynamic==='slide'} onClick={()=>toggle('slide')}>Dinámica de bloques</button>
 <button type="button" disabled={!result||!result.volume||edit} aria-pressed={dynamic==='flow'} onClick={()=>toggle('flow')}>Fragmentos en rajo</button>
 <button type="button" disabled={!result||!result.volume||edit} aria-pressed={dynamic==='echo'} onClick={()=>toggle('echo')}>Señal radar</button>
 <span>{dynamic==='echo'?'116 – 125':dynamic==='flow'?'106 – 115':dynamic==='slide'?'86 – 95':'76 – 85'}　/　{vertices.length} puntos</span></div>
 {(dynamic==='flow'||dynamic==='echo')&&result?<Suspense fallback={<p>Cargando trayectorias…</p>}><Flow signal={dynamic==='echo'} {...{b,c,save}} z={result} density={material.density} swell={material.swell}/></Suspense>:dynamic==='slide'&&result?<Suspense fallback={<p>Cargando dinámica…</p>}><Dynamics {...{b,c,save}} m={material} set={update} onSettings={set} z={result}/></Suspense>:<>
 <nav className="bench-nav rf-nav pit-nav" aria-label="Análisis del rajo">{views.map(([name],i)=><button type="button" key={name} aria-pressed={stage===76+i} onClick={()=>{go(76+i);arm(false);draw([]);notify('');clock(i<7?0:i===7?18:24)}}>{name}</button>)}</nav>
 {!result||!source?<div>Esta zona no tiene suficientes nodos válidos. Elige otro sector.{presets}</div>:<Analysis {...{b,save,demo,stage,c,set,points,draw,edit,arm,vertices,select,hour,clock,runout,distance,message,notify,file,presets}} z={result} source={source}/>}</>}
 </>
}
type Setter<T>=(x:T)=>void
type Panel={b:Bench,save:SaveFile,demo:boolean,stage:number,c:Settings,set:Setter<Settings>,points:XY[],draw:Setter<XY[]>,edit:boolean,arm:Setter<boolean>,vertices:XY[],select:Setter<XY[]>,hour:number,clock:Setter<number>,runout:number,distance:Setter<number>,message:string,notify:Setter<string>,file:React.RefObject<HTMLInputElement|null>,presets:React.ReactNode,z:ReturnType<typeof zone>,source:PitFrame}
function Analysis({b,save,demo,stage,c,set,points,draw,edit,arm,vertices,select,hour,clock,runout,distance,message,notify,file,presets,z,source}:Panel){
 const scan=useScan(b,source,stage>=84)
 const ready=stage<84||!!scan?.states
 const frame=useMemo(()=>scan?.states&&scan.initial?{...source,initial:scan.initial,states:scan.states}:source,[scan,source])
 const face=z.face
 const occupied=z.cells.filter(p=>p.thickness>0)
 const peak=z.cells.reduce((v,p)=>Math.max(v,p.thickness),0)
 const first=frame.initial.reduce((n,v)=>n+Number(v===5),0)
 const visible=frame.states.reduce((n,v)=>n+Number(v===5),0)
 const gained=frame.states.reduce((n,v,i)=>n+Number(v===5&&frame.initial[i]===4),0)
 const lost=frame.states.reduce((n,v,i)=>n+Number(v===4&&frame.initial[i]===5),0)
 const unknown=frame.states.reduce((n,v)=>n+Number(v<4),0)
 const range=(name:string,value:number,min:number,max:number,unit:string,change:Setter<number>)=>
  <label className="pit-slide">{name}<b>{value} {unit}</b><input aria-label={name} type="range" min={min} max={max} value={value} onChange={e=>change(+e.target.value)}/></label>
 const joints=(['j1','j2'] as const).map(k=><div key={k} className="pit-joint">
 {range('Rumbo '+k.toUpperCase(),c[k].strike,0,355,'°',strike=>set({...c,[k]:{...c[k],strike}}))}
 {range('Manteo '+k.toUpperCase(),c[k].dip,10,80,'°',dip=>set({...c,[k]:{...c[k],dip}}))}</div>)
 const base=<><label>Tipo de base<select aria-label="Tipo de base" value={c.shape} onChange={e=>set({...c,shape:e.target.value as Settings['shape']})}>
 {Object.entries(shapes).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
 {range('Profundidad bajo el ajuste',c.depth,5,40,'m',depth=>set({...c,depth}))}</>
 const status=!ready&&<p role="status">{scan?.error?'No se pudo calcular la visual. Cambia el instante para reintentar.':'Calculando visibilidad…'}</p>
 async function restore(input:File){
  try{
   const restored=decodePit(b,await input.text())
   zone(b,restored.vertices,restored.settings)
   select(restored.vertices);set(restored.settings);distance(restored.runout);clock(restored.hour)
   notify('Escenario restaurado. Se recalcula la cobertura.')
  }catch{notify('No se pudo restaurar. Revisa el archivo, el terreno y el radar.')}
 }
 function apply(){
  try{const next=zone(b,points,c);select(next.polygon);draw([]);arm(false);notify('')}
  catch{notify('Usa al menos tres puntos separados que encierren nodos válidos.')}
 }
 function analysis(){
  switch(stage){
   case 76:return <>
    {metric('Área por centros de celda',count(z.area)+' m²',count(z.cells.length)+' nodos · '+z.polygon.length+' vértices')}
    {presets}
    {edit?<><p>Marca puntos en la malla. Se usará su envolvente convexa. Las métricas conservan la última zona aplicada.</p>
    <b>{points.length} de 32 puntos</b><div className="bench-chips">
    <button type="button" onClick={()=>draw(points.slice(0,-1))}>Deshacer</button>
    <button type="button" disabled={points.length<3} onClick={apply}>Aplicar zona</button>
    <button type="button" onClick={()=>{arm(false);draw([]);notify('')}}>Cancelar</button></div></>:<>
    <button type="button" onClick={()=>{arm(true);draw([]);notify('')}}>Dibujar polígono</button>
    <p>{demo?'Para usar el rajo activo, carga terreno sintético y selecciona una cobertura individual en el simulador.':'Se usa la posición del primer radar seleccionado.'}</p></>}</>
   case 77:return <>
    {metric('Pendiente del plano local',degrees(face.slope),'Descenso hacia '+degrees(face.aspect))}
    {list({'Este del centro':f(face.x)+' m','Norte del centro':f(face.y)+' m','Cota media':f(face.z)+' m','Error RMS vertical':f(face.rmse)+' m'})}
    <p>Ajuste por mínimos cuadrados sobre los nodos válidos del polígono. Una pendiente nula carece de dirección de descenso.</p></>
   case 78:return <>
    {metric('Dirección de manteo',degrees((c.j1.strike+90)%360)+' / '+degrees((c.j2.strike+90)%360),'J1 y J2 · Regla de la mano derecha')}
    {joints}<p>Rumbo horario desde el norte. Los planos pasan por el centro del ajuste a {f(face.z-c.depth)} m de cota.</p></>
   case 79:return <>
    {metric('Huella con espesor positivo',count(occupied.length*b.resolution**2)+' m²',count(occupied.length)+' de '+count(z.cells.length)+' columnas')}
    {base}<p>El límite se obtiene donde el terreno supera la superficie de base. Los huecos del terreno quedan excluidos.</p></>
   case 80:return <>
    {metric('Volumen del bloque',volume(z.volume),shapes[c.shape])}
    {list({'Espesor máximo':f(peak)+' m','Media en la huella':occupied.length?f(z.volume/(occupied.length*b.resolution**2))+' m':'—','Área por columna':f(b.resolution**2)+' m²'})}
    {base}</>
   case 81:return <>
    {metric('Mecanismos compatibles',z.checks.filter(x=>x.ok).length+' de 3','Filtro geométrico · Talud '+degrees(face.slope))}
    <table><thead><tr><th>Modo</th><th>Azimut</th><th>Ángulo</th><th>Pasa</th></tr></thead><tbody>
    {z.checks.map(x=><tr key={x.kind}><td>{kinds[x.kind]}</td><td>{degrees(x.trend)}</td><td>{degrees(x.plunge)}</td><td>{x.trend===null?'—':x.ok?'Sí':'No'}</td></tr>)}</tbody></table>
    {range('Fricción',c.friction,10,40,'°',friction=>set({...c,friction}))}
    <p>Planar y volcamiento usan J1. Cuña usa la intersección descendente. Ajusta los planos en Juntas. No estima probabilidad de falla.</p></>
   case 82:return <>
    {metric('Cota del pivote',f(face.z-c.depth)+' m',shapes[c.shape]+' · '+volume(z.volume))}
    {base}<p>El plano sigue J1. La cuña usa el plano más alto entre J1 y J2. El paraboloide sigue el ajuste local.</p></>
   case 83:return <>
    {metric('Volumen movilizado',volume(frame.removed),f(frame.progress*100,1)+' % del volumen inicial')}
    {list({'Depositado':volume(frame.placed),'Fuera o sin datos':volume(frame.exported),'Dirección de transporte':face.slope===0?'Norte por convenio':degrees(face.aspect)})}
    <p>La extracción aumenta con el cuadrado del tiempo. El material se reparte entre los nodos vecinos del destino.</p></>
   case 84:return <>
    {metric('Nodos visibles',ready?count(visible):'—','Visual geométrica 360° · '+count(frame.delta.length)+' nodos')}
    {status}{ready&&list({'Visibles al inicio':count(first),'Sombra a visible':count(gained),'Visible a sombra':count(lost),'Sin clasificación LOS':count(unknown)})}
    <p>Radar ENU ({b.radar.map(x=>f(x,0)).join(', ')}) m. La comparación usa la misma posición en ambas mallas y omite los límites del equipo.</p></>
   default:return <>
    {metric('Volumen transferido',volume(frame.removed),shapes[c.shape]+' · '+hour+' h')}
    {status}{list({'Depositado':volume(frame.placed),'Fuera o sin datos':volume(frame.exported),'Cambio de visibles':ready?String(visible-first):'—'})}
    <div className="bench-chips"><button type="button" onClick={()=>save('Rajo85.json',new Blob([encodePit(b,{settings:c,vertices,hour,runout})],{type:'application/json'}))}>Guardar ensayo</button>
    <button type="button" onClick={()=>file.current?.click()}>Restaurar</button></div>
    <input hidden ref={file} type="file" accept=".json" aria-label="Receta JSON" onChange={e=>{const input=e.target.files?.[0];e.target.value='';if(input)void restore(input)}}/>
    <p>El archivo JSON guarda el terreno, la zona y los parámetros. Requiere la misma malla y posición del radar.</p></>
  }
 }
 return <><div className="bench-layout"><div className="bench-main">
 <div className="rf-bar"><b>{demo?'Rajo sintético':'Malla activa'} · {b.resolution} m</b><span>{b.coverage.grid_cols} × {b.coverage.grid_rows} nodos</span></div>
 <Suspense fallback={<p>Cargando malla…</p>}><Scene {...{b,stage,c,frame,edit,points}} zone={z} onPoint={p=>{if(edit&&points.length<32){draw([...points,p]);notify('')}}}/></Suspense>
 {stage>=83?<div className="pit-time">
 {range('Tiempo',hour,0,24,'h',clock)}
 <label>Recorrido<select aria-label="Recorrido" value={runout} onChange={e=>distance(+e.target.value)}>{[60,100,140].map(x=><option key={x} value={x}>{x} m</option>)}</select></label></div>:
 <div className="bench-line"><span>{shapes[c.shape]} · {c.depth} m bajo el ajuste</span><span>J1 {c.j1.strike}° / {c.j1.dip}°　J2 {c.j2.strike}° / {c.j2.dip}°</span></div>}
 </div><aside className="bench-side"><h3>{views[stage-76]![1]}</h3>
 {analysis()}{message&&<p role="status">{message}</p>}
 <button type="button" className="bench-export" disabled={!ready||edit} onClick={()=>csvV(save,'S'+stage,records(stage,b,z,c,frame,runout))}>Exportar CSV</button>
 </aside></div>
 <footer>Ensayo sintético · La zona y los ajustes se conservan al cambiar de vista. Cada etapa abre un instante de ejemplo. Sin uso operacional.</footer></>
}
