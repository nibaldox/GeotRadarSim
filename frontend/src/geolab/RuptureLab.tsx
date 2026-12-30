import {useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {DEFAULT,rupture,type Setup} from './rupture'
import {cuts,events,elevations,profile,reach,samples,signal,type Radar} from './ruptureStudy'
import {RuptureScene} from './RuptureScene'
import {fmtV as f,csvV,type SaveFile} from './VoightView'
import './RuptureLab.css'

const views=[
 ['Fractura','Frente de fractura',8,0],
 ['Apertura','Apertura de la grieta',14,0],
 ['Caída','Desprendimiento',18,1],
 ['Coherencia','Retención de señal',18,.6],
 ['Perfiles','Sección antes y después',18,3],
 ['Masa','Inventario del bloque',16,0],
 ['Energía','Balance de energía',18,1.2],
 ['Alcance','Distancia desde el pie',18,3],
 ['Visuales','Comparación de radares',15,0],
 ['Muestreo','Adquisición durante la caída',18,1.5],
 ['Secuencia','Cronología del evento',18,3]
] as const
const phase={fracture:'Fracturación',slide:'Deslizamiento',flight:'Vuelo libre',rest:'Reposo'}
const m=(v:number)=>f(v)+' m'
const mj=(v:number)=>f(v/1e6)+' MJ'
const mm=(v:number|null)=>v===null?'Sin lectura':f(v,1)+' mm'
const geometry={H:['Banco',[10,15,20],'m'],B:['Alto',[4,6,8],'m'],D:['Fondo',[3,4,5],'m'],W:['Ancho',[8,12,16],'m'],rho:['Densidad',[2300,2600,2900],'kg/m³'],v0:['Lanzamiento',[1,3,5],'m/s']} as const
function choice(label:string,v:number,options:readonly number[],unit:string,set:(n:number)=>void){
 return <label key={label}>{label}<select aria-label={label} value={v} onChange={e=>set(+e.target.value)}>{options.map(x=><option key={x} value={x}>{String(x).replace('.',',')} {unit}</option>)}</select></label>
}
function grid(headers:string[],rows:string[][]){
 return <table><thead><tr>{headers.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{v}</td>)}</tr>)}</tbody></table>
}
function metric(label:string,val:string,note:string){
 return <div className="rf-metric">{label}<strong>{val}</strong><span>{note}</span></div>
}
function list(items:Record<string,string>){
 return <dl>{Object.entries(items).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
}
export function RuptureLab({save}:{save:SaveFile}){
 const ref=useRef<HTMLDialogElement>(null)
 const [open,set]=useState(false)
 return <><button type="button" className="btn-compact primary rf-open" onClick={()=>{set(true);ref.current?.showModal()}}>Fractura y caída</button>
 {createPortal(<dialog className="bench-dialog rf-dialog" ref={ref} aria-label="Fractura y caída" onClose={()=>set(false)}>
 {open&&<Study save={save} close={()=>ref.current?.close()}/>}</dialog>,document.body)}</>
}
function Study({save,close}:{save:SaveFile,close:()=>void}){
 const [stage,go]=useState(55)
 const [c,config]=useState<Setup>(DEFAULT)
 const [hour,h]=useState<number>(8),[sec,t]=useState<number>(0)
 const [exposure,exp]=useState(.02),[threshold,limit]=useState(.5),[step,period]=useState(.25)
 const [rz,height]=useState(8),[reference,show]=useState(true)
 const radar:Radar=[35,rz]
 const s=rupture(c,hour,sec)
 const q=signal(c,s,radar,exposure,threshold)
 const section=profile(c,s),track=samples(c,s,radar,exposure,threshold,step)
 const valid=track.filter(x=>x.reading!==null).length
 const timeline=events(c,s)
 const at=(a:number,b:number)=>{h(a);t(b)}
 const preset=(n:number)=>{const v=views[n-55]!;go(n);at(v[2],v[3])}
 const setup=(key:keyof Setup)=>{
  const [label,values,unit]=geometry[key]
  return choice(label,c[key],values,unit,x=>config({...c,[key]:x}))
 }
 const radarControls=<div className="rf-controls">
  {choice('Cota radar',rz,elevations,'m',height)}
  {choice('Exposición',exposure,[.005,.02,.05],'s',exp)}
  {choice('Umbral',threshold,[.25,.5,.75],'',limit)}
 </div>
 function analysis(){
  switch(stage){
   case 55:return <>
    {metric('Profundidad fracturada',m(s.depth),f(100*s.depth/c.B,1)+' % del alto del bloque')}
    <progress value={s.depth} max={c.B} aria-label="Progreso de la fractura"/>
    {list({'Ligamento restante':m(c.B-s.depth),'Área fracturada':f(c.W*s.depth)+' m²','Fractura completa':'12 h'})}
    <p>El frente avanza desde la corona. La apertura comienza cuando atraviesa todo el bloque.</p></>
   case 56:return <>
    {metric('Separación horizontal',m(s.gap),hour<18?'Desde la pared posterior':'Incluye recorrido tras la liberación')}
    {list({'Apoyo remanente':m(Math.max(0,-s.y)),'Área apoyada':f(Math.max(0,-s.y)*c.W)+' m²','Velocidad horizontal':hour<18?f(s.vy*3600,3)+' m/h':f(s.vy)+' m/s'})}
    <p>Deslizamiento prescrito entre 12 y 18 h. El bloque permanece horizontal incluso en voladizo.</p></>
   case 57:return <>
    {metric('Cota de la base',m(s.z),'Descenso de '+m(c.H-s.z))}
    {list({'Velocidad horizontal':f(s.vy)+' m/s','Velocidad vertical':f(s.vz)+' m/s','Duración del vuelo':f(s.flight,3)+' s'})}
    <p>Impulso horizontal a las 18 h. Caída sin arrastre ni giro y detención sin rebote.</p></>
   case 58:return <>
    {metric('Índice de coherencia sintético',f(q.gamma,3),q.reading===null?'Descartada por baja retención':'Lectura disponible')}
    {radarControls}
    {list({'Movimiento en exposición':mm(q.travel*1000),'Cambio de rango ideal':mm(q.delta),'Radar observado':mm(q.reading)})}
    <p>La retención decae exponencialmente con el desplazamiento neto durante la exposición. Escala de prueba de 100 mm.</p></>
   case 59:return <>
    {metric('Volumen desplazado',f(s.cut,1)+' m³','Respecto a la posición inicial')}
    {grid(['Tramo (m)','Antes','Ahora','Vacío'],section.map(x=>[f(x.left,2)+' a '+f(x.right,2),f(x.before),f(x.after),f(x.voidHeight)]))}
    <p>Cotas y vacío bajo el bloque en metros. La diferencia de envolventes incluye aire durante el vuelo.</p>
    {list({'Volumen retirado':f(s.cut)+' m³','Volumen incorporado':f(s.fill)+' m³'})}</>
   case 60:return <>
    {metric('Masa total',f(s.mass/1000,1)+' t',f(s.volume,1)+' m³ de roca homogénea')}
    {list({'Densidad':c.rho+' kg/m³','Peso':f(s.mass*9.81/1000,1)+' kN','Área de la base':f(c.D*c.W)+' m²','Masa fuera del sitio inicial':f(s.cut*c.rho/1000,1)+' t'})}
    <p>Prisma rectangular de sección constante a lo largo del ancho. Ajusta geometría y densidad debajo del visor.</p></>
   case 61:return <>
    {metric('Energía cinética',mj(s.kinetic),'Velocidad de '+f(Math.hypot(s.vy,s.vz))+' m/s')}
    {list({'Potencial del centro':mj(s.potential),'Disipada al impactar':mj(s.lost),'Energía de lanzamiento':mj(c.v0**2*s.mass/2),'Suma con disipación':mj(s.potential+s.kinetic+s.lost)})}
    <p>Balance desde la liberación. En reposo queda energía potencial porque el centro está a media altura del bloque.</p></>
   case 62:return <>
    {metric('Alcance frontal previsto',m(c.D+c.v0*s.flight),'Desde el pie hasta la cara más alejada')}
    {grid(['Lanzamiento','Posterior','Frente'],reach(c).map(x=>[x.speed+' m/s',m(x.back),m(x.front)]))}
    <p>La traslación en vuelo corresponde al alcance posterior. El frente añade el fondo del bloque. No incluye rebote ni rodadura.</p></>
   case 63:return <>
    {metric('Cambio de rango ideal',mm(q.delta),'Radar a 35 m del pie · Cota '+rz+' m')}
    {grid(['Cota','Rango','Lectura'],elevations.map(z=>{const v=signal(c,s,[35,z],exposure,threshold);return [m(z),m(v.range),mm(v.reading)]}))}
    {radarControls}<p>Distancia al centro de la cara frontal. Signo positivo al alejarse. Visual libre supuesta.</p></>
   case 64:return <>
    {metric('Lecturas válidas',valid+' de '+track.length,track.length?(track.length-valid)+' descartadas':'El muestreo comienza a las 18 h')}
    {choice('Intervalo',step,[.1,.25,.5,1],'s',period)}{radarControls}
    <div className="rf-scroll">{grid(['Tiempo','Índice','Radar'],track.map(r=>[f(r.t)+' s',f(r.gamma,3),mm(r.reading)]))}</div>
    <p>Solo se incluyen muestras hasta el instante seleccionado. Las lecturas ausentes quedan vacías en el CSV.</p></>
   default:return <>
    {metric('Hitos alcanzados',timeline.length+' de 4',phase[s.phase])}
    <div className="rf-events">{timeline.map(x=><button type="button" key={x.event} onClick={()=>at(x.hour,x.sec)}>{x.event}<b>{x.hour} h{x.sec>0?' + '+f(x.sec,3)+' s':''}</b></button>)}</div>
    <p>Selecciona un hito para reconstruir ese instante. El registro excluye eventos futuros.</p>
    {list({'Cota de la base':m(s.z),'Separación':m(s.gap),'Disipación':mj(s.lost)})}</>
  }
 }
 return <>
 <header className="bench-head"><div><small>GEOLAB　/　BANCO SINTÉTICO</small><h2>Fractura y caída de bloques</h2></div>
 <button type="button" onClick={()=>{config(DEFAULT);height(8);exp(.02);period(.25);limit(.5);show(true);preset(stage)}}>Reiniciar</button>
 <button type="button" onClick={close}>Cerrar</button></header>
 <nav className="bench-nav rf-nav" aria-label="Vistas de ruptura">{views.map(([label],i)=><button type="button" key={label} aria-pressed={stage===55+i} onClick={()=>preset(55+i)}>{label}</button>)}</nav>
 <div className="bench-layout">
 <div className="bench-main">
 <div className="rf-bar"><b>{phase[s.phase]} · {f(hour,1)} h{hour===18?' + '+f(sec,3)+' s':''}</b>
 <label><input type="checkbox" checked={reference} onChange={e=>show(e.target.checked)}/> Perfil inicial</label></div>
 <RuptureScene c={c} s={s} stage={stage} radar={radar} reference={reference} step={step}/>
 <div className="rf-clock">
 <label>Precursor<input aria-label="Hora del proceso" type="range" step=".1" min="0" max="18" value={hour} onChange={e=>at(+e.target.value,0)}/><b>{f(hour,1)} h</b></label>
 <label>Desde liberación<input aria-label="Segundos desde liberación" type="range" step=".01" min="0" max="3" value={sec} onChange={e=>at(18,+e.target.value)}/><b>{f(sec,3)} s</b></label>
 <div>{([['Inicio',0,0],['Grieta',12,0],['Liberación',18,0],['Impacto',18,s.flight],['Reposo',18,3]] as const).map(([name,a,b])=><button type="button" key={name} onClick={()=>at(a,b)}>{name}</button>)}</div></div>
 <div className="rf-controls rf-geo">{(Object.keys(geometry) as (keyof Setup)[]).map(setup)}</div>
 </div>
 <aside className="bench-side"><h3>{views[stage-55]![1]}</h3>{analysis()}
 <button type="button" className="bench-export" onClick={()=>csvV(save,'S'+stage,cuts(stage,c,s,radar,exposure,threshold,step))}>Exportar CSV</button></aside>
 </div>
 <footer>Cada vista abre un instante de ejemplo y conserva los parámetros. Sección idealizada con liberación prescrita · Sin uso operacional.</footer>
 </>
}
