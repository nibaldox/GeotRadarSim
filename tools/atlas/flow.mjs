#!/usr/bin/env node
// ATLAS · GEOLAB · node tools/atlas/flow.mjs frontend 115
// Las referencias usan balances, geometría elemental, trayectorias cerradas y
// el cruce directo rayo-plano. No se importa ninguna rutina de prueba del motor.
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const base = resolve(process.argv[2] ?? 'frontend')
const src = resolve(base, 'src/geolab'), last = Number(process.argv[3] ?? 115)
if (!Number.isInteger(last) || last < 106 || last > 115) throw RangeError('Se requiere un sprint de 106 a 115')
const require = createRequire(resolve(base, 'package.json')), esbuild = require('esbuild')
console.log('ATLAS · S106–' + last, process.version, 'esbuild', esbuild.version)
for (const file of [process.argv[1], 'pitFlow.ts', 'flowStudy.ts', 'pitBlock.ts', 'pitChange.ts', 'rocks.ts', 'debris.ts', '../workers/losWorker.ts', '../services/terrainEngine.ts']) {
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
const { demoPit, preset, request, zone, PIT_DEFAULT, scanTime } = load(
  "export * from './pitChange'; export * from './pitBlock'; export {scanTime} from './debris'"
)
const pit = demoPit(), vertices = preset(pit, 'N'), origin = zone(pit, vertices, PIT_DEFAULT)
const p = {count:32, seed:42, density:2600, size:.7, spread:2, launch:6, restitution:.35, friction:.45,
           swell:25, feedback:true, elongation:1.6}
const sum = arr => arr.reduce((a,b)=>a+b,0)
const g = 9.81
const vol = r => Math.PI*r.d**3/6
const cols = pit.grid[0].length
const source = new Map(origin.cells.map(c=>[c.i,c]))
const totalVolume = sum(origin.cells.map(c=>c.thickness*pit.resolution**2))
const {runFlow,flowFrame,flowContact,flowImpact,FLOW_DEFAULT} = load("export * from './pitFlow'")
const untouched = structuredClone([pit, origin, p])
const run = (params={},b=pit,z=origin)=>runFlow(b,z,{...p,...params}).frames
const frames = run(), first=frames[0], end=frames.at(-1)
const frame = s=>flowFrame(pit,origin,p,s)
const deep = (a,b,label)=>{assert.deepEqual(a,b,label);n++}
const countsBy = (items,key)=>items.reduce((m,r)=>({...m,[r[key]]:(m[r[key]]||0)+1}),{})
const mass = r=>p.density * vol(r)
const v2 = r=>r.vx**2+r.vy**2+r.vz**2
const kStates = ['flight','rest','out']

test(106,'Estratificación de orígenes por volumen y reloj',()=>{
  fields(FLOW_DEFAULT,p)
  fields(first,{time:0})
  eq(frames.length,151,'cuadros')
  frames.forEach((s,k)=>{eq(s.time,k/5,'segundos');eq(s.items.length,p.count,'parcelas')})
  const stats=[]
  for(const [count,seed] of [[12,1],[32,42],[64,47]]){
    const items=count===p.count ? first.items : run({count,seed})[0].items
    const expected=[]
    let lo=0
    for(const c of origin.cells){
      const hi=lo+c.thickness*pit.resolution**2
      // Conteo por intersección de cada columna con los centros de estrato.
      for(let k=0;k<count;k++){
        const v=(k+.5)*totalVolume/count
        if(v>=lo&&v<hi)expected.push(c.i)
      }
      lo=hi
    }
    const observed=items.map(r=>r.source).sort((a,b)=>a-b)
    deep(observed,expected.sort((a,b)=>a-b),'índices ponderados')
    for(const r of items){
      const c=source.get(r.source)
      fields(r,{x:c.x,y:c.y,hits:0,state:'flight'})
      eq(c.thickness>0,true,'columna con material')
    }
    stats.push({count,distinct:new Set(observed).size})
  }
  return {sources:origin.cells.length,totalVolume,stats}
})
test(106,'Repetibilidad, diversidad de semillas e integridad de entradas',()=>{
  deep(run(),frames,'misma semilla')
  deep([pit,origin,p],untouched,'entradas intactas')
  const other=run({seed:43})[0].items
  eq(other.some((r,i)=>r.vx!==first.items[i].vx||r.vy!==first.items[i].vy),true,'cambio de lanzamiento')
  deep(first.items.map(r=>r.id).sort((a,b)=>a-b),seq(p.count,i=>i),'identificadores')
})

test(107,'Distribución de tamaños contrastada con la CDF truncada',()=>{
  const stats=[]
  for(const [size,spread] of [[.4,1],[.4,4],[.7,2],[1,1],[1,4]]){
    const items=run({size,spread})[0].items
    const d=items.map(r=>r.d).sort((a,b)=>a-b)
    const tail=x=>Math.exp(-((x/size)**spread))
    for(const [i,x] of d.entries()){
      eq(x>.25&&x<1.5,true,'límites del diámetro')
      eq((tail(.25)-tail(x))/(tail(.25)-tail(1.5)),(i+.5)/p.count,'cuantil por número')
    }
    stats.push({size,spread,min:d[0],max:d.at(-1)})
  }
  return stats
})
test(108,'Volumen, multiplicidad y masa por densidad',()=>{
  for(const density of [1500,2600,3500]){
    const items=density===p.density ? first.items : run({density})[0].items
    const multiplicity=totalVolume/sum(items.map(vol))
    for(const r of items){
      fields(r,{multiplicity,volume:vol(r)*multiplicity,mass:vol(r)*multiplicity*density})
      eq(r.d,first.items[r.id].d,'independencia del diámetro')
    }
    eq(sum(items.map(r=>r.mass)),totalVolume*density,'kg totales')
    eq(sum(items.map(r=>r.volume)),totalVolume,'m³ sólidos')
  }
  return {kg:totalVolume*p.density,multiplicity:first.items[0].multiplicity}
})
test(108,'Cada parcela conserva inventario e identidad durante la simulación',()=>{
  for(const s of frames)for(const [i,r] of s.items.entries()){
    const {id,d,mass,volume,multiplicity,source}=first.items[i]
    fields(r,{id,d,mass,volume,multiplicity,source})
    eq(kStates.includes(r.state),true,'estado')
  }
  return countsBy(end.items,'state')
})

const vec=(a,b)=>a.map((x,i)=>x-b[i])
const dot=(a,b)=>sum(a.map((x,i)=>x*b[i]))
const unit=a=>a.map(x=>x/Math.hypot(...a))
const mult=(a,k)=>a.map(x=>x*k)
function bench(width,height,fn,resolution=2){
  const min_x=5050,min_y=4651200
  return {resolution,grid:seq(height,y=>seq(width,x=>fn(x*resolution,y*resolution))),
    bounds:{min_x,min_y},radar:[min_x+2,min_y+2,30],base:[0,0,0],
    coverage:{grid_cols:width,grid_rows:height,cell_states:new Uint8Array(width*height)}}
}
function located(b,x,y,shape={}){
  return {x:b.bounds.min_x+x,y:b.bounds.min_y+y,angle:0,a:.1,b:.1,c:.1,...shape}
}
test(109,'Dos triángulos no coplanares y arista compartida',()=>{
  // A(0,0,0), B(2,0,0), C(0,2,0), D(2,2,-2).
  const b=bench(2,2,(x,y)=>-x*y/2)
  const sphere=(x,y)=>flowContact(b,located(b,x,y),90)
  const r=.1
  const low=sphere(.5,.5),high=sphere(1.5,1.5)
  eq(low.z,r,'plano horizontal')
  fields(low.normal,[0,0,1])
  eq(high.z,-1+Math.sqrt(3)*r,'plano inclinado')
  fields(high.normal,unit([1,1,1]))
  // Centro desplazado horizontalmente d = sqrt(2)·0.03 desde la arista.
  const edge=sphere(1.03,1.03)
  const h=Math.sqrt(r*r-2*.03**2)
  eq(edge.z,h,'tangencia con arista finita')
  fields(edge.arm,[-.03,-.03,-h])
  return {z:[low.z,edge.z,high.z]}
})
test(109,'Parábolas y energía traslacional previas al primer impacto',()=>{
  let flights=0,contacts=0
  for(let k=1;k<frames.length;k++)for(const [i,r] of frames[k].items.entries()){
    const prev=frames[k-1].items[i]
    eq(Number.isInteger(r.hits)&&r.hits>=prev.hits,true,'contador de impactos')
    if(prev.state!=='flight'){deep(r,prev,'estado absorbente');continue}
    if(r.hits!==prev.hits){contacts++;continue}
    if(r.state!=='flight'||r.hits>0)continue
    flights++
    const t=1/5
    fields(r,{x:prev.x+t*prev.vx,y:prev.y+t*prev.vy,z:prev.z+t*prev.vz-g*t*t/2,
      vx:prev.vx,vy:prev.vy,vz:prev.vz-g*t})
    eq(v2(r)/2+g*r.z,v2(prev)/2+g*prev.z,'J/kg')
  }
  eq(flights>0&&contacts>0,true,'vuelos libres e intervalos con impactos')
  return {flights,contacts,hits:sum(end.items.map(r=>r.hits))}
})

test(109,'Impulso oblicuo con adherencia o deslizamiento en una esfera',()=>{
  // En esfera maciza la masa efectiva de contacto tangencial es 2m/7.
  const axis=[0,-1,0],normal=[0,0,1],R=.4,arm=[0,0,-R],m=130,I=.4*m*R**2
  let stuck=0,slipped=0
  for(const vx of [-9,.1,4])for(const spin of [-3,0,2])for(const e of [0,.35,.8])for(const mu of [.15,.8]){
    const v=[vx,0,-5]
    const contact=vx+R*spin
    const jn=m*5*(1+e)
    const demand=-2*m*contact/7
    const jt=Math.max(-mu*jn,Math.min(mu*jn,demand))
    if(jt===demand)stuck++
    else slipped++
    const hit=flowImpact(v,spin,m,I,axis,{normal,arm},e,mu)
    fields(hit.v,[vx+jt/m,0,5*e])
    fields(hit,{impulse:jn,omega:spin+jt*R/I})
  }
  return {stuck,slipped}
})
test(110,'Balance sólido y aparente con excavación, reposo y salida',()=>{
  const stats=[]
  const outlet={...end,items:end.items.map((r,i)=>i%3===0?{...r,state:'out'}:r)}
  for(const s of [first,frames[25],end,outlet])for(const swell of [0,25,60]){
    const bulk=state=>sum(s.items.filter(r=>r.state===state).map(r=>r.volume))*(1+swell/100)
    const f=flowFrame(pit,origin,{...p,swell},s)
    fields(f,{placed:bulk('rest'),exported:bulk('out'),removed:totalVolume,hour:s.time/3600})
    eq(f.placed+f.exported+bulk('flight'),totalVolume*(1+swell/100),'cierre de inventario')
    eq(sum(f.delta)*pit.resolution**2,f.placed-totalVolume,'integral del cambio')
    let added=0
    for(const [y,row] of f.grid.entries())for(const [x,z] of row.entries()){
      const i=y*cols+x,h=source.get(i)?.thickness??0
      const dz=z-pit.grid[y][x]
      if(swell===25){
        eq(dz,f.delta[i],'cambio en nodo '+i)
        eq(dz+h>=-1e-9,true,'depósito no negativo')
      }
      if(dz+h>1e-9)added++
    }
    if(swell===25)stats.push({s:s.time,placed:f.placed,exported:f.exported,added})
  }
  deep([pit,origin,p],untouched,'entradas intactas')
  return stats
})
test(110,'Contrafactual con y sin realimentación',()=>{
  const fixed=run({feedback:false})
  deep(run({feedback:false,swell:60}),fixed,'esponjamiento sin intervención en la dinámica')
  const deposited=frames.findIndex(s=>s.items.some(r=>r.state==='rest'))
  const changed=frames.findIndex((s,k)=>s.items.some((r,i)=>{
    const other=fixed[k].items[i]
    return Math.hypot(r.x-other.x,r.y-other.y,r.z-other.z)>1e-7
  }))
  eq(deposited>=0&&changed>=deposited,true,'divergencia después del primer depósito')
  const display=flowFrame(pit,origin,{...p,feedback:false},end)
  deep(display.grid,frame(end).grid,'la visualización conserva el depósito')
  return {firstDeposit:frames[deposited].time,firstDifference:frames[changed].time}
})

test(110,'Depósito radial, alturas y exclusión de parcelas activas enterradas',()=>{
  // Cálculo inverso. Un cono de volumen V y pendiente de referencia 32°
  // satisface pi·R³·tan(32°)/3 = V. El muestreo se normaliza en nodos.
  const stats=[]
  for(const cfg of [p,{...p,count:12,swell:60},{...p,count:64,swell:60}]){
    const batch=cfg===p?frames:run(cfg)
    let gap=Infinity,checked=0
    for(const s of batch){
      const relief=flowFrame(pit,origin,cfg,s)
      const surface={...pit,grid:relief.grid}
      for(const r of s.items)if(r.state==='flight'){
        const support=flowContact(surface,r,origin.face.aspect)
        gap=Math.min(gap,r.z-support.z)
        checked++
      }
    }
    eq(gap>=-1e-7,true,'penetración activa (m) '+(-gap))
    const sample=batch.at(-1),observed=flowFrame(pit,origin,cfg,sample)
    const expected=pit.grid.flatMap((row,j)=>row.map((_,i)=>-(source.get(j*cols+i)?.thickness??0)))
    for(const item of sample.items.filter(r=>r.state==='rest')){
      const bulk=item.volume*(1+cfg.swell/100)
      const radius=Math.max(12.5,(3*bulk/(Math.PI*Math.tan(32*Math.PI/180)))**(1/3))
      const weights=expected.map((_,k)=>{
        const x=k%cols,y=Math.floor(k/cols)
        return x===0||x===cols-1||y===0||y===pit.grid.length-1?0:
          Math.max(0,radius-Math.hypot(item.x-5*x,item.y-5*y))
      })
      const integral=25*sum(weights)
      weights.forEach((w,k)=>{expected[k]+=bulk*w/integral})
    }
    expected.forEach((v,i)=>eq(observed.delta[i],v,'espesor '+i))
    stats.push({count:cfg.count,swell:cfg.swell,peak:Math.max(...expected),gap,checked})
  }
  return stats
})

test(111,'Balance de impulso, momento angular y energía en contactos excéntricos',()=>{
  const b=bench(8,8,()=>2)
  const axis=[0,-1,0]
  let cases=0
  for(const angle of [-1,-.35,.2,1.4])for(const omega of [-2,0,2])for(const mu of [.15,.45,.8]){
    const {a,b:middle,c}=located(b,6.5,7.25,{a:.7,b:.46,c:.22})
    const item=located(b,6.5,7.25,{a,b:middle,c,angle})
    const contact=flowContact(b,item,90)
    const [x,,z]=contact.arm
    const m=2600*4*Math.PI*a*middle*c/3,I=m*(a*a+c*c)/5
    const v=[2,-1,-3],e=.35
    const hit=flowImpact(v,omega,m,I,axis,contact,e,mu)
    const [jx,jy,jz]=mult(vec(hit.v,v),m)
    eq(jz,hit.impulse,'impulso normal')
    eq(Math.hypot(jx,jy)<=mu*jz+1e-7,true,'límite de Coulomb')
    eq(I*(hit.omega-omega),x*jz-z*jx,'momento angular')
    eq(hit.v[2]+x*hit.omega,-e*(v[2]+x*omega),'restitución en el punto de contacto')
    const energy=(velocity,w)=>(m*dot(velocity,velocity)+I*w*w)/2
    eq(energy(hit.v,hit.omega)<=energy(v,omega)+1e-7,true,'disipación')
    cases++
  }
  return {cases}
})

test(111,'Inercia de la partícula mediante secciones elípticas',()=>{
  // Regla de Gauss de tres nodos, exacta para el integrando de grado cuatro.
  const t=Math.sqrt(.6)
  for(const elongation of [1,1.6,2.5])for(const r of run({elongation})[0].items){
    const {a,b,c}=r
    const section=u=>Math.PI*b*c*(1-u*u)*((a*u)**2+c*c*(1-u*u)/4)
    const inertia=p.density*a*(5*section(-t)+8*section(0)+5*section(t))/9
    eq(r.inertia,inertia,'kg m²',1e-11)
    if(elongation===1)eq(inertia,mass(r)*r.d**2/10,'límite esférico')
  }
})
test(111,'Conservación de giro libre y ángulo integrado',()=>{
  let rotating=0,peak=0
  for(let k=1;k<frames.length;k++)for(const [i,r] of frames[k].items.entries()){
    const prev=frames[k-1].items[i]
    if(r.state!=='flight'||r.hits>0)continue
    eq(r.omega,prev.omega,'rad/s')
    const error=r.angle-prev.angle-.2*prev.omega
    eq(Math.cos(error),1,'coseno de fase')
    eq(Math.sin(error),0,'seno de fase')
    if(Math.abs(r.omega)>1e-6)rotating++
    peak=Math.max(peak,Math.abs(r.omega))
  }
  eq(rotating>0,true,'vuelo con giro')
  return {rotating,peak}
})
test(112,'Semiejes y volumen equivalente',()=>{
  for(const elongation of [1,1.6,2.5])for(const r of run({elongation})[0].items){
    fields(r,{a:r.d*elongation/2,b:r.d/(2*elongation**.35),c:r.d/(2*elongation**.65)})
    eq(4*Math.PI*r.a*r.b*r.c/3,vol(r),'volumen individual')
    eq(r.volume,first.items[r.id].volume,'volumen de parcela invariante')
  }
})
test(112,'Tangencia de elipsoides orientados, normal y brazo sobre un plano',()=>{
  const floor=(x,y)=>14+.25*x-.5*y
  const b=bench(8,8,floor)
  const normal=unit([-.25,.5,1])
  let cases=0
  for(const aspect of [0,37,90,250])for(const angle of [-1.2,0,.7,Math.PI/2]){
    const item=located(b,6.5,7.25,{a:.7,b:.46,c:.22,angle})
    const hit=flowContact(b,item,aspect)
    fields(hit.normal,normal)
    const az=aspect*Math.PI/180
    const local=w=>{
      const along=w[0]*Math.sin(az)+w[1]*Math.cos(az)
      return [along*Math.cos(angle)+w[2]*Math.sin(angle),
              w[0]*Math.cos(az)-w[1]*Math.sin(az),
              -along*Math.sin(angle)+w[2]*Math.cos(angle)]
    }
    const axes=[item.a,item.b,item.c], xyz=local(hit.arm)
    eq(sum(xyz.map((x,i)=>(x/axes[i])**2)),1,'punto en la cuádrica')
    const inward=unit(xyz.map((x,i)=>-x/axes[i]**2))
    fields(inward,local(normal))
    eq(hit.z+hit.arm[2],floor(6.5+hit.arm[0],7.25+hit.arm[1]),'punto en DEM')
    cases++
  }
  return {cases}
})

if(last>=113){
  const {ensemble,summarizeFlow}=load("export * from './flowStudy'")
  const iterations=13
  // Cada corrida añade un bit a la máscara del nodo. Se puede contar luego
  // cuántas semillas distintas visitaron cada nodo sin usar conjuntos.
  const visited=new Uint32Array(pit.grid.length*cols)
  const refs=[]
  let events=0
  for(let j=0;j<iterations;j++){
    const sim=j===0?frames:run({seed:42+j})
    let far2=0
    for(const s of sim)for(const r of s.items){
      const start=source.get(r.source)
      far2=Math.max(far2,(r.x-start.x)**2+(r.y-start.y)**2)
      if(!r.hits||r.state==='out')continue
      const x=Math.floor(.5+(r.x-pit.bounds.min_x)/pit.resolution)
      const y=Math.floor(.5+(r.y-pit.bounds.min_y)/pit.resolution)
      if(!Number.isFinite(pit.grid[y]?.[x]))continue
      visited[y*cols+x]|=1<<j
      events++
    }
    refs.push(Math.sqrt(far2))
  }
  const study=ensemble(pit,origin,p,iterations)
  test(113,'Máximos de distancia horizontal y cuantiles empíricos inversos',()=>{
    deep(study.seeds,seq(iterations,i=>42+i),'semillas independientes por índice')
    eq(study.reaches.length,iterations,'réplicas')
    fields(study.reaches,refs)
    const cdf=q=>refs.filter(x=>x<=q).length/iterations
    const inverse=t=>Math.min(...refs.filter(q=>cdf(q)>=t))
    fields(study,{p50:inverse(.5),p90:inverse(.9)})
    for(const nbad of [9,10.5,101,NaN]){assert.throws(()=>ensemble(pit,origin,p,nbad),RangeError);n++}
    return {iterations,min:Math.min(...refs),max:Math.max(...refs),p50:study.p50,p90:study.p90}
  })
  test(113,'Máximo intermedio por origen propio e independencia de cota',()=>{
    const b=bench(8,8,()=>0)
    const r=(id,x,y,z)=>({id,x,y,z,hits:0,state:'flight'})
    const run={frames:[
      {items:[r(0,5,6,0),r(1,90,-50,121)]},
      {items:[r(0,8,10,50),r(1,91,-50,121)]},
      {items:[r(0,6,6,1),r(1,90,-50,121)]},
    ]}
    eq(summarizeFlow(b,run).reach,5,'hipotenusa 3-4-5')
  })
  test(114,'Ocupación posterior al primer contacto por corrida y nodo',()=>{
    eq(study.counts.length,visited.length,'nodos')
    eq(study.probability.length,visited.length,'probabilidades')
    let occupied=0,votes=0,peak=0
    for(const [i,bits] of visited.entries()){
      const count=bits.toString(2).replaceAll('0','').length
      if(count)occupied++
      votes+=count
      peak=Math.max(peak,count)
      eq(study.counts[i],count,'conteo '+i,0)
      eq(study.probability[i],count/iterations,'fracción '+i)
    }
    eq(events>votes&&occupied>0,true,'repeticiones consolidadas')
    return {occupied,events,votes,peak}
  })
  test(114,'Bordes de celda, coordenadas trasladadas, repeticiones y exclusiones',()=>{
    const b=bench(8,8,()=>0)
    b.grid[2][4]=NaN
    const r=(x,hits=1,state='rest')=>({...located(b,x,4),state,hits,id:0})
    const items=[r(0,0,'flight'),r(0,2,'out'),r(1),r(1),r(3,1,'flight'),r(8)]
    const result=summarizeFlow(b,{frames:items.map(x=>({items:[x]}))})
    deep([...result.seen].sort(),[17,18],'dos celdas')
  })
}

if(last>=115){
  test(115,'Reloj sin uso de muestras futuras',()=>{
    for(const cadence of [1,2,5]){
      let next=0
      for(const f of frames){
        if(f.time>=next)next+=cadence
        eq(scanTime(f.time,cadence),next-cadence,'último barrido')
      }
    }
  })

  const {rangeChange}=load("export {rangeChange} from './flowStudy'")
  test(115,'Diferencia de rango, signo, unidades y visibilidad bilateral',()=>{
    const b=bench(9,9,()=>0)
    // La diagonal EN de la celda (3,4) al radar (2,2) mide sqrt(52) m.
    for(const fromState of [0,1,2,3,4,5])for(const toState of [0,1,2,3,4,5]){
      const value=rangeChange(b,39,30,24,fromState,toState)
      eq(value,fromState===5&&toState===5?1000*(Math.sqrt(88)-Math.sqrt(52)):null,'EN desplazado')
    }
    eq(rangeChange(b,10,28,26,5,5),2000,'alejamiento')
    eq(rangeChange(b,10,26,28,5,5),-2000,'acercamiento')
    eq(rangeChange(b,10,28,32,5,5),0,'rango idéntico a distinta cota')
    eq(rangeChange(b,10,NaN,32,5,5),null,'falta cota de inicio')
    eq(rangeChange(b,10,30,Infinity,5,5),null,'falta cota final')
    eq(rangeChange(b,81,30,0,5,5),null,'índice inválido')
  })

  function referenceMask(grid){
    // Rayo con origen en (60,5,20), expresado en nodos para X e Y y en m para Z.
    // Cada cara tiene ecuación z = h + u·dx + v·dy a partir del vértice recto.
    const rx=60,ry=5,rz=20
    const triangles=[]
    for(let j=0;j<grid.length-1;j++)for(let i=0;i<cols-1;i++)for(const d of [-1,1]){
      const x=d===1?i:i+1,y=d===1?j:j+1,h=grid[y][x]
      const u=d*(grid[y][x+d]-h),v=d*(grid[y+d][x]-h)
      triangles.push({x,y,d,u,v,offset:h-rz+(rx-x)*u+(ry-y)*v})
    }
    const blocked=(x,y,z)=>{
      const a=x-rx,b=y-ry,c=z-rz
      const left=Math.min(x,rx),right=Math.max(x,rx)
      const low=Math.min(y,ry),high=Math.max(y,ry)
      for(const t of triangles){
        if(t.x<left-1||t.x>right+1||t.y<low-1||t.y>high+1)continue
        const den=c-t.u*a-t.v*b
        if(Math.abs(den)<1e-13)continue
        const time=t.offset/den
        if(time<=0||time>=1-1e-10)continue
        const i=t.d*(rx+time*a-t.x),j=t.d*(ry+time*b-t.y)
        if(i>=-1e-10&&j>=-1e-10&&i+j<=1+1e-10)return true
      }
      return false
    }
    return grid.flatMap((row,y)=>row.map((z,x)=>blocked(x,y,z)?4:5))
  }
  test(115,'Motor LOS frente a intersecciones de planos y filtro baricéntrico',()=>{
    const worker={postMessage(data){this.result=data}}
    load("import '../workers/losWorker'",worker)
    fields(pit.radar,[300,25,20])
    fields(pit.bounds,{min_x:0,min_y:0})
    eq(pit.resolution,5,'m por intervalo')
    const stats=[]
    let original
    for(const t of [null,0,5,30]){
      const grid=t===null?pit.grid:frame(frames[5*t]).grid
      worker.result=null
      worker.onmessage({data:request(pit,grid)})
      const observed=worker.result?.cell_states
      if(!observed)throw Error(worker.result?.error||'Falta máscara')
      const ref=referenceMask(grid)
      if(!original)original=ref
      eq(observed.length,ref.length,'nodos')
      ref.forEach((v,i)=>eq(observed[i],v,'nodo '+i+' a '+t+' s'))
      if(t!==null)for(const [i,state] of ref.entries()){
        const x=i%cols,y=Math.floor(i/cols)
        const h0=pit.grid[y][x]-20,h1=grid[y][x]-20
        const l2=(5*x-300)**2+(5*y-25)**2
        const expected=state===5&&original[i]===5
          ?1000*(h1-h0)*(h1+h0)/(Math.sqrt(l2+h1*h1)+Math.sqrt(l2+h0*h0)):null
        eq(rangeChange(pit,i,h0+20,h1+20,original[i],state),expected,'rango en mm '+i)
      }
      const transitions=(a,b)=>ref.filter((x,i)=>x===b&&original[i]===a).length
      stats.push({t,shadow:ref.filter(x=>x===4).length,opened:transitions(4,5),closed:transitions(5,4)})
    }
    eq(stats.some(s=>s.opened+s.closed>0),true,'cambio de visibilidad')
    return stats
  })
}
console.log(JSON.stringify({totals,counts,nTests,comparisons:sum(Object.values(counts)),failures}))
process.exitCode=failures?1:0
