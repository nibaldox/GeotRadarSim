import {lazy,Suspense,useMemo,useState} from 'react'
import type {Bench} from './bench'
import type {Zone,Settings} from './pitBlock'
import {useScan} from './PitLab'
import {csvV,fmtV as f,type SaveFile} from './VoightView'
import {simulate,DEFAULT_MATERIAL,type Material,type Mode} from './slide'
import {debris,scanTime} from './debris'
import {SlideProfile} from './SlideProfile'

const Scene=lazy(()=>import('./PitScene').then(m=>({default:m.PitScene})))
const labels=['Material','Fuerzas','Planar','Cuña','Vuelco','Fragmentos','Impacto','Depósito','Alcance','Radar']
const titles=['Propiedades del material','Balance sobre J1','Traslación sobre J1','Intersección J1 ∩ J2','Giro sobre la arista','Partición del bloque','Pérdida de energía al pie','Esponjamiento','Distancia horizontal','Barrido geométrico 360°']
const count=(v:number)=>v.toLocaleString('es-CL',{maximumFractionDigits:0})
const metric=(name:string,value:string,note:string)=><div className="rf-metric">{name}<strong>{value}</strong><span>{note}</span></div>
const list=(o:Record<string,string>)=><dl>{Object.entries(o).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
const force=(v:number)=>f(v/1e6,1)+' MN'
const speed=(v:number)=>f(v,2)+' m/s'
const vol=(v:number)=>count(v)+' m³'
type Props={b:Bench,c:Settings,z:Zone,save:SaveFile,m:Material,set:(material:Material)=>void,onSettings:(c:Settings)=>void}
export default function SlideLab({b,c,z,save,m,set,onSettings}:Props){
 const [stage,go]=useState(86)
 const [transport,choose]=useState<'planar'|'wedge'>('planar')
 const [fraction,tick]=useState(0)
 const [cadence,rate]=useState(2)
 const mode:Mode=stage===90?'topple':stage===89?'wedge':stage>=91?transport:'planar'
 const initial=useMemo(()=>simulate(z,c,m,mode,0),[z,c,m,mode])
 const duration=stage===95?Math.ceil(initial.endTime/cadence)*cadence:initial.endTime
 const seconds=fraction===1000?duration:duration*fraction/1000
 const acquired=scanTime(seconds,cadence)
 const instant=stage===95?acquired:seconds
 const motion=useMemo(()=>simulate(z,c,m,mode,instant),[z,c,m,mode,instant])
 const source=useMemo(()=>stage===95?debris(b,z,motion):null,[stage,b,z,motion])
 const scan=useScan(b,source,!!source)
 const frame=useMemo(()=>source&&scan?.initial&&scan.states?{...source,initial:scan.initial,states:scan.states}:null,[source,scan])
 const d=motion
 const control=(key:keyof Material,label:string,min:number,max:number,unit:string,step=1)=>
  <label className="pit-slide">{label}<b>{m[key]} {unit}</b><input type="range" aria-label={label} value={m[key]} min={min} max={max} step={step}
   onChange={e=>set({...m,[key]:+e.target.value})}/></label>
 const friction=control('phi','Fricción dinámica',5,45,'°')
 const length=control('length','Longitud de rampa',20,150,'m')
 const driving=control('cohesion','Cohesión',0,100,'kPa')
 const retention=control('retention','Velocidad conservada',0,100,'%')
 const normal=force(d.normal)
 function panel(){
  switch(stage){
   case 86:return <>
    {metric('Masa del bloque',count(d.mass/1000)+' t',vol(z.volume)+' · volumen de la zona')}
    {control('density','Densidad',1500,3500,'kg/m³',25)}{driving}{friction}
    {list({'Peso':force(d.weight),'Área en planta':count(z.area)+' m²'})}
    <p>Valores sintéticos. La fricción se aplica al movimiento y se configura aparte del filtro de Geometría.</p>
    <button type="button" onClick={()=>set(DEFAULT_MATERIAL)}>Restablecer material</button></>
   case 87:return <>
    {metric('Aceleración inicial',f(d.acceleration,3)+' m/s²',d.active?'Deslizamiento activado':'En reposo')}
    {list({'Peso':force(d.weight),'Normal':normal,'Fuerza motriz':force(d.drive),'Resistencia disponible':force(d.resistance)})}
    {driving}{friction}</>
   case 88:case 89:return <>
    {metric('Rapidez',speed(d.speed),'Avance horizontal de '+f(d.x,1)+' m')}
    {list({'Azimut':f(d.trend,1)+'°','Inclinación':f(d.dip,1)+'°','Descenso':f(d.drop,1)+' m','Normal total':normal,'Llegada al pie':d.active?f(d.impactTime,2)+' s':'—'})}
    {stage===89?<label className="pit-slide">Manteo J2<b>{c.j2.dip}°</b>
    <input type="range" aria-label="Manteo J2" min={10} max={80} value={c.j2.dip}
     onChange={e=>onSettings({...c,j2:{...c.j2,dip:+e.target.value}})}/></label>:length}{friction}
    <p>{stage===89?'Se requiere compresión en ambas juntas. El ajuste de J2 también modifica Geometría.':'Rampa orientada según el manteo de J1. Ajusta las juntas en Geometría.'}</p></>
   case 90:return <>
    {metric('Inclinación desde la vertical',f(d.angle,1)+'°','Prisma rígido · pivote fijo')}
    {list({'Umbral de giro':f(Math.atan(1/m.ratio)*180/Math.PI,1)+'°','Velocidad angular':f(d.omega,3)+' rad/s','Rapidez del centro':speed(d.speed)})}
    {control('ratio','Altura / ancho',1,6,'')}{control('tilt','Inclinación inicial',0,60,'°')}
    <p>Ensayo independiente de la orientación de las juntas. El giro termina al llegar a la horizontal.</p></>
   case 91:return <>
    {metric('Fragmentos equivalentes',String(d.pieces),'Masa total de '+count(d.mass/1000)+' t')}
    {list({'Masa por pieza':count(d.mass/d.pieces/1000)+' t','Volumen sólido por pieza':vol(z.volume/d.pieces)})}
    {control('pieces','Piezas objetivo',1,64,'')}
    <p>División prescrita en partes de igual masa. Las piezas comparten la trayectoria del bloque.</p></>
   case 92:return <>
    {metric('Energía disipada en el choque',f(d.lostEnergy/1e9,2)+' GJ',d.active&&d.seconds>=d.impactTime?'Impacto completado':'Sin impacto')}
    {list({'Rapidez de entrada prevista':speed(d.impactSpeed),'Salida prevista':speed(d.impactSpeed*m.retention/100),'Rapidez actual':speed(d.speed)})}
    {retention}<p>El pie redirige el movimiento al tramo horizontal. La pérdida se calcula con el cuadrado de la rapidez.</p></>
   case 93:return <>
    {metric('Volumen aparente',vol(d.bulk),'Densidad aparente de '+count(d.bulkDensity)+' kg/m³')}
    {list({'Volumen inicial':vol(z.volume),'Aumento':vol(d.bulk-z.volume),'Masa':count(d.mass/1000)+' t'})}
    {control('swell','Esponjamiento máximo',0,60,'%')}{control('pieces','Piezas objetivo',1,64,'')}
    <p>Los huecos aumentan con la fragmentación. Con una sola pieza se mantiene el volumen inicial.</p></>
   case 94:return <>
    {metric('Alcance horizontal final',f(d.reach,1)+' m','Desde la posición inicial del bloque')}
    {list({'Avance actual':f(d.x,1)+' m','Tiempo hasta detenerse':f(d.endTime,2)+' s','Rapidez actual':speed(d.speed)})}
    {length}{retention}{friction}</>
   default:{
    if(!frame)return <p role="status">{scan?.error?'Falló el barrido. Cambia el instante para reintentar.':'Calculando visibilidad…'}</p>
    const n=(a:number,b?:number)=>count(frame.states.reduce((total,v,i)=>total+Number(v===a&&(b===undefined||frame.initial[i]===b)),0))
    return <>
     {metric('Nodos visibles',n(5),'Último barrido a los '+acquired+' s')}
     {list({'Ganan visibilidad':n(5,4),'Pasan a sombra':n(4,5),'Avance modelado':f(d.x,1)+' m','Fuera de malla o sin cota':vol(frame.exported)})}
     <label>Intervalo de barrido<select aria-label="Intervalo de barrido" value={cadence} onChange={e=>rate(+e.target.value)}>{[1,2,5].map(v=><option key={v} value={v}>{v} s</option>)}</select></label>
     <p>Se compara cada barrido con el relieve inicial. Solo visibilidad geométrica, sin fase ni límites del equipo.</p></>
   }
  }
 }
 function download(){
  const meta={stage,mode,...m,targetPieces:m.pieces,area:z.area,volume:z.volume,j1Strike:c.j1.strike,j1Dip:c.j1.dip,j2Strike:c.j2.strike,j2Dip:c.j2.dip}
  if(frame){
   csvV(save,'S95',Array.from(frame.delta,(delta,i)=>{
    const row=Math.floor(i/b.coverage.grid_cols),col=i%b.coverage.grid_cols
    const v=b.grid[row]![col]!
    return {i,x:b.bounds.min_x+col*b.resolution,y:b.bounds.min_y+row*b.resolution,seconds,acquired,cadence,mode,travel:d.x,bulk:d.bulk,
     z:Number.isFinite(v)?v:null,delta:Number.isFinite(v)?delta:null,current:Number.isFinite(v)?frame.grid[row]![col]:null,initial:frame.initial[i],state:frame.states[i]}
   }))
  }else csvV(save,'S'+stage,[{...meta,...d}])
 }
 return <>
 <nav className="bench-nav rf-nav pit-nav slide-tabs" aria-label="Dinámica del bloque">{labels.map((label,i)=>
  <button type="button" key={label} aria-pressed={stage===86+i} onClick={()=>{go(86+i);tick([0,0,450,550,700,700,820,1000,1000,1000][i]!)}}>{label}</button>)}</nav>
 <div className="bench-layout"><div className="bench-main">
 <div className="rf-bar"><b>{stage}　/　{titles[stage-86]}</b><span>{mode==='planar'?'Plano J1':mode==='wedge'?'Cuña':'Prisma'}</span></div>
 {stage===95?<Suspense fallback={<p>Preparando malla…</p>}>{frame?<Scene b={b} stage={84} c={c} zone={z} frame={frame} edit={false} points={[]} onPoint={()=>{}}/>:<div className="bench-canvas"/>}</Suspense>:
 <SlideProfile {...{stage,motion,m,mode,z,c}}/>}
 {stage>=88&&<div className="slide-clock"><button type="button" onClick={()=>tick(0)}>Inicio</button>
 <input type="range" aria-label="Instante" min="0" max="1000" value={fraction} disabled={!duration} onChange={e=>tick(+e.target.value)}/>
 <output>{f(seconds,2)} / {f(duration,2)} s</output></div>}
 <div className="bench-line"><span>{count(z.volume)+' m³ · '+count(m.density)+' kg/m³'}</span>
 <span>{mode==='topple'?'Pivote fijo':'φ = '+m.phi+'°　·　c = '+m.cohesion+' kPa'}</span></div>
 </div><aside className="bench-side"><h3>{titles[stage-86]}</h3>
 {stage>=91&&<div className="bench-chips">{(['planar','wedge'] as const).map(k=><button type="button" key={k} aria-pressed={transport===k} onClick={()=>choose(k)}>{k==='planar'?'Planar':'Cuña'}</button>)}</div>}
 {!d.active&&<p role="status" className="bench-P">{d.reason||'En reposo'}</p>}
 {panel()}
 <button type="button" className="bench-export" disabled={stage===95&&!frame} onClick={download}>Exportar CSV</button>
 </aside></div>
 <footer>Escenario sintético · Rampa idealizada y frenado horizontal. Cada vista abre un instante de ejemplo. Sin uso operacional.</footer>
 </>
}
