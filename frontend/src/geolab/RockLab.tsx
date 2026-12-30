import {lazy,Suspense,useEffect,useMemo,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {csvV,fmtV as f,type SaveFile} from './VoightView'
import {useScan} from './PitLab'
import {PIT_DEFAULT,zone} from './pitBlock'
import {scanTime} from './debris'
import {runRocks,ROCK_DEFAULT,type Params,type Rock,type Run} from './rocks'
import {rockBench} from './rockTerrain'
import {deposit} from './rockMap'
import {RockChart} from './RockChart'
import './RockLab.css'
const Scene=lazy(()=>import('./PitScene').then(m=>({default:m.PitScene})))
const tabs=['Tamaños','Fragmentos','Vuelo','Impactos','Rebote','Contacto','Choques','Bermas','Depósito','Radar']
const titles=['Granulometría sintética','Fragmentos individuales','Trayectoria balística','Impactos con el terreno','Restitución normal','Rodadura y deslizamiento','Choques entre fragmentos','Retención en bermas','Acumulación sobre la malla','Visibilidad del radar']
const names={waiting:'En espera',flight:'En vuelo',slide:'Deslizamiento',roll:'Rodadura',rest:'Detenido',out:'Fuera de malla'}
const metric=(name:string,value:string,note:string)=><div className="rf-metric">{name}<strong>{value}</strong><span>{note}</span></div>
const list=(o:Record<string,string>)=><dl>{Object.entries(o).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
const speed=(r:Rock)=>Math.hypot(r.vx,r.vy,r.vz)
const mass=(rocks:Rock[])=>rocks.reduce((a,r)=>a+r.mass,0)
const number=(r:Rock)=>'#'+String(r.id+1).padStart(2,'0')
function example(run:Run,stage:number){
 const index=[0,0,17,30,38,55,65,200,200,200][stage-96]!
 const frame=run.frames[index]!
 const recent=run.hits.filter(h=>h.time<=frame.time&&(stage===102?h.other!==null:h.other===null))
 const hit=stage===100?recent.filter(h=>h.after>0&&!recent.some(a=>a.id===h.id&&a.time>h.time))
  .sort((a,b)=>b.after-a.after)[0]:recent.pop()
 const r=[...frame.rocks].sort((a,b)=>b.x-a.x).find(r=>stage===98?r.state==='flight':stage===101?r.state==='roll':
  stage===103?r.state==='rest'&&(r.place==='B1'||r.place==='B2'):stage>=104?r.state==='rest':r.id===hit?.id)
 return {index,id:stage<98?0:r?.id??0}
}
export function RockLab({save}:{save:SaveFile}){
 const dialog=useRef<HTMLDialogElement>(null)
 const [open,set]=useState(false)
 return <><button type="button" className="btn-compact primary rock-open" onClick={()=>{set(true);dialog.current?.showModal()}}>Caída de rocas</button>
 {createPortal(<dialog ref={dialog} onClose={()=>set(false)} aria-label="Caída de rocas" className="bench-dialog rf-dialog pit-dialog rock-dialog">
 {open&&<Lab save={save} close={()=>dialog.current?.close()}/>}</dialog>,document.body)}</>
}
function Lab({save,close}:{save:SaveFile,close:()=>void}){
 const [p,set]=useState<Params>(ROCK_DEFAULT),[stage,go]=useState(96),[index,tick]=useState(0),[id,select]=useState(0)
 const [swell,expand]=useState(25),[cadence,rate]=useState(2),[playing,play]=useState(false)
 const run=useMemo(()=>runRocks(p),[p])
 const selected=Math.min(id,p.count-1)
 const b=useMemo(()=>rockBench(p.width),[p.width])
 const z=useMemo(()=>zone(b,[[10,8],[55,8],[55,32],[10,32]],PIT_DEFAULT),[b])
 const time=run.frames[index]!.time
 const sample=run.frames[stage===105?scanTime(time,cadence)*10:index]!
 const {rocks}=sample
 const source=useMemo(()=>stage>=104?deposit(b,sample,swell):null,[b,stage,sample,swell])
 const scan=useScan(b,source,stage===105)
 const frame=useMemo(()=>stage===104?source:source&&scan?.states&&scan.initial?{...source,states:scan.states,initial:scan.initial}:null,[source,stage,scan])
 const r=rocks[selected]!
 const total=mass(rocks)
 const resting=rocks.filter(a=>a.state==='rest')
 const captured=resting.filter(a=>a.place==='B1'||a.place==='B2')
 const events=run.hits.filter(h=>h.time<=sample.time)
 const pairs=events.filter(h=>h.other!==null),hits=events.filter(h=>h.other===null)
 const contact=hits.filter(h=>h.id===selected).pop()
 const pair=pairs.filter(h=>h.id===selected||h.other===selected).pop()
 const sorted=[...rocks].sort((a,b)=>a.d-b.d)
 function percentile(q:number){
  let n=0
  for(const a of sorted){n+=a.mass;if(n>=total*q)return a.d}
  return sorted[sorted.length-1]!.d
 }
 function show(n:number){
  const e=example(run,n)
  play(false);go(n);tick(e.index);select(e.id)
 }
 useEffect(()=>{
  if(!playing)return
  if(index>=200){play(false);return}
  const step=stage===105?cadence*10:1
  const timer=setTimeout(()=>tick(Math.min(200,index+step)),stage===105?850:100)
  return ()=>clearTimeout(timer)
 },[index,playing,stage,cadence])
 function range(key:Exclude<keyof Params,'pairs'>,label:string,min:number,max:number,step:number,unit=''){
  return <label className="pit-slide">{label}<b>{f(p[key],step===1?0:step>=0.1?1:2)} {unit}</b>
  <input type="range" aria-label={label} min={min} max={max} step={step} value={p[key]} onChange={e=>{play(false);set({...p,[key]:+e.target.value})}}/></label>
 }
 const choice=<label>Fragmento<select aria-label="Fragmento" value={selected} onChange={e=>select(+e.target.value)}>
 {rocks.map(a=><option key={a.id} value={a.id}>{number(a)} · {f(a.d,2)} m</option>)}</select></label>
 const width=range('width','Ancho de berma',3,10,1,'m')
 const restitution=range('restitution','Restitución',0,.8,.01)
 const motion=list({'En rodadura':String(rocks.filter(a=>a.state==='roll').length),'En deslizamiento':String(rocks.filter(a=>a.state==='slide').length),'Detenidos':String(resting.length)})
 function panel(){
  switch(stage){
   case 96:return <>{metric('D50 por masa',f(percentile(.5))+' m',p.count+' esferas · '+f(total/1000,2)+' t')}
    {list({'D10':f(percentile(.1))+' m','D90':f(percentile(.9))+' m'})}
    {range('size','Diámetro característico',.4,1,.05,'m')}{range('spread','Exponente de Weibull',1,4,.1)}
    {range('count','Cantidad',12,48,1)}
    <p>El muestreo es por número. La curva acumulada pondera cada diámetro por su masa.</p></>
   case 97:return <>{metric('Masa de '+number(r),f(r.mass,1)+' kg','Diámetro de '+f(r.d)+' m')}{choice}
    {list({'Masa del lote':f(total/1000,2)+' t','Volumen sólido':f(total/p.density)+' m³'})}
    {range('seed','Semilla',1,999,1)}{range('density','Densidad',1500,3500,25,'kg/m³')}</>
   case 98:return <>{metric('Rapidez de '+number(r),r.state==='waiting'||r.state==='out'?'—':speedText(speed(r)),names[r.state])}{choice}
    {list({'Este':f(r.x)+' m','Norte':f(r.y)+' m','Cota del centro':f(r.z)+' m','Velocidad vertical':r.state==='waiting'||r.state==='out'?'—':speedText(r.vz)})}
    {range('launch','Escala inicial en X',1,10,.5,'m/s')}</>
   case 99:return <>{metric('Impactos con el terreno',String(hits.length),new Set(hits.map(h=>h.id)).size+' fragmentos con contacto')}{choice}
    {contact?list({'Último contacto':f(contact.time,3)+' s','Este':f(contact.x)+' m','Norte':f(contact.y)+' m','Cota registrada':f(contact.z)+' m'}):<p>Sin impactos registrados para esta esfera.</p>}{width}</>
   case 100:return <>{metric('Rapidez normal de salida',contact?speedText(contact.after):'—',contact?'Último impacto de '+number(r):'Sin impacto registrado')}{choice}
    {contact&&list({'Entrada normal':speedText(contact.before),'Tiempo':f(contact.time,3)+' s'})}{restitution}
    <p>El coeficiente actúa sobre la componente normal al contacto.</p></>
   case 101:return <>{metric('Estado de '+number(r),names[r.state],r.state==='waiting'||r.state==='out'?'—':speedText(speed(r)))}{choice}{motion}
    {range('friction','Fricción de deslizamiento',.1,.8,.01)}{range('rolling','Resistencia a rodar',.05,.4,.01)}</>
   case 102:return <>{metric('Choques entre esferas',String(pairs.length),'Hasta '+f(time,1)+' s')}{choice}
    {pair?list({'Último par':number(rocks[pair.id]!)+' / '+number(rocks[pair.other!]!),'Entrada relativa':speedText(pair.before),'Salida relativa':speedText(pair.after)}):<p>Sin choques para la esfera seleccionada.</p>}
    <label className="rock-check"><input type="checkbox" checked={p.pairs} onChange={e=>set({...p,pairs:e.target.checked})}/> Activar choques</label>{restitution}</>
   case 103:return <>{metric('Masa retenida en bermas',f(mass(captured)/total*100,1)+' %',captured.length+' de '+p.count+' fragmentos del lote')}
    {list({'Berma 1':ton(captured.filter(a=>a.place==='B1')),'Berma 2':ton(captured.filter(a=>a.place==='B2')),'Piso':ton(resting.filter(a=>a.place==='floor')),'Fuera de malla':ton(rocks.filter(a=>a.state==='out')),'Otros detenidos':ton(resting.filter(a=>a.place==='other')),'En espera':ton(rocks.filter(a=>a.state==='waiting')),'En movimiento':ton(rocks.filter(a=>!['rest','out','waiting'].includes(a.state)))})}{width}
    <p>Solo se cuentan las esferas detenidas sobre cada berma en este instante.</p></>
   case 104:return <>{metric('Depósito aparente',f(frame!.placed)+' m³',resting.length+' esferas detenidas')}
    {list({'Masa detenida':ton(resting),'Volumen sólido':f(mass(resting)/p.density)+' m³','Alza máxima':f(Math.max(...frame!.delta),3)+' m','Fuera del DEM':f(frame!.exported,3)+' m³'})}
    <label className="pit-slide">Esponjamiento<b>{swell} %</b><input type="range" aria-label="Esponjamiento" value={swell} min={0} max={60} onChange={e=>expand(+e.target.value)}/></label>
    {choice}<p>El depósito actualiza el relieve para el radar. Las trayectorias usan el terreno inicial.</p></>
   default:{
    const n=(a:number,b?:number)=>String(frame?.states.reduce((v,s,i)=>v+Number(s===a&&(b===undefined||frame.initial[i]===b)),0)??'—')
    return <>{metric('Nodos visibles',n(5),'Barrido a los '+sample.time+' s · 4.141 nodos')}
     {frame?list({'Visibles al inicio':String(frame.initial.filter(v=>v===5).length),'Pasan a sombra':n(4,5),'Recuperan visual':n(5,4),'Depósito':f(frame.placed)+' m³'}):<p role="status">{scan?.error?'Error de barrido. Cambia el instante.':'Calculando visibilidad…'}</p>}
     <label>Cadencia<select aria-label="Cadencia" value={cadence} onChange={e=>rate(+e.target.value)}>{[1,2,5].map(v=><option key={v} value={v}>{v} s</option>)}</select></label>
     <p>Radar fijo en ENU (90, 20, 2) m. Visual geométrica 360° sobre el último depósito observado.</p></>
   }
  }
 }
 function download(){
  const meta={stage,time,acquired:sample.time,...p,swell,cadence,selected}
  const rows=frame?Array.from(frame.delta,(delta,i)=>{
   const x=i%101,y=Math.floor(i/101)
   return {...meta,x,y,z:b.grid[y]![x],delta,current:frame.grid[y]![x],initial:frame.initial[i]??null,state:frame.states[i]??null}
  }):rocks.map(a=>({...meta,...a,vx:a.state==='waiting'?null:a.vx,vy:a.state==='waiting'?null:a.vy,vz:a.state==='waiting'?null:a.vz}))
  csvV(save,'S'+stage,rows)
 }
 return <>
 <header className="bench-head"><div><small>GEOLAB　/　BANCO SINTÉTICO</small><h2>Caída de rocas</h2></div>
 <button type="button" onClick={()=>{play(false);set(ROCK_DEFAULT);expand(25);rate(2);go(96);tick(0);select(0)}}>Reiniciar</button><button type="button" onClick={close}>Cerrar</button></header>
 <nav className="bench-nav rf-nav pit-nav rock-tabs" aria-label="Análisis de fragmentos">{tabs.map((v,i)=><button key={v} type="button" aria-pressed={stage===96+i} onClick={()=>show(96+i)}>{v}</button>)}</nav>
 <div className="bench-layout"><div className="bench-main">
 <div className="rf-bar"><b>{stage}　/　{titles[stage-96]}</b><span>Semilla {p.seed} · {p.count} esferas</span></div>
 {stage<104?<RockChart {...{p,run,index,stage,selected}}/>:<Suspense fallback={<p>Preparando visor…</p>}>
 {frame?<Scene b={b} c={PIT_DEFAULT} zone={z} stage={stage===104?83:84} edit={false} points={[]} onPoint={()=>{}} frame={frame}
 fragments={stage===105?[]:rocks.filter(a=>a.state!=='rest'&&a.state!=='waiting'&&a.state!=='out').map(a=>({...a,selected:a.id===selected}))}
 path={stage===104?run.frames.slice(0,index+1).map(s=>s.rocks[selected]!).filter(a=>a.state!=='waiting'&&a.state!=='out'):undefined}/>:<div className="bench-canvas"/>}
 </Suspense>}
 {stage>=98&&<div className="slide-clock"><button type="button" onClick={()=>{if(index===200)tick(0);play(!playing)}}>{playing?'Pausa':'Reproducir'}</button>
 <input aria-label="Instante" type="range" min={0} max={200} value={index} onChange={e=>{play(false);tick(+e.target.value)}}/><output>{f(time,1)} / 20 s</output></div>}
 <div className="bench-line"><span>3 bancos de 12 m · bermas de {p.width} m</span><span>{ton(rocks)} · {p.density} kg/m³</span></div>
 </div><aside className="bench-side"><h3>{titles[stage-96]}</h3>{panel()}
 <button className="bench-export" type="button" disabled={stage===105&&!frame} onClick={download}>Exportar CSV</button>
 {stage>=99&&stage<=102&&<button type="button" className="rock-events" disabled={!events.length} onClick={()=>csvV(save,'Eventos'+stage,events.map(h=>({...h,instant:sample.time})))}>Exportar eventos</button>}
 </aside></div>
 <footer>Ensayo sintético · Cada vista abre un instante de ejemplo. El lote procede de una fuente externa. Sin uso operacional.</footer>
 </>
}
function speedText(v:number){return f(v)+' m/s'}
function ton(rocks:Rock[]){return f(mass(rocks)/1000,2)+' t'}
