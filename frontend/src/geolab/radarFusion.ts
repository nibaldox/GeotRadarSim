import { measure } from './instrument'
import { predict, type Observation } from './forecast'
import { zoneSchedule, zoneState, type ZoneConfig } from './zones'

/** Coordenadas del plano de ensayo en metros, elevación del objetivo igual a cero. */
export const stations = [
  { id:'R1', position:[-80, 25, -45] as const, color:'#54c6ed' },
  { id:'R2', position:[400, 80, 10] as const, color:'#ffab63' },
  { id:'R3', position:[160, -135, -75] as const, color:'#be96fe' },
]
export type RadarSetup = { active:boolean[]; outage:boolean; azimuth:number; sigma:number; zone:string }
export function projection(x:number,y:number,angle:number,position:readonly number[]) {
  const east=x-position[0]!, north=y-position[1]!, up= -position[2]!
  const rad=angle*Math.PI/180
  return (east*Math.sin(rad)+north*Math.cos(rad))/Math.hypot(east,north,up)
}

/** Estimación escalar por mínimos cuadrados para una dirección horizontal asumida. */
export function combine(values:(number|null)[], factors:number[]) {
  let n=0, sum=0, denom=0
  for(const [i,v] of values.entries()) {
    const f=factors[i]!
    if(v===null || !Number.isFinite(v) || !Number.isFinite(f) || Math.abs(f)<0.15) continue
    n++
    sum+=f*v
    denom+=f*f
  }
  const estimated=n>=2 ? sum/denom : null
  let rss=0
  if(estimated!==null) values.forEach((v,i)=>{
    const f=factors[i]!
    if(v!==null && Number.isFinite(v) && Number.isFinite(f) && Math.abs(f)>=0.15) rss+=(v-f*estimated)**2
  })
  return { n, estimated, residual: estimated===null ? null : Math.sqrt(rss/n) }
}
export function fusion(zones:ZoneConfig, setup:RadarSetup, step:number) {
  const schedule=zoneSchedule(zones)
  const cell=schedule.findIndex(z=>z.id===setup.zone)
  if(cell<0 || !Number.isInteger(step) || step<0 || step>4320) throw new RangeError('Zona u hora fuera de rango')
  const guide=Array.from({length:step+1},(_,i)=>zoneState(schedule[cell]!,i/12))
  const {x,y}=guide[0]!
  const factors=stations.map(r=>projection(x,y,setup.azimuth,r.position))
  const sensors=stations.map((radar,j)=>{
    const rows=guide.map((z,i)=>({
      time_h:i/12,radar:radar.id,state:5,velocity_mm_hr:null,
      los_mm:z.los===null ? null : z.los*factors[j]!,
    }))
    const obs=measure(rows,{seed:176,sigmaMm:setup.sigma,atmosphereMm:0,lossPct:0,
      outageStartH:16,outageDurationMin:setup.outage && j===1?120:0,blastH:0,blastMm:0},[radar])
    return obs.map((r,i)=>({time:r.time_h,los:setup.active[j]?r.los_mm:null,
      state:!setup.active[j]?'off':guide[i]!.los===null?'ended':r.status}))
  })
  const records=guide.map((_,i)=>{
    const measurements=sensors.map(series=>series[i]!.los)
    return {time:i/12,measurements,status:sensors.map(s=>s[i]!.state),...combine(measurements,factors)}
  })
  const joint:Observation[]=records.map(r=>({time:r.time,los:r.estimated}))
  return { sensors, factors, records, joint }
}
export function estimate(rows:readonly Observation[]) {
  const fit=predict(rows,60,180)
  const point=fit.points[fit.points.length-1]
  return {failure:fit.failureH,velocity:point?.velocity??null, reason:fit.reason}
}
export function fusionCsv(data: ReturnType<typeof fusion>, setup:RadarSetup) {
  const header='time_h,zone,azimuth_deg,r1_factor,r2_factor,r3_factor,r1_status,r2_status,r3_status,r1_mm,r2_mm,r3_mm,n_used,guide_estimate_mm,residual_rms_mm'
  return [header,...data.records.map(r=>[r.time,setup.zone,setup.azimuth,...data.factors,...r.status,...r.measurements,
    r.n,r.estimated,r.residual].join(','))].join('\r\n')+'\r\n'
}
