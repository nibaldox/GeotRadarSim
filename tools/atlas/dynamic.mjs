// GEOLAB · ATLAS · Ensayos independientes de cinemática, trazado e instrumentos.
// node tools/atlas/dynamic.mjs frontend [50…54] [directorio de ejemplos CSV]
// Desde la raíz del proyecto. No necesita servidor, Python ni navegador.
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
const base=resolve(process.argv[2]??'frontend')
const src=resolve(base,'src/geolab')
const require=createRequire(resolve(base,'package.json'))
const esbuild=require('esbuild')
const last=Number(process.argv[3]??54)
if(!Number.isInteger(last)||last<50||last>54)throw RangeError('Elige un corte del 50 al 54')
const sha=p=>createHash('sha256').update(readFileSync(p)).digest('hex')
console.log('ATLAS 50–'+last,process.version,'esbuild',esbuild.version,'oráculo',sha(process.argv[1]))
for(const f of ['dynamic.ts','dynamicRead.ts','DynamicPanel.tsx','BenchLab.tsx','BenchScene.tsx','shadow.worker.ts','bench.ts','mechanisms.ts','airField.ts']){
  if(existsSync(resolve(src,f)))console.log(f,sha(resolve(src,f)))
}
function bundle(input){
  const result=esbuild.buildSync({stdin:{contents:input,loader:'tsx',resolveDir:src},
    bundle:true,platform:'node',format:'cjs',jsx:'automatic',packages:'external',write:false,
    loader:{'.css':'empty'},define:{'import.meta.url':JSON.stringify('http://localhost/geolab/dynamic.ts')}})
  const ref={exports:{}}
  new Function('module','exports','require',result.outputFiles[0].text)(ref,ref.exports,require)
  return ref.exports
}
const {demoBench,vectorAt,physical,sight,readings}=bundle(`
export {demoBench} from './bench'
export * from './dynamic'
export * from './dynamicRead'
`)
const totals={},exact=['index','state','initial','time','seed','angle','azimuth','dip','sigma']
let failures=0,nTests=0
function test(stage,label,run){
  if(stage>last)return
  let n=0,errors=0,max=0,first,detail
  const ok=(pass,context)=>{n++;if(!pass){errors++;first??=context}}
  const eq=(actual,expected,ctx,eps=1e-8)=>{
    for(const k of Object.keys(expected)){
      const a=actual?.[k],e=expected[k]
      const numeric=Number.isFinite(a)&&Number.isFinite(e)&&!exact.includes(k)
      const delta=numeric?Math.abs(a-e):0
      max=Math.max(max,delta)
      ok(numeric?delta<=eps:a===e,{ctx,k,actual:a,expected:e,delta})
    }
  }
  try {detail=run(ok,eq)} catch(err){ok(false,err.stack)}
  const pass=n>0&&!errors
  totals[stage]??=[0,0]
  totals[stage][0]+=+pass
  totals[stage][1]++
  nTests++
  if(!pass)failures++
  console.log(pass?'OK':'FALLO',stage,label,JSON.stringify({n,errors,max,first,detail}))
}
const rejects=fn=>{try{fn()}catch(e){return e instanceof RangeError}return false}
const seq=(n,f=i=>i)=>Array.from({length:n},(_,i)=>f(i))
const sum=(a,b)=>a.map((x,i)=>x+b[i])
const sub=(a,b)=>a.map((x,i)=>x-b[i])
const scale=(v,s)=>v.map(x=>x*s)
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0)
const norm=v=>Math.sqrt(dot(v,v))
const unit=v=>scale(v,1/norm(v))
const triple=(v,i)=>[v[3*i],v[3*i+1],v[3*i+2]]
const b=demoBench()
const C=121,R=81,count=C*R,ids=seq(count),center=4900
const stations=[{id:'P1',kind:'P',index:3420},{id:'G1',kind:'G',index:6491},{id:'P2',kind:'P',index:4448}]
const selected=[0,60,C-1,C*80,C*81-1,center,center-1,center+1,center+C,center-C,5320,...stations.map(s=>s.index)]
const modes=['local','rigid','planar','wedge','topple']
const cfg=(mode='local',time=24,azimuth=45,dip=30,angle=.3)=>({mode,time,azimuth,dip,angle})
const defaults=stage=>cfg(['local','rigid','wedge','wedge','wedge'][stage-50])
function translate(m,a){
  return {...m,bounds:{min_x:m.bounds.min_x+a[0],min_y:m.bounds.min_y+a[1]},radar:sum(m.radar,a),base:sum(m.base,a),
    grid:m.grid.map(row=>row.map(z=>z+a[2]))}
}
const shift=translate(b,[400000,7500000,2080])
function make(grid,radar,base=[-1,-1,3],resolution=1){
  const grid_rows=grid.length,grid_cols=grid[0].length
  return {grid,radar,base,resolution,bounds:{min_x:0,min_y:0},coverage:{grid_rows,grid_cols,cell_states:new Uint8Array(grid_rows*grid_cols).fill(5)}}
}
const flat=make(seq(5,()=>seq(7,()=>3)),[1,-2,8],[2,-1,3],4)
function point(m,i){
  const c=m.grid[0].length,r=Math.floor(i/c)
  return [(i%c)*m.resolution+m.bounds.min_x,r*m.resolution+m.bounds.min_y,m.grid[r][i%c]]
}
// El giro se obtiene en coordenadas polares en la sección perpendicular
// al eje. La cuerda finita es tangente al círculo en el ángulo medio.
function rotation(m,p,c){
  const az=c.azimuth*Math.PI/180,up=c.dip*Math.PI/180
  const q=sub(p,[m.bounds.min_x+(m.grid[0].length-1)*m.resolution/2,
    m.bounds.min_y+(m.grid.length-1)*m.resolution/2,m.base[2]])
  const u=[Math.cos(az),-Math.sin(az),0]
  const v=[Math.sin(az)*Math.sin(up),Math.cos(az)*Math.sin(up),-Math.cos(up)]
  const x=dot(q,u),y=dot(q,v)
  const h=c.angle*c.time/48000,theta=Math.atan2(y,x)+h
  const tangent=sub(scale(v,Math.cos(theta)),scale(u,Math.sin(theta)))
  return sum(scale(tangent,2000*Math.hypot(x,y)*Math.sin(h)),scale([12,-24,-9],c.time/24))
}
const relief=new WeakMap()
function height(m,z){
  if(!relief.has(m)){
    const f=m.grid.flat().filter(Number.isFinite)
    relief.set(m,[Math.min(...f),Math.max(...f)])
  }
  const [a,b]=relief.get(m)
  return b===a?0:(z-a)/(b-a)
}
function expected(m,i,c){
  const p=point(m,i)
  if(c.mode==='rigid')return rotation(m,p,c)
  const n=m.grid[0].length
  const x=2*(i%n)/(n-1)-1,y=2*Math.floor(i/n)/(m.grid.length-1)-1
  const start=3-3*y
  if(c.time<=start)return [0,0,0]
  const amplitude=35*Math.exp(-(x*x)/(.48*.48))*Math.exp(-(y*y)/(.56*.56))*((c.time-start)/(24-start))**2
  let d
  if(c.mode==='local')d=[0,-1,Math.tan(-.35-.65*y)]
  else if(c.mode==='planar')d=[0,-2,-1]
  else if(c.mode==='wedge')d=[-12*x,-20,-7]
  else if(c.mode==='topple')d=[0,-7-20*height(m,p[2]),16*y]
  else throw Error('Modo desconocido')
  return scale(unit(d),amplitude)
}
function coordinates(m,c,visual=1){
  const a=new Float64Array(m.grid.length*m.grid[0].length*3)
  for(let i=0;i<a.length/3;i++){
    const p=point(m,i)
    if(!Number.isFinite(p[2]))a.fill(NaN,3*i,3*i+3)
    else a.set(sum(p,scale(expected(m,i,c),visual/1000)),3*i)
  }
  return a
}
test(50,'ENU físico de cada nodo, cotas originales e instante inicial',(ok,eq)=>{
  const before=structuredClone(b)
  let nodes=0
  for(const t of [0,3,5.5,12,24]){
    const c=cfg('local',t),q=coordinates(before,c),real=physical(b,c)
    ok(real instanceof Float64Array&&real.length===3*count,t)
    for(const i of ids){
      eq(triple(real,i),triple(q,i),{t,i},1e-10)
      eq(vectorAt(b,i,c),expected(before,i,c),{t,i})
      eq(point(b,i),point(before,i),i,0)
      nodes++
    }
  }
  return {nodes,center:triple(physical(b,cfg()),center),deltaMm:vectorAt(b,center,cfg())}
})
test(50,'Origen trasladado y rechazo de índices, horas y modos inválidos',(ok,eq)=>{
  for(const m of [b,shift]){
    const c=cfg(),p=physical(m,c)
    for(const i of selected){
      eq(triple(p,i),sum(point(m,i),scale(expected(m,i,c),.001)),i)
      eq(vectorAt(m,i,c),expected(m,i,c),i)
    }
    for(const i of [-1,count,.1,NaN,Infinity])ok(rejects(()=>vectorAt(m,i,c)),i)
    for(const time of [-1,24.1,NaN,Infinity])ok(rejects(()=>vectorAt(m,0,cfg('local',time))),time)
    for(const time of [0,24])ok(rejects(()=>vectorAt(m,0,cfg('x',time))),time)
  }
})
test(51,'Rotación polar de todos los nodos más traslación',(ok,eq)=>{
  let samples=0
  for(const c of [cfg('rigid'),cfg('rigid',24,0,0,-.3),cfg('rigid',24,90,0,.3),cfg('rigid',12,0,90,.15)]){
    const a=physical(b,c)
    for(const i of ids){
      const q=expected(b,i,c)
      eq(vectorAt(b,i,c),q,{c,i})
      eq(triple(a,i),sum(point(b,i),scale(q,.001)),{c,i},1e-10)
      samples++
    }
  }
  return {samples,p1:vectorAt(b,3420,cfg('rigid'))}
})
test(51,'Giro de ambos signos, conservación de distancias y cambio de origen',(ok,eq)=>{
  let pairs=0,worstM=0
  for(const az of [0,45,90,180,270,359])for(const dip of [-90,-60,-30,0,30,90])for(const angle of [-.3,0,1e-8,.3])for(const t of [0,7.5,24]){
    const c=cfg('rigid',t,az,dip,angle)
    const next=selected.map(i=>{
      const v=vectorAt(b,i,c),ref=expected(b,i,c)
      eq(v,ref,{i,c})
      eq(vectorAt(shift,i,c),ref,{i,c})
      return sum(point(b,i),scale(v,.001))
    })
    for(let j=0;j<next.length;j++)for(let k=0;k<j;k++){
      const after=norm(sub(next[j],next[k])),before=norm(sub(point(b,selected[j]),point(b,selected[k])))
      worstM=Math.max(worstM,Math.abs(before-after))
      eq({after},{after:before},{j,k,c},1e-10)
      pairs++
    }
  }
  return {pairs,worstM}
})
test(51,'Puntos sobre el eje, regla de la mano derecha y dominio angular',(ok,eq)=>{
  const m=flat
  for(const i of [3,10,17,24,31])eq(vectorAt(m,i,cfg('rigid',24,0,0)),[12,-24,-9],i)
  const east=vectorAt(m,18,cfg('rigid',24,0,0)),north=vectorAt(m,24,cfg('rigid',24,90,0))
  ok(east[2]<-9&&north[2]>-9,{east,north})
  for(const field of ['azimuth','dip','angle'])for(const x of [NaN,Infinity,-Infinity])ok(rejects(()=>vectorAt(b,0,{...cfg('rigid'),[field]:x})),field)
  for(const angle of [-.301,.301])ok(rejects(()=>vectorAt(b,0,{...cfg('rigid'),angle})),angle)
  return {east,north}
})
test(52,'Planar, cuña y volcamiento en cada nodo y durante la activación',(ok,eq)=>{
  let nodes=0
  for(const mode of modes.slice(2))for(const time of [0,3,6,12,24]){
    const c=cfg(mode,time),a=physical(b,c)
    for(const i of ids){
      const q=expected(b,i,c)
      eq(triple(a,i),sum(point(b,i),scale(q,.001)),{i,c},1e-10)
      eq(vectorAt(b,i,c),q,{i,c})
      nodes++
    }
  }
  return {nodes,p1:modes.slice(2).map(m=>[m,vectorAt(b,3420,cfg(m))])}
})
test(52,'Direcciones, simetría de cuña, relieve plano y coordenadas absolutas',(ok,eq)=>{
  for(const m of [b,shift,flat]){
    const col=m.grid[0].length,row=m.grid.length
    for(const i of [1,col-2,Math.floor(col*row/2),col*(row-1)+1]){
      const p=vectorAt(m,i,cfg('planar')),w=vectorAt(m,i,cfg('wedge')),f=vectorAt(m,i,cfg('topple'))
      eq(p,[0,p[1],p[1]/2],i)
      eq(w,expected(m,i,cfg('wedge')),i)
      eq(f,expected(m,i,cfg('topple')),i)
      eq([norm(p),norm(w)],[norm(f),norm(f)],i)
      ok(w[0]*(i%col-(col-1)/2)<=0,{w,i})
      ok(f[2]*(Math.floor(i/col)-(row-1)/2)>=0,{f,i})
    }
  }
  for(const mode of modes.slice(2))for(let r=0;r<R;r++){
    const i=60+r*C,start=6*(1-r/80)
    const mid=vectorAt(b,i,cfg(mode,(start+24)/2))
    eq(vectorAt(b,i,cfg(mode,start)),[0,0,0],{i,mode})
    eq(mid,scale(vectorAt(b,i,cfg(mode)),.25),{i,mode})
  }
})
// Desde el objetivo proyectamos cada arista sobre un eje perpendicular a la
// visual en planta. Cada cruce de cero da la altura exacta del filo. El
// relieve y la visual son afines entre filos consecutivos. Los ensayos usan
// radar exterior o alto, de forma que basta revisar aristas y sus extremos.
function ray(m,a){
  const W=m.grid[0].length,H=m.grid.length,total=W*H
  const edges=new Set()
  for(let j=0;j<H-1;j++)for(let k=0;k<W-1;k++){
    const sw=j*W+k,se=sw+1,nw=sw+W,ne=nw+1
    if([sw,se,nw,ne].every(i=>Number.isFinite(a[3*i+2]))){
      for(const [x,y] of [[sw,se],[sw,nw],[se,nw],[se,ne],[nw,ne]])edges.add(x*total+y)
    }
  }
  const x=Int32Array.from(edges,e=>Math.floor(e/total)),y=Int32Array.from(edges,e=>e%total)
  const d=new Float64Array(total)
  return function at(i){
    const s=m.coverage.cell_states[i]
    if(s<4)return s
    const X=a[3*i],Y=a[3*i+1],Z=a[3*i+2]
    const dx=m.radar[0]-X,dy=m.radar[1]-Y,dz=m.radar[2]-Z
    const denom=dx*dx+dy*dy
    if(!denom)throw Error('Proyección vertical fuera del oráculo de aristas')
    for(let k=0;k<total;k++)d[k]=(a[3*k]-X)*dy-(a[3*k+1]-Y)*dx
    const above=(u,v,f)=>{
      const e=a[3*u]-X+(a[3*v]-a[3*u])*f
      const n=a[3*u+1]-Y+(a[3*v+1]-a[3*u+1])*f
      const t=(e*dx+n*dy)/denom
      const delta=a[3*u+2]-Z+(a[3*v+2]-a[3*u+2])*f-dz*t
      return t>1e-12&&t<=1+1e-12&&delta>1e-9
    }
    for(let j=0;j<x.length;j++){
      const u=x[j],v=y[j],p=d[u],q=d[v]
      if(p*q>0)continue
      if(p===q){
        if(above(u,v,0)||above(u,v,1))return 4
      }else if(above(u,v,p/(p-q)))return 4
    }
    return 5
  }
}
const witness={id:'B1',kind:'G',index:6112}
test(53,'Rayos por aristas de la malla en reposo y deformada físicamente',(ok,eq)=>{
  const changes={}
  for(const mode of ['initial',...modes]){
    const c=mode==='initial'?cfg('local',0):cfg(mode)
    const a=physical(b,c),at=ray(b,coordinates(b,c))
    const diff=[]
    for(const i of ids){
      const state=at(i),real=sight(b,a,i)
      eq({state:real},{state},{mode,i})
      if(state!==b.coverage.cell_states[i])diff.push([i,state])
    }
    if(mode==='initial')ok(!diff.length,diff)
    if(mode==='wedge')ok(diff.some(([i,s])=>i===6112&&s===5),diff)
    changes[mode]=diff
  }
  return {rays:6*count,changes}
})
test(53,'Cambio temporal de sombra y efecto de exagerar el relieve',(ok,eq)=>{
  const observed=[],exaggerated=[]
  for(let t=0;t<=24;t++){
    const c=cfg('wedge',t),a=physical(b,c)
    const at=ray(b,coordinates(b,c))
    const state=at(6112)
    observed.push(state)
    eq({state:sight(b,a,6112)},{state},t)
    eq({state:sight(shift,physical(shift,c),6112)},{state},t)
    if([6,24].includes(t))exaggerated.push([t,ray(b,coordinates(b,c,500))(6112)])
  }
  ok(observed[6]===4&&observed[24]===5,observed)
  return {firstVisibleHour:observed.indexOf(5),observed,exaggerated}
})
test(53,'Cresta tangente, cambios en N y U, aristas, estados y cotas ausentes',(ok,eq)=>{
  const m=make([[0,0,0],[1,1,1],[0,0,0]],[1,-1,3])
  const c=cfg('local',0),i=7
  for(const axis of [1,2])for(const delta of [-.001,0,.001]){
    const a=physical(m,c)
    for(const k of [3,4,5])a[3*k+axis]+=delta
    m.coverage.cell_states[i]=delta>0?5:4
    eq({state:sight(m,a,i)},{state:delta>0?4:5},{axis,delta})
  }
  const a=physical(m,c)
  for(let state=0;state<4;state++){
    m.coverage.cell_states[i]=state
    eq({state:sight(m,a,i)},{state},state)
  }
  m.coverage.cell_states[i]=6
  ok(rejects(()=>sight(m,a,i)),'estado 6')
  m.coverage.cell_states[i]=5
  ok(rejects(()=>sight(m,a.slice(0,-1),i)),'forma incorrecta')
  for(const k of [-1,9,.5,NaN])ok(rejects(()=>sight(m,a,k)),k)
  m.grid[2][1]=NaN
  const gap=physical(m,c)
  ok(triple(gap,i).every(Number.isNaN),'hueco')
  eq({state:sight(m,gap,i)},{state:0},'sin datos')
  ok(rejects(()=>vectorAt(m,i,c)),'sin vector')
})
test(53,'Relieve irregular, diagonales, obstáculos y radares exteriores en ocho sectores',(ok,eq)=>{
  const m=make(seq(9,j=>seq(11,k=>2*Math.sin(j*4.1+k*.8)+2*Math.cos(k*3.5+j*1.3))),[0,0,0],[-1,-3,4],.7)
  let n=0,hidden=0
  for(let j=0;j<8;j++){
    const az=j*Math.PI/4
    m.radar=[3.5+10*Math.sin(az),2.8+10*Math.cos(az),5]
    for(const mode of modes){
      const c=cfg(mode,24,270,-30),a=physical(m,c),at=ray(m,coordinates(m,c))
      for(let i=0;i<99;i++){
        const state=at(i)
        eq({state:sight(m,a,i)},{state},{j,i,mode})
        n++;hidden+=+(state===4)
      }
    }
  }
  ok(hidden>0&&hidden<n,{hidden,n})
  return {n,hidden}
})
// Palabras de 32 bits mediante enteros arbitrarios, sin Math.imul. Para la
// atmósfera se suman senos y cosenos por separado, sin fase ni amplitud polar.
const low=x=>BigInt.asUintN(32,x)
function uniforms(seed,midpoint){
  let s=BigInt(seed)
  return ()=>{
    s=low(s+1831565813n)
    const a=low((s^(s>>15n))*(s|1n))
    const b=a^low(a+(a^(a>>7n))*(a|61n))
    return (Number(b^(b>>14n))+midpoint)*2**-32
  }
}
function atmosphere(seed,x,y,t,sigma){
  if(!sigma)return 0
  const u=uniforms(seed,0)
  const pair=()=>{
    const r=Math.sqrt(-2*Math.log1p(-u())),theta=2*Math.PI*u()
    return [r*Math.cos(theta),r*Math.sin(theta)]
  }
  let value=0
  for(let i=0;i<40;i++){
    const [a,b]=pair(),[kx,ky]=pair(),[kt]=pair()
    const phase=(kx*x+ky*y)/60+kt*t/4
    value+=a*Math.cos(phase)+b*Math.sin(phase)
  }
  return value*sigma/Math.sqrt(40)
}
function jitter(seed,index,t,channel,noise){
  if(!noise)return 0
  let s=BigInt(seed)
  for(const term of [2654435769,index,Math.round(t*3600),channel]){
    const m=low((s^BigInt(term))*2246822507n)
    s=m^(m>>16n)
  }
  const u=uniforms(s,.5)
  const radius=Math.sqrt(-2*Math.log(u()))
  return [.1,.4,1,1,2][channel]*radius*Math.sin(2*Math.PI*u()+Math.PI/2)
}
function reference(m,list,c,seed=54,sigma=0,noise=false,exported=false,terrain='demo'){
  const at=ray(m,coordinates(m,c))
  return list.map(st=>{
    const {id,index,kind}=st
    const p=point(m,index),v=expected(m,index,c),w=sub(p,m.radar),initial=m.coverage.cell_states[index],state=at(index)
    const los_mm=state===5&&norm(w)>0?dot(unit(w),v):null
    const rnd=ch=>jitter(seed,index,c.time,ch,noise)
    const atmosphere_mm=los_mm===null?null:atmosphere(seed,p[0]-m.bounds.min_x,p[1]-m.bounds.min_y,c.time,sigma)
    const noise_mm=los_mm===null?null:rnd(0)
    const r=scale(sub(p,m.base),1000)
    const delta=kind==='P'&&norm(r)>0?norm(sum(r,v))-norm(r):null
    const tag=exported?{terrain,radar_e:m.radar[0],radar_n:m.radar[1],radar_u:m.radar[2],base_e:m.base[0],base_n:m.base[1],base_u:m.base[2]}:{}
    return {id,index,kind,...c,seed,sigma,noise,east_m:p[0],north_m:p[1],up_m:p[2],
      e_mm:v[0],n_mm:v[1],u_mm:v[2],magnitude_mm:norm(v),initial,state,los_mm,atmosphere_mm,noise_mm,
      radar_mm:los_mm===null?null:los_mm+atmosphere_mm+noise_mm,
      prism_ideal_mm:delta,prism_mm:delta===null?null:delta+rnd(1),
      gnss_e_mm:kind==='G'?v[0]+rnd(2):null,gnss_n_mm:kind==='G'?v[1]+rnd(3):null,gnss_u_mm:kind==='G'?v[2]+rnd(4):null,...tag}
  })
}
function compare(ok,eq,actual,ref,ctx){
  ok(actual.length===ref.length,{ctx,rows:actual.length,expected:ref.length})
  for(let i=0;i<ref.length;i++){
    eq(actual[i],ref[i],{ctx,i})
    ok(Object.keys(actual[i]??{}).length===Object.keys(ref[i]).length,{ctx,i,fields:Object.keys(actual[i]??{})})
  }
}
test(54,'Canales y atmósfera por nodo, hora, familia, semilla y máscara',(ok,eq)=>{
  const list=[...stations,witness,{id:'P3',kind:'P',index:5320}]
  let n=0
  for(const mode of modes)for(const time of [0,6,12.5,24]){
    const c=cfg(mode,time)
    const m=time===12.5?shift:b,a=physical(m,c)
    for(const [seed,sigma,noise] of [[54,0,false],[82,1,false],[131,0,true],[54,.5,true],[4294967295,2,true]]){
      const q=reference(m,list,c,seed,sigma,noise)
      const actual=readings(m,list,c,a,seed,sigma,noise)
      compare(ok,eq,actual,q,{c,seed,sigma,noise})
      compare(ok,eq,readings(m,[...list].reverse(),c,a,seed,sigma,noise).reverse(),q,{c,seed,sigma,noise,reverse:true})
      n+=q.length*2
    }
  }
  const c=cfg('wedge'),actual=readings(b,stations,c,physical(b,c),54,.5,true)
  return {n,actual}
})
test(54,'Signos, LOS transversal, rango prismático y estados sin medición',(ok,eq)=>{
  const m=make([[1,1],[1,1]],[-1,-1,4])
  const c=cfg('rigid',24,0,90,0)
  const list=[{id:'P',kind:'P',index:0},{id:'G',kind:'G',index:0}]
  const a=physical(m,c),v=[12,-24,-9],control=[]
  for(const w of [[20,10,0],v,scale(v,-1)]){
    m.radar=m.base=sub([0,0,1],w)
    for(let state=0;state<=5;state++){
      m.coverage.cell_states[0]=state
      const result=readings(m,list,c,a,54,0,false)
      compare(ok,eq,result,reference(m,list,c),{w,state})
      if(state===5)control.push([result[0].los_mm,result[0].prism_mm])
    }
  }
  ok(Math.abs(control[0][0])<1e-8&&control[0][1]>0,control)
  ok(control[1][0]>0&&control[2][0]<0,control)
  for(const seed of [NaN,Infinity,2**32,-1,.1])ok(rejects(()=>readings(m,list,c,a,seed,.5,true)),seed)
  for(const sigma of [NaN,Infinity,-1])ok(rejects(()=>readings(m,list,c,a,54,sigma,true)),sigma)
  return {control}
})
test(54,'Momentos, separación entre canales y correlación espacio-temporal',(ok)=>{
  const m=make([[0,0],[0,0]],[30,-50,75],[0,-1,0],60)
  const list=[{id:'P1',kind:'P',index:0},{id:'G1',kind:'G',index:1}]
  const c=cfg('wedge',0),next=cfg('wedge',4)
  const a=physical(m,c),z=physical(m,next),n=16384
  const columns=seq(9,()=>[])
  for(let seed=0;seed<n;seed++){
    const [p,g]=readings(m,list,c,a,seed,.5,true)
    const [t]=readings(m,[list[0]],next,z,seed,.5,true)
    const values=[p.noise_mm,p.prism_mm,g.gnss_e_mm,g.gnss_n_mm,g.gnss_u_mm,p.atmosphere_mm,g.atmosphere_mm,t.atmosphere_mm,g.noise_mm]
    values.forEach((v,k)=>columns[k].push(v))
  }
  const sigmas=[.1,.4,1,1,2,.5,.5,.5,.1]
  const mean=columns.map(a=>a.reduce((s,x)=>s+x)/n)
  const centered=columns.map((a,j)=>a.map(v=>v-mean[j]))
  const sd=centered.map(x=>norm(x)/Math.sqrt(n))
  let maxCross=0
  const air=[]
  for(let i=0;i<columns.length;i++){
    ok(Math.abs(mean[i])/sigmas[i]<.05,{i,mean:mean[i]})
    ok(Math.abs(sd[i]/sigmas[i]-1)<.05,{i,sd:sd[i]})
    for(let j=0;j<i;j++){
      const r=dot(centered[i],centered[j])/(n*sd[i]*sd[j])
      const rho=j>=5&&i<=7?Math.exp(i===7&&j===6?-1:-.5):0
      ok(Math.abs(r-rho)<.05,{i,j,r,rho})
      if(rho)air.push({i,j,r,rho})
      else maxCross=Math.max(maxCross,Math.abs(r))
    }
  }
  return {n,mean,sd,maxCross,air}
})
test(54,'Realizaciones distintas al permutar nodos y semillas',(ok)=>{
  const c=cfg('wedge'),a=physical(b,c)
  const first=readings(b,[{id:'P1',kind:'P',index:3420}],c,a,54,.5,true)[0]
  const other=readings(b,[{id:'P1',kind:'P',index:3384}],c,a,82,.5,true)[0]
  ok(first.noise_mm!==null&&other.noise_mm!==null&&first.noise_mm!==other.noise_mm,{first:first.noise_mm,other:other.noise_mm})
  const m=make([[0,0],[0,0]],[30,-50,75],[0,-1,0],60),points=physical(m,c)
  let repeated=0
  for(let seed=0;seed<256;seed++){
    const p=readings(m,[{id:'P1',kind:'P',index:0}],c,points,seed,0,true)[0]
    const q=readings(m,[{id:'P2',kind:'P',index:1}],c,points,seed^1,0,true)[0]
    if(p.noise_mm===q.noise_mm)repeated++
  }
  ok(repeated===0,{repeated})
  return {repeated,first:first.noise_mm,other:other.noise_mm}
})
function csv(txt){
  const [head,...data]=txt.trim().split(/\r?\n/)
  const fields=head.split(',')
  if(new Set(fields).size!==fields.length)throw Error('Campos repetidos')
  return data.map(line=>{
    const row=line.split(',')
    if(row.length!==fields.length)throw Error('Cantidad de campos incorrecta')
    return Object.fromEntries(row.map((x,i)=>[fields[i],x===''?null:JSON.parse(x)]))
  })
}
function expectedCsv(stage,c=defaults(stage),seed=54,sigma=stage===54?.5:0,noise=stage===54){
  return reference(b,stage===53?[...stations,witness]:stations,c,seed,sigma,noise,true)
}
const names=['Malla50','Eje51','Mecanismos52','Sombras53','Ruido54']
if(process.argv[4])for(let stage=50;stage<=last;stage++){
  const name=names[stage-50]+'.csv',file=resolve(process.argv[4],name)
  test(stage,'Archivo de ejemplo '+name,(ok,eq)=>{
    const rows=csv(readFileSync(file,'utf8'))
    compare(ok,eq,rows,expectedCsv(stage),name)
    return {rows:rows.length,sha256:sha(file)}
  })
}
// React real en DOM local. Se sustituye solo el lienzo. El receptor síncrono
// usa la función de shadow.worker.ts y comprueba la respuesta de la malla.
function panels(){
  const {JSDOM}=require('jsdom')
  const dom=new JSDOM('<!doctype html><body></body>',{url:'http://localhost'})
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement})
  const React=require('react'),{act,cleanup,render,fireEvent}=require('@testing-library/react')
  let scene,raw,name,jobs=0
  const BlobOrigin=globalThis.Blob
  globalThis.Blob=class extends BlobOrigin{
    constructor(parts,opt){super(parts,opt);this.textData=parts.join('')}
  }
  globalThis.captureScene=props=>{scene=props;return null}
  globalThis.Worker=class{
    postMessage(data){
      jobs++
      const target=this
      globalThis.self={postMessage:message=>target.onmessage({data:message})}
      bundle('import "./shadow.worker.ts"')
      globalThis.self.onmessage({data:structuredClone(data)})
    }
    terminate(){}
  }
  const code=readFileSync(resolve(src,'BenchLab.tsx'),'utf8').replace(/^const Scene=lazy.*$/m,'const Scene=globalThis.captureScene')
  if(!code.includes('globalThis.captureScene'))throw Error('Revisar adaptador del lienzo')
  const {BenchLab}=bundle(code)
  render(React.createElement(BenchLab,{terrain:shift,save:(f,blob)=>{raw=blob.textData;name=f}}))
  const one=sel=>document.querySelector(sel),all=sel=>[...document.querySelectorAll(sel)]
  const click=el=>fireEvent.click(el),tab=stage=>click(all('.bench-nav button')[stage-45])
  const button=txt=>click(all('.bench-dialog button').find(b=>b.textContent===txt))
  const change=(label,value)=>fireEvent.change(one('[aria-label="'+label+'"]'),{target:{value:String(value)}})
  const time=v=>change('Tiempo del talud',v)
  const number=v=>v===null?'—':v.toFixed(3).replace('.',',')
  const mm=v=>number(v)+' mm'
  const dd=()=>all('.bench-side dd').map(e=>e.textContent)
  const download=()=>{raw=undefined;click(one('.bench-export'));return csv(raw)}
  const dialog=one('.bench-dialog')
  dialog.showModal=()=>dialog.setAttribute('open','')
  click(one('.bench-open'))
  for(let stage=50;stage<=last;stage++){
    test(stage,'Panel inicial, CSV y cuatro escalas de vista',(ok,eq)=>{
      tab(stage)
      const ref=expectedCsv(stage),q=coordinates(b,defaults(stage)),original=download(),originalText=raw
      compare(ok,eq,original,ref,stage)
      ok(name==='talud-'+stage+'.csv',name)
      const data=scene.dynamic.coords,states=scene.dynamic.states
      for(const factor of [1,100,250,500]){
        button('×'+factor)
        ok(scene.dynamic.scale===factor,factor)
        for(const i of ids)eq(triple(scene.dynamic.coords,i),triple(q,i),{i,factor},1e-10)
        for(const r of ref)eq({state:states[r.index]},{state:r.state},r.id)
        ok(data===scene.dynamic.coords,'se recalculó la malla al cambiar la escala')
        download()
        ok(raw===originalText,{stage,factor})
      }
      return {rows:original.length,scales:4}
    })
  }
  test(50,'Magnitud y componentes con varios cortes de tiempo',(ok,eq)=>{
    tab(50)
    for(const t of [0,3,6,12,24]){
      time(t)
      for(const st of stations){
        button(st.id)
        const v=expected(b,st.index,cfg('local',t))
        eq(dd(),v.map(mm),{st,t})
        ok(one('.dyn-magnitude b').textContent===mm(norm(v)),{st,t})
      }
    }
  })
  test(51,'Controles del eje, posición del pivote y salida ENU',(ok,eq)=>{
    tab(51);button('P1')
    for(const [az,dip,ang] of [[0,0,.3],[90,-30,-.15],[225,60,0],[315,-90,-.3],[45,30,.3]]){
      change('Azimut',az);change('Inclinación',dip);change('Giro final',ang)
      const c=cfg('rigid',24,az,dip,ang)
      const a=az*Math.PI/180,h=dip*Math.PI/180
      eq(scene.dynamic.axis,[Math.sin(a)*Math.cos(h),Math.cos(a)*Math.cos(h),Math.sin(h)],c,1e-12)
      eq(scene.dynamic.pivot,[120,80,97],c,0)
      eq(dd(),expected(b,3420,c).map(mm),c)
      compare(ok,eq,download(),expectedCsv(51,c),c)
    }
  })
  test(52,'Selección de los tres mecanismos y de la estación G1',(ok,eq)=>{
    tab(52);button('G1')
    for(const mode of ['planar','topple','wedge']){
      change('Modelo dinámico',mode)
      for(const t of [6,12,24]){
        time(t)
        const c=cfg(mode,t)
        eq(dd(),expected(b,6491,c).map(mm),c)
        compare(ok,eq,download(),expectedCsv(52,c),c)
      }
    }
  })
  test(53,'Máscara del proceso de cálculo, estado individual y testigo B1',(ok,eq)=>{
    tab(53);button('B1')
    const summary=[]
    for(const t of [6,16,24]){
      time(t)
      const c=cfg('wedge',t),rows=expectedCsv(53,c),state=rows.at(-1).state
      const mask=scene.dynamic.mask,at=ray(b,coordinates(b,c))
      for(const i of ids)eq({state:mask?.[i]},{state:at(i)},{i,t})
      const count=mask?.filter(s=>s===5).length
      const text=one('.dyn-shadow').textContent
      ok(text.includes(String(count))&&text.includes(String(9801-count)),text)
      const label=s=>s===5?'Visible':'Sombra'
      const cells=all('.bench-side tr.chosen td').map(td=>td.textContent)
      eq(cells,['B1','Sombra',label(state),number(rows.at(-1).los_mm)],t)
      compare(ok,eq,download(),rows,c)
      summary.push({t,state,count,los:rows.at(-1).los_mm})
    }
    return {jobs,summary}
  })
  test(54,'Desglose ideal y observado en pantalla al variar semilla, atmósfera y ruido',(ok,eq)=>{
    tab(54)
    for(const [seed,sigma,noise] of [[54,.5,true],[131,1,false],[82,0,true],[409,0,false]]){
      change('Semilla',seed);change('Atmósfera σ',sigma)
      const checkbox=one('.dyn50 input[type=checkbox]')
      if(checkbox.checked!==noise)click(checkbox)
      const rows=expectedCsv(54,cfg('wedge'),seed,sigma,noise)
      compare(ok,eq,download(),rows,{seed,sigma,noise})
      for(const r of rows){
        button(r.id)
        eq(dd(),[r.los_mm,r.atmosphere_mm,r.noise_mm,r.radar_mm,...(r.kind==='P'?[r.prism_ideal_mm,r.prism_mm]:[r.gnss_e_mm,r.gnss_n_mm,r.gnss_u_mm])].map(mm),{id:r.id,seed})
      }
    }
  })
  test(53,'Malla activa sin barrido global, sin B1 y sin radar en sombra',(ok,eq)=>{
    const start=jobs
    change('Terreno del ensayo',1)
    tab(45);button('+ GNSS')
    act(()=>scene.onPick(5320))
    tab(53);time(6)
    const list=[{id:'G1',kind:'G',index:5320}]
    const rows=download(),q=reference(shift,list,cfg('wedge',6),54,0,false,true,'active')
    compare(ok,eq,rows,q,5320)
    ok(rows[0].radar_mm===null&&rows[0].gnss_n_mm!==null,rows[0])
    ok(!scene.dynamic.mask&&start===jobs,{start,jobs})
  })
  cleanup()
  globalThis.Blob=BlobOrigin
  dom.window.close()
}
panels()
// Inspección de la geometría Three.js antes de rasterizar. El arnés extrae
// las funciones reales y deja fuera cámara, WebGL y gestión de puntero.
function sceneTests(){
  const THREE=require('three')
  const scene=readFileSync(resolve(src,'BenchScene.tsx'),'utf8')
  const viewer=readFileSync(resolve(src,'../components/TerrainViewer.tsx'),'utf8')
  const geometry=viewer.match(/export function buildTerrainMeshGeometry\([\s\S]*?\n\}/)[0]
  const core=scene.slice(scene.indexOf('const MOTION_SCALE'),scene.indexOf('function BenchCamera'))
  const markers=scene.slice(scene.indexOf('function MotionArrow'),scene.indexOf('function TerrainScene'))
  const {buildSurface,buildDynamicFrame,createDynamicGeometry,updateDynamicGeometry,StationMarker,RotationAxis}=bundle(`
    import * as THREE from 'three'
    import { LOSCellState } from '../types/api'
    import { getMaxElevation,getMinElevation } from '../utils/terrain'
    import { point,sample } from './bench'
    const Html=()=>null,Line=()=>null
    ${geometry}
    ${core}
    ${markers}
    export {buildSurface,buildDynamicFrame,createDynamicGeometry,updateDynamicGeometry,StationMarker,RotationAxis}
  `)
  test(50,'Geometría visible, marcadores y escala de color en Three.js',(ok,eq)=>{
    let vertices=0,markers=0,graphicMax=0,mmMax=0
    for(const m of [b,shift]){
      const surface=buildSurface(m),g=createDynamicGeometry(surface)
      for(const c of [cfg('local',0),cfg('local',6),cfg('local'),cfg('rigid'),cfg('wedge'),cfg('topple')]){
        const coords=physical(m,c),ref=ids.map(i=>expected(m,i,c))
        let colors
        for(const factor of [1,100,250,500]){
          const frame=buildDynamicFrame(m,coords,factor)
          updateDynamicGeometry(m,surface,frame,g)
          const actual=g.mesh.getAttribute('position').array
          const current=g.mesh.getAttribute('color').array
          if(colors)ok(current.every((v,i)=>v===colors[i]),{factor,c})
          else colors=current.slice()
          const min=Math.min(...m.grid.flat())
          let peak=0
          for(const i of ids){
            const [x,y,z]=point(m,i),v=ref[i],amp=norm(v)
            const q=[x-m.bounds.min_x+v[0]*factor/1000,z-min+v[2]*factor/1000,-(y-m.bounds.min_y+v[1]*factor/1000)]
            const p=triple(actual,i)
            const error=Math.max(...sub(p,q).map(Math.abs))
            const errMm=Math.abs(frame.magnitudes[i]-amp)
            graphicMax=Math.max(graphicMax,error);mmMax=Math.max(mmMax,errMm)
            ok(error<=2e-5,{i,factor,c,q,p,error})
            ok(errMm<=(m===b?1e-8:1e-6),{i,c,errMm})
            peak=Math.max(peak,amp)
            vertices++
          }
          eq({maxMm:frame.maxMm},{maxMm:peak},c,m===b?1e-8:1e-6)
          for(const station of [...stations,witness]){
            const marker=StationMarker({station,b:m,surface,frame,active:true,showMotion:false})
            eq(marker.props.position,triple(actual,station.index),{station,c,factor},0)
            markers++
          }
        }
      }
    }
    return {vertices,markers,graphicMax,mmMax}
  })
  test(51,'Pivote y orientación en la escena para ejes positivos y negativos',(ok,eq)=>{
    const m=shift,surface=buildSurface(m),pivot=[400120,7500080,2177]
    const start=[120,2177-surface.minElevation,-80]
    for(const axis of [[1,0,0],[0,1,0],[0,0,1],[0,0,-1],unit([2,3,-1])]){
      const out=RotationAxis({b:m,surface,axis,pivot})
      const [tail,mid,tip]=out.props.children[0].props.points.map(p=>p.toArray())
      eq(mid,start,axis,1e-10)
      eq(unit(sub(tip,tail)),[axis[0],axis[2],-axis[1]],axis,1e-10)
      const dir=new THREE.Vector3(0,1,0).applyQuaternion(out.props.children[1].props.quaternion)
      eq(dir.toArray(),unit(sub(tip,mid)),axis,1e-10)
    }
  })
  test(53,'Color de los 9.801 nodos para visible, sombra y cambio de estado',(ok,eq)=>{
    const surface=buildSurface(b),g=createDynamicGeometry(surface),a=physical(b,cfg('wedge'))
    const at=ray(b,coordinates(b,cfg('wedge')))
    const mask=Uint8Array.from(ids,at)
    const frame=buildDynamicFrame(b,a,500)
    updateDynamicGeometry(b,surface,frame,g,mask)
    const rgb=g.mesh.getAttribute('color').array
    const colors=['#478f8b','#493566','#f3d36b'].map(s=>new THREE.Color(s).toArray())
    const groups=[0,0,0]
    for(const i of ids){
      const k=mask[i]!==b.coverage.cell_states[i]?2:mask[i]===5?0:1
      eq(triple(rgb,i),colors[k],i,1e-7)
      groups[k]++
    }
    return {unchangedVisible:groups[0],unchangedShadow:groups[1],changed:groups[2]}
  })
}
sceneTests()
console.log(JSON.stringify({totals,nTests,failures}))
process.exitCode=failures?1:0
