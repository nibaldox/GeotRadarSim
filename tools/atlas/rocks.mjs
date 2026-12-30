#!/usr/bin/env node
// ATLAS · GEOLAB S96–105 · node tools/atlas/rocks.mjs frontend 105
// Las referencias se construyen con figuras de solución conocida. La prueba de
// visibilidad emplea intersección rayo-triángulo sobre la malla completa.
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const base = resolve(process.argv[2] ?? 'frontend')
const src = resolve(base, 'src/geolab'), last = Number(process.argv[3] ?? 105)
if (!Number.isInteger(last) || last < 96 || last > 105) throw RangeError('Se requiere un sprint de 96 a 105')
const require = createRequire(resolve(base, 'package.json')), esbuild = require('esbuild')
console.log('ATLAS · S96–' + last, process.version, 'esbuild', esbuild.version)
for (const file of [process.argv[1], 'rocks.ts', 'rockTerrain.ts', 'rockMap.ts', 'debris.ts', 'pitChange.ts', '../workers/losWorker.ts']) {
  const path = file === process.argv[1] ? file : resolve(src, file)
  if (existsSync(path)) console.log(file, createHash('sha256').update(readFileSync(path)).digest('hex'))
}
function load(contents, worker) {
  const { outputFiles } = esbuild.buildSync({
    stdin: { contents, resolveDir: src }, bundle: true, platform: 'node', format: 'cjs',
    write: false, packages: 'external', logLevel: 'silent',
  })
  const module = { exports: {} }
  new Function('module', 'exports', 'require', 'self', outputFiles[0].text)(module, module.exports, require, worker)
  return module.exports
}
const totals = {}, counts = {}
let nTests = 0, failures = 0, n = 0
function test(stage, name, body) {
  if (stage > last) return
  n = 0
  nTests++
  const tally = totals[stage] ??= [0, 0]
  tally[1]++
  try {
    const result = body()
    assert.ok(n, 'Grupo sin comparaciones')
    console.log('OK', stage, name, JSON.stringify({ n, result }))
    tally[0]++
  } catch (e) {
    failures++
    console.error('FALLO', stage, name, e.stack)
  }
  counts[stage] = (counts[stage] ?? 0) + n
}
function eq(a, b, label = '', abs = 1e-8) {
  n++
  if (typeof b !== 'number') return assert.equal(a, b, label)
  const tol = abs + 1e-10 * Math.abs(b)
  assert.ok(Number.isFinite(a) && Math.abs(a - b) <= tol, label+' obtenido '+a+' esperado '+b+' ± '+tol)
}
function fields(actual, expected, abs) {
  for (const [k, value] of Object.entries(expected)) eq(actual[k], value, k, abs)
}
const seq = (size, fn) => Array.from({length:size}, (_, i) => fn(i))
const { ROCK_DEFAULT, rockDiameter, rockContact, runRocks, rockBounce, rockSurfaceVelocity, rockPair } = load("export * from './rocks'")
const p = {count:36,seed:42,density:2600,size:.7,spread:2,launch:4,width:6,
  restitution:.38,friction:.42,rolling:.15,pairs:true}
