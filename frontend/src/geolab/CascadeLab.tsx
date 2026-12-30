import {lazy,Suspense,useMemo,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {BASE,cascade,type Config,type Id} from './cascade'
import {surface,records,joints} from './cascadeMap'
import {csvV,fmtV as f,type SaveFile} from './VoightView'
import './CascadeLab.css'

const Scene=lazy(()=>import('./CascadeScene').then(m=>({default:m.CascadeScene})))
const steps=[
 ['Fractura','Frente de fractura',-10],
 ['Bloques','Geometría de los prismas',-4],
 ['Juntas','Planos de la corona',-6],
 ['Interacción','Pérdida de confinamiento',.5],
 ['Secuencia','Liberaciones sucesivas',1.1],
 ['Rebote','Impactos y fricción',2.25],
 ['Trayectorias','Recorrido del centro',2.9],
 ['Depósito','Acumulación en el piso',14],
 ['Relieve','Cambio topográfico',14],
 ['Cobertura','Visibilidad del radar',14]
] as const
const options={
 width:['Ancho por bloque',[3,4,5],'m'],trigger:['Descenso de A',[1,3,6],'m'],
 delay:['Retardo de C',[.3,.6,1.2],'s'],speed:['Salida norte',[2,3,4],'m/s'],
 spread:['Salida lateral',[0,1,2],'m/s'],e:['Restitución',[0,.2,.35,.5],''],
 mu:['Fricción',[.1,.25,.45,.65],'']
} as const
const names={crack:'Fractura',slide:'Avance',wait:'Retenido',air:'Caída',bounce:'Rebote',skid:'Deslizamiento',rest:'Reposo'}
const m=(v:number)=>f(v)+' m'
const time=(v:number)=>v<0?f(-v,1)+' h antes de A':'A + '+f(v)+' s'
function table(headers:string[],rows:string[][]){
 return <table><thead><tr>{headers.map(x=><th key={x}>{x}</th>)}</tr></thead>
 <tbody>{rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{v}</td>)}</tr>)}</tbody></table>
}
function metrics(label:string,value:string,note:string,items:Record<string,string>={}){
 return <><div className="rf-metric">{label}<strong>{value}</strong><span>{note}</span></div>
 <dl>{Object.entries(items).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></>
}
export function CascadeLab({save}:{save:SaveFile}){
 const ref=useRef<HTMLDialogElement>(null)
 const [open,set]=useState(false)
 return <><button type="button" className="btn-compact primary cs-open" onClick={()=>{set(true);ref.current?.showModal()}}>Cascada 3D</button>
 {createPortal(<dialog className="bench-dialog rf-dialog cs-dialog" ref={ref} aria-label="Cascada 3D" onClose={()=>set(false)}>
 {open&&<Study save={save} close={()=>ref.current?.close()}/>}</dialog>,document.body)}</>
}
function Study({save,close}:{save:SaveFile,close:()=>void}){
 const [stage,go]=useState(66),[t,seek]=useState(-10)
 const [c,config]=useState<Config>(BASE),[active,pick]=useState<Id>('A'),[rz,height]=useState(8)
 const preset=(n:number)=>{go(n);seek(steps[n-66]![2])}
 const blocks=useMemo(()=>cascade(c,t),[c,t])
 const model=useMemo(()=>surface(c,blocks,rz,stage===75),[blocks,c,rz,stage])
 const b=blocks.find(v=>v.id===active)!
 const a=blocks[0]!
 const released=blocks.filter(x=>t>=x.release).length
 const resting=blocks.filter(x=>x.phase==='rest')
 const vol=blocks.reduce((v,x)=>v+x.volume,0)
 const planes=joints(c)
 const total=model.mask.length
 const vis=model.mask.filter(x=>x===5).length
 const gained=model.mask.filter((x,i)=>x===5&&model.before[i]===4).length
 const lost=model.mask.filter((x,i)=>x===4&&model.before[i]===5).length
 const diff=model.current.map((z,i)=>z-model.initial[i]!)
 const fill=diff.reduce((v,x)=>v+Math.max(0,x),0),cut=diff.reduce((v,x)=>v+Math.max(0,-x),0)
 function control(k:keyof Config){
  const [label,values,unit]=options[k]
  return <label key={k}>{label}<select value={c[k]} aria-label={label} onChange={e=>config({...c,[k]:+e.target.value})}>
   {values.map(x=><option key={x} value={x}>{String(x).replace('.',',')} {unit}</option>)}</select></label>
 }
 function analysis(){
  switch(stage){
   case 66:return <>
    {metrics('Profundidad de la grieta',m(b.depth),f(b.depth/6*100,1)+' % de la pared posterior',{'Altura intacta':m(6-b.depth),'Área fracturada total':f(b.depth*3*c.width)+' m²'})}
    <progress aria-label="Avance" value={b.depth} max="6"/>
    <p>El frente atraviesa la corona durante 12 h. Los tres prismas avanzan juntos durante las 6 h siguientes.</p></>
   case 67:return <>
    {metrics('Volumen de '+active,f(b.volume,1)+' m³','Fondo de 4 m · Alto de 6 m',{'Este mínimo':m(b.x-c.width/2),'Este máximo':m(b.x+c.width/2),'Norte mínimo':m(b.y-2),'Norte máximo':m(b.y+2),'Base':m(b.z),'Corona':m(b.z+6)})}
    <p>Selecciona un bloque en la escena para consultar sus límites actuales.</p></>
   case 68:return <>
    {metrics('Área de juntas definida',f(planes.reduce((v,p)=>v+p.area,0),1)+' m²','Dos familias verticales · Buzamiento 90°')}
    {table(['Plano','Posición','Área'],planes.map(p=>[p.axis==='E'?'N–S':'E–O',p.axis+' = '+m(p.offset),f(p.area,1)+' m²']))}
    <p>Planos iniciales prescritos. Cada cara compartida se cuenta una vez. Cambia el ancho para regenerar la red.</p></>
   case 69:return <>
    {metrics('Descenso de A',m(15-a.z),t>=blocks[1]!.release?'B liberado':'B retenido',{'Umbral inicial':m(c.trigger),'Liberación de B':f(blocks[1]!.release,3)+' s','Retardo de C':f(c.delay)+' s'})}
    <p>En la primera caída A activa la salida de B al cruzar el umbral. El vínculo de C se libera después del retardo. Regla cinemática sin fuerzas de contacto entre bloques.</p></>
   case 70:return <>
    {metrics('Bloques liberados',released+' de 3','Tiempos relativos a la salida de A')}
    {table(['ID','Salida','Estado'],blocks.map(x=>[x.id,f(x.release,3)+' s',names[x.phase]]))}
    <p>Salta al instante exacto de liberación.</p>
    <div className="bench-chips">{blocks.map(x=><button type="button" key={x.id} onClick={()=>{seek(x.release);pick(x.id)}}>Salida {x.id}</button>)}</div></>
   case 71:return <>
    {metrics('Contactos de '+active,String(b.hits),names[b.phase],{'Velocidad vertical':f(b.vz)+' m/s','Rapidez horizontal':f(Math.hypot(b.vx,b.vy))+' m/s','Altura sobre el piso':m(b.z)})}
    <p>El impacto reduce las velocidades normal y tangencial. Se corta el rebote por debajo de 0,2 m/s de salida vertical.</p></>
   case 72:return <>
    {metrics('Rapidez de '+active,f(Math.hypot(b.vx,b.vy,b.vz))+' m/s','Centro del prisma · Marco ENU')}
    {table(['Eje','Posición','Velocidad'],[['Este',m(b.x),f(b.vx)+' m/s'],['Norte',m(b.y),f(b.vy)+' m/s'],['Cota',m(b.z+3),f(b.vz)+' m/s']])}
    <p>El CSV incluye los vértices recorridos por cada centro. La salida lateral mueve B al oeste y C al este.</p></>
   case 73:return <>
    {metrics('Material en reposo',f(resting.length*b.volume,1)+' m³',resting.length+' de 3 bloques detenidos',{'Volumen total':f(vol,1)+' m³','Huella en reposo':f(resting.length*c.width*4,1)+' m²'})}
    {table(['ID','Este','Norte','Estado'],blocks.map(x=>[x.id,f(x.x),f(x.y),names[x.phase]]))}
    <p>Centros en metros. Las huellas permanecen separadas o en contacto lateral, sin apilamiento.</p></>
   case 74:return <>
    {metrics('Volumen depositado',f(fill,1)+' m³','Celdas de 1 × 1 m',{'Volumen retirado':f(cut,1)+' m³','Balance neto':f(Math.abs(fill-cut)<1e-9?0:fill-cut,4)+' m³','Celdas modificadas':String(diff.filter(v=>Math.abs(v)>1e-9).length),'Mayor incremento':m(Math.max(...diff))})}
    <p>Se integra la fracción de huella en cada celda. Los bordes tienen cotas medias. Exporta ambas superficies para comparar.</p></>
   default:return <>
    {metrics('Centros visibles',vis+' de '+total,f(100*vis/total,1)+' % de la malla',{'Visibles al inicio':String(vis-gained+lost),'En sombra':String(total-vis),'Visibilidad ganada':String(gained),'Visibilidad perdida':String(lost)})}
    <label>Cota del radar<select aria-label="Cota del radar" value={rz} onChange={e=>height(+e.target.value)}>{[3,8,15].map(z=><option key={z} value={z}>{z} m</option>)}</select></label>
    <p>Radar en E 0 m y N 29 m. El visor muestra celdas planas. La visibilidad se calcula sobre triángulos entre centros, sin filtros de alcance ni apertura.</p></>
  }
 }
 return <>
 <header className="bench-head"><div><small>GEOLAB　/　BANCO SINTÉTICO</small><h2>Desprendimiento en cascada</h2></div>
 <button type="button" onClick={()=>{config(BASE);height(8);pick('A');preset(stage)}}>Reiniciar</button><button type="button" onClick={close}>Cerrar</button></header>
 <nav className="bench-nav rf-nav cs-nav" aria-label="Análisis de cascada">{steps.map(([name],i)=><button type="button" key={name} aria-pressed={stage===66+i} onClick={()=>preset(66+i)}>{name}</button>)}</nav>
 <div className="bench-layout"><div className="bench-main">
 <div className="rf-bar"><b>{t===-18?'Estado inicial':time(t)}</b><span>{stage<74?'Vista 3D · Escala real':'40 × 46 celdas · '+(t===14?'Final':'Inicial')}</span></div>
 <Suspense fallback={<p>Preparando malla…</p>}><Scene c={c} blocks={blocks} stage={stage} active={active} pick={pick} model={model}/></Suspense>
 <div className="rf-clock cs-clock">
 {stage<74&&<>
 <label>Precursor<input aria-label="Horas previas" type="range" min="-18" max="0" step=".1" value={Math.min(0,t)} onChange={e=>seek(+e.target.value)}/><b>{f(Math.max(0,-t),1)} h</b></label>
 <label>Desde A<input aria-label="Segundos desde A" type="range" min="0" max="14" step=".01" value={Math.max(t,0)} onChange={e=>seek(+e.target.value)}/><b>{f(Math.max(t,0),3)} s</b></label></>}
 <div>{(stage<74?[-18,-6,0,1.75,14]:[-18,14]).map(v=><button type="button" key={v} aria-pressed={t===v} onClick={()=>seek(v)}>{v===-18?'Inicio':v===14?'Final':v===-6?'Fractura':v===0?'Salida A':'1,75 s'}</button>)}</div>
 </div>
 <div className="rf-controls cs-settings">{(Object.keys(options) as (keyof Config)[]).map(control)}</div>
 </div><aside className="bench-side"><h3>{steps[stage-66]![1]}</h3>
 {stage<74&&<div className="bench-chips">{blocks.map(x=><button className={'cs-'+x.id} key={x.id} type="button" aria-pressed={x.id===active} onClick={()=>pick(x.id)}>{x.id} · {names[x.phase]}</button>)}</div>}
 {analysis()}
 <button type="button" className="bench-export" onClick={()=>csvV(save,'S'+stage,records(stage,c,t,blocks,model,active))}>Exportar CSV</button>
 </aside></div>
 <footer>Las vistas conservan los parámetros y abren un instante de ejemplo. Modelo cinemático sintético · Sin uso operacional.</footer>
 </>
}
