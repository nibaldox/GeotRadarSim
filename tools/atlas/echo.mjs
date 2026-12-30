#!/usr/bin/env node
// ATLAS · Desde la raíz, node tools/atlas/echo.mjs frontend 125
// Referencias independientes. El flujo aporta trayectorias y el DEM de partida.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
const base = resolve(process.argv[2] ?? 'frontend')
const src = resolve(base, 'src/geolab')
const last = Number(process.argv[3] ?? 125)
if (!Number.isInteger(last) || last < 116 || last > 125) throw RangeError('Indique un sprint entre 116 y 125')
const require = createRequire(resolve(base, 'package.json'))
const esbuild = require('esbuild')
console.log('ATLAS · S116–' + last, process.version, 'esbuild', esbuild.version)
for (const file of [process.argv[1], 'echo.ts', 'echoStudy.ts', 'pitFlow.ts', 'pitBlock.ts', 'pitChange.ts', '../workers/losWorker.ts', '../services/terrainEngine.ts']) {
  const path = file === process.argv[1] ? file : resolve(src, file)
  if (existsSync(path)) console.log(file, createHash('sha256').update(readFileSync(path)).digest('hex'))
}
function load(files) {
  const contents = files.map(name => `export * from './${name}'`).join('\n')
  const { outputFiles } = esbuild.buildSync({ stdin: { contents, resolveDir: src }, bundle: true,
    platform: 'node', format: 'cjs', write: false, packages: 'external', logLevel: 'silent' })
  const module = { exports: {} }
  new Function('module', 'exports', 'require', 'self', outputFiles[0].text)(module, module.exports, require, {})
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
function eq(a, b, label) { n++; assert.deepStrictEqual(a,b,label) }
function near(a, b, label, abs = 1e-8) {
  n++
  const tol = abs + Math.abs(b)*1e-10
  assert.ok(Number.isFinite(a) && Math.abs(a-b) <= tol, `${label} · ${a} ≠ ${b} ± ${tol}`)
}
const seq = (length,fn) => Array.from({length}, (_,i) => fn(i))
const sum = xs => xs.reduce((a,b) => a+b,0)
const hist = rows => rows.reduce((h,x) => {h[x.status]=(h[x.status]??0)+1;return h}, {})
const pi = Math.PI
const { demoPit, preset, zone, PIT_DEFAULT, runFlow, flowFrame, FLOW_DEFAULT } = load(['pitChange','pitBlock','pitFlow'])
const b = demoPit(), z = zone(b,preset(b,'N'),PIT_DEFAULT), p = FLOW_DEFAULT
const run = runFlow(b,z,p), start = run.frames[0].items
const cfg = {seed:42,wavelength:17,noise:.025,threshold:.55,cadence:2,sectors:4,precursor:30,damage:.6}
const { grid_cols:cols, grid_rows:rows } = b.coverage
// Reparto completo sobre el interior, recorriendo todos los nodos en metros.
// El cono se corta en el dominio y se renormaliza por volumen aparente.
const cache = new Map()
function surface(k) {
  if (k < 0) return b.grid
  if (cache.has(k)) return cache.get(k)
  const grid = structuredClone(b.grid), r = b.resolution
  for (const cell of z.cells) grid[Math.floor(cell.i/cols)][cell.i%cols] -= cell.thickness
  for (const item of run.frames[k].items.filter(x => x.state==='rest')) {
    const bulk = item.volume*(1+p.swell/100)
    const radius = Math.max(2.5*r,(bulk*3/pi/Math.tan(32*pi/180))**(1/3))
    const nodes = []
    for (let j=1;j<rows-1;j++) for (let i=1;i<cols-1;i++) {
      const d = Math.sqrt((item.x-b.bounds.min_x-i*r)**2 + (item.y-b.bounds.min_y-j*r)**2)
      if (d<radius) nodes.push({i,j,height:radius-d})
    }
    const norm = bulk/(sum(nodes.map(x=>x.height))*r*r)
    for (const {i,j,height} of nodes) grid[j][i] += height*norm
  }
  cache.set(k,grid)
  return grid
}
// Recorte en coordenadas baricéntricas de TODOS los triángulos del rectángulo
// envolvente del rayo. La diferencia de cotas afín alcanza el máximo en un extremo.
function clearRay(grid, point, bench=b) {
  const { min_x:x0, min_y:y0 } = bench.bounds, step = bench.resolution
  const [rx,ry,rz] = bench.radar
  const x=(rx-x0)/step, y=(ry-y0)/step, X=(point.x-x0)/step, Y=(point.y-y0)/step
  const i0=Math.max(0,Math.floor(Math.min(x,X))-1), j0=Math.max(0,Math.floor(Math.min(y,Y))-1)
  const i1=Math.min(grid[0].length-2,Math.floor(Math.max(x,X))), j1=Math.min(grid.length-2,Math.floor(Math.max(y,Y)))
  for (let a=i0; a<=i1; a++) for (let c=j0; c<=j1; c++) for (const d of [1,-1]) {
    const i=a+(d<0?1:0), j=c+(d<0?1:0)
    const u=(x-i)*d, v=(y-j)*d, du=(X-x)*d, dv=(Y-y)*d
    let lo=0,hi=1
    for (const [q,m] of [[u,du],[v,dv],[1-u-v,-du-dv]]) {
      if (m>0) lo=Math.max(lo,-q/m)
      else if (m<0) hi=Math.min(hi,-q/m)
      else if (q<0) hi=-1
    }
    if (lo>hi) continue
    for (const t of [lo,hi]) {
      const U=u+t*du,V=v+t*dv
      const height=(1-U-V)*grid[j][i]+U*grid[j][i+d]+V*grid[j+d][i]
      if (height > (1-t)*rz + t*point.z + 1e-9) return false
    }
  }
  return true
}
test(116,'Regresión del depósito y espesor sobre el terreno excavado',()=>{
  const stats=[]
  for (const k of [0,15,16,17,20,25,150]) {
    const sample=run.frames[k], grid=surface(k), f=flowFrame(b,z,p,sample)
    let integral=0, maxRise=0, maxSlope=0
    for (let j=0;j<rows;j++) for (let i=0;i<cols;i++) {
      const dz=grid[j][i]-b.grid[j][i]
      near(f.grid[j][i],grid[j][i],'superficie '+k)
      integral+=dz*b.resolution**2
      maxRise=Math.max(maxRise,dz)
      const height=(x,y)=>grid[y][x]-surface(0)[y][x]
      if (j && i) maxSlope=Math.max(maxSlope,Math.hypot(height(i-1,j)-height(i,j),height(i,j-1)-height(i,j))/b.resolution)
    }
    const solid = state => sum(sample.items.filter(x=>x.state===state).map(x=>x.volume))
    near(integral,solid('rest')*1.25-z.volume,'integral en m³')
    near(f.placed+f.exported+solid('flight')*1.25,z.volume*1.25,'balance en m³')
    stats.push({t:sample.time,maxRise,steepestNE:Math.atan(maxSlope)*180/pi,placed:f.placed})
  }
  near(stats.at(-1).maxRise,59.13,'cambio de cota máximo de S110',.005)
  return stats
})
const angle = z.face.aspect*pi/180, slope = z.face.slope*pi/180
const descent = [Math.sin(angle)*Math.cos(slope),Math.cos(angle)*Math.cos(slope),-Math.sin(slope)]
function at(id,time,config=cfg) {
  if (time < 30) {
    const r = start[id], distance = config.precursor*(900-time*time)/900000
    return {x:r.x-descent[0]*distance,y:r.y-descent[1]*distance,z:r.z-descent[2]*distance,k:-1}
  }
  const ticks=5*(time-30), k=Math.floor(ticks)
  const a=run.frames[k].items[id], c=run.frames[k+1].items[id]
  const lerp=key=>(1-ticks+k)*a[key]+(ticks-k)*c[key]
  return {x:lerp('x'),y:lerp('y'),z:lerp('z'),k}
}
// Diferencia racionalizada, evitando la resta de dos rangos semejantes.
function difference(to,from,radar=b.radar) {
  const offsets=point=>[point.x-radar[0],point.y-radar[1],point.z-radar[2]]
  const a=offsets(to), c=offsets(from)
  return 1000*sum(a.map((v,i)=>(v-c[i])*(v+c[i])))/(Math.hypot(...a)+Math.hypot(...c))
}
const { acquire,ECHO_DEFAULT }=load(['echo'])
const take = (options={})=>acquire(b,z,p,run,{...cfg,...options})
const baseRows=take(), ideal=take({noise:0,threshold:.1})
function previous(data,fn) {
  const prev=new Map()
  for (const x of data) {
    fn(x,prev.get(x.id))
    prev.set(x.id,x)
  }
}
test(116,'Un centro por identidad y escaneo, sin alterar el flujo',()=>{
  eq(ECHO_DEFAULT,cfg,'configuración')
  for (let s=0;s<30;s++) eq(baseRows.filter(x=>x.scan===s).map(x=>x.id).sort((a,b)=>a-b),seq(32,i=>i),'identidades')
  eq(run,runFlow(b,z,p),'trayectorias inmutables')
  return hist(baseRows)
})
test(116,'Sombras por relieve y depósito en cada adquisición',()=>{
  let shadow=0,buried=0,open=0
  for (const x of baseRows) {
    const pt=at(x.id,x.time), grid=surface(pt.k)
    const visible=clearRay(grid,pt)
    eq(x.visible,visible,'LOS de '+x.id+' a '+x.time+' s')
    if (!visible) {
      shadow++
      eq(x.status,'shadow','oculto')
      for (const key of ['i','q','phase','coherence','wrapped','measuredMm','velocity']) eq(x[key],null,key)
      if (pt.k>=0 && !clearRay(grid,pt,{...b,radar:[pt.x,pt.y,1000]})) buried++
    } else open++
  }
  eq(open>0 && buried>0 && shadow>=buried,true,'diversidad de visibilidad')
  return {shadow,buried,open}
})
test(117,'Posición ENU, interpolación y cambio de rango desde t=0 y entre pulsos',()=>{
  const values=[]
  for (const options of [{},{cadence:1,sectors:4,precursor:150},{cadence:4,sectors:1,precursor:0}]) {
    const c={...cfg,...options}, data=take(options)
    let interpolated=0
    previous(data,(x,prev)=>{
      const pt=at(x.id,x.time,c)
      for (const key of ['x','y','z']) near(x[key],pt[key],key)
      if (pt.k>=0 && pt.k!==5*(x.time-30)) interpolated++
      near(x.truthMm,difference(pt,at(x.id,0,c)),'rango en mm')
      if (!prev) eq(x.trueStep,null,'sin antecedente')
      else near(x.trueStep,difference(pt,at(x.id,prev.time,c)),'incremento en mm')
    })
    const delta=data.map(x=>x.truthMm)
    values.push({rows:data.length,interpolated,min:Math.min(...delta),max:Math.max(...delta)})
  }
  return values
})
function compareAngle(actual,expected) {
  eq(actual>=-pi && actual<pi,true,'ángulo principal')
  near(Math.sin(actual),Math.sin(expected),'seno')
  near(Math.cos(actual),Math.cos(expected),'coseno')
}
test(118,'Fase principal y residuos complejos de pares consecutivos',()=>{
  let pairs=0,invalid=0
  for (const data of [baseRows,ideal]) previous(data,(x,prev)=>{
    if (x.visible) compareAngle(x.phase,data===ideal?4*pi*x.truthMm/cfg.wavelength:Math.atan2(x.q,x.i))
    if (x.status==='ok') {
      const re=x.i*prev.i+x.q*prev.q, im=x.q*prev.i-x.i*prev.q
      const angle=Math.atan2(im,re)
      compareAngle(x.wrapped,angle)
      near(x.measuredMm,cfg.wavelength*angle/(4*pi),'incremento principal en mm')
      near(x.velocity,x.measuredMm*3600/(x.time-prev.time),'velocidad en mm/h')
      pairs++
    } else {
      for (const key of ['wrapped','measuredMm','velocity']) eq(x[key],null,key)
      invalid++
    }
  })
  eq(pairs>0 && invalid>0,true,'con y sin pares')
  return {pairs,invalid}
})
test(119,'Conteo ideal de ciclos y ambigüedad de media longitud de onda',()=>{
  const stats=[]
  for (const wavelength of [8,17,40]) {
    const data=wavelength===17?ideal:take({wavelength,noise:0,threshold:.1})
    let alias=0,max=0
    for (const x of data) {
      if (x.scan===0) {eq(x.cycles,null,'sin paso');continue}
      const distance=x.trueStep, period=wavelength/2
      const k=Math.floor((distance+period/2)/period)
      eq(x.cycles,k,'vueltas ideales')
      if (x.status!=='ok') continue
      if (k!==0) alias++
      max=Math.max(max,Math.abs(k))
      near(x.measuredMm+k*period,distance,'reconstrucción mm')
      eq(Math.abs(x.measuredMm)<=wavelength/4,true,'límite de fase')
    }
    eq(alias>0,true,'alias detectado')
    stats.push({wavelength,alias,max})
  }
  return stats
})
test(120,'Daño precursor cuadrático, límites y proporcionalidad',()=>{
  const damage=take({damage:1}), none=take({damage:0}), rates=new Map()
  for (const [i,x] of damage.entries()) {
    if (!x.visible || x.time>=30) continue
    near(none[i].coherence,1,'sin daño')
    near(baseRows[i].coherence,1-cfg.damage*(1-x.coherence),'daño a 60 %')
    if (x.time<8) continue
    const coefficient=(1-x.coherence)/(x.time/30)**2
    eq(coefficient>=.55 && coefficient<=1,true,'heterogeneidad acotada')
    if (!rates.has(x.id)) rates.set(x.id,coefficient)
    near(coefficient,rates.get(x.id),'daño fijo del blanco')
  }
  eq(rates.size,32,'coeficientes identificables')
  return {min:Math.min(...rates.values()),max:Math.max(...rates.values())}
})
test(121,'Continuidad de pares al perder la señal y recuperarla',()=>{
  const stats=[]
  for (const threshold of [.1,.55,.95]) {
    const data=threshold===.55?baseRows:take({threshold})
    previous(data,(x,prev)=>{
      const valid=r=>r.visible && r.coherence>=threshold
      const expected=!x.visible?'shadow':!valid(x)?'low':!prev?'reference':valid(prev)?'ok':'gap'
      eq(x.status,expected,'umbral de coherencia')
      eq(x.measuredMm!==null,expected==='ok','disponibilidad')
      eq(x.velocity!==null,expected==='ok','velocidad')
    })
    stats.push({threshold,...hist(data)})
  }
  return stats
})
test(122,'Fasores sin ruido, reproducibilidad y perturbaciones I/Q',()=>{
  eq(take(),baseRows,'misma semilla')
  const alternative=take({seed:43}), twice=take({noise:2*cfg.noise})
  const real=[],imag=[]
  for (const [i,x] of baseRows.entries()) {
    if (!x.visible) continue
    const idealX=ideal[i], phi=4*pi*x.truthMm/cfg.wavelength
    near(idealX.i,x.coherence*Math.cos(phi),'componente en fase')
    near(idealX.q,x.coherence*Math.sin(phi),'cuadratura')
    near(twice[i].i-idealX.i,2*(x.i-idealX.i),'escala del ruido I')
    near(twice[i].q-idealX.q,2*(x.q-idealX.q),'escala del ruido Q')
    near(alternative[i].truthMm,x.truthMm,'geometría fija por semilla instrumental')
    real.push((x.i-idealX.i)/cfg.noise)
    imag.push((x.q-idealX.q)/cfg.noise)
  }
  eq(baseRows.some((x,i)=>x.i!==alternative[i].i),true,'cambio instrumental')
  const moments=values=>{
    const mean=sum(values)/values.length, rms=Math.hypot(...values)/Math.sqrt(values.length)
    eq(Math.abs(mean)<.2 && Math.abs(rms-1)<.2,true,'momentos empíricos')
    return {mean,rms}
  }
  const cross=sum(real.map((x,i)=>x*imag[i]))/real.length
  eq(Math.abs(cross)<.2,true,'producto cruzado estandarizado')
  return {samples:real.length,I:moments(real),Q:moments(imag),cross}
})
test(121,'Pérdida exponencial por rapidez e impactos tras el colapso',()=>{
  const data=take({cadence:1,damage:0})
  let after=0,impact=0
  for (const x of data) {
    if (x.time<30 || !x.visible) continue
    const s=(x.time-30)*5, k=Math.floor(s), u=s-k
    const a=run.frames[k].items[x.id], d=run.frames[k+1].items[x.id]
    const speed=Math.hypot(...['vx','vy','vz'].map(key=>a[key]*(1-u)+d[key]*u))
    near(-Math.log(x.coherence),speed/6+.15*a.hits,'atenuación adimensional')
    after++
    if (a.hits>0) impact++
  }
  eq(after>0 && impact>0,true,'con y sin impactos')
  return {after,impact}
})
test(123,'Azimut desde Norte, sectores fijos y reloj de barrido',()=>{
  const stats=[]
  for (const cadence of [1,2,4]) for (const sectors of [1,2,4]) {
    const data=take({cadence,sectors})
    eq(data.length,60/cadence*p.count,'registros')
    const perSector=Array(sectors).fill(0)
    let prev=null
    for (const x of data) {
      const origin=at(x.id,0)
      const direction=Math.atan2(origin.y-z.face.y,origin.x-z.face.x)
      const azimuth=(450-direction*180/pi)%360
      const sector=Math.trunc(azimuth/(360/sectors))
      eq(x.sector,sector,'sector inicial')
      eq(x.time,cadence*(x.scan+sector/sectors),'segundos')
      eq(x.time>=0 && x.time<60,true,'intervalo semiabierto')
      if (prev) eq(x.time>prev.time || (x.time===prev.time && x.id>prev.id),true,'orden temporal')
      if (x.scan===0) perSector[x.sector]++
      prev=x
    }
    previous(data,(x,y)=>{if(y) eq(x.time-y.time,cadence,'periodo del mismo blanco')})
    stats.push({cadence,sectors,perSector,end:data.at(-1).time})
  }
  return stats
})
// Geometría plana de control, con series prescritas y cortes exactos en binario.
// El radar y el centro están a la misma cota. Cada milímetro hacia el este es LOS.
function control(wavelength=15.625,steps=[0,1,2.5,-1,-2.5,3,3,3,3,3,3,3],ridge=0) {
  const bench={...b,bounds:{min_x:1000,min_y:2000},resolution:2,radar:[1000,2006,2],
    coverage:{grid_rows:7,grid_cols:9,cell_states:new Uint8Array(63)},grid:seq(7,()=>seq(9,()=>0))}
  for (const row of bench.grid) row[2]=ridge
  const area={...z,cells:[],volume:0,face:{...z.face,x:1006,y:2006,aspect:90,slope:0}}
  const frames=run.frames.map(({time,items})=>({time,items:items.slice(0,12).map((a,id)=>{
    const scan=Math.floor(time)
    const delta=steps[Math.min(scan,steps.length-1)]*wavelength/4000
    const outside=id===1 && scan>=1
    return {...a,x:outside?1018:1008+delta,y:2006,z:id===2 && scan===2?-1:2,
      vx:0,vy:0,vz:0,hits:0,state:outside?'out':'flight'}
  })}))
  return acquire(bench,area,{...p,count:12},{frames},{...cfg,precursor:0,damage:0,cadence:1,sectors:1,noise:0,wavelength})
}
test(116,'Rayo tangente, obstáculo intermedio y franja sin DEM en coordenadas trasladadas',()=>{
  for (const [ridge,visible] of [[2,true],[2.0001,false],[NaN,false]]) {
    const data=control(undefined,undefined,ridge).filter(x=>x.time<30)
    eq(data.length,360,'ventana precursora')
    for (const x of data) {
      eq(x.visible,visible,'visibilidad en cresta')
      eq(x.phase,visible?0:null,'fase observada')
      eq(x.measuredMm,visible && x.scan>0?0:null,'cero y ausencia')
    }
  }
})
test(119,'Convención semiabierta en ±λ/4 y signo LOS',()=>{
  const target=control().filter(x=>x.id===0 && x.time>=30 && x.time<=35)
  eq(target.length,6,'seis lecturas')
  const step=1000/256
  const vectors=[[0,0,0],[1,-1,1],[1.5,-.5,1],[-3.5,.5,-2],[-1.5,.5,-1],[5.5,-.5,3]]
  for (const [i,x] of target.entries()) {
    const [actual,wrapped,cycles]=vectors[i]
    near(x.trueStep,actual*step,'verdad')
    near(x.measuredMm,wrapped*step,'mm en intervalo semiabierto')
    eq(x.cycles,cycles,'ciclos')
  }
})
test(119,'Frontera exacta ±π con historia de múltiples vueltas',()=>{
  const steps=[0,1,0,-1,0,3,2,3,2,3,1,0]
  for (const wavelength of [11.71875,15.625,23.4375,35.15625]) {
    const series=control(wavelength,steps).filter(x=>x.id===0 && x.time>=30 && x.time<42)
    eq(series.length,steps.length,'pasos sintéticos')
    const unit=wavelength/4
    for (const [j,x] of series.entries()) {
      const delta=steps[j]-(steps[j-1]??0)
      const alias=Math.floor((delta+1)/2)
      const label='λ '+wavelength+' mm a '+x.time+' s'
      near(x.trueStep,delta*unit,label)
      near(x.measuredMm,(delta-2*alias)*unit,label)
      near(x.phase,steps[j]%2===0?0:-pi,label)
      eq(x.cycles,alias,label)
    }
  }
})
test(121,'Pérdida de un barrido, readquisición y salida del dominio',()=>{
  const series=control()
  const gap=series.filter(x=>x.id===2 && x.time>=31 && x.time<=34)
  eq(gap.map(x=>x.status),['ok','shadow','gap','ok'],'reanudación')
  eq(gap.map(x=>x.velocity!==null),[true,false,false,true],'sin puente de velocidad')
  for (const x of series.filter(x=>x.id===1 && x.time>=31)) {
    eq(x.status,'out','fuera del dominio')
    for (const key of ['coherence','i','q','phase','measuredMm','velocity']) eq(x[key],null,key)
  }
})
if (last>=124) {
  const { scoreEcho,observation,label }=load(['echoStudy'])
  test(124,'Cobertura, errores de incremento y ciclos entre pares válidos',()=>{
    const stats=[]
    for (const data of [[],baseRows.filter(x=>x.scan===0),baseRows,ideal]) {
      const result=scoreEcho(data)
      const pairs=data.filter(x=>x.status==='ok')
      const errors=pairs.map(x=>x.measuredMm-x.trueStep)
      eq(result.total,data.filter(x=>x.scan!==0).length,'pares potenciales')
      eq(result.valid,pairs.length,'pares válidos')
      eq(result.aliased,pairs.filter(x=>Math.abs(x.cycles)>=1).length,'alias')
      if (!pairs.length) {
        eq(result.mae,null,'MAE sin datos')
        eq(result.rmse,null,'RMSE sin datos')
      } else {
        near(result.mae,sum(errors.map(Math.abs))/errors.length,'MAE en mm')
        near(result.rmse,Math.hypot(...errors)/Math.sqrt(errors.length),'RMSE en mm')
      }
      stats.push(result)
    }
    return stats
  })
  test(124,'Control analítico con errores −3 y +4 mm y una sombra',()=>{
    const row=(scan,truth,measured,cycles,status='ok')=>({...baseRows[0],scan,status,trueStep:truth,measuredMm:measured,cycles})
    const data=[row(0,null,null,null,'reference'),row(1,4,1,0),row(2,-5,-1,-1),row(3,9,null,1,'shadow')]
    const s=scoreEcho(data)
    eq([s.valid,s.total,s.aliased],[2,3,1],'recuento')
    near(s.mae,3.5,'MAE')
    near(s.rmse,5/Math.sqrt(2),'RMSE')
  })
  test(125,'Separación de observaciones y verdad material',()=>{
    const keys=new Set()
    for (const x of baseRows) {
      const {id,scan,sector,time:time_s,i,q,phase:phase_rad,coherence,measuredMm:increment_mm,velocity:velocity_mm_hr,status}=x
      const expected={id,scan,sector,time_s,i,q,phase_rad,coherence,increment_mm,velocity_mm_hr,status}
      eq(observation(x),expected,'lista de campos de VIGÍA')
      const tampered={...x,x:-1,y:42,z:123,truthMm:1e10,trueStep:0,cycles:56,visible:!x.visible}
      eq(observation(tampered),expected,'independencia de la etiqueta')
      const truth=label(x)
      eq(truth,{id,scan,sector,time_s,x_m:x.x,y_m:x.y,z_m:x.z,truth_mm:x.truthMm,true_step_mm:x.trueStep,
        cycles:x.cycles,visible:x.visible,stage:x.time<30?'precursor':'collapse',outside:false},'etiqueta física')
      keys.add(JSON.stringify([truth.id,truth.scan]))
    }
    eq(keys.size,baseRows.length,'clave única')
    const shadow=baseRows.find(x=>x.status==='shadow')
    eq(observation({...shadow,status:'out'}),observation(shadow),'salida indistinguible de sombra')
    eq(label({...shadow,status:'out'}).outside,true,'verdad de salida')
    return {keys:keys.size,truth:Object.keys(label(baseRows[0]))}
  })
}
console.log(JSON.stringify({totals,counts,nTests,comparisons:sum(Object.values(counts)),failures}))
process.exitCode=failures?1:0
