#!/usr/bin/env node
// GEOLAB · ATLAS · Banco sintético de ruptura, sólo en memoria.
// Desde la raíz: node tools/atlas/rupture.mjs frontend 65 [ruta/a/Ejemplos]
// Las funciones de GEOLAB se llaman exclusivamente para obtener salidas bajo prueba.
import {createRequire} from 'node:module'
import {readFileSync,existsSync} from 'node:fs'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'

const frontend=resolve(process.argv[2]??'frontend'), src=resolve(frontend,'src/geolab')
const last=Number(process.argv[3]??65), files=process.argv[4]
if(!Number.isInteger(last)||last<55||last>65)throw RangeError('Se requiere un sprint de 55 a 65')
const require=createRequire(resolve(frontend,'package.json')), esbuild=require('esbuild')
const sha=path=>createHash('sha256').update(readFileSync(path)).digest('hex')
console.log('ATLAS 55–'+last,process.version,'esbuild',esbuild.version,'oráculo',sha(process.argv[1]))
for(const f of ['rupture.ts','ruptureStudy.ts','RuptureLab.tsx','VoightView.tsx','RuptureScene.tsx']){
  if(existsSync(resolve(src,f)))console.log(f,sha(resolve(src,f)))
}
function load(contents){
  const {outputFiles}=esbuild.buildSync({
    stdin:{contents,loader:'tsx',resolveDir:src},platform:'node',bundle:true,write:false,
    format:'cjs',jsx:'automatic',packages:'external',loader:{'.css':'empty'},
  })
  const ref={exports:{}}
  new Function('module','exports','require',outputFiles[0].text)(ref,ref.exports,require)
  return ref.exports
}
const engine=load("export * from './rupture';export * from './ruptureStudy'")
const {rupture,signal,profile,reach,samples,events}=engine
const totals={},counts={},errors={}
let nTests=0,failures=0
const tolerances={potential:1e-6,kinetic:1e-6,lost:1e-6,balance:1e-6,mass:1e-8,delta:1e-7,
  reading:1e-7,gamma:1e-9,travel:1e-10,vy:1e-11,vz:1e-11,flight:1e-12,t:1e-12,impact:1e-12}
