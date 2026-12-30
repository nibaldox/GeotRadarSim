import {CascadeLab} from './CascadeLab'
import {RuptureLab} from './RuptureLab'
import {DynamicPanel} from './DynamicPanel'
import {lazy,Suspense,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {demoBench,point,sample,type Bench,type Motion} from './bench'
import {comparePair,track,motions,type Station} from './benchCompare'
import {csvV,fmtV,type SaveFile} from './VoightView'
import './BenchLab.css'

const Scene=lazy(()=>import('./BenchScene').then(m=>({default:m.BenchScene})))
const tabs=['Instalación','Nodos','Bloque','Sincronía','Diferencial','Malla','Eje 3D','Mecanismos','Sombras','Ruido']
const names={local:'Circular local',translation:'Traslación',rotation:'Rotación',combined:'Traslación + giro'}
const ang=[-.3,-.15,0,.15,.3]
const initial:Station[]=[{id:'P1',index:28*121+32,kind:'P'},{id:'G1',index:53*121+78,kind:'G'},{id:'P2',index:36*121+92,kind:'P'}]
const mm=(v:number|null)=>v===null?'Sin lectura':fmtV(v,2)+' mm'
type Props={terrain?:Bench,save:SaveFile}
export function BenchLab({terrain,save}:Props){
 const ref=useRef<HTMLDialogElement>(null)
 const [opened,open]=useState(false)
 const [demo,loadDemo]=useState<Bench|null>(null)
 return <>
  <button type="button" className="btn-compact primary bench-open" onClick={()=>{
   if(!demo)loadDemo(demoBench())
   open(true)
   ref.current?.showModal()
  }}>Instrumentos en 3D</button>
  {createPortal(<dialog ref={ref} className="bench-dialog" aria-label="Instrumentos en 3D" onClose={()=>open(false)}>
   {opened&&demo&&<Lab demo={demo} terrain={terrain} save={save} close={()=>ref.current?.close()}/>}
  </dialog>,document.body)}
  <RuptureLab save={save}/>
  <CascadeLab save={save}/>
 </>
}

function Lab({demo,terrain,save,close}:Props&{demo:Bench,close:()=>void}){
 const [connected,set]=useState(false)
 const compatible=terrain&&terrain.grid.length>1&&terrain.grid[0]!.length>1&&
  terrain.coverage.grid_rows===terrain.grid.length&&terrain.coverage.grid_cols===terrain.grid[0]!.length&&
  terrain.coverage.cell_states.length===terrain.grid.length*terrain.grid[0]!.length&&
  terrain.grid.every(row=>row.length===terrain.coverage.grid_cols)&&
  terrain.resolution>0&&[...terrain.radar,...terrain.base,terrain.resolution].every(Number.isFinite)
 return <>
  <header className="bench-head"><div><small>GEOLAB　/　LABORATORIO 3D</small><h2>Instrumentación del talud</h2></div>
   {compatible&&<label>Terreno <select aria-label="Terreno del ensayo" value={+connected} onChange={e=>set(!!+e.target.value)}>
    <option value={0}>Bancos de ejemplo</option><option value={1}>Malla activa · primer radar</option>
   </select></label>}
   <button type="button" onClick={close}>Cerrar</button>
  </header>
  <Workspace key={String(connected)} b={connected&&compatible?terrain!:demo} demo={!connected} save={save}/>
 </>
}

function Workspace({b,demo,save}:{b:Bench,demo:boolean,save:SaveFile}){
 const [stage,setStage]=useState(45)
 const [stations,update]=useState<Station[]>(demo?initial:[])
 const [active,select]=useState(demo?'P1':'')
 const [peer,second]=useState('G1')
 const [placing,arm]=useState<Station['kind']|null>(null)
 const [mode,choose]=useState<Motion>('combined')
 const [angle,rotate]=useState(.15)
 const [time,seek]=useState(24)
 const [message,notify]=useState('')
 const s=stations.find(r=>r.id===active)
 const other=stations.filter(r=>r.id!==active)
 const z=other.find(r=>r.id===peer)??other[0]
 const current=stage===46?'local':mode
 const t=stage===45?0:time
 const r=s&&sample(b,s.index,t,current,angle)
 const pair=s&&z?motions.map(m=>comparePair(b,s.index,z.index,t,m,angle)):[]
 const cols=b.grid[0]!.length
 const xyz=s&&point(b,s.index)
 const at=(index:number)=>{
  const same=stations.find(item=>item.index===index)
  if(same){select(same.id);notify('Nodo ocupado · '+same.id+' seleccionado');return}
  if(!placing){notify('Elige primero el instrumento que quieres instalar.');return}
  if(stations.length>=10){notify('Máximo de 10 estaciones. Retira una para continuar.');return}
  let i=1
  while(stations.some(item=>item.id===placing+i))i++
  const id=placing+i
  update([...stations,{id,index,kind:placing}]);select(id);arm(null);notify(id+' instalado en el nodo '+index)
 }
 function exportData(){
  const tag={terrain:demo?'demo':'active',radar_e:b.radar[0],radar_n:b.radar[1],radar_u:b.radar[2],base_e:b.base[0],base_n:b.base[1],base_u:b.base[2]}
  if(stage===49&&s&&z)csvV(save,'pares-49',pair.map(x=>({...tag,from:s.id,to:z.id,...x})))
  else csvV(save,'estaciones-'+stage,stations.flatMap(st=>track(b,st,t,current,angle).map(x=>({...tag,...x}))))
 }
 return <>
  <nav className="bench-nav">{tabs.map((name,i)=><button type="button" key={name} aria-pressed={stage===45+i} onClick={()=>{setStage(i+45);arm(null);notify('')}}>{name}</button>)}</nav>
  {stage>=50?<DynamicPanel b={b} demo={demo} stage={stage} Scene={Scene} stations={stations} active={active} select={select}
    time={time} seek={seek} save={save}/>:<>
  <div className="bench-layout">
   <div className="bench-main">
    <div className="bench-canvas"><Suspense fallback={<p>Preparando el terreno…</p>}><Scene b={b} stations={stations} active={active} onPick={at} time={t} mode={current} angle={angle} showMotion={stage!==45}/></Suspense></div>
    {stage!==45&&<label className="bench-time">0 h<input aria-label="Tiempo del talud" type="range" min={0} max={24} step={1} value={time} onChange={e=>seek(+e.target.value)}/><b>{time} h</b></label>}
    <div className="bench-line"><span><b className="bench-P">◆ Prisma</b>　<b className="bench-G">● GNSS</b></span><span>{demo?'Bancos sintéticos':'Malla activa'} · {b.grid.length} × {cols} · {b.resolution} m</span></div>
   </div>
   <div className="bench-side">
    <div className="bench-line"><h3>{stage===45?'Estaciones':stage===46?'Vector del nodo':stage===47?'Movimiento del bloque':stage===48?'Series simultáneas':'Cambio entre nodos'}</h3><span>{stations.length} / 10</span></div>
    {stage===45&&<>
     <div className="bench-chips">{(['P','G'] as const).map(k=><button type="button" key={k} className={'bench-'+k} aria-pressed={placing===k} onClick={()=>{arm(placing===k?null:k);notify('')}}>{k==='P'?'+ Prisma':'+ GNSS'}</button>)}</div>
     <p role="status">{message||(placing?'Toca un punto del terreno para instalar.':'Elige un instrumento y toca el talud. Cada estación queda vinculada a un nodo.')}</p>
    </>}
    <div className="bench-chips">{stations.map(st=><button type="button" className={'bench-'+st.kind} key={st.id} aria-pressed={active===st.id} onClick={()=>{select(st.id);arm(null);notify('')}}>{st.id}</button>)}</div>
    {!s&&<p>Instala una estación en la pestaña Instalación.</p>}
    {s&&r&&xyz&&<>
     <div className="bench-id">{s.id} · Nodo {s.index} · Fila {Math.floor(s.index/cols)} · Col. {s.index%cols}</div>
     {stage===45&&<>
      <Data entries={['Este','Norte','Cota'].map((k,i)=>[k,fmtV(xyz[i]!,2)+' m'])}/>
      <p>Radar · {r.state===5?'Visible':'Sin lectura (estado '+r.state+')'}</p>
      <button type="button" onClick={()=>{update(other);select(other[0]?.id??'');arm(null);notify('Estación retirada')}}>Retirar {s.id}</button>
     </>}
     {stage>=47&&<>
      <label>Movimiento<select aria-label="Movimiento 3D" value={mode} onChange={e=>choose(e.target.value as Motion)}>{motions.map(m=><option key={m} value={m}>{names[m]}</option>)}</select></label>
      {(mode==='combined'||mode==='rotation'||stage===49)&&<label>Giro final · eje vertical<select aria-label="Giro final" value={angle} onChange={e=>rotate(+e.target.value)}>{ang.map(a=><option key={a} value={a}>{fmtV(a)} mrad</option>)}</select></label>}
     </>}
     {(stage===46||stage===47)&&<>
      <Data entries={[[ 'Este',mm(r.e)],['Norte',mm(r.n)],['Vertical',mm(r.u)],['Magnitud 3D',mm(r.length)]]}/>
      <p>{current==='local'?'Movimiento circular local. La activación avanza de norte a sur durante las primeras 6 h.':'Giro sobre el centro de la malla. Traslación final cuando se aplica, E +12, N −24 y U −9 mm.'}</p>
     </>}
     {stage===48&&<>
      <Data entries={[[ 'Radar LOS',mm(r.los)],[s.kind==='P'?'Prisma Δr':'GNSS 3D',mm(s.kind==='P'?r.prism:r.length)]]}/>
      <Chart b={b} s={s} time={t} mode={current} angle={angle}/>
     </>}
     {stage===49&&(z?<>
      <label>Comparar {s.id} con<select aria-label="Segunda estación" value={z.id} onChange={e=>second(e.target.value)}>{other.map(st=><option key={st.id}>{st.id}</option>)}</select></label>
      <table><caption>Base inicial {fmtV(pair[0]!.baseline_m)} m</caption><thead><tr><th>Modelo</th><th>‖Δu‖ mm</th><th>ΔL mm</th></tr></thead><tbody>{pair.map(p=><tr key={p.mode} className={p.mode===mode?'chosen':''}><td>{names[p.mode]}</td><td>{fmtV(p.relative_mm,3)}</td><td>{fmtV(Math.abs(p.change_mm)<.0005?0:p.change_mm,3)}</td></tr>)}</tbody></table>
      <p>‖Δu‖ compara vectores simulados. ΔL mide el cambio de distancia entre nodos. Un giro rígido conserva la distancia.</p>
     </>:<p>Se necesitan dos estaciones.</p>)}
    </>}
    <button type="button" className="bench-export" disabled={!s||(!z&&stage===49)} onClick={exportData}>Exportar CSV</button>
   </div>
  </div>
  <footer>Simulación ideal · Radar LOS positivo al alejarse · Prisma con visual libre supuesta · GNSS en ENU · Sin uso operacional</footer>
  </>}
 </>
}
function Data({entries}:{entries:string[][]}){
 return <dl>{entries.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
}
function Chart({b,s,time,mode,angle}:{b:Bench,s:Station,time:number,mode:Motion,angle:number}){
 const rows=track(b,s,time,mode,angle)
 const lines=[rows.map(r=>r.radar_mm),rows.map(r=>s.kind==='P'?r.prism_mm:r.norm_mm)]
 const scale=Math.max(1,...lines.flat().map(v=>Math.abs(v??0)))
 return <div><svg viewBox="0 0 300 150" aria-label="Desplazamiento por instrumento en mm" role="img">
  {[0,1,2].map(i=><g key={i}><text x="0" y={16+i*54}>{fmtV(scale*(1-i),1)}</text><path d={'M42 '+(12+i*54)+'h249'} stroke="currentColor" opacity=".25"/></g>)}
  {lines.map((values,j)=><path key={j} fill="none" stroke={j?'#ffb965':'#5adecf'} strokeWidth="2.5" d={values.map((v,i)=>v===null?'':((i&&values[i-1]!==null?'L':'M')+(42+249*i/48)+' '+(66-v*54/scale))).join(' ')}/>)}
  <text x="42" y="142">0 h</text><text x="154" y="142">12 h</text><text x="263" y="142">24 h</text>
 </svg><p><b className="bench-G">Radar LOS</b>　<b className="bench-P">{s.kind==='P'?'Prisma Δr':'GNSS 3D'}</b> · 30 min</p></div>
}
