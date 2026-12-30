import {useMemo,useState} from 'react'
import {estimate,fusion,fusionCsv,stations} from './radarFusion'
import type {MeasuredRow} from './instrument'
import {zoneStates,type ZoneConfig} from './zones'
import './RadarView.css'

const format=new Intl.NumberFormat('es-CL',{maximumFractionDigits:3})
const f=(n:number|null|undefined)=>n==null?'—':format.format(n)
type Sample={time:number;los:number|null}
const jointColor='#53cea0'
function Signals({lines}:{lines:{name:string;data:Sample[];color:string}[]}) {
  const limit=Math.max(.05,...lines.flatMap(l=>l.data.map(r=>Math.abs(r.los??0))))
  const end=Math.max(1,...lines.map(l=>l.data[l.data.length-1]?.time??0))
  return <figure className="rf-plot"><figcaption>Desplazamiento (mm)
    {lines.map(l=><span key={l.name} style={{borderColor:l.color}}>{l.name}</span>)}</figcaption>
    <svg viewBox="0 0 580 204" role="img" aria-label="Series LOS por radar y desplazamiento conjunto">
      {[0,1,2].map(i=><g key={i}><line x1="60" x2="555" y1={20+74*i} y2={20+74*i} stroke="currentColor" opacity=".18"/>
        <text x={53} y={24+74*i} textAnchor="end">{f((1-i)*limit)}</text></g>)}
      {[0,1,2,3,4].map(i=><text key={i} x={60+i*123.75} y={193} textAnchor="middle">{f(i*end/4)} h</text>)}
      {lines.map(l=>{
        let move=true,d=''
        for(const {time,los} of l.data) {
          if(los===null){move=true;continue}
          d+=(move?'M':'L')+(60+495*time/end).toFixed(2)+' '+(94-74*los/limit).toFixed(2)
          move=false
        }
        return <path key={l.name} fill="none" stroke={l.color} strokeWidth={l.color===jointColor?2.8:2} d={d}/>
      })}
    </svg></figure>
}
const states:Record<string,string>={off:'Desactivado',ended:'Fin de serie',outage:'En corte',ok:'Disponible',coherence:'Sin coherencia',geometry:'Sin cobertura',tracking:'Sin seguimiento'}
export function RadarView({zones,source,save}:{zones:ZoneConfig;source?:MeasuredRow[];save:(name:string,b:Blob)=>void}) {
  const points=useMemo(()=>zoneStates(zones,0),[zones])
  const [zone,setZone]=useState(points[0]!.id)
  const [active,setActive]=useState([true,true,true])
  const [azimuth,setAzimuth]=useState(45)
  const [outage,setOutage]=useState(false)
  const [sigma,setSigma]=useState(.02)
  const [step,setStep]=useState(180)
  const [actual,setActual]=useState(false)
  const ids=useMemo(()=>Array.from(new Set(source?.map(r=>r.radar))),[source])
  const setup=useMemo(()=>({zone,active,azimuth,outage,sigma}),[zone,active,azimuth,outage,sigma])
  const data=useMemo(()=>fusion(zones,setup,step),[zones,setup,step])
  const point=points.find(z=>z.id===zone)!
  const reading=data.records[step]!
  const series=actual?ids.map(id=>source!.filter(r=>r.radar===id&&r.time_h<=step/12).map(r=>({time:r.time_h,los:r.los_mm,state:r.status}))):data.sensors
  const lines=series.map((data,i)=>({data,name:actual?ids[i]!:stations[i]!.id,color:stations[i%3]!.color}))
  const joint=estimate(data.joint)
  const max=actual?Math.round((source?.[source.length-1]?.time_h??24)*12):Math.min(4320,Math.ceil(Math.max(24,point.collapse+1)*12))
  return <section className="rf-panel">
    <div className="rf-bar"><h3>Observación multirradar</h3>
      {ids.length>1 && <select aria-label="Fuente multirradar" value={actual?'active':'zones'} onChange={e=>{setStep(0);setActual(e.target.value==='active')}}>
        <option value="zones">Polígonos sintéticos</option><option value="active">Simulación actual</option>
      </select>}
      <button type="button" className="btn-compact" onClick={()=>{
        const csv=actual?['time_h,radar,status,los_mm',...lines.flatMap(l=>l.data.map(r=>[r.time,l.name,r.state,r.los].join(',')))].join('\r\n'):fusionCsv(data,setup)
        save('multirradar.csv',new Blob([csv],{type:'text/csv;charset=utf-8'}))
      }}>CSV de radares</button></div>
    {!actual && <div className="rf-bar">
      <label>Zona <select value={zone} onChange={e=>{setStep(0);setZone(e.target.value)}}>{points.map(p=><option key={p.id}>{p.id}</option>)}</select></label>
      <label>Azimut de avance <select value={azimuth} onChange={e=>setAzimuth(+e.target.value)}>{[0,30,45,60,90,135,180,225,270,315].map(a=><option key={a} value={a}>{a}°</option>)}</select></label>
      <label>Ruido σ (mm) <select value={sigma} onChange={e=>setSigma(+e.target.value)}>{[0,.01,.02,.05,.1].map(a=><option key={a} value={a}>{f(a)}</option>)}</select></label>
      <label><input type="checkbox" checked={outage} onChange={e=>setOutage(e.target.checked)}/> Corte en R2 <small>(16–18 h)</small></label>
    </div>}
    <label className="failure-time radar-clock">Corte <b>{f(step/12)} h</b>
      <input type="range" aria-label="Tiempo multirradar" min="0" max={max} value={step} onChange={e=>setStep(+e.target.value)}/>
      <span>{f(max/12)} h</span></label>
    <div className="rf-cards">
      {lines.map(({data:rows,color,name},i)=>{
        const last=rows[rows.length-1]
        const fit=estimate(rows)
        const used=actual || Math.abs(data.factors[i]!)>=.15
        return <article key={name} style={{borderTopColor:color}}>
          <label>{!actual&&<input aria-label={name+' activo'} type="checkbox" checked={active[i]} onChange={()=>setActive(active.map((b,j)=>j===i?!b:b))}/>} <b>{name}</b></label>
          <small>{last?.state==='ok'&&!used?'Proyección débil':states[last?.state??'off']}</small>
          <strong>{f(last?.los)} mm</strong>
          <div>v · {f(fit.velocity)} mm/hr</div><div title={fit.reason}>Falla · {f(fit.failure)} h</div>
          {!actual&&<small>Factor LOS · {f(data.factors[i])}</small>}
        </article>
      })}
      {!actual&&<article style={{borderTopColor:jointColor}}><b>Conjunto</b><small>{reading.n}/3 aptos</small>
        <strong>{f(reading.estimated)} mm</strong><div>v · {f(joint.velocity)} mm/hr</div>
        <div title={joint.reason}>Falla · {f(joint.failure)} h</div><small>Residuo RMS · {f(reading.residual)} mm</small></article>}
    </div>
    <div className="rf-graphics">
      {!actual && <figure><figcaption>Geometría en planta · m</figcaption>
        <svg viewBox="-121 -32 560 392" role="img" aria-label="Posición de los radares y zona seleccionada">
          <rect x="0" y="0" width="320" height="180" rx="8" fill="currentColor" opacity=".045"/>
          {zones.zones.map(z=><polygon key={z.id} points={z.vertices.map(p=>p.x+','+(180-p.y)).join(' ')} stroke={z.id===zone?jointColor:'currentColor'} fill={z.id===zone?jointColor:'currentColor'} fillOpacity={z.id===zone ? 0.38 : 0.1} strokeWidth="2"/>)}
          {points.map(z=><text key={z.id} x={z.x} y={180-z.y+6} textAnchor="middle">{z.id}</text>)}
          {stations.map((r,i)=><g key={r.id} opacity={active[i]?1:.3}>
            <line x1={r.position[0]} y1={180-r.position[1]} x2={point.x} y2={180-point.y} stroke={r.color} strokeWidth="3" strokeDasharray={reading.status[i]==='ok'?'6 4':'1 8'}/>
            <circle cx={r.position[0]} cy={180-r.position[1]} r="9" fill={r.color}/>
            <text x={r.position[0]} y={210-r.position[1]} textAnchor="middle">{r.id}</text>
          </g>)}
        </svg></figure>}
      <Signals lines={actual?lines:[...lines,{name:'Conjunto',color:jointColor,data:data.joint}]}/>
    </div>
    <p>{actual?'Cada radar se muestra por separado porque su cobertura puede incluir nodos diferentes.':
      'Ensayo de los polígonos en planta con visibilidad supuesta. El ajuste conjunto estima movimiento horizontal en el azimut indicado. Requiere dos lecturas con |factor LOS| ≥ 0,15.'} Velocidad a 60 min y ajuste inverso a 180 min. La raya indica datos insuficientes. Solo para simulación.</p>
  </section>
}
