#!/usr/bin/env node
// ATLAS · GEOLAB S86–95 · node tools/atlas/slide.mjs frontend 95
// Las referencias se construyen con figuras de solución conocida. La prueba de
// visibilidad emplea intersección rayo-triángulo sobre la malla completa.
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const base = resolve(process.argv[2] ?? 'frontend')
const src = resolve(base, 'src/geolab'), last = Number(process.argv[3] ?? 95)
if (!Number.isInteger(last) || last < 86 || last > 95) throw RangeError('Se requiere un sprint de 86 a 95')
const require = createRequire(resolve(base, 'package.json')), esbuild = require('esbuild')
console.log('ATLAS · S86–' + last, process.version, 'esbuild', esbuild.version)
for (const file of [process.argv[1], 'pitBlock.ts', 'slide.ts', 'debris.ts', 'pitChange.ts', '../workers/losWorker.ts']) {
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
const { zone, simulate, DEFAULT_MATERIAL } = load("export * from './pitBlock'; export * from './slide'")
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
const rad = Math.PI / 180
const material = { density:2600, cohesion:2, phi:15, length:100, retention:70, swell:25, pieces:16, tilt:25, ratio:3 }
const c = { j1:{strike:90,dip:45}, j2:{strike:135,dip:45}, friction:20, depth:8, shape:'plane' }
const twin = {...c, j1:{strike:45,dip:45}, shape:'wedge'}
const tilt = {...c, j1:{strike:270,dip:70}, shape:'bowl'}
const b = {
  grid:seq(11, j => seq(11, () => 80+4*j)), bounds:{min_x:0,min_y:0,max_x:20,max_y:20}, resolution:2,
  coverage:{grid_cols:11, grid_rows:11, cell_states:new Uint8Array(121).fill(5)}, radar:[10.38,1.82,102.4],
}
const square = [[8,8],[8,12],[12,12],[12,8]]
const trial = (mode = 'planar', settings = c, overrides = {}, t = 0) =>
  simulate(zone(b, square, settings), settings, {...material, ...overrides}, mode, t)
const planar = (t, p) => trial('planar', c, p, t)
// 9 columnas de 4 m². H por fila vale 6, 8 y 10 m. V = 288 m³.
const V = 288, A = 36
const g = 9.81, mass = V*2600, weight = mass*g, mu = Math.tan(15*rad)
const force = weight/Math.SQRT2, resistance = 2000*A*Math.SQRT2 + force*mu
const a = (force-resistance)/mass, toe = 100/Math.SQRT2, brake = g*mu
// Trabajo-energía en 100 m. La rapidez media en la rampa es v/2.
const v = Math.sqrt(2*(weight*toe-100*resistance)/mass), hit = 200/v
function end(retention) {
  const u = retention*v/100
  return {endTime:hit+u/brake, reach:toe+u*u/(2*brake)}
}
const stop = end(70)
function still(result) {
  fields(result,{active:false,impactTime:0,endTime:0,seconds:0,speed:0,x:0,drop:0,reach:0,omega:0})
  for (const [key,x] of Object.entries(result)) if (typeof x === 'number') eq(Number.isFinite(x), true, key)
}
test(86,'Valores iniciales y unidades SI',()=>{
  fields(DEFAULT_MATERIAL, material)
  for (const density of [1500,2600,3500]) fields(planar(0,{density}),{mass:density*V,weight:density*V*g,bulk:V,bulkDensity:density})
  return {V,mass,weight}
})
test(86,'Parámetros no admisibles',()=>{
  for (const p of [{density:0},{cohesion:-1},{phi:NaN},{length:0},{retention:101},{swell:-1},{pieces:3.2},{tilt:-10},{ratio:0}]) {
    assert.throws(()=>planar(0,p))
    n++
  }
})
test(87,'Peso a 45°, área real de contacto y conversión de kPa a Pa',()=>{
  fields(planar(0),{normal:force,drive:force,resistance,acceleration:a,trend:180,dip:45})
  for (const phi of [5,15,35,45]) for (const cohesion of [0,2,100]) {
    const r = planar(0,{phi,cohesion})
    const R = force*Math.tan(phi*rad)+1000*cohesion*A*Math.SQRT2
    fields(r,{normal:force,drive:force,resistance:R})
  }
  return {force,resistance,a}
})
test(87,'Reposo por cohesión, equilibrio límite y falta de salida',()=>{
  still(planar(5,{cohesion:100}))
  still(planar(5,{phi:45,cohesion:0}))
  still(trial('planar',{...c,j1:{strike:90,dip:70}}))
  still(trial('planar',{...c,j1:{strike:115,dip:30}}))
})
test(88,'Movimiento planar en rampa y energía antes del choque',()=>{
  for (const q of [0,.2,.5,.9,.999999]) {
    const r = planar(q*hit)
    fields(r,{seconds:q*hit,active:true,x:toe*q*q,drop:toe*q*q,speed:q*v,impactSpeed:v,impactTime:hit})
    eq(mass*r.speed**2/2+resistance*Math.hypot(r.x,r.drop),weight*r.drop,'energía')
  }
  return {hit,v}
})
test(88,'Fricción del material y orientación independiente del filtro cinemático',()=>{
  for (const friction of [10,40]) {
    const r = trial('planar',{...c,friction,j1:{strike:90,dip:30}},{cohesion:0},1)
    fields(r,{active:true,drive:weight/2,normal:weight*Math.sqrt(3)/2,speed:g*(1-Math.sqrt(3)*mu)/2})
  }
})
test(89,'Cuña simétrica y permutación de juntas',()=>{
  // El eje descendente cumple dE=0 y dN=√2·dU. Por equilibrio transversal
  // y simetría, cada reacción vale √2 W/3. Altura media 8−2√2/3.
  const volume = A*(8-2*Math.SQRT2/3), W = volume*2600*g, N = W*2*Math.SQRT2/3
  const R = N*mu+2000*A*Math.SQRT2
  for (const settings of [twin,{...twin,j1:twin.j2,j2:twin.j1}]) {
    const r = trial('wedge',settings,{},1)
    fields(r,{active:true,trend:180,dip:Math.atan(Math.SQRT1_2)/rad,mass:volume*2600,normal:N,
      drive:W/Math.sqrt(3),resistance:R,speed:(W/Math.sqrt(3)-R)/(volume*2600)})
    eq(r.x,Math.SQRT2*r.drop,'geometría de cuña')
  }
  return {volume,N,R}
})
test(89,'Sector norte y dos configuraciones de J2',()=>{
  const {demoPit,preset} = load("export {demoPit,preset} from './pitChange'")
  const pit = demoPit(), north = preset(pit,'N')
  const run = dip => {
    const cfg = {...c,j1:{strike:90,dip:25},j2:{strike:145,dip},depth:20,shape:'bowl'}
    return simulate(zone(pit,north,cfg),cfg,material,'wedge',100)
  }
  // Para cada metro descendido sobre J1, dN es fijo. El segundo plano
  // determina dE. Equilibrio horizontal por componentes, sin matriz de Gram.
  const cot = x=>1/Math.tan(x*rad), cn = Math.cos(55*rad), se = Math.sin(55*rad)
  const W = 153887.800175916*2600*g // integral independiente de S80
  const n = -cot(25)
  function reactions(dip) {
    const e = -(cot(dip)+n*cn)/se, L = Math.hypot(e,n,1), D = W/L
    const N2 = -D*e/L/se/Math.sin(dip*rad)
    const N1 = (-D*n/L-N2*cn*Math.sin(dip*rad))/Math.sin(25*rad)
    return {N1,N2,D,L,e}
  }
  eq(reactions(50).N2<0,true,'J2 en tracción')
  still(run(50))
  const {N1,N2,D,L,e} = reactions(33)
  const motion = run(33)
  const R = (N1+N2)*mu+11550*1000*(1/Math.cos(25*rad)+1/Math.cos(33*rad))
  fields(motion,{active:true,normal:N1+N2,drive:D,dip:Math.asin(1/L)/rad,
    trend:90-Math.atan2(n,e)/rad,resistance:R,drop:100/L})
  return {N2at50:reactions(50).N2,N1,N2,trend:motion.trend,reach:motion.reach}
})
test(89,'Cuña degenerada, eje horizontal y pérdida de contacto',()=>{
  for (const j2 of [twin.j1,{strike:225,dip:45},{strike:45,dip:20}]) still(trial('wedge',{...twin,j2}))
  // Ángulos de rumbo próximos con manteos muy distintos. Una reacción
  // de tracción sería necesaria para mantener el segundo contacto.
  still(trial('wedge',{...twin,j1:{strike:90,dip:25},j2:{strike:100,dip:50}}))
})

// Vuelco. Para un bloque B×B×H y un eje en la arista inferior se resuelve
// θ''=3g(H sinθ−B cosθ)/(2(H²+B²)) mediante RK4 en tiempo físico.
function rotation(ratio, initial, until) {
  const B = Math.cbrt(96/ratio), H = B*ratio, h = .0001
  const alpha = q => 1.5*g*(H*Math.sin(q)-B*Math.cos(q))/(H*H+B*B)
  const x = q => (H*Math.sin(q)-B*Math.cos(q))/2
  const y = q => (H*Math.cos(q)+B*Math.sin(q))/2
  const q0 = initial*rad
  let q = q0, w = 0, t = 0
  while (t < until && t < 20) {
    const dt = Math.min(h,until-t)
    const k1 = alpha(q), v2 = w+k1*dt/2, k2 = alpha(q+w*dt/2)
    const v3 = w+k2*dt/2, k3 = alpha(q+v2*dt/2), v4 = w+dt*k3, k4 = alpha(q+v3*dt)
    const dq = dt*(w+2*v2+2*v3+v4)/6
    if (q+dq >= Math.PI/2) {
      t += dt*(Math.PI/2-q)/dq
      q = Math.PI/2
      w = 0
      break
    }
    q += dq
    w += dt*(k1+2*k2+2*k3+k4)/6
    t += dt
  }
  return {seconds:t,angle:q/rad,omega:w,x:x(q)-x(q0),drop:y(q0)-y(q)}
}
test(90,'Giro gravitacional frente a RK4 y tope horizontal',()=>{
  const times = []
  for (const [ratio,initial] of [[1,50],[3,25],[6,12],[3,19],[3,Math.atan(1/3)/rad+.00001]]) {
    const final = rotation(ratio,initial,20)
    for (const t of [0,.23*final.seconds,.72*final.seconds,20]) {
      const r = trial('topple',tilt,{ratio,tilt:initial},t)
      fields(r,{active:true,mass:96*2600,endTime:final.seconds,reach:final.x,...rotation(ratio,initial,t)},3e-5)
    }
    const r = trial('topple',tilt,{ratio,tilt:initial},20)
    eq(r.lostEnergy,96*2600*g*final.drop,'energía rotacional')
    times.push(final)
  }
  return times
})
test(90,'Centro de masa sobre la base y sobre el eje',()=>{
  for (const p of [{tilt:0},{ratio:1,tilt:45},{ratio:3,tilt:18}]) still(trial('topple',tilt,p,3))
})
function distance(t) {
  if (t <= hit) return toe*(t/hit)**2
  return stop.reach-brake*Math.max(0,stop.endTime-t)**2/2
}
test(91,'Fragmentación discreta en rampa, pista y reposo final',()=>{
  for (const pieces of [1,2,16,64]) {
    for (const t of [0,.5,2,4,5,6,10,15,50]) {
      const r = planar(t,{pieces})
      let expected = 1
      while (expected < pieces && distance(t) >= expected*stop.reach/(pieces-1)) expected++
      fields(r,{pieces:expected,mass})
    }
  }
  fields(planar(99,{cohesion:100}),{pieces:1,bulk:V})
})
test(92,'Impacto y pérdida de energía para cuatro velocidades residuales',()=>{
  for (const retention of [0,25,70,100]) {
    const params = {retention}, loss = mass*v*v/2*(1-(retention/100)**2)
    const before = planar(hit-1e-6,params), after = planar(hit+1e-6,params)
    fields(before,{lostEnergy:0,speed:v-a*1e-6})
    fields(after,{lostEnergy:loss,speed:Math.max(0,v*retention/100-brake*1e-6)})
    fields(planar(100,params),{lostEnergy:loss})
  }
  return {initialJ:mass*v*v/2,loss70J:mass*v*v*.51/2}
})
test(93,'Esponjamiento por fragmentación y conservación de masa',()=>{
  for (const swell of [0,25,60]) for (const pieces of [1,16,64]) for (const t of [0,3,6,9,20,50]) {
    const r = planar(t,{swell,pieces})
    const fraction = pieces===1 ? 0 : Math.floor((pieces-1)*(distance(t)/stop.reach))/(pieces-1)
    const bulk = V*(1+swell/100*fraction)
    fields(r,{bulk,bulkDensity:mass/bulk,mass})
    eq(r.bulkDensity*r.bulk,mass,'masa aparente')
  }
})
test(94,'Alcance, trabajo de fricción y reloj detenido',()=>{
  for (const retention of [0,10,50,70,100]) {
    const {endTime,reach} = end(retention)
    const final = planar(100,{retention})
    fields(final,{seconds:endTime,endTime,reach,x:reach,drop:toe,speed:0})
    eq(weight*toe,resistance*100+final.lostEnergy+weight*mu*(final.x-toe),'trabajo total')
    for (const q of [.15,.5,.85]) {
      const r = planar(hit+q*(endTime-hit),{retention})
      fields(r,{x:reach-(reach-toe)*(1-q)**2,drop:toe,speed:v*retention/100*(1-q)})
    }
  }
  return stop
})
test(94,'Demo norte, deslizamiento desde la zona de S80',()=>{
  const {demoPit,preset} = load("export {demoPit,preset} from './pitChange'")
  const pit = demoPit(), north = preset(pit,'N')
  const cfg = {...c,j1:{strike:90,dip:25},j2:{strike:145,dip:50},depth:20,shape:'bowl'}
  const r = simulate(zone(pit,north,cfg),cfg,material,'planar',100)
  const cosine = Math.cos(25*rad), sine = Math.sin(25*rad), M = 153887.800175916*2600
  const energy = M*g*100*(sine-mu*cosine)-2e3*11550*100/cosine
  const v = Math.sqrt(2*energy/M), reach = 100*cosine+.49*energy/(mu*M*g)
  fields(r,{mass:M,impactTime:200/v,impactSpeed:v,reach,x:reach,drop:100*sine,
    lostEnergy:.51*energy,pieces:16,bulkDensity:2080,bulk:M/2080,endTime:200/v+.7*v/brake})
  return {M,v,reach,loss:.51*energy,endTime:r.endTime}
})
test(94,'Sensibilidad a longitud de rampa y densidad sin cohesión',()=>{
  const p = {cohesion:0}
  const short = planar(100,{...p,length:20,density:1500})
  const long = planar(100,{...p,length:80,density:3500})
  fields(long,{reach:4*short.reach,endTime:2*short.endTime,impactSpeed:2*short.impactSpeed,acceleration:short.acceleration})
})

// Malla de 11 × 11, sin huecos para el contraste de visibilidad.
// Integra intersecciones rectangulares con TODAS las huellas de destino.
function ground(board, distance, trend, factor) {
  let placed = 0
  const overlap = (a,b) => Math.max(0, Math.min(a+1,b+1)-Math.max(a-1,b-1))
  const grid = board.grid.map((row,j)=>row.map((z,i)=>{
    if (!distance || i===0 || i===10 || j===0 || j===10 || !Number.isFinite(z)) return z
    let add = 0
    for (const y of [8,10,12]) for (const x of [8,10,12]) {
      const e = x+distance*Math.cos((90-trend)*rad), n = y+distance*Math.sin((90-trend)*rad)
      add += overlap(e,2*i)*overlap(n,2*j)*(y-2)*factor
      if (2*i===x && 2*j===y) z -= y-2
    }
    placed += add
    return z+add/4
  }))
  return {grid,placed,removed:distance ? V : 0, exported:distance ? V*factor-placed : 0}
}
function compareTerrain(d, ref) {
  fields(d,{placed:ref.placed,removed:ref.removed,exported:ref.exported})
  ref.grid.flat().forEach((z,i)=>{
    const actual = d.grid[Math.floor(i/11)][i%11]
    if (Number.isNaN(z)) eq(Number.isNaN(actual),true,'hueco')
    else eq(actual,z,'z de nodo '+i)
  })
  eq(d.delta.reduce((s,v)=>s+4*v,0),ref.placed-ref.removed,'balance neto')
}
const sub = (a,b) => a.map((x,i)=>x-b[i])
const dot = (a,b) => a.reduce((s,x,i)=>s+x*b[i],0)
const cross = ([x,y,z],[X,Y,Z]) => [y*Z-z*Y,z*X-x*Z,x*Y-y*X]
function visible(grid) {
  const points = grid.flatMap((row,j)=>row.map((z,i)=>[2*i,2*j,z]))
  const tris = points.flatMap((a,i)=>i%11===10 || i>=110 ? [] :
    [[a,points[i+1],points[i+11]],[points[i+12],points[i+11],points[i+1]]])
  return points.map(point=>{
    const ray = sub(point,b.radar)
    // Intersección de segmento con plano, luego dos coordenadas baricéntricas.
    const blocked = tris.some(([a,p,q])=>{
      const r = sub(p,a), s = sub(q,a), normal = cross(r,s), den = dot(ray,normal)
      if (Math.abs(den)<1e-13) return false
      const t = dot(sub(a,b.radar),normal)/den
      if (t<=0 || t>=1-1e-10) return false
      const h = ray.map((v,i)=>b.radar[i]+v*t-a[i])
      const u = dot(cross(h,s),normal), v = dot(cross(r,h),normal)
      return u>=-1e-10 && v>=-1e-10 && u+v<=dot(normal,normal)+1e-10
    })
    return blocked ? 4 : 5
  })
}
if (last>=95) {
  const {debris,scanTime,request} = load("export * from './debris';export {request} from './pitChange'")
  const worker = {postMessage(data){this.result=data}}
  load("import '../workers/losWorker'",worker)
  test(95,'Cadencia 1, 2 y 5 s sin anticipación',()=>{
    for (const step of [1,2,5]) {
      let lastScan = 0
      for (let i = 0; i<=300; i++) {
        if (i === 10*(lastScan+step)) lastScan += step
        eq(scanTime(i/10,step),lastScan,'t='+i/10)
      }
    }
    for (const bad of [[0,3],[-1,2],[NaN,5],[1,0]]) {
      assert.throws(()=>scanTime(...bad))
      n++
    }
  })
  test(95,'Volumen y cotas con solape, hueco, borde y salida total',()=>{
    const holed = structuredClone(b)
    holed.grid[3][4] = NaN
    let partial = 0
    for (const board of [b,holed]) {
      const z = zone(board,square,c)
      for (const x of [0,.43,3,6.25,30]) for (const trend of [0,93,180,205]) for (const factor of [1,1.6]) {
        const d = debris(board,z,{x,trend,bulk:V*factor,seconds:2.5})
        const ref = ground(board,x,trend,factor)
        compareTerrain(d,ref)
        eq(d.hour,2.5/3600,'reloj')
        if (ref.placed>1e-6 && ref.exported>1e-6) partial++
      }
    }
    eq(partial>0,true,'sin salidas parciales')
    return {partial,cases:80}
  })
  test(95,'Motor TypeScript frente a 200 triángulos por terreno',()=>{
    const z = zone(b,square,c), stats = []
    for (const [clock,cadence] of [[.99,1],[1.7,1],[2.31,2],[5.5,5]]) {
      const t = scanTime(clock,cadence), frame = debris(b,z,planar(t))
      const x = distance(t), factor = 1+.25*Math.floor(15*x/stop.reach)/15
      const ref = ground(b,x,180,factor)
      compareTerrain(frame,ref)
      const data = request(b,frame.grid)
      worker.result = null
      worker.onmessage({data})
      if (!worker.result?.cell_states) throw Error(worker.result?.error || 'Sin máscara')
      const mask = visible(ref.grid), observed = worker.result.cell_states
      eq(observed.length,121,'nodos')
      mask.forEach((state,i)=>eq(observed[i],state,'t='+t+' nodo '+i))
      stats.push({t,shadow:mask.filter(v=>v===4).length})
    }
    eq(stats[0].shadow,0,'plano sin obstrucción')
    eq(stats.some(s=>s.shadow>0),true,'se requiere sombra')
    return stats
  })
}
console.log(JSON.stringify({totals,counts,nTests,failures}))
process.exitCode = failures ? 1 : 0
