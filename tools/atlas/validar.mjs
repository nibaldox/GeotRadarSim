// ATLAS. Ejecutar con Node 22+ desde frontend o pasar su ruta como primer argumento.
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
const base=resolve(process.argv[2] ?? '.')
const {build}=createRequire(resolve(base,'package.json'))('esbuild')
const modules=['los','simulate','simulateArea','pixels','instrument','radarFusion','zones','forecast','backtestEngine','adaptive','uncertainty','failureCases','dataset','temporal']
import {existsSync} from 'node:fs'
if(existsSync(resolve(base,'src/geolab/auditCases.ts'))) modules.push('auditCases')
const bundle=await build({stdin:{contents:modules.map(s=>'export * from "./'+s+'.ts"').join('\n'),loader:'ts', resolveDir:resolve(base,'src/geolab')},bundle:true,write:false,format:'esm',platform:'node'})
const m=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const near=(x,y)=>Number.isFinite(x)&&Math.abs(x-y)<=1e-8*(1+Math.abs(y))
let passed=0, failed=0
function check(name,condition,detail=''){
  if(condition)passed++
  else failed++
  console.log(condition?'OK':'FALLO',name,detail)
}
const terrain={terrain_id:'sintetico',grid:[[0,0,0],[0,0,0],[0,0,0]],resolution:10,bounds:{min_x:0,min_y:0,max_x:20,max_y:20}}
const poly={vertices:[{x:0,y:0},{x:20,y:0},{x:20,y:20},{x:0,y:20}]}
const radar={terrain_id:terrain.terrain_id,id:'A',position:[-20,0,0],coverage:{grid_rows:3,grid_cols:3,resolution:10,cell_states:new Uint8Array([5,4,4,4,4,4,4,4,4])}}
const clean={seed:42,sigmaMm:0,atmosphereMm:0,lossPct:0,outageStartH:0,outageDurationMin:0,blastH:0,blastMm:0}
const config=(profile,duration_hr,step_min,d)=>({profile,duration_hr,step_min,final_enu_mm:[d,0,0]})
function pixels(cfg,instr=clean,limit=0){
  const area=m.simulateArea(terrain,[radar],poly,cfg)
  return m.createPixels(terrain,[radar],area,instr,limit)
}
const irregular=pixels(config('progresivo',3.5,40,12.25))
const acc=[irregular.analyze('A',6,0).acceleration[0],irregular.history('A',0,0).at(-1).acceleration,irregular.summary('A',0).at(-1).acceleration]
check('A1 · aceleración en intervalo final corto, esperado 2 mm/h²',acc.every(a=>near(a,2)),acc)
const cfg=config('lineal',24,5,576)
const cuts=pixels(cfg,clean,2).history('A',0,0).filter(r=>r.status==='tracking')
check('A2 · saltos de exactamente 2 mm, esperado 0 rechazos',cuts.length===0,{rechazos:cuts.length,primero:cuts[0]?.time})
const outage={...clean,outageStartH:0.5,outageDurationMin:25}
const cell=m.measure(m.simulateCell(terrain,[radar],0,cfg),outage,[radar])
const pix=pixels(cfg,outage).history('A',0,0)
const times=[cell,pix].map(rows=>rows.flatMap((r,i)=>r.status==='outage'?[i*5]:[]))
check('A3 · corte [30,55) min en celda y píxel',times.every(t=>isDeepStrictEqual(t,[30,35,40,45,50])),times)
const los=(position,v,index=0)=>m.observe(terrain,position,radar.coverage,index,v).los_mm
check('LOS · signo, transversal, sombra',los([-20,0,0],[7,0,0])===7&&los([20,0,0],[7,0,0])===-7&&los([-20,0,0],[0,7,0])===0&&los([-20,0,0],[7,0,0],1)===null)
const err=[1,.1,.01].map(h=>Math.abs((Math.hypot(3000+7*h,4000-h)-5000)/h-los([-3,-4,0],[7,-1,0])))
check('LOS · convergencia al reducir el paso',err[2]<err[1]/8&&err[1]<err[0]/8&&near(los([-3,-4,0],[7,-1,0]),3.4),err)
for(const [profile,d] of [['estable',0],['lineal',8],['progresivo',16]]){
 const rows=pixels(config(profile,4,5,d)).history('A',0,0)
 check(profile+' · segundos convertidos a horas',rows.every(({time,los,velocity,acceleration},i)=>{
  const t=i*300/3600
  return near(time,t)&&near(los,d===16?t*t:d*t/4)&&(i===0?velocity===null:near(velocity,d===16?2*t-1/12:d/4))&&(i<2?acceleration===null:near(acceleration,d===16?2:0))
 }))
}
for(const onset of [4,10]){
 const zones=[0,90].map((dx,k)=>({id:k?'B':'A',onset:k?onset:3,duration:6,amplitude:32,vertices:poly.vertices.map(({x,y})=>({x:x+dx,y}))}))
 const [,z]=m.zoneSchedule({...m.defaultZones,zones})
 check('Frente 90 m a 18 m/h, habilitación '+onset,z.arrival===8&&z.onset===Math.max(onset,8)&&m.zoneState(z,z.onset+3).los===4&&m.zoneState(z,z.onset+6).los===null)
}
check('Fusión · recuperación y abstención',near(m.combine([8,-4,null],[1,-.5,1]).estimated,8)&&m.combine([8,null,null],[1,-.5,1]).estimated===null)
const factor=a=>m.stations.map(r=>m.projection(120,90,a,r.position))
console.log('Fusión 10 mm a 75°, guía supuesta 45°',m.combine(factor(75).map(f=>10*f),factor(45)))
const ideal=p=>Array.from({length:277},(_,i)=>{const time=i/12,q=Math.log1p(-time/24);return {time,los:18*(p===1?q:Math.expm1((1-p)*q)/(1-p))}})
const input=ideal(1)
const prefix=input.slice(0,241)
const prev=m.backtest(input,24,60,180).records.filter(r=>r.cutH<=20)
const changed=m.backtest(input.map(r=>r.time>20?{time:r.time,los:999}:r),null,60,180).records.filter(r=>r.cutH<=20)
const naked=arr=>arr.map(({errorMin,...rest})=>rest)
check('Backtest · futuro alterado, referencia oculta y serie truncada',isDeepStrictEqual(naked(prev),naked(changed))&&isDeepStrictEqual(prev,m.backtest(prefix,24,60,180).records))
const mc={seed:42,sigmaMm:0,speedMin:60,fitMin:180,replicas:64}
const zero=m.runMonteCarlo(prefix,mc)
const noise=()=>m.runMonteCarlo(prefix,{...mc,sigmaMm:.1})
check('Monte Carlo · ruido nulo, semilla repetida y último dato ausente',zero.issued===64&&zero.p05===zero.p95&&near(zero.p50,m.predict(prefix,60,180).failureH)&&isDeepStrictEqual(noise(),noise())&&m.runMonteCarlo([...prefix,{time:21,los:null}],mc).issued===0)
for(const name of ['stable','linear','pulse']){
 const series=m.failureCase(name).observed
 const n=series.filter((_,i)=>i%6===0&&m.adaptive(series.slice(0,i+1)).selected).length
 check('Control '+name+' · emisiones sobre 49 cortes',n===0,n)
}
const data=m.generateDataset(120,176)
const parse=async b=>(await b.text()).trim().split('\n').map(JSON.parse)
const labels=await parse(data.labels), obs=await parse(data.observations)
const truth=new Map(labels.map(l=>[l.case_id,l]))
const counts=new Map(),last=new Map()
let invalid=0,missing=0
for(const r of obs){
 const key=r.case_id+r.radar, p=last.get(key), index=counts.get(key)??0
 const v=p&&p.los_mm!==null&&r.los_mm!==null?(r.los_mm-p.los_mm)*12:null
 if(Object.keys(r).sort().join()!=='case_id,los_mm,radar,split,status,time_h,velocity_mm_hr'||r.split!==truth.get(r.case_id)?.split||r.time_h!==index/12||index>240||(r.status==='ok')!==(r.los_mm!==null)||(v===null?r.velocity_mm_hr!==null:!Number.isFinite(r.velocity_mm_hr)||Math.abs(v-r.velocity_mm_hr)>.000125001))invalid++
 if(r.los_mm===null)missing++
 last.set(key,r)
 counts.set(key,index+1)
}
check('VIGÍA · etiquetas, separación, reloj, ausencias y velocidades',!invalid&&truth.size===120&&labels.length===120&&counts.size===360&&obs.length===86760&&missing===data.manifest.missing&&labels.every(l=>l.failure_within_6h===(l.failure_h>20&&l.failure_h<=26)),{invalid,missing})
// Oráculo de dos regresiones por mínimos cuadrados, sin recurrencia del motor.
// Especializado en series ideales, monótonas y negativas de cadencia 5 min.
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length
function regression(x,y){
 const u=mean(x),v=mean(y)
 let xx=0,xy=0,yy=0
 for(let k=0;k<x.length;k++){
  xx+=(x[k]-u)**2
  xy+=(x[k]-u)*(y[k]-v)
  yy+=(y[k]-v)**2
 }
 const slope=xy/xx
 return {slope,r2:xy**2/(xx*yy),zero:u-v/slope,start:v+slope*(x[0]-u)}
}
function reference(rows,cut){
 const candidates=[]
 for(const s of [6,12,24,36]){
  const velocities=[]
  for(let end=s;end<=cut*12;end++){
   const samples=rows.slice(end-s,end+1)
   const x=samples.map(r=>r.time)
   const speed=regression(x,samples.map(r=>r.los)).slope
   velocities.push({time:mean(x),y:-1/speed})
  }
  for(const n of [12,24,36,72,144]){
   const valid=[]
   for(const k of [24,18,12,6,0]){
    const end=velocities.length-k
    if(end<=n)continue
    const segment=velocities.slice(end-n-1,end)
    const fit=regression(segment.map(r=>r.time),segment.map(r=>r.y))
    if(fit.r2>=.8&&fit.zero>cut-k/12&&-fit.slope*n/12>=fit.start*.05&&fit.slope<0)valid.push({...fit,k})
   }
   if(valid.length<4||valid.at(-1).k!==0)continue
   const failureH=valid.at(-1).zero
   const values=valid.map(r=>r.zero)
   const rangeMin=(Math.max(...values)-Math.min(...values))*60
   const limit=Math.min(90,Math.max(30,12*(failureH-cut)))
   if(rangeMin>limit) continue
   const meanR2=mean(valid.map(r=>r.r2))
   const score=rangeMin/limit+(5-valid.length)*.4+1-meanR2
   candidates.push({score,speed:s*5,fit:n*5,failureH,rangeMin,meanR2,errorMin:60*(failureH-24)})
  }
 }
 return candidates.sort((a,b)=>a.score-b.score)[0]
}
const powers=[.8,1,1.2]
const page=new Map()
if(m.auditCases)for(let cut=12;cut<=23;cut++)page.set(cut,m.auditCases(cut))
for(const p of powers){
 const rows=ideal(p), failures=[], errors=[]
 for(let cut=12;cut<=23;cut++){
  const ref=reference(rows,cut)
  const selected=m.adaptive(rows.slice(0,cut*12+1)).selected
  const actual=m.auditCases?page.get(cut).find(r=>r.power===p):{...selected,failureH:selected?.failureH??null,errorMin:selected?(selected.failureH-24)*60:null}
  const keys=['speed','fit','meanR2','rangeMin','failureH','errorMin']
  if(!actual||(ref?!keys.every(k=>near(actual[k],ref[k])):actual.failureH!==null))failures.push({cut,ref,actual})
  if(actual?.errorMin!=null)errors.push(actual.errorMin)
  if(cut===20)console.log('Corte 20 h',p,ref)
 }
 check('Selector p='+p+' · 12 cortes, 12 a 23 h, escala ±200 min',!failures.length&&errors.every(e=>Math.abs(e)<=200),{fallos:failures,emitidos:errors.length,sesgo:mean(errors),MAE:mean(errors.map(Math.abs)),tardios:errors.filter(e=>e>0).length})
}
console.log({passed,failed,conAuditCases:!!m.auditCases})
process.exitCode=failed?1:0