const g = 9.81
const sum = a => a.reduce((s,x)=>s+x,0)
const dot = (a,b) => sum(a.map((x,i)=>x*b[i]))
const sphere = r => 4*Math.PI*(r.d/2)**3/3
const v2 = r => r.vx**2+r.vy**2+r.vz**2
const sim = runRocks({...p}), first = sim.frames[0], end = sim.frames.at(-1)
const isolated = last >= 98 ? runRocks({...p,pairs:false}) : null
test(96,'Cuantiles de la Weibull condicionada por número',()=>{
  fields(ROCK_DEFAULT,p)
  for(const size of [.4,.7,1]) for(const spread of [1,2,3,4]){
    const tail = d=>Math.exp(-((d/size)**spread))
    let d0 = 0
    for(let i=0;i<=100;i++){
      const d = rockDiameter(i/100,size,spread)
      eq(d>d0,true,'monotonía')
      eq((tail(.25)-tail(d))/(tail(.25)-tail(1.5)),i/100,'probabilidad acumulada')
      if(!i||i===100) eq(d,i?1.5:.25,'truncamiento')
      d0=d
    }
  }
  return {mediana:rockDiameter(.5,.7,2)}
})
test(96,'Repetibilidad y cambio de semilla',()=>{
  const replay = runRocks({...p})
  assert.deepEqual(replay,sim)
  n++
  const d = first.rocks.map(r=>r.d).sort((a,b)=>a-b)
  const alt = runRocks({...p,seed:43}).frames[0].rocks.map(r=>r.d)
  eq(d.length,p.count,'cantidad')
  eq(d[0]>=.25&&d.at(-1)<=1.5,true,'dominio')
  eq(alt.some((x,i)=>x!==first.rocks[i].d),true,'variación')
  return {min:d[0],max:d.at(-1)}
})
test(97,'Masa por integración de discos y proporcionalidad a la densidad',()=>{
  let mass=0
  for(const density of [1500,2600,3500]){
    const rocks = density===p.density ? first.rocks : runRocks({...p,density}).frames[0].rocks
    for(const r of rocks){
      eq(r.d,first.rocks[r.id].d,'diámetro')
      // Simpson es exacto para el área cuadrática de la sección de la esfera.
      eq(r.mass,density*r.d*4*Math.PI*(r.d/2)**2/6,'kg')
      if(density===p.density)mass+=r.mass
    }
  }
  return {kg:mass,m3:mass/p.density}
})
test(97,'Identidades y masa de cada fragmento en los 201 fotogramas',()=>{
  eq(sim.frames.length,201,'cantidad de instantes')
  for(const [i,s] of sim.frames.entries()){
    eq(s.time,i/10,'tiempo')
    eq(s.rocks.length,p.count,'cantidad de fragmentos')
    for(const [id,r] of s.rocks.entries())fields(r,{id,mass:first.rocks[id].mass,d:first.rocks[id].d})
  }
})
test(98,'Vuelo tridimensional libre y conservación de energía específica',()=>{
  let intervals=0, transverse=0
  for(const [i,s] of isolated.frames.entries()){
    if(!i)continue
    const prev=isolated.frames[i-1]
    for(const r of s.rocks){
      const a=prev.rocks[r.id]
      if(a.state!=='flight'||r.state!=='flight'||isolated.hits.some(h=>
        h.id===r.id && h.time>prev.time-1e-10 && h.time<=s.time+1e-10))continue
      const t=s.time-prev.time
      fields(r,{vx:a.vx,vy:a.vy,vz:a.vz-g*t,x:a.x+a.vx*t,y:a.y+a.vy*t,z:a.z+(a.vz+r.vz)*t/2})
      eq(v2(a)/2+g*a.z,v2(r)/2+g*r.z,'J/kg')
      intervals++
      if(Math.abs(a.vy)>1e-6)transverse++
    }
  }
  eq(transverse>50,true,'movimiento transversal')
  return {intervals,transverse}
})
// Distancia del centro al perfil, por proyección ortogonal sobre segmentos finitos.
// Las cotas de la envolvente se obtienen por bisección, sin usar rockContact.
function profile(w){
  const points=[[0,36],[10,36]]
  for(let i=0;i<3;i++){
    const toe=18+i*(8+w),z=24-12*i
    points.push([toe,z],[i===2?100:toe+w,z])
  }
  return points
}
function clearance(points,x,z){
  let best=Infinity
  for(let i=1;i<points.length;i++){
    const [a,b]=points[i-1], dx=points[i][0]-a,dz=points[i][1]-b
    const f=Math.min(1,Math.max(0,((x-a)*dx+(z-b)*dz)/(dx*dx+dz*dz)))
    best=Math.min(best,Math.hypot(x-a-f*dx,z-b-f*dz))
  }
  return best
}
function elevation(points,x){
  const i=points.findIndex(a=>a[0]>=x)
  if(i===0)return 36
  const [a,b]=points[i-1], [c,d]=points[i]
  return (b*(c-x)+d*(x-a))/(c-a)
}
test(99,'Contacto esfera con caras, aristas convexas y pies de banco',()=>{
  for(const w of [3,6,10]){
    const points=profile(w)
    for(const r of [.125,.35,.75]) for(const x of seq(301,i=>i/5)){
      let lo=elevation(points,x),hi=lo+3*r
      for(let j=0;j<46;j++){
        const mid=(lo+hi)/2
        if(clearance(points,x,mid)<r)lo=mid
        else hi=mid
      }
      const t=rockContact(x,r,w)
      eq(t.z,hi,'cota '+[w,r,x])
      eq(dot(t.normal,t.normal),1,'normal unitaria')
      eq(t.normal[1],0,'extrusión')
      eq(t.z-r*t.normal[2],elevation(points,x-r*t.normal[0]),'punto de apoyo')
    }
  }
})
test(99,'Secuencia de impactos y contacto en el instante registrado',()=>{
  let previous=0, hits=0, residual=0
  const points=profile(p.width)
  for(const h of isolated.hits){
    eq(h.other,null,'sin pares')
    eq(previous<=h.time && h.time<=20,true,'orden')
    previous=h.time
    const d=clearance(points,h.x,h.z)
    residual=Math.max(residual,Math.abs(d))
    eq(d,0,'apoyo')
    hits++
  }
  eq(hits>=p.count,true,'contactos')
  return {hits,residual}
})
test(99,'Primer impacto de la esfera 1 sin pares, solución cuadrática',()=>{
  const control=runRocks({...p,pairs:false,launch:2.5})
  const a=control.frames[0].rocks[0],h=control.hits.find(hit=>hit.id===0)
  // La primera cara verifica 3x+2z=102. El centro dista un radio de ese plano.
  const u=3*a.vx+2*a.vz,c=3*a.x+2*a.z-102-a.d*Math.sqrt(13)/2
  const t=(u+Math.sqrt(u*u+4*g*c))/(2*g)
  const x=a.x+a.vx*t-1.5*a.d/Math.sqrt(13)
  const speed=(2*g*t-u)/Math.sqrt(13)
  eq(x>=10&&x<=18,true,'dentro de cara')
  eq(h.time,t,'s',1.23e-6)
  fields(h,{x,y:a.y+a.vy*t,z:51-1.5*x,before:speed,after:p.restitution*speed},1.2e-5)
  return {t,x,speed}
})
test(100,'Rebote oblicuo por componentes y balance de energía',()=>{
  const normal=[.6,0,.8], tangent=[.8,0,-.6]
  // Incidencia 5 m/s, componentes tangenciales 4 y 3 m/s.
  const v=[.2,3,-6.4]
  for(const e of [0,.38,.8,1])for(const k of [0,.5,1]){
    const out=rockBounce(v,normal,e,k)
    eq(dot(out,normal),5*e,'normal')
    eq(dot(out,tangent),4*k,'tangente')
    eq(out[1],3*k,'transversal')
    eq(dot(out,out),25*(k*k+e*e),'2E/m')
    fields(rockBounce(out,normal,e,k),out)
  }
})
test(100,'Sin ganancia en los impactos del terreno',()=>{
  let exact=0, damped=0
  for(const h of sim.hits)if(h.other===null){
    eq(h.before>=0&&h.after>=0&&h.after<=p.restitution*h.before+1e-8,true,'restitución')
    if(h.after===0)damped++
    else{
      eq(h.after,p.restitution*h.before,'velocidad de salida')
      exact++
    }
  }
  eq(exact>0,true,'rebotes')
  return {exact,damped}
})
test(101,'Frenado horizontal y gravedad tangencial en cara de pendiente 3/2',()=>{
  const n=[3/Math.sqrt(13),0,2/Math.sqrt(13)]
  for(const mu of [.05,.15,.42,.8])for(const dt of [.001,.1,2,15]){
    const k=Math.max(0,1-mu*g*dt/5)
    fields(rockSurfaceVelocity([3,4,0],[0,0,1],mu,dt),[3*k,4*k,0])
    const v=rockSurfaceVelocity([0,0,0],n,mu,dt)
    eq(dot(v,n),0,'normal')
    eq(dot(v,[n[2],0,-n[0]]),g*dt*(3-2*mu)/Math.sqrt(13),'aceleración neta por tiempo')
  }
})
test(101,'Tramos en deslizamiento y rodadura',()=>{
  const states=runRocks({...p,pairs:false,friction:.2}).frames.flatMap(s=>s.rocks)
  const slide=states.filter(r=>r.state==='slide').length,roll=states.filter(r=>r.state==='roll').length
  eq(slide>0&&roll>0,true,'ambos regímenes')
  for(const r of states)if(r.state==='rest')eq(v2(r),0,'reposo')
  return {slide,roll}
})
test(102,'Pares de distinta masa, cantidad de movimiento y disipación',()=>{
  const normal=[.6,0,.8], tangent=[.8,0,-.6]
  const a=[3,2,4],b=[0,-1,0]
  for(const m of [2,50,500])for(const e of [0,.38,.8,1]){
    const res=rockPair(a,b,m,50,normal,e)
    const u=res.a,v=res.b
    for(let j=0;j<3;j++)eq(m*u[j]+50*v[j],m*a[j]+50*b[j],'kg·m/s')
    eq(dot(v,normal)-dot(u,normal),5*e,'separación')
    for(const t of [tangent,[0,1,0]]){
      eq(dot(u,t),dot(a,t),'tangente A')
      eq(dot(v,t),dot(b,t),'tangente B')
    }
    eq(res.impulse,50*dot(v,normal),'N·s')
    eq(res.lost,.5*(m*(dot(a,a)-dot(u,u))+50*(dot(b,b)-dot(v,v))),'J')
    fields(rockPair(u,v,m,50,normal,e),{impulse:0,lost:0})
  }
})
test(102,'Contactos de pares en la simulación integrada',()=>{
  const pairs=sim.hits.filter(h=>h.other!==null)
  eq(pairs.length>0,true,'presencia de pares')
  for(const h of pairs){
    eq(h.id!==h.other&&h.before>0,true,'aproximación de dos cuerpos')
    eq(h.after,p.restitution*h.before,'normal relativa')
  }
  return {pairs:pairs.length}
})
test(102,'Energía del conjunto y cuantificación del solape entre pares',()=>{
  let maxOverlap=0,staticOverlap=0,peakTime=0,previous=Infinity
  for(const frame of sim.frames){
    const energy=sum(frame.rocks.map(r=>r.mass*(g*r.z+v2(r)/2)))
    eq(energy<=previous+1e-6,true,'energía mecánica global, incluidos estados en espera y salida')
    previous=energy
    const active=frame.rocks.filter(r=>!['waiting','out'].includes(r.state))
    for(const a of active)for(const b of active)if(a.id>b.id){
      const overlap=(a.d+b.d)/2-Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)
      if(overlap>maxOverlap){maxOverlap=overlap;peakTime=frame.time}
      if(a.state==='rest'&&b.state==='rest')staticOverlap=Math.max(staticOverlap,overlap)
    }
  }
  // El solape transitorio se mide y se reporta, no se presupone rígido el sistema.
  eq(staticOverlap,0,'solape residual estático en metros',.0001)
  return {maxOverlap,peakTime,staticOverlap}
})
test(103,'Retención por posición y balance de inventario',()=>{
  const inventory={}
  for(const r of end.rocks){
    const key=r.state==='rest'?r.place:r.state
    inventory[key]=(inventory[key]??0)+1
    if(r.state!=='rest')continue
    const w=p.width
    const place=r.x>=18&&r.x<=18+w?'B1':r.x>=26+w&&r.x<=26+2*w?'B2':r.x>=34+2*w?'floor':'other'
    eq(r.place,place,'clasificación')
    eq(clearance(profile(w),r.x,r.z),r.d/2,'cota en reposo',1.01e-7)
    eq(v2(r),0,'velocidad')
  }
  eq(sum(Object.values(inventory)),p.count,'total')
  eq(Boolean(inventory.B1||inventory.B2),true,'retención en berma')
  const captured=sum(end.rocks.filter(r=>r.state==="rest"&&["B1","B2"].includes(r.place)).map(r=>r.mass))
  return {inventory,captured,percent:100*captured/sum(end.rocks.map(r=>r.mass))}
})
if(last>=104){
  const {rockBench,deposit,request,scanTime}=load("export * from './rockMap';export * from './rockTerrain';export {request} from './pitChange';export {scanTime} from './debris'")
  const bench=rockBench(p.width), points=profile(p.width)
  // Solapamiento de huellas cuadradas de lado 1 m con todas las celdas.
  function ground(sample,swell){
    const stationary=sample.rocks.filter(r=>r.state==='rest')
    const overlap=(a,b)=>Math.max(0,Math.min(a+.5,b+.5)-Math.max(a-.5,b-.5))
    const volumes=stationary.map(r=>sphere(r)*(1+swell/100))
    let placed=0
    const grid=seq(41,y=>seq(101,x=>{
      const add=sum(stationary.map((r,i)=>volumes[i]*overlap(y,r.y)*overlap(x,r.x)))
      placed+=add
      return elevation(points,x)+add
    }))
    return {grid,placed,exported:sum(volumes)-placed,removed:0,hour:sample.time/3600}
  }
  const fixture={time:7.5,rocks:[
    {x:57.5,y:12.25,state:'rest'},{x:57.75,y:12,state:'rest'},
    {x:100.25,y:18,state:'rest'},{x:23,y:-2,state:'rest'},
    ...['flight','out','waiting','roll','slide'].map(state=>({x:18,y:24,state})),
  ].map(r=>({...r,d:1}))}
  test(104,'Relieve inicial, solapes, salidas y esponjamiento',()=>{
    for(const w of [3,6,10]){
      const b=rockBench(w)
      for(const row of b.grid)row.forEach((z,x)=>eq(z,elevation(profile(w),x),'perfil'))
    }
    const stats=[]
    for(const s of [first,sim.frames[50],end,fixture])for(const swell of [0,25,60]){
      const ref=ground(s,swell), actual=deposit(bench,s,swell)
      const {grid,...values}=ref
      fields(actual,values)
      grid.forEach((row,y)=>row.forEach((z,x)=>eq(actual.grid[y][x],z,'z de celda '+[x,y])))
      eq(sum(actual.delta),ref.placed,'integral de espesores')
      if(swell===25)stats.push({s:s.time,m3:actual.placed,exported:actual.exported})
    }
    for(const bad of [-1,61,NaN]){assert.throws(()=>deposit(bench,end,bad));n++}
    return stats
  })
  test(105,'Última adquisición completa a cada décima',()=>{
    for(const cadence of [1,2,5]){
      let t=0
      for(let k=0;k<=200;k++){
        if(k===10*(t+cadence))t+=cadence
        eq(scanTime(k/10,cadence),t,'instante de barrido')
      }
    }
  })
  // Plano de cada triángulo expresado como z=za+u(x-xa)+v(y-ya).
  // Resolver el cruce del rayo con TODOS los planos y filtrar por baricéntricas.
  function mask(grid){
    const [rx,ry,rz]=bench.radar, triangles=[]
    for(let y=0;y<40;y++)for(let x=0;x<100;x++)for(const d of [1,-1]){
      const a=d===1?x:x+1,b=d===1?y:y+1,z=grid[b][a]
      const u=d*(grid[b][a+d]-z),v=d*(grid[b+d][a]-z)
      triangles.push({a,b,d,u,v,num:z-rz+u*(rx-a)+v*(ry-b)})
    }
    function blocked(x,y,z){
      const dx=x-rx,dy=y-ry,dz=z-rz
      for(const tri of triangles){
        const den=dz-tri.u*dx-tri.v*dy
        if(Math.abs(den)<1e-13)continue
        const t=tri.num/den
        if(t<=0||t>=1-1e-10)continue
        const i=tri.d*(rx+t*dx-tri.a),j=tri.d*(ry+t*dy-tri.b)
        if(i>=-1e-10&&j>=-1e-10&&i+j<=1+1e-10)return true
      }
      return false
    }
    return grid.flatMap((row,y)=>row.map((z,x)=>blocked(x,y,z)?4:5))
  }
  test(105,'Radar geométrico contra la malla completa de 8.000 triángulos',()=>{
    const worker={postMessage(data){this.result=data}}
    load("import '../workers/losWorker'",worker)
    fields(bench.radar,[90,20,2])
    const stats=[]
    const pile={time:20,rocks:[{x:70,y:18,state:'rest',d:1.5}]}
    for(const s of [first,sim.frames[50],end,pile]){
      const terrain=deposit(bench,s,25)
      worker.result=null
      worker.onmessage({data:request(bench,terrain.grid)})
      const observed=worker.result?.cell_states
      if(!observed)throw Error(worker.result?.error||'Falta máscara')
      const ref=mask(ground(s,25).grid)
      eq(observed.length,4141,'nodos')
      ref.forEach((v,i)=>eq(observed[i],v,'nodo '+i+' a '+s.time+' s'))
      stats.push({time:s.time,shadow:ref.filter(v=>v===4).length})
    }
    eq(stats[0].shadow!==stats.at(-1).shadow,true,'sombra inducida')
    return stats
  })
}
console.log(JSON.stringify({totals,counts,nTests,failures}))
process.exitCode=failures?1:0
