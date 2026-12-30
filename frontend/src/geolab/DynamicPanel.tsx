import {Suspense,useMemo,useState,useEffect,type LazyExoticComponent} from 'react'
import type {Bench} from './bench'
import type {Station} from './benchCompare'
import {physical,type Config,type DynamicMode} from './dynamic'
import {readings} from './dynamicRead'
import {csvV,fmtV,type SaveFile} from './VoightView'
import type {BenchScene} from './BenchScene'
import './DynamicPanel.css'

type Props={b:Bench,demo:boolean,stage:number,Scene:LazyExoticComponent<typeof BenchScene>,stations:Station[],active:string,
 select:(s:string)=>void,time:number,seek:(t:number)=>void,save:SaveFile}
const names={local:'Circular local',rigid:'Giro y traslación',planar:'Planar',wedge:'Cuña',topple:'Volcamiento'}
const titles=['Malla deformada','Eje de rotación','Mecanismo local','Visibilidad del radar','Señal instrumental']
const stateName=['Sin datos','Fuera de alcance','Fuera de campo','Indeterminada','Sombra','Visible']
const fmt=(v:number|null)=>v===null?'—':fmtV(v,3)
function Range({title,v,values,set,unit=''}:{title:string,v:number,values:number[],set:(x:number)=>void,unit?:string}){
 return <label>{title}<select aria-label={title} value={v} onChange={e=>set(+e.target.value)}>
  {values.map(x=><option key={x} value={x}>{String(x).replace('.',',')}{unit}</option>)}
 </select></label>
}
export function DynamicPanel({b,demo,stage,Scene,stations:installed,active,select,time,seek,save}:Props){
 const [edge,setEdge]=useState(false)
 const probe=stage===53&&demo&&!installed.some(st=>st.index===6112)
 const stations=useMemo<Station[]>(()=>probe?[...installed,{id:'B1',kind:'G',index:6112}]:installed,[probe,installed])
 const selected=probe&&edge?'B1':active
 const pick=(id:string)=>{setEdge(id==='B1');if(id!=='B1')select(id)}
 const [scale,setScale]=useState(500)
 const [mechanism,setMechanism]=useState<DynamicMode>('wedge')
 const [azimuth,az]=useState(45)
 const [dip,incline]=useState(30)
 const [angle,rotate]=useState(.3)
 const [seed,setSeed]=useState(54)
 const [sigma,setSigma]=useState(.5)
 const [noise,toggle]=useState(true)
 const mode=stage===50?'local':stage===51?'rigid':stage===52&&(mechanism==='rigid'||mechanism==='local')?'wedge':mechanism
 const config=useMemo<Config>(()=>({mode,azimuth,dip,angle,time}),[mode,azimuth,dip,angle,time])
 const coords=useMemo(()=>physical(b,config),[b,config])
 const rows=useMemo(()=>readings(b,stations,config,coords,seed,stage===54?sigma:0,stage===54&&noise),[b,stations,config,coords,seed,sigma,stage,noise])
 const [maskData,saveMask]=useState<{coords:Float64Array,mask?:Uint8Array}>()
 const whole=demo&&stage===53
 useEffect(()=>{
  if(!whole)return
  let worker:Worker|undefined
  try{
   worker=new Worker(new URL('./shadow.worker.ts',import.meta.url),{type:'module'})
   worker.onmessage=event=>{saveMask({coords,mask:event.data});worker?.terminate()}
   worker.onerror=()=>{saveMask({coords});worker?.terminate()}
   worker.postMessage({b,coords})
  }catch{saveMask({coords})}
  return ()=>worker?.terminate()
 },[b,coords,whole])
 const mask=whole&&maskData?.coords===coords?maskData.mask:undefined
 const visible=mask?.reduce((sum,state)=>sum+Number(state===5),0)
 const changed=mask?.reduce((sum,state,i)=>sum+Number(state!==b.coverage.cell_states[i]),0)
 const dynamic=useMemo(()=>{
  const a=azimuth*Math.PI/180,d=dip*Math.PI/180
  const axis:[number,number,number]=[Math.sin(a)*Math.cos(d),Math.cos(a)*Math.cos(d),Math.sin(d)]
  const pivot:[number,number,number]=[b.bounds.min_x+(b.coverage.grid_cols-1)*b.resolution/2,b.bounds.min_y+(b.coverage.grid_rows-1)*b.resolution/2,b.base[2]]
  return {coords,scale,mask,states:Object.fromEntries(rows.map(r=>[r.index,r.state])),...(mode==='rigid'?{axis,pivot}:{})}
 },[b,mode,azimuth,dip,coords,scale,rows,mask])
 const s=rows.find(r=>r.id===selected)??rows[0]
 const choose=(index:number)=>{const st=stations.find(x=>x.index===index);if(st)pick(st.id)}
 const exportFrame=()=>csvV(save,'talud-'+stage,rows.map(r=>({...r,terrain:demo?'demo':'active',
  radar_e:b.radar[0],radar_n:b.radar[1],radar_u:b.radar[2],base_e:b.base[0],base_n:b.base[1],base_u:b.base[2]})))
 return <div className="dyn50">
  <div className="bench-layout">
   <div className="bench-main">
    <div className="bench-canvas"><Suspense fallback={<p>Calculando la superficie…</p>}><Scene b={b} stations={stations} active={selected} onPick={choose} mode="local" angle={angle} time={time} showMotion={false} dynamic={dynamic}/></Suspense></div>
    <label className="bench-time">0 h<input aria-label="Tiempo del talud" type="range" min={0} max={24} step={1} value={time} onChange={e=>seek(+e.target.value)}/><b>{time} h</b></label>
    <div className="bench-line"><span>{names[mode]} · {demo?'Seis bancos':'Malla activa'}</span>
     <div className="dyn-scale">Vista {[1,100,250,500].map(x=><button type="button" key={x} aria-pressed={scale===x} onClick={()=>setScale(x)}>×{x}</button>)}</div>
    </div>
    <p>La escala amplifica solo la vista. Los cálculos y la descarga usan desplazamientos físicos.</p>
   </div>
   <div className="bench-side">
    <div className="bench-line"><h3>{titles[stage-50]}</h3><small>{time} h</small></div>
    {stage>=52&&<label>Modelo<select aria-label="Modelo dinámico" value={mode} onChange={e=>setMechanism(e.target.value as DynamicMode)}>
     {(Object.keys(names) as DynamicMode[]).filter(k=>stage!==52||!['rigid','local'].includes(k)).map(k=><option key={k} value={k}>{names[k]}</option>)}
    </select></label>}
    {mode==='rigid'&&<>
     <div className="dyn-pair">
      <Range title="Azimut" values={[0,45,90,135,180,225,270,315]} v={azimuth} set={az} unit="°"/>
      <Range title="Inclinación" values={[-90,-60,-30,0,30,60,90]} v={dip} set={incline} unit="°"/>
     </div>
     <Range title="Giro final" v={angle} set={rotate} unit=" mrad" values={[-.3,-.15,0,.15,.3]}/>
     <p>Azimut horario desde el norte. Inclinación positiva hacia arriba. Pivote a cota {fmtV(b.base[2],1)} m.</p>
    </>}
    {stage===54&&<>
     <div className="dyn-pair">
      <Range title="Atmósfera σ" values={[0,.25,.5,1,2]} v={sigma} set={setSigma} unit=" mm"/>
      <Range title="Semilla" values={[54,82,131,409]} v={seed} set={setSeed}/>
     </div>
     <label><input type="checkbox" checked={noise} onChange={e=>toggle(e.target.checked)}/> Ruido instrumental</label>
    </>}
    <div className="bench-chips">{rows.map(r=><button key={r.id} className={'bench-'+r.kind} type="button" aria-pressed={r.id===s?.id} onClick={()=>pick(r.id)}>{r.id}</button>)}</div>
    {!s?<p>Vuelve a Instalación para fijar instrumentos en la malla.</p>:<>
     <div className="bench-id">{s.id} · Nodo {s.index} · {stateName[s.state]}</div>
     {stage<=52&&<>
      <div className="dyn-magnitude"><span>Desplazamiento 3D</span><b>{fmt(s.magnitude_mm)} mm</b></div>
      <dl>{[s.e_mm,s.n_mm,s.u_mm].map((v,j)=><div key={j}><dt>{['Este','Norte','Vertical'][j]}</dt><dd>{fmt(v)} mm</dd></div>)}</dl>
      {stage===50&&<p>La deformación circular comienza en la parte alta. La activación llega al pie a las 6 h.</p>}
      {stage===52&&<p>{mode==='planar'?'Deslizamiento hacia el sur con descenso.':mode==='wedge'?'Los flancos convergen hacia el eje de la cuña.':'Vectores tangenciales con movimiento variable según la altura.'} Campo cinemático prescrito.</p>}
     </>}
     {stage===53&&<>
      {whole&&<div className="dyn-shadow" role="status">{mask?<><b>{visible} visibles · {mask.length-visible!} en sombra</b><br/>Cambios respecto al inicio · {changed}</>:maskData?.coords===coords?'Mapa no disponible · solo estaciones':'Calculando visibilidad…'}</div>}
      <table><caption>Estado por estación</caption><thead><tr><th>ID</th><th>Inicial</th><th>Actual</th><th>LOS mm</th></tr></thead>
       <tbody>{rows.map(r=><tr className={r.id===s.id?'chosen':''} key={r.id}><td>{r.id}</td><td>{stateName[r.initial]}</td><td>{stateName[r.state]}</td><td>{fmt(r.los_mm)}</td></tr>)}</tbody></table>
      <p>{probe?'B1 es un testigo GNSS adicional junto al límite de sombra. ':''}La sombra deja la lectura radar vacía.{!demo?' En malla activa se calculan solo las estaciones.':''}</p>
     </>}
     {stage===54&&<>
      <dl>{[['Radar ideal',s.los_mm],['Atmósfera',s.atmosphere_mm],['Ruido radar',s.noise_mm],['Radar observado',s.radar_mm],...(s.kind==='P'?[['Prisma ideal',s.prism_ideal_mm],['Prisma observado',s.prism_mm]]:[['GNSS Este',s.gnss_e_mm],['GNSS Norte',s.gnss_n_mm],['GNSS vertical',s.gnss_u_mm]])].map(([k,v])=><div key={String(k)}><dt>{k}</dt><dd>{fmt(v as number|null)} mm</dd></div>)}</dl>
     </>}
     <button type="button" className="bench-export" onClick={exportFrame}>Exportar CSV</button>
    </>}
   </div>
  </div>
  <footer>Corte instantáneo · Radar LOS positivo al alejarse · Prisma con visual libre supuesta · Ensayo sintético sin uso operacional</footer>
 </div>
}