function test(stage,title,run){
  if(stage>last)return
  const label=String(stage)
  const maxima=errors[label]??={}
  const tally=totals[label]??=[0,0]
  let n=0,bad=0,first,detail
  function check(result,msg){
    n++
    if(!result){bad++;first??=msg}
  }
  function eq(a,e,msg,custom={}){
    for(const [key,value] of Object.entries(e)){
      const actual=a?.[key],k=key.replace(/^(?:sample|alt|event)_/,'')
      const eps=custom[k]??tolerances[k]??1e-10
      if(Number.isFinite(actual)&&Number.isFinite(value)){
        const diff=Math.abs(actual-value)
        if(diff>0)maxima[k]=Math.max(maxima[k]??0,diff)
        check(diff<=eps,{msg,key,actual,expected:value,diff,eps})
      }else check(actual===value,{msg,key,actual,expected:value})
    }
  }
  function rows(a,e,msg){
    check(Array.isArray(a)&&a.length===e.length,{msg,count:a?.length,expected:e.length})
    e.forEach((row,i)=>eq(a?.[i],row,{msg,i}))
  }
  try{detail=run({check,eq,rows})}catch(err){check(false,err.stack)}
  const pass=bad===0&&n>0
  counts[label]=(counts[label]??0)+n
  tally[0]+=Number(pass);tally[1]++;nTests++;failures+=Number(!pass)
  console.log(pass?'OK':'FALLO',stage,title,JSON.stringify({n,bad,first,detail}))
}
const seq=(n,fn)=>Array.from({length:n},(_,i)=>fn(i))
function rejects(operation){try{operation()}catch(err){return err instanceof RangeError}return false}
const g=9.81,start=18*3600,base={H:15,B:6,D:4,W:12,rho:2600,v0:3}
const options={H:[10,15,20],B:[4,6,8],D:[3,4,5],W:[8,12,16],rho:[2300,2600,2900],v0:[1,3,5]}
const all=Object.entries(options).reduce((list,[key,values])=>list.flatMap(item=>values.map(v=>({...item,[key]:v}))),[{}])
const subset=[base,all[0],all.at(-1),all[100],all[510],all[311]]
// Referencia independiente. Se integra una velocidad parabólica mediante Simpson,
// exacto para esta ley. La duración del vuelo se obtiene acotando el cruce con z=0.
function advance(u){
  if(u>=1)return 1
  if(u<=0)return 0
  const rate=x=>6*x*(1-x)
  return u*(4*rate(u/2)+rate(u))/6
}
function impact(H){
  let a=0,b=8
  for(let i=0;i<56;i++){
    const m=(a+b)/2
    if(g*m*m<2*H)a=m
    else b=m
  }
  return (a+b)/2
}
// El instante de contacto se etiqueta con el convenio de doble precisión del contrato.
function reference(c,hour,sec=0){
  const {D,H,B,W,v0,rho}=c, flight=impact(H)
  const phase=hour<12?'fracture':hour<18?'slide':sec<Math.sqrt(2*H/g)?'flight':'rest'
  const u=(hour-12)/6
  const depth=B*advance(hour/12),dy=phase==='rest'?v0*flight:v0*sec
  const y=dy-D*advance(1-u),gap=D+y
  const vy=phase==='flight'?v0:phase==='slide'?D*u*(1-u)/3600:0
  const vz=phase==='flight'?-g*sec:0
  const z=phase==='rest'?0:H+sec*vz/2
  // Volúmenes por intersección de prismas. El vacío bajo el bloque no es relleno.
  const volume=W*B*D,mass=rho*volume
  const overlapY=Math.max(0,Math.min(0,y+D)-Math.max(-D,y))
  const overlapZ=Math.max(0,Math.min(z+B,H+B)-Math.max(H,z))
  const cut=volume-overlapY*overlapZ*W
  // Integral vertical del peso. Pérdida por las dos componentes de velocidad entrantes.
  const potential=(g*rho*D*W/2)*((z+B)**2-z**2)
  const kinetic=mass*Math.hypot(vz,vy)**2/2
  const lost=phase==='rest'?mass*Math.hypot(g*flight,v0)**2/2:0
  return {hour,sec,phase,depth,gap,y,z,vy,vz,flight,volume,mass,potential,kinetic,lost,cut,fill:cut}
}
function select(obj,keys){return Object.fromEntries(keys.split(' ').map(k=>[k,obj[k]]))}
const pre='hour sec phase depth gap y z vy vz'
const clocks=[[0,0],[8,0],[12,0],[14,0],[15,0],[16,0],[17.99999,0],[18,0],[18,.6],[18,1],[18,1.2],[18,1.5],[18,3]]
test(55,'Parámetros de referencia, unidades y dominio de los dos relojes',({check,eq})=>{
  eq(engine.DEFAULT,base,'configuración inicial')
  for(const key of Object.keys(base))for(const value of [0,-.01,NaN,Infinity,-Infinity,Number.MAX_VALUE]){
    check(rejects(()=>rupture({...base,[key]:value},18,1)),[key,String(value)])
  }
  for(const [h,s] of [[-1,0],[18.1,0],[NaN,0],[Infinity,0],[18,-1],[18,NaN],[18,Infinity],[17.999,.01],[0,1]]){
    check(rejects(()=>rupture(base,h,s)),[String(h),String(s)])
  }
})
test(55,'Frente de fractura de arriba abajo, sin movimiento prematuro',({eq,check})=>{
  for(const c of all){
    let prev=0
    for(const h of [0,.01,2.5,6,8,11,11.99999,12]){
      const a=rupture(c,h,0)
      eq(a,select(reference(c,h),pre),[c,h])
      check(a.depth>=prev&&a.depth<=c.B,{c,h,depth:a.depth,prev})
      prev=a.depth
    }
  }
  return {cases:all.length,at8:rupture(base,8,0).depth}
})
test(55,'Ritmo de propagación en m/h y profundidad complementaria',({eq})=>{
  const d=.0001
  for(const c of subset)for(const h of [.5,3,6,10,11.5]){
    const depth=t=>rupture(c,t,0).depth
    eq({rate:(depth(h+d)-depth(h-d))/(2*d),sum:depth(h)+depth(12-h)},
      {rate:c.B*h*(12-h)/288,sum:c.B},[h,c],{rate:1e-9})
  }
  return {peakRate_m_h:base.B/8}
})
test(56,'Deslizamiento impuesto y cara trasera. Conversión h a s',({eq,check})=>{
  for(const c of all){
    let prev=0
    for(const h of [12,12.0001,13.25,14,15,16,17.5,17.99999]){
      const a=rupture(c,h,0)
      eq(a,select(reference(c,h),pre),[c,h])
      check(a.gap>=prev&&a.gap<=c.D&&a.y<=0&&a.z===c.H,{c,h,prev,a})
      prev=a.gap
    }
  }
  return {cases:all.length,gap14:rupture(base,14,0).gap,maxVy:rupture(base,15,0).vy}
})
test(56,'Derivación por diferencias centrales en segundos y continuidad de posición',({eq})=>{
  for(const c of subset){
    const d=.25
    for(const h of [12.1,14,15,16.75,17.9]){
      const at=s=>rupture(c,h+s/3600,0)
      eq({vy:(at(d).y-at(-d).y)/(2*d)},{vy:at(0).vy},[h,c])
    }
    eq(rupture(c,18-1e-6,0),{y:0,vy:0,z:c.H},c,{vy:1e-9})
    eq(rupture(c,18,0),{y:0,vy:c.v0,z:c.H},c)
  }
})
test(57,'Vuelo, primer contacto y detención sin rebote ni penetración',({eq,check})=>{
  for(const c of all){
    const end=Math.sqrt(2*c.H/g)
    for(const t of [0,.001,.5,1,end/2,end-1e-8,end,end+1e-8,3,30]){
      const a=rupture(c,18,t)
      eq(a,select(reference(c,18,t),pre+' flight'),[c,t])
      check(a.z>=0&&a.z<=c.H&&a.y>=0&&a.gap>=c.D,{c,t,a})
    }
  }
  const a=rupture(base,18,1)
  return select(a,'y gap z vy vz flight')
})
test(57,'Velocidad, aceleración y posición por incrementos de 0,02 s',({eq})=>{
  const d=.02
  for(const c of subset)for(let t=.1;t<impact(c.H)-d;t+=.1){
    const a=rupture(c,18,t-d),b=rupture(c,18,t),z=rupture(c,18,t+d)
    eq({vy:(z.y-a.y)/(2*d),vz:(z.z-a.z)/(2*d),ay:(z.vy-a.vy)/(2*d),az:(z.vz-a.vz)/(2*d)},
      {vy:b.vy,vz:b.vz,ay:0,az:-g},[t,c])
  }
})
const fixed=[35,8],exposures=[.005,.02,.05],thresholds=[.25,.5,.75],heights=[2,8,20]
const radars=heights.map(z=>[35,z])
// El rango de referencia se calcula por Pitágoras, y la variación se racionaliza
// para evitar restar dos rangos similares. El operador de exposición sólo mira atrás.
function echo(c,h,t,[Y,Z]=fixed,d=.02,threshold=.5){
  const now=reference(c,h,t)
  const then=t>=d?reference(c,18,t-d):reference(c,Math.max(0,(3600*h+t-d)/3600),0)
  const dz=c.H-now.z,z0=Z-c.H-c.B/2
  const range=Math.sqrt((Y-now.gap)**2+(z0+dz)**2)
  const before=Math.sqrt(Y**2+z0**2)
  const delta=1000*(now.gap*(now.gap-2*Y)+dz*(dz+2*z0))/(range+before)
  const travel=Math.sqrt((now.gap-then.gap)**2+(now.z-then.z)**2)
  const gamma=1/Math.exp(10*travel)
  return {range,delta,travel,gamma,reading:gamma>=threshold?delta:null}
}
function read(c,h,t,r=fixed,d=.02,q=.5){return signal(c,rupture(c,h,t),r,d,q)}
test(58,'Exposición retrospectiva en reposo, deslizamiento, salida e impacto',({eq,check})=>{
  let kept=0,missing=0
  for(const c of subset)for(const d of exposures)for(const q of thresholds){
    const edge=impact(c.H)
    for(const [h,t] of [...clocks,[.0000001,0],[18,d/2],[18,d],[18,edge],[18,edge+d/2],[18,edge+2*d]]){
      const a=read(c,h,t,fixed,d,q)
      eq(a,echo(c,h,t,fixed,d,q),{c,h,t,d,q})
      check(a.gamma>=0&&a.gamma<=1&&a.travel>=0&&Number.isFinite(a.delta),{c,h,t,d,q,a})
      if(a.reading===null)missing++
      else kept++
    }
  }
  check(kept>0&&missing>0,{kept,missing})
  return {kept,missing,at06:read(base,18,.6)}
})
test(58,'Retención sintética, umbral inclusivo y lectura ausente frente a cero',({eq})=>{
  eq(read(base,0,0,fixed,.02,1),{delta:0,gamma:1,travel:0,reading:0},'inicio')
  const a=read(base,18,.6)
  eq(a,{reading:null},'pérdida a 0,6 s')
  eq(read(base,18,.6,fixed,.02,a.gamma),{reading:a.delta},'igualdad')
  eq(read(base,18,.6,fixed,.02,a.gamma+1e-8),{reading:null},'umbral superior')
  for(const d of exposures)for(const v0 of [1,3,5])for(const q of thresholds){
    const c={...base,v0}
    // Para una exposición completa en vuelo, el límite es un círculo de radio −0,1 ln q.
    const limit=-.1*Math.log(q)/d
    if(limit<=v0)continue
    const t=d/2+Math.sqrt(limit**2-v0**2)/g
    if(t<=d||t>=impact(c.H))continue
    for(const dt of [-1e-6,1e-6]){
      const a=read(c,18,t+dt,fixed,d,q)
      eq(a,{reading:dt<0?echo(c,18,t+dt,fixed,d,0).delta:null},[d,v0,q,t,dt])
    }
  }
  const rest=read(base,18,3,fixed,.02,1)
  eq(rest,{gamma:1,travel:0,reading:echo(base,18,3).delta},'recuperación')
  return {criticalTravel_m:-.1*Math.log(.5),rest:rest.reading}
})
test(58,'Rechazo de parámetros de adquisición incompatibles',({check})=>{
  for(const d of [0,-.1,NaN,Infinity])check(rejects(()=>read(base,18,1,fixed,d)),String(d))
  for(const q of [-.01,1.01,NaN,Infinity])check(rejects(()=>read(base,18,1,fixed,.02,q)),String(q))
  for(const r of [[NaN,2],[35,Infinity],[],[35],[Number.MAX_VALUE,Number.MAX_VALUE]]){
    check(rejects(()=>read(base,18,1,r)),String(r))
  }
})
// Intersección de una vertical de prueba con los sólidos inicial y actual.
// Se recorre cada zona del perfil de izquierda a derecha según su fase.
function columns(c,s){
  const {H,B,D}=c
  const knots=s.gap===0?[-D,0]:s.y<0?[-D,s.y,0,s.gap]:s.y===0?[-D,0,D]:[-D,0,s.y,s.gap]
  return seq(knots.length-1,i=>{
    const left=knots[i],right=knots[i+1],x=(left+right)/2
    const before=x<0?H+B:0,ground=x<0?H:0
    const inBlock=x>s.y&&x<s.gap
    const after=Math.max(ground,inBlock?s.z+B:0)
    const voidHeight=after-ground-(inBlock?B:0)
    return {left,right,before,after,voidHeight}
  })
}
test(59,'Perfil, vacío bajo el bloque y segmentos de longitud positiva',({rows,check})=>{
  let segments=0
  for(const c of all)for(const [h,t] of clocks){
    const list=profile(c,rupture(c,h,t))
    rows(list,columns(c,reference(c,h,t)),{c,h,t})
    check(list.every(a=>a.right>a.left&&a.voidHeight>=0),[c,h,t,list])
    segments+=list.length
  }
  return {segments,rest:profile(base,rupture(base,18,3))}
})
test(59,'Cubicación del perfil mediante integración de ocupación sólida',({eq})=>{
  for(const c of subset)for(const [h,t] of clocks){
    const s=rupture(c,h,t),list=profile(c,s)
    let net=0,air=0,solid=0
    for(const a of list){
      const area=(a.right-a.left)*c.W
      air+=a.voidHeight*area
      net+=(a.after-a.before)*area
      solid+=(a.after-a.voidHeight-(a.right<=0?c.H:0))*area
    }
    const e=reference(c,h,t)
    eq({air,net,solid},{air:Math.min(c.D,e.gap)*c.W*e.z,net:air,solid:e.volume},{c,h,t})
  }
  return {voidAt1_m3:base.D*base.W*(base.H-g/2)}
})
test(60,'Masa y diferencias de volumen por intersección de dos prismas',({eq,check})=>{
  for(const c of all)for(const [h,t] of clocks){
    const a=rupture(c,h,t)
    eq(a,select(reference(c,h,t),'volume mass cut fill'),{c,h,t})
    check(a.cut===a.fill&&a.cut>=0&&a.cut<=a.volume&&a.mass>0,[c,h,t,a])
  }
  return select(rupture(base,16,0),'volume mass cut fill')
})
test(60,'Balance de corte y relleno independiente a partir de las columnas',({eq})=>{
  for(const c of subset)for(const [h,t] of clocks){
    const a=rupture(c,h,t)
    let cut=0,fill=0
    for(const row of profile(c,a)){
      const diff=(row.after-row.voidHeight-row.before)*(row.right-row.left)*c.W
      cut+=Math.max(0,-diff)
      fill+=Math.max(0,diff)
    }
    eq(a,{cut,fill},{c,h,t})
  }
})
test(61,'Potencial por integración vertical, cinética y pérdida por impacto',({eq,check})=>{
  for(const c of all)for(const [h,t] of [...clocks,[18,Math.sqrt(2*c.H/g)]]){
    const a=rupture(c,h,t)
    eq(a,select(reference(c,h,t),'potential kinetic lost'),[c,h,t])
    check(a.potential>0&&a.kinetic>=0&&a.lost>=0,[c,h,t,a])
  }
  return {flight:select(rupture(base,18,1.2),'potential kinetic lost'),rest:select(rupture(base,18,3),'potential kinetic lost')}
})
test(61,'Balance tras el impulso y salto de disipación en el contacto',({eq})=>{
  for(const c of all){
    const mass=c.rho*c.W*c.D*c.B,energy=mass*(g*(c.H+c.B/2)+c.v0**2/2)
    const t0=Math.sqrt(2*c.H/g)
    for(const t of [0,.5,t0/2,t0-1e-8,t0,t0+1e-8,3]){
      const a=rupture(c,18,t)
      eq({balance:a.potential+a.kinetic+a.lost},{balance:energy},[c,t])
      if(t<t0)eq(a,{lost:0},[c,t])
      else eq(a,{potential:mass*g*c.B/2,kinetic:0,lost:energy-mass*g*c.B/2},[c,t])
    }
  }
  return {impulseEnergy_J:base.rho*base.W*base.D*base.B*base.v0**2/2}
})
function ranges(c){
  const t=impact(c.H)
  return [1,3,5].map(speed=>({speed,impact:t,back:t*speed,front:t*speed+c.D}))
}
test(62,'Tiempo de impacto y alcance físico de ambas caras desde el pie',({rows,eq})=>{
  for(const c of all){
    const list=reach(c)
    rows(list,ranges(c),c)
    for(const a of list){
      const r=rupture({...c,v0:a.speed},18,3)
      eq({span:a.front-a.back,front:a.front,back:a.back,z:r.z},{span:c.D,front:r.gap,back:r.y,z:0},c)
    }
  }
  return reach(base)
})
test(62,'Similitud, H doble y velocidades triples o quíntuples',({eq})=>{
  for(const c of subset){
    const a=reach({...c,H:10}),b=reach({...c,H:20})
    for(const i of [0,1,2])eq(b[i],{impact:a[i].impact*Math.SQRT2,back:a[0].back*(1+2*i)*Math.SQRT2},[c,i])
  }
})
test(63,'Tres cotas de radar. Centro frontal, rango exacto e índice de retención',({eq})=>{
  for(const c of all)for(const [h,t] of [[0,0],[15,0],[18,.6],[18,1.2],[18,3]]){
    const out=radars.map(r=>read(c,h,t,r))
    out.forEach((a,i)=>{
      eq(a,echo(c,h,t,radars[i]),{c,h,t,i})
      eq(a,select(out[0],'travel gamma'),{c,h,t,i},{travel:0,gamma:0})
    })
  }
  return radars.map(r=>read(base,15,0,r).delta)
})
test(63,'Signo de alejamiento y aproximación con blanco visible y en reposo',({eq,check})=>{
  const c={...base,B:4,D:3,v0:1}
  const low=read(c,18,3,[35,2]),high=read(c,18,3,[35,20])
  check(low.reading<0&&high.reading>0,{low,high})
  eq(read(base,15,0,[35,18]),{range:33,delta:-2000,reading:-2000},'horizontal')
  return {low:low.reading,high:high.reading}
})
const periods=[.1,.25,.5,1]
// Reloj de referencia en microsegundos enteros para las cadencias admitidas por la interfaz.
function track(c,h,t,r,d,q,p){
  const out=[]
  if(h<18)return out
  const us=Math.round(1e6*p)
  for(let k=0;k*us<=t*1e6+1e-7;k++){
    const v=k*us/1e6
    out.push({t:v,...echo(c,18,v,r,d,q)})
  }
  return out
}
test(64,'Adquisiciones a paso fijo, incluidas las descartadas y el corte decimal',({rows,check})=>{
  let points=0,missing=0
  for(const c of subset)for(const p of periods)for(const r of radars)for(const d of exposures)for(const q of thresholds){
    for(const [h,t] of [[17.99,0],[18,0],[18,.1],[18,.3],[18,.99999999],[18,1.5],[18,impact(c.H)],[18,3]]){
      const a=samples(c,rupture(c,h,t),r,d,q,p)
      rows(a,track(c,h,t,r,d,q,p),{c,p,r,d,q,h,t})
      check(a.every((v,i)=>v.t<=t&&(i===0||v.t>a[i-1].t)),{c,p,r,d,q,h,t})
      points+=a.length
      missing+=a.filter(v=>v.reading===null).length
    }
  }
  return {points,missing}
})
test(64,'Invariancia del prefijo, sin usar lecturas posteriores ni fabricar valores',({rows,check})=>{
  const at=(t,p)=>samples(base,rupture(base,18,t),fixed,.02,.5,p)
  for(const p of periods){
    const full=at(3,p)
    for(const t of [.23,.6,1,1.5,2.5]){
      const part=at(t,p)
      rows(part,full.slice(0,part.length),[t,p])
    }
  }
  for(const p of [-1,0,NaN,Infinity,.00001])check(rejects(()=>at(3,p)),String(p))
  const a=at(1.5,.25)
  return {times:a.map(x=>x.t),readings:a.map(x=>x.reading)}
})
function milestones(c,h,t){
  const rows=[{event:'Inicio',hour:0,sec:0,gap:0,z:c.H}]
  if(h>=12)rows.push({...rows[0],event:'Grieta completa',hour:12})
  if(h===18){
    rows.push({event:'Liberación',hour:18,sec:0,gap:c.D,z:c.H})
    if(t>=Math.sqrt(2*c.H/g))rows.push({event:'Impacto',hour:18,sec:impact(c.H),gap:c.D+c.v0*impact(c.H),z:0})
  }
  return rows
}
test(65,'Cronología al corte y reconstrucción de cada hito',({rows,eq,check})=>{
  let count=0
  for(const c of all){
    const end=Math.sqrt(2*c.H/g)
    for(const [h,t] of [[0,0],[11.99999,0],[12,0],[17.99999,0],[18,0],[18,end-1e-8],[18,end],[18,end+1e-8],[18,3]]){
      const list=events(c,rupture(c,h,t))
      rows(list,milestones(c,h,t),{c,h,t})
      for(const [i,item] of list.entries()){
        const again=rupture(c,item.hour,item.sec)
        eq(again,{gap:item.gap,z:item.z,phase:['fracture','slide','flight','rest'][i]},[c,item])
        check(item.hour<h||item.hour===h&&item.sec<=t,{item,h,t})
        count++
      }
    }
  }
  return {count}
})
test(65,'Impacto distinto de la última muestra de radar en el ejemplo',({check,eq})=>{
  const a=rupture(base,18,3)
  const list=events(base,a),track=samples(base,a,fixed,.02,.5,.25)
  const t=list.at(-1).sec
  check(track.every(r=>r.t!==t)&&t>1.5&&t<1.75,t)
  eq(list.at(-1),{sec:impact(base.H),gap:base.D+base.v0*impact(base.H),z:0},'contacto')
  return list
})
const presets=[[8,0],[14,0],[18,1],[18,.6],[18,3],[16,0],[18,1.2],[18,3],[15,0],[18,1.5],[18,3]]
function expectedExport(stage,c=base,[h,t]=presets[stage-55],r=fixed,d=.02,q=.5,p=.25){
  const s=reference(c,h,t),signal=echo(c,h,t,r,d,q)
  const common={stage,...c,radarY:r[0],radarZ:r[1],exposure:d,threshold:q,step:p,...s,...signal}
  function prefix(obj,tag){return Object.fromEntries(Object.keys(obj).map(k=>[tag+'_'+k,obj[k]]))}
  let records=[]
  if(stage===59)records=columns(c,s)
  if(stage===62)records=ranges(c)
  if(stage===63)records=heights.map(altZ=>({altZ,...prefix(echo(c,h,t,[r[0],altZ],d,q),'alt')}))
  if(stage===64)records=track(c,h,t,r,d,q,p).map(a=>prefix(a,'sample'))
  if(stage===65)records=milestones(c,h,t).map(a=>prefix(a,'event'))
  return records.length?records.map(row=>({...common,...row})):[common]
}
function csv(text){
  const [header,...data]=text.replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/)
  const keys=header.split(',')
  if(new Set(keys).size!==keys.length)throw Error('Cabecera repetida')
  // El dominio contiene etiquetas fijas sin comas ni saltos de línea.
  return data.map((line,i)=>{
    const fields=line.split(',')
    if(fields.length!==keys.length)throw Error('Fila incompleta '+i)
    return Object.fromEntries(fields.map((v,k)=>{
      if(v==='')return [keys[k],null]
      const value=JSON.parse(v)
      if(!Number.isFinite(value)&&typeof value!=='string')throw Error('Valor ajeno al esquema '+v)
      return [keys[k],value]
    }))
  })
}
function compareExport(a,b,{rows,check},ctx){
  rows(a,b,ctx)
  for(let i=0;i<a.length;i++){
    const keys=o=>Object.keys(o??{}).sort().join(',')
    check(keys(a[i])===keys(b[i]),{ctx,row:i,actual:keys(a[i]),expected:keys(b[i])})
  }
  return {rows:a.length,columns:Object.keys(a[0]??{}).length}
}
for(let stage=55;stage<=last;stage++){
  test(stage,'Esquema de exportación y reconstrucción numérica de cada campo',assert=>{
    let total=0
    for(const [c,r,d,q,p] of [[base,fixed,.02,.5,.25],[all[0],radars[2],.005,.75,.1],[all.at(-1),radars[0],.05,.25,1]]){
      for(const [h,t] of [presets[stage-55],...clocks]){
        const raw=engine.cuts(stage,c,rupture(c,h,t),r,d,q,p)
        const expected=expectedExport(stage,c,[h,t],r,d,q,p)
        total+=compareExport(raw,expected,assert,{stage,c,h,t,r,d,q,p}).rows
      }
    }
    return {rows:total}
  })
  if(files)test(stage,'Descarga S'+stage+'.csv',assert=>{
    const file=resolve(files,'S'+stage+'.csv')
    const stats=compareExport(csv(readFileSync(file,'utf8')),expectedExport(stage),assert,file)
    return {...stats,sha256:sha(file)}
  })
}
// React y SVG reales en un DOM local. Sólo se simulan el diálogo, la anchura
// del contenedor y la escritura del Blob. No se sustituyen fórmulas ni el visor.
function verifyViews(){
  const {JSDOM}=require('jsdom')
  const dom=new JSDOM('<!doctype html><body></body>',{url:'http://localhost'})
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement})
  const React=require('react'),{cleanup,render,fireEvent}=require('@testing-library/react')
  const {RuptureLab}=load("export {RuptureLab} from './RuptureLab'")
  const OriginalBlob=globalThis.Blob
  globalThis.Blob=class extends OriginalBlob{
    constructor(parts,options){super(parts,options);this.raw=parts.join('')}
  }
  let width=780,file
  Object.defineProperty(HTMLElement.prototype,'clientWidth',{get:()=>width})
  const one=q=>document.querySelector(q),many=q=>[...document.querySelectorAll(q)]
  const click=q=>fireEvent.click(typeof q==='string'?one(q):q)
  const save=(name,blob)=>{file={name,text:blob.raw}}
  function mount(w){
    cleanup();width=w
    render(React.createElement(RuptureLab,{save}))
    const dialog=one('.rf-dialog')
    dialog.showModal=()=>dialog.setAttribute('open','')
    click('.rf-open')
  }
  const tab=stage=>click(many('.rf-nav button')[stage-55])
  const change=(q,value)=>fireEvent.change(one(q),{target:{value:String(value)}})
  const attr=(el,key)=>{
    if(!el?.hasAttribute(key))throw Error('Falta atributo SVG '+key)
    return Number(el.getAttribute(key))
  }
  const pos=(el,x='x',y='y')=>[attr(el,x),attr(el,y)]
  const path=el=>[...el.getAttribute('d').matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map(([,x,y])=>[Number(x),Number(y)])
  const transform=el=>el.getAttribute('transform').slice(10,-1).split(/[, ]+/).map(Number)
  function diagram(assert,stage,c,[h,t],r=fixed){
    const {eq,check}=assert,s=reference(c,h,t)
    const ref=one('.rupture-scene__reference'),rect=one('.rupture-scene__block rect')
    const [x0,y0]=pos(ref),scale=attr(ref,'width')/c.D
    const xy=(y,z)=>[x0+(y+c.D)*scale,y0+(c.H+c.B-z)*scale]
    const [,,w,height]=one('.rupture-scene svg').getAttribute('viewBox').split(' ').map(Number)
    const trial={stage,h,t,width}
    const point=(actual,expected,tag,eps=1e-8)=>{
      eq({svgX:actual[0],svgY:actual[1]},{svgX:expected[0],svgY:expected[1]},{trial,tag},{svgX:eps,svgY:eps})
      check(actual[0]>=0&&actual[0]<=w&&actual[1]>=0&&actual[1]<=height,{trial,tag,actual,w,height})
    }
    check(w===width&&scale>0&&one('.rupture-scene__block').dataset.phase===s.phase,{trial,w,scale})
    eq({sx:attr(rect,'width')/c.D,sy:attr(rect,'height')/c.B,ref:attr(ref,'height')/c.B},
      {sx:scale,sy:scale,ref:scale},trial)
    point(pos(rect),xy(s.y,s.z+c.B),'esquina trasera superior')
    point([attr(rect,'x')+attr(rect,'width'),attr(rect,'y')+attr(rect,'height')],xy(s.gap,s.z),'esquina frontal inferior')
    const bank=path(one('.rupture-scene__terrain-edge'))
    point(bank[4],xy(0,0),'pie',.00501)
    point(bank[2],xy(-c.D,c.H),'escalón',.00501)
    if(s.depth>0)point(path(one('.rupture-scene__fracture path')).at(-1),xy(-c.D,c.H+c.B-s.depth),'frente',.00501)
    if([58,63,64].includes(stage)){
      const lines=many('.rupture-scene__radar line')
      check(lines.length===(stage===63?3:1),{trial,length:lines.length})
      const alt=stage===63?heights.filter(z=>z!==r[1]):[]
      lines.forEach((line,i)=>{
        point(pos(line,'x1','y1'),xy(r[0],alt[i]??r[1]),'radar '+i)
        point(pos(line,'x2','y2'),xy(s.gap,s.z+c.B/2),'centro frontal')
      })
    }
    if(stage===60&&s.cut>0)for(const key of ['cut','fill']){
      const el=one('.rupture-scene__'+key)
      eq({volume:c.W*attr(el,'width')*attr(el,'height')/scale**2},{volume:s.cut},{key,trial})
    }
    if(h===18){
      const planned=path(one('.rupture-scene__flight-plan'))
      check(planned.length>=3,{trial,count:planned.length})
      planned.forEach((pt,i)=>{
        const a=reference(c,18,s.flight*i/(planned.length-1))
        point(pt,xy(a.y+c.D/2,a.z+c.B/2),'trayectoria central '+i,.00501)
      })
      if(stage===62)point(transform(one('.rupture-scene__contact')),xy(c.D+c.v0*impact(c.H),0),'contacto frontal')
      if(stage===64){
        const dots=many('.rupture-scene__sample')
        const points=track(c,h,t,r,.02,.5,.25)
        check(dots.length===points.length,{trial,n:dots.length})
        dots.forEach((dot,i)=>{
          const a=reference(c,18,points[i].t)
          point(pos(dot,'cx','cy'),xy(a.gap,a.z+c.B/2),'muestreo '+i)
        })
      }
      if(stage===65){
        const marks=many('.rupture-scene__events > g')
        check(marks.length===milestones(c,h,t).length,{trial,n:marks.length})
        const loc=[[-c.D,c.H+c.B],[-c.D,c.H],[c.D/2,c.H+c.B/2],[c.v0*s.flight+c.D/2,c.B/2]]
        marks.forEach((el,i)=>point(transform(el),xy(...loc[i]),'evento '+i))
      }
    }
  }
  function capture(stage,assert,expected){
    file=undefined
    click('.bench-export')
    assert.check(file.name==='S'+stage+'.csv',file.name)
    return compareExport(csv(file.text),expected,assert,file.name)
  }
  for(const w of [780,350]){
    mount(w)
    for(let stage=55;stage<=last;stage++){
      test(stage,'Visor SVG y CSV en memoria, ancho '+w,assert=>{
        tab(stage)
        diagram(assert,stage,base,presets[stage-55])
        const data=capture(stage,assert,expectedExport(stage))
        const initial=file.text
        click('.rf-bar input[type=checkbox]')
        assert.check(!one('.rupture-scene__reference'),'perfil oculto')
        capture(stage,assert,expectedExport(stage))
        assert.check(file.text===initial,'CSV alterado al ocultar la referencia')
        click('.rf-bar input[type=checkbox]')
        return data
      })
    }
    if(last>=63)test(63,'Cota alternativa de 20 m en banco bajo, ancho '+w,assert=>{
      tab(63)
      const c={...base,H:10,B:4,D:3}
      for(const [label,v] of [['Banco',10],['Alto',4],['Fondo',3]])change('select[aria-label="'+label+'"]',v)
      diagram(assert,63,c,[15,0])
      capture(63,assert,expectedExport(63,c))
    })
    if(last>=64)test(64,'Cambios de intervalo y exposición en la interfaz, ancho '+w,assert=>{
      tab(64)
      const c={...base,H:10,B:4,D:3}
      for(const [label,v] of [['Cota radar',20],['Exposición',.005],['Umbral',.25],['Intervalo',.1]])change('select[aria-label="'+label+'"]',v)
      const compare=(h,t)=>capture(64,assert,expectedExport(64,c,[h,t],[35,20],.005,.25,.1))
      change('input[aria-label="Hora del proceso"]',17.9)
      compare(17.9,0)
      change('input[aria-label="Segundos desde liberación"]',.3)
      compare(18,.3)
      click('.bench-head button')
      capture(64,assert,expectedExport(64))
    })
    if(last>=65)test(65,'Regresar al inicio y saltar al instante exacto de impacto, ancho '+w,assert=>{
      tab(65)
      click('.rf-events button')
      assert.check(many('.rf-events button').length===1,'sin hitos futuros')
      capture(65,assert,expectedExport(65,base,[0,0]))
      click(many('.rf-clock button').find(b=>b.textContent==='Impacto'))
      assert.check(many('.rf-events button').length===4,'impacto incluido')
      capture(65,assert,expectedExport(65,base,[18,Math.sqrt(2*base.H/g)]))
    })
  }
  cleanup()
  globalThis.Blob=OriginalBlob
  dom.window.close()
}
verifyViews()
console.log('Máximos absolutos por campo y sprint',JSON.stringify(errors))
console.log(JSON.stringify({totals,counts,nTests,failures}))
process.exitCode=failures?1:0
