#!/usr/bin/env node
// GEOLAB, ATLAS S66–75. Desde la raíz, con las dependencias del frontend instaladas:
// node tools/atlas/cascade.mjs frontend 75 [directorio/Ejemplos]
// Sólo la salida sometida a prueba usa las funciones de GEOLAB.
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'

const frontend=resolve(process.argv[2]??'frontend')
const src=resolve(frontend,'src/geolab')
const last=Number(process.argv[3]??75), examples=process.argv[4]
if(!Number.isInteger(last)||last<66||last>75)throw RangeError('Indicar un sprint entre 66 y 75')
const require=createRequire(resolve(frontend,'package.json'))
const esbuild=require('esbuild')
const sha=path=>createHash('sha256').update(readFileSync(path)).digest('hex')
console.log('ATLAS 66–'+last,process.version,'esbuild',esbuild.version,'oráculo',sha(process.argv[1]))
for(const file of ['cascade.ts','cascadeMap.ts','rupture.ts','dynamic.ts','VoightView.tsx','CascadeLab.tsx','CascadeScene.tsx']){
  console.log(file,sha(resolve(src,file)))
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
const {cascade,BASE}=load("export * from './cascade'")
const totals={},counts={},maxima={}
let nTests=0,failures=0
function test(stage,title,run){
  if(stage>last)return
  const errors=maxima[stage]??={}
  const tally=totals[stage]??=[0,0]
  let n=0,bad=0,first,detail
  function check(ok,msg){
    n++
    if(!ok){bad++;first??=msg}
  }
  function eq(actual,expected,ctx,tolerance={}){
    for(const [key,b] of Object.entries(expected)){
      const a=actual?.[key]
      if(Number.isFinite(a)&&Number.isFinite(b)){
        const eps=tolerance[key]??(key==='release'?1e-12:1e-9)
        const diff=Math.abs(a-b)
        if(diff>0)errors[key]=Math.max(errors[key]??0,diff)
        check(diff<=eps,{ctx,key,a,b,diff,eps})
      }else check(a===b,{ctx,key,a,b})
    }
  }
  function rows(actual,expected,ctx){
    check(actual?.length===expected.length,{ctx,received:actual?.length,required:expected.length})
    expected.forEach((row,i)=>eq(actual?.[i],row,[ctx,i]))
  }
  try{detail=run({check,eq,rows})}catch(err){check(false,err.stack)}
  const ok=n>0&&bad===0
  counts[stage]=(counts[stage]??0)+n
  tally[0]+=Number(ok);tally[1]++
  nTests++;failures+=Number(!ok)
  console.log(ok?'OK':'FALLO',stage,title,JSON.stringify({n,bad,first,detail}))
}
const sequence=(n,f)=>Array.from({length:n},(_,i)=>f(i))
const extract=(item,keys)=>Object.fromEntries(keys.split(' ').map(key=>[key,item[key]]))
const rejected=fn=>{try{fn()}catch(e){return e instanceof RangeError}return false}
const base={width:4,delay:.6,trigger:3,e:.35,mu:.45,spread:1,speed:3}
const choices={width:[3,4,5],delay:[.3,.6,1.2],trigger:[1,3,6],e:[0,.2,.35,.5],mu:[.1,.25,.45,.65],spread:[0,1,2],speed:[2,3,4]}
const all=Object.entries(choices).reduce((set,[k,options])=>set.flatMap(row=>options.map(v=>({...row,[k]:v}))),[{}])
const skid={...base,spread:2,e:0,mu:.1,speed:4}
const slow={...skid,delay:1.2,trigger:6,width:5,e:.5}
const trials=[base,all[0],all.at(-1),skid,slow,{...slow,width:3,spread:0,mu:.65,e:.2}]
const labels=['A','B','C'],directions=[0,-1,1]
const presets=[-10,-4,-6,.5,1.1,2.25,2.9,14,14,14]
const G=9.81

// Integración de la tasa 6u(1−u) por cuadratura de Gauss de dos puntos.
function progress(t,start,duration){
  const x=Math.max(0,Math.min(1,(t-start)/duration))/2
  const rate=u=>6*u*(1-u)
  return x*(rate(x-x/Math.sqrt(3))+rate(x+x/Math.sqrt(3)))
}
// Independiente de la fórmula de tiempo de caída del simulador.
function fall(d){
  let a=0,b=2
  for(let n=0;n<56;n++){
    const t=(a+b)/2
    if(t*t*G/2<d)a=t
    else b=t
  }
  return (a+b)/2
}
const T=fall(15),impactSpeed=T*G
// Secuencia geométrica cerrada. Para el contacto j, la rapidez normal de
// entrada es V e^(j−1). La suma de los impulsos normales por unidad de masa
// da el cambio acumulado de rapidez tangencial hasta el límite de adherencia.
function plan(c,index){
  const side=directions[index],x0=c.width*side,ux=c.spread*side
  const release=index===0?0:fall(c.trigger)+(index===2?c.delay:0)
  const speed=Math.sqrt(ux*ux+c.speed**2)
  const lips={t:release,d:0,u:speed,v:0,z:15}
  const nodes=[lips]
  let stop,runout
  for(let j=1;j<=8;j++){
    const sum=c.e*(1-c.e**(j-1))/(1-c.e)
    const t=release+T*(1+2*sum)
    const prev=nodes.at(-1),d=prev.d+(t-prev.t)*prev.u
    const v=impactSpeed*c.e**j>=.2?impactSpeed*c.e**j:0
    const impulse=impactSpeed*(1+2*sum)+v
    const u=Math.max(0,speed-c.mu*impulse)
    nodes.push({t,d,u,v,z:0})
    if(v===0){
      stop=t+u/(c.mu*G)
      runout=d+u*u/(2*c.mu*G)
      break
    }
  }
  if(!Number.isFinite(stop))throw Error('La serie de impactos no se extingue')
  return {index,id:labels[index],x0,release,ex:ux/speed,ey:c.speed/speed,nodes,stop,runout}
}
function reference(c,p,t){
  const {x0,id,release,ex,ey,nodes,stop}=p
  const depth=6*progress(t,-18,12)
  const front=4*progress(t,-6,6)
  const slide=t<0&&t>=-6
  const vy=slide?(-t)*(6+t)/(9*3600):0
  const state={id,x:x0,y:front-2,z:15,vx:0,vy,vz:0,depth,release,hits:0,
               phase:t< -6?'crack':slide?'slide':'wait',volume:c.width*24}
  if(t<release)return state
  const hits=nodes.filter(k=>k.t<=t).length-1
  const n=nodes[hits],tau=Math.min(t,stop)-n.t
  const floor=hits===nodes.length-1
  const phase=t>=stop?'rest':floor?'skid':hits===0?'air':'bounce'
  const u=phase==='rest'?0:n.u-(floor?c.mu*G*tau:0)
  const d=n.d+(n.u+u)*tau/2
  const vz=floor?0:n.v-G*tau
  const z=floor?0:n.z+(n.v+vz)*tau/2
  return {...state,x:x0+ex*d,y:2+ey*d,z,vx:u*ex,vy:u*ey,vz,hits,phase}
}
function expected(c,t){return labels.map((_,i)=>reference(c,plan(c,i),t))}
const controls='id phase depth x y z vx vy vz volume'
test(66,'Parámetros y dominio del reloj mixto',({eq,check})=>{
  eq(BASE,base,'escenario de entrada')
  for(const k of Object.keys(base)){
    for(const v of [-1,NaN,Infinity,-Infinity,Number.MAX_VALUE]){
      check(rejected(()=>cascade({...base,[k]:v},0)),[k,String(v)])
    }
  }
  for(const t of [-18.0001,14.001,NaN,Infinity,-Infinity]){
    check(rejected(()=>cascade(base,t)),String(t))
  }
})
test(66,'Profundidad de corona a base, ligamento e inmovilidad inicial',({eq,check})=>{
  for(const c of trials){
    let prev=0
    for(const h of [-18,-17.99,-15,-12,-10,-8,-6.00001,-6]){
      const blocks=cascade(c,h)
      check(blocks.length===3,{c,h})
      for(const [i,a] of blocks.entries()){
        eq(a,extract(reference(c,plan(c,i),h),controls),[c,i,h])
        check(a.depth>=prev&&a.depth<=6,{h,i,depth:a.depth,prev})
      }
      prev=blocks[0].depth
    }
  }
  return {atMinus10:cascade(base,-10)[0].depth,ligament:6-cascade(base,-10)[0].depth}
})
test(66,'Tasa de fractura por diferencias centradas en horas',({eq})=>{
  const d=.0001,f=t=>cascade(base,t)[0].depth
  for(const h of [-17.5,-15,-12,-10,-6.5]){
    eq({rate:(f(h+d)-f(h-d))/(2*d),total:f(h)+f(-24-h)},
       {rate:(h+18)*(-6-h)/48,total:6},h)
  }
})
test(67,'Deslizamiento, apoyo y velocidad en metros por segundo',({eq,check})=>{
  for(const c of trials){
    for(const h of [-6,-5.999,-5.25,-4,-3,-1,-.01,-.000001]){
      const blocks=cascade(c,h)
      blocks.forEach((a,i)=>{
        eq(a,extract(reference(c,plan(c,i),h),controls),[c,i,h])
        check(a.y>=-2&&a.y<=2&&a.vy>=0,[h,a.y,a.vy])
      })
    }
  }
  const a=cascade(base,-4)[0]
  return {opening:a.y+2,support:2-a.y,vy:a.vy}
})
test(67,'Diferenciación en segundos antes del impulso inicial',({eq})=>{
  for(const h of [-5.999,-5,-3,-1,-.001]){
    const dt=.25
    const y=s=>cascade(base,h+s/3600)[0].y
    eq({vy:(y(dt)-y(-dt))/(2*dt)},{vy:cascade(base,h)[0].vy},h,{vy:1e-11})
  }
  eq(cascade(base,-1e-7)[0],{y:2,vy:0,z:15},'instante anterior')
  eq(cascade(base,0)[0],{y:2,vy:3,z:15},'impulso')
})
test(68,'Cierre de juntas, anchuras y volúmenes iniciales',({eq})=>{
  for(const width of choices.width){
    const c={...base,width},r=width/2
    for(const h of [-18,-10,-6,-4,0]){
      const [a,b,d]=cascade(c,h)
      eq({west:b.x+r,east:d.x-r,gapB:a.x-b.x-width,gapC:d.x-a.x-width,
          left:b.x-r,right:d.x+r,volume:a.volume+b.volume+d.volume},
         {west:-r,east:r,gapB:0,gapC:0,left:-3*r,right:3*r,volume:72*width},[width,h])
    }
  }
  return {joints:[-6,-2,2,6],volumeEach:cascade(base,-6)[0].volume}
})
test(68,'Sin solapamiento entre huellas al separar los laterales',({check})=>{
  for(const c of all)for(const t of [0,.75,1.5,3,14]){
    const [a,b,d]=cascade(c,t)
    check(a.x===0&&a.x-b.x>=c.width-1e-10&&d.x-a.x>=c.width-1e-10,{c,t,a:a.x,b:b.x,d:d.x})
  }
  return {setups:all.length}
})
test(69,'Umbral de descenso de A y retardo de C respecto de B',({eq,check})=>{
  for(const trigger of choices.trigger)for(const delay of choices.delay){
    const c={...base,trigger,delay},tB=Math.sqrt(2*trigger/G)
    const [a,b,d]=cascade(c,tB)
    eq(a,{z:15-trigger,release:0},c)
    eq(b,{release:fall(trigger),phase:'air',z:15,vy:c.speed,vx:-c.spread,vz:0},c)
    eq(d,{release:fall(trigger)+delay,phase:'wait',z:15,vy:0},c)
    check(a.release<b.release&&b.release<d.release,c)
    for(const [i,t] of [[1,tB],[2,tB+delay]]){
      eq(cascade(c,t-1e-8)[i],{phase:'wait',z:15,vy:0},[c,i,'antes'])
      eq(cascade(c,t)[i],{phase:'air',z:15,vy:c.speed},[c,i,'liberación'])
      eq(cascade(c,t+1e-8)[i],{phase:'air',vz:-G*1e-8},[c,i,'después'])
    }
  }
  return cascade(base,.5).map(q=>extract(q,'id release phase z'))
})
test(69,'Dependencia unidireccional. El retardo de C no modifica A ni B',({rows})=>{
  for(const c of trials)for(const t of [0,.5,1.1,2,3,6,14]){
    const pair=delay=>cascade({...c,delay},t).slice(0,2).map(q=>extract(q,controls+' release hits'))
    rows(pair(.3),pair(1.2),[c,t])
  }
})
test(70,'Vuelo desde la liberación individual y espera de cada prisma',({rows})=>{
  for(const c of all)for(const t of [0,.5,1.1,1.7]){
    rows(cascade(c,t),expected(c,t),[c,t])
  }
  return cascade(base,1.1).map(q=>extract(q,'id phase x y z vx vy vz'))
})
test(70,'Gravedad y simetría de B y C en tiempo local',({eq})=>{
  const d=.01
  for(const c of trials)for(const age of [.1,.8,1.6]){
    const local=labels.map((_,i)=>{
      const t=plan(c,i).release+age
      const a=cascade(c,t-d)[i],b=cascade(c,t)[i],e=cascade(c,t+d)[i]
      eq({vx:(e.x-a.x)/(2*d),vy:(e.y-a.y)/(2*d),vz:(e.z-a.z)/(2*d),g:(a.vz-e.vz)/(2*d)},
         {...extract(b,'vx vy vz'),g:G},[c,age,i])
      return b
    })
    const [,b,e]=local
    eq(b,{x:-e.x,y:e.y,z:e.z,vx:-e.vx,vy:e.vy,vz:e.vz},[c,age])
  }
})
test(71,'Contactos, restitución y límite de impulso tangencial',({eq,check})=>{
  const d=1e-7
  let contacts=0
  for(const c of trials)for(let i=0;i<3;i++){
    const p=plan(c,i)
    for(const hit of p.nodes.slice(1)){
      const a=cascade(c,hit.t-d)[i],b=cascade(c,hit.t+d)[i]
      eq(a,reference(c,p,hit.t-d),[c,i,hit.t,'antes'])
      eq(b,reference(c,p,hit.t+d),[c,i,hit.t,'después'])
      const incoming=-a.vz+G*d
      const outgoing=b.phase==='bounce'?b.vz+G*d:0
      const tangential=Math.hypot(a.vx,a.vy)
      const retained=Math.hypot(b.vx,b.vy)+(b.phase==='skid'?c.mu*G*d:0)
      eq({outgoing,retained},{
        outgoing:incoming*c.e<.2?0:incoming*c.e,
        retained:Math.max(0,tangential-c.mu*(incoming+outgoing))
      },[c,i,hit.t])
      check(b.hits===a.hits+1&&b.z>=0&&a.z>0,{c,i,hit})
      contacts++
    }
    const t=Math.sqrt(30/G)+[0,Math.sqrt(2*c.trigger/G),Math.sqrt(2*c.trigger/G)+c.delay][i]
    eq(cascade(c,t)[i],{hits:1,z:0,vz:p.nodes[1].v},[c,i,t])
  }
  return {contacts,first:T,speed:impactSpeed,after:cascade(base,2.25).map(a=>extract(a,'phase hits z vz'))}
})
test(71,'Serie geométrica y umbral de supresión de rebotes',({rows,eq})=>{
  for(const c of all)for(const t of [2.25,2.9,3.7,4.8,6]){
    rows(cascade(c,t),expected(c,t),[c,t])
  }
  for(const sign of [-1,1]){
    const e=(.2+sign*1e-7)/impactSpeed
    const a=cascade({...base,e},Math.sqrt(30/G)+1e-8)[0]
    eq(a,{phase:sign===1?'bounce':'rest',vz:sign===1?.2+1e-7-G*1e-8:0},{e})
  }
  return choices.e.map(e=>({e,hits:cascade({...base,e},14)[0].hits}))
})
test(71,'Energía específica en vuelo, disipación y rozamiento en el piso',({eq,check})=>{
  let slides=0
  for(const c of trials)for(let i=0;i<3;i++){
    const p=plan(c,i)
    let previous=Infinity
    for(const [j,n] of p.nodes.entries()){
      const E=n.z*G+(n.v*n.v+n.u*n.u)/2
      check(E<previous,{c,i,j,E,previous})
      previous=E
      const duration=(p.nodes[j+1]?.t??p.stop)-n.t
      if(duration===0)continue
      const floor=j===p.nodes.length-1
      if(floor)slides++
      for(const f of [.01,.25,.5,.75,.99]){
        const a=cascade(c,n.t+duration*f)[i]
        const energy=G*a.z+(a.vx**2+a.vy**2+a.vz**2)/2
        const work=floor?c.mu*G*(Math.hypot(a.x-p.x0,a.y-2)-n.d):0
        eq({balance:energy+work},{balance:E},[c,i,j,f])
      }
    }
  }
  check(slides>0,'faltan tramos de arrastre')
  return {slides,initialA:15*G+base.speed**2/2,afterFirstA:15*G*base.e**2}
})
// Vértices del centro de masa. Los tramos balísticos se subdividen a intervalos
// iguales de hasta 0,1 s, en número par para capturar el ápice de cada rebote.
function trajectory(c,p,t){
  const points=[[p.x0,-2,18]]
  if(t<=-6)return points
  function add(time){
    const a=reference(c,p,time)
    points.push([a.x,a.y,a.z+3])
  }
  add(Math.min(t,0))
  for(let i=1;i<p.nodes.length;i++){
    const start=p.nodes[i-1].t,dt=Math.min(t,p.nodes[i].t)-start
    if(dt<=0)break
    const count=i===1?Math.ceil(dt*10):2*Math.ceil(dt*5)
    for(let k=1;k<=count;k++)add(start+dt*k/count)
  }
  const last=p.nodes.at(-1)
  if(t>last.t&&last.u>0)add(t)
  return points
}
test(72,'Centro de masa, tramos de vuelo y parada al instante del corte',({rows,check})=>{
  let points=0
  for(const c of trials)for(const t of [-18,-10,-6,-4,0,.5,1.1,2.25,2.9,3.77,4.72,6.12,14]){
    cascade(c,t).forEach((a,i)=>{
      const track=trajectory(c,plan(c,i),t)
      rows(a.path,track,[c,t,i])
      check(a.path.every(v=>v.length===3&&v[2]>=3),[c,t,i])
      points+=a.path.length
    })
  }
  return {points,at29:cascade(base,2.9).map(a=>a.path.length)}
})
test(72,'Inclusión de cada contacto y de los extremos físicos',({eq,check})=>{
  for(const c of trials){
    const paths=cascade(c,14)
    paths.forEach((a,i)=>{
      const p=plan(c,i)
      const contacts=a.path.filter(q=>Math.abs(q[2]-3)<1e-10)
      check(contacts.length>=p.nodes.length-1,[c,i,contacts])
      for(const [j,n] of p.nodes.slice(1).entries()){
        eq(contacts[j],[p.x0+p.ex*n.d,2+p.ey*n.d,3],[c,i,j])
      }
      eq(a.path[0],[p.x0,-2,18],[c,i,'inicio'])
      eq(a.path[1],[p.x0,2,18],[c,i,'borde'])
      eq(a.path.at(-1),[a.x,a.y,a.z+3],[c,i,'fin'])
    })
  }
})
test(73,'Depósito en el dominio, reposo y conservación de volumen',({rows,check,eq})=>{
  let latest=0,north=0,east=0
  for(const c of all){
    const out=cascade(c,14)
    rows(out,expected(c,14),c)
    let volume=0
    for(const [i,a] of out.entries()){
      const p=plan(c,i)
      latest=Math.max(latest,p.stop)
      north=Math.max(north,a.y+2)
      east=Math.max(east,Math.abs(a.x)+c.width/2)
      check(a.phase==='rest'&&a.z===0&&a.y-2>0&&north<=32&&east<=20,{c,i,a:a.phase,north,east})
      volume+=a.volume
    }
    eq({volume},{volume:72*c.width},c)
  }
  return {setups:all.length,latest,north,east,rest:cascade(base,14).map(a=>extract(a,'id x y hits volume'))}
})
test(73,'Alcance por trabajo de fricción y transición final al reposo',({eq,check})=>{
  for(const c of trials)for(let i=0;i<3;i++){
    const p=plan(c,i),a=cascade(c,14)[i]
    eq({distance:Math.hypot(a.x-p.x0,a.y-2)},{distance:p.runout},[c,i])
    check(cascade(c,p.stop-1e-7)[i].phase!=='rest',[c,i])
    eq(cascade(c,p.stop+1e-7)[i],reference(c,p,14),[c,i])
  }
  return {skidWithoutBounce:plan(skid,1).runout,restTime:plan(skid,1).stop}
})
const {surface,joints,records}=load("export * from './cascadeMap'")
test(68,'Áreas y posiciones de los cinco planos de la corona',({rows})=>{
  for(const width of choices.width){
    const r=width/2
    const planes=[-3*r,-r,r,3*r].map(offset=>({axis:'E',offset,area:6*4}))
    planes.push({axis:'N',offset:-4,area:3*width*6})
    rows(joints({...base,width}),planes,width)
  }
  return joints(base)
})
const grid={size:1,cols:40,rows:46,x0:-19.5,y0:-13.5}
const count=grid.rows*grid.cols
const east=i=>i%40-19.5,north=i=>Math.floor(i/40)-13.5
const ground=i=>north(i)<-4?21:north(i)<0?15:0
// El espesor medio se obtiene con diferencias de la primitiva de la indicatriz
// de cada intervalo. Las dos direcciones son separables.
function fraction(center,left,right){
  const integrated=x=>Math.max(x-left,0)-Math.max(x-right,0)
  return integrated(center+.5)-integrated(center-.5)
}
function dem(c,t){
  const blocks=expected(c,t)
  return sequence(count,i=>{
    let h=ground(i)
    for(const b of blocks){
      const fx=fraction(east(i),b.x-c.width/2,b.x+c.width/2)
      const fy=fraction(north(i),b.y-2,b.y+2)
      h+=fx*fy*6
    }
    return h
  })
}
test(74,'Centros de celda y espesor ocupado por intersección de huellas',({check,eq})=>{
  let cells=0,partial=0
  for(const c of trials)for(const t of [-18,14]){
    const a=surface(c,cascade(c,t),8,false)
    eq(a,grid,[c,t])
    eq(a.radar,[0,29,8],[c,t])
    check(!a.mask.length&&!a.before.length&&a.initial.length===count&&a.current.length===count,[c,t])
    const first=dem(c,-18),last=dem(c,t)
    for(let i=0;i<count;i++){
      eq({initial:a.initial[i],current:a.current[i]},{initial:first[i],current:last[i]},[c,t,i])
      check(a.current[i]>=ground(i)&&a.current[i]<=ground(i)+6+1e-10,[c,t,i])
      cells++
      if(a.current[i]-ground(i)>1e-9&&a.current[i]-ground(i)<6-1e-9)partial++
    }
  }
  check(partial>0,'faltan celdas de borde')
  return {cells,partial}
})
function earthworks(a){
  let cut=0,fill=0,areaCut=0,areaFill=0
  for(let i=0;i<count;i++){
    const v=(a.current[i]-a.initial[i])*a.size*a.size
    cut+=Math.max(0,-v);fill+=Math.max(0,v)
    areaCut+=Number(v<0);areaFill+=Number(v>0)
  }
  return {cut,fill,areaCut,areaFill}
}
test(74,'Corte y relleno, conservación de volumen y estabilidad por permutación',({eq})=>{
  let configs=0
  // La posición en reposo no depende de los dos retardos.
  for(const c of all.filter(c=>c.delay===.6&&c.trigger===3)){
    const b=cascade(c,14)
    const a=surface(c,b,8,false)
    eq(earthworks(a),{cut:72*c.width,fill:72*c.width},c)
    configs++
  }
  for(const c of trials){
    const b=cascade(c,14),a=surface(c,b,8,false)
    const reversed=surface(c,[b[2],b[0],b[1]],8,false)
    for(let i=0;i<count;i++)eq({z:a.current[i]},{z:reversed.current[i]},[c,i])
  }
  return {configs,...earthworks(surface(base,cascade(base,14),8,false))}
})
// Oráculo LOS. El radar (0,29) se encuentra dentro del DEM. La altura del TIN
// sobre el rayo es afín por tramos. Su máximo relativo se alcanza en un extremo
// o en un cruce de una arista, incluso si el rayo sigue una arista completa.
// Se enumeran las rectas de las tres familias, sin recorrer triángulos.
function maskFromDEM(heights,radarZ){
  const x0=19.5,y0=42.5
  function terrain(x,y){
    const i=Math.min(38,Math.floor(x)),j=Math.min(44,Math.floor(y))
    const dx=x-i,dy=y-j
    const k=j*40+i
    const nw=heights[k],ne=heights[k+1],sw=heights[k+40],se=heights[k+41]
    // Interpolar primero el plano de la primera mitad y luego el pliegue.
    return nw+dx*(ne-nw)+dy*(sw-nw)+Math.max(0,dx+dy-1)*(se+nw-ne-sw)
  }
  return sequence(count,i=>{
    const x=i%40,y=Math.floor(i/40)
    const dx=x-x0,dy=y-y0,dz=heights[i]-radarZ
    for(const [from,to] of [[x0,x],[y0,y],[x0+y0,x+y]]){
      const lo=Math.min(from,to),hi=Math.max(from,to)
      for(let n=Math.floor(lo)+1;n<hi;n++){
        const t=(n-from)/(to-from)
        const terrainZ=terrain(x0+t*dx,y0+t*dy)
        if(terrainZ>radarZ+t*dz+1e-8)return 4
      }
    }
    return 5
  })
}
function transition(a){
  let seen=0,lost=0,gained=0,hidden=0
  for(let i=0;i<count;i++){
    if(a.before[i]===5){
      if(a.mask[i]===5)seen++
      else lost++
    }else if(a.mask[i]===5)gained++
    else hidden++
  }
  return {seen,hidden,lost,gained,initial:seen+lost,current:seen+gained}
}
test(75,'Máscaras completas por intersección de rayos con aristas del DEM',({eq,check})=>{
  const results=[]
  for(const c of [base,trials[1],slow])for(const h of [3,8,15]){
    const a=surface(c,cascade(c,14),h,true)
    const before=maskFromDEM(dem(c,-18),h),mask=maskFromDEM(dem(c,14),h)
    eq(a.radar,[0,29,h],h)
    check(a.mask.length===count&&a.before.length===count,h)
    for(let i=0;i<count;i++){
      eq({before:a.before[i],mask:a.mask[i]},{before:before[i],mask:mask[i]},[c,h,i,east(i),north(i)])
    }
    results.push({width:c.width,h,...transition(a)})
  }
  return results
})
test(75,'Identidad inicial, visibilidad sin lectura y cotas incompatibles',({eq,check})=>{
  for(const h of [0,-1,NaN,Infinity]){
    check(rejected(()=>surface(base,cascade(base,-18),h,true)),String(h))
  }
  const a=surface(base,cascade(base,-18),8,true)
  eq(transition(a),{lost:0,gained:0},'inicio')
  for(let i=0;i<count;i++)check(a.before[i]===a.mask[i]&&[4,5].includes(a.mask[i]),i)
  const b=surface(base,cascade(base,14),8,true)
  const {lost,gained}=transition(b)
  check(lost>0&&gained>0,{lost,gained})
  return transition(b)
})
function exportRows(stage,c=base,t=presets[stage-66],radarZ=8,active='A'){
  const common={stage,...c,t,active,radarZ}
  if(stage<74){
    return expected(c,t).flatMap((b,i)=>{
      const row={...common,...b}
      return stage===72?trajectory(c,plan(c,i),t).map(([px,py,pz],k)=>({...row,k,px,py,pz})):[row]
    })
  }
  const initial=dem(c,-18),current=dem(c,t)
  const before=stage===75?maskFromDEM(initial,radarZ):[]
  const mask=stage===75?maskFromDEM(current,radarZ):[]
  return sequence(count,i=>{
    const row={...common,i,east:east(i),north:north(i),initial:initial[i],current:current[i],delta:current[i]-initial[i]}
    return stage===75?{...row,before:before[i],mask:mask[i]}:row
  })
}
// El vocabulario de estas diez vistas son números y etiquetas sin comas.
function csv(text){
  const [header,...lines]=text.replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/)
  const keys=header.split(',')
  if(new Set(keys).size!==keys.length)throw Error('Cabecera repetida')
  return lines.map((line,i)=>{
    const values=line.split(',')
    if(values.length!==keys.length)throw Error('Fila incompleta '+i)
    return Object.fromEntries(values.map((v,k)=>{
      const value=JSON.parse(v)
      if(!Number.isFinite(value)&&typeof value!=='string')throw Error('Campo inválido '+v)
      return [keys[k],value]
    }))
  })
}
function compare(a,e,{rows,check},ctx){
  rows(a,e,ctx)
  const keys=v=>Object.keys(v??{}).sort().join(',')
  const required=keys(e[0])
  for(const [i,row] of a.entries())check(keys(row)===required,{ctx,i,expected:required,actual:keys(row)})
  return {rows:a.length,columns:Object.keys(a[0]).length}
}
for(let stage=66;stage<=last;stage++){
  test(stage,'Campos de la exportación con parámetros y tiempos alternativos',assert=>{
    let rows=0
    for(const [c,h,active] of [[base,8,'A'],[slow,3,'B'],[skid,15,'C']]){
      const times=stage>=74?[-18,14]:[presets[stage-66],-18,-4,0,.5,1.1,2.9,4.22,14]
      for(const t of times){
        const b=cascade(c,t),a=surface(c,b,h,stage===75)
        const out=records(stage,c,t,b,a,active)
        rows+=compare(out,exportRows(stage,c,t,h,active),assert,[stage,c,t,h,active]).rows
      }
    }
    return {rows}
  })
  if(examples)test(stage,'Descarga S'+stage+'.csv',assert=>{
    const file=resolve(examples,'S'+stage+'.csv')
    const stats=compare(csv(readFileSync(file,'utf8')),exportRows(stage),assert,'S'+stage)
    return {...stats,sha256:sha(file)}
  })
}
// Se instrumenta en memoria la función de composición del visor. Las pruebas
// inspeccionan sus objetos 3D antes de la proyección, sin abrir un contexto GPU.
const React=require('react')
await panel()
const scene=load(readFileSync(resolve(src,'CascadeScene.tsx'),'utf8')+'\nexport { World }')
function objects(root){
  const nodes=[]
  const visit=tree=>React.Children.forEach(tree,el=>{
    if(!el?.props)return
    nodes.push(el)
    if(['Prism','Joint','RearJoint','Crack','Traces','Radar'].includes(el.type.name))visit(el.type(el.props))
    visit(el.props.children)
  })
  visit(root)
  return nodes
}
function world(stage,c,t,h=8,layers=true){
  const blocks=cascade(c,t)
  const model=surface(c,blocks,h,stage===75)
  const nodes=objects(scene.World({c,stage,blocks,model,active:'A',layers,canPick:()=>true}))
  const named=name=>nodes.find(node=>node.props.name===name)
  return {model,nodes,named}
}
const sceneXYZ=([x,y,z])=>[x,z,-y]
for(let stage=66;stage<=Math.min(last,73);stage++){
  test(stage,'Prismas y capas 3D en metros ENU',({check,eq,rows})=>{
    for(const c of [base,all[0],slow]){
      const t=presets[stage-66],{named}=world(stage,c,t)
      const blocks=expected(c,t)
      for(const [i,b] of blocks.entries()){
        const group=named('prism-'+b.id)
        const box=objects(group).find(n=>n.type==='boxGeometry')
        eq(group.props.position,[b.x,b.z+3,-b.y],[b.id,'centro'])
        eq(box.props.args,[c.width,6,4],[b.id,'dimensiones'])
        if(stage<68){
          const crack=objects(named('fracture-'+b.id))
          const x=directions[i]*c.width
          eq(crack.find(n=>n.type==='mesh').props.position,[x,21-b.depth/2,4],[b.id,'plano'])
          eq(crack.find(n=>n.type==='planeGeometry').props.args,[c.width,b.depth],[b.id,'profundidad'])
        }
        if(stage>=69){
          const trace=objects(named('trace-'+b.id))
          const line=trace.find(n=>n.props.points)
          const vertices=trajectory(c,plan(c,i),t)
          rows(line.props.points,vertices.map(sceneXYZ),[b.id,'trayectoria'])
          const hits=trace.filter(n=>n.type==='sphereGeometry')
          check(hits.length===b.hits,[b.id,'contactos',hits.length,b.hits])
        }
      }
      if(stage===68){
        const names=['joint-west-edge','joint-west','joint-east','joint-east-edge']
        for(const [i,k] of names.entries()){
          const joint=objects(named(k))
          const mesh=joint.find(n=>n.type==='mesh')
          eq(mesh.props.position,[(i-1.5)*c.width,18,2],k)
          eq(mesh.props,{'rotation-y':Math.PI/2},k)
          eq(joint.find(n=>n.type==='planeGeometry').props.args,[4,6],k)
        }
      }
      const hidden=world(stage,c,t,8,false)
      check(!hidden.named('joint-west')&&!hidden.named('fracture-A')&&!hidden.named('trace-A'),'ocultar capas')
      eq(hidden.named('prism-A').props.position,named('prism-A').props.position,'centro sin capas')
    }
  })
}
for(const stage of [74,75])test(stage,'Geometría y clasificación por color antes del rasterizado',({eq,check})=>{
  let vertices=0,classes={}
  const THREE=require('three')
  for(const [c,t,h] of [[base,-18,8],[base,14,8],[slow,14,3],[all[0],14,15]]){
    const {named,model}=world(stage,c,t,h)
    const geom=scene.buildCascadeDem(model,stage)
    const points=geom.top.getAttribute('position'),colors=geom.top.getAttribute('color')
    const elevations=dem(c,t),original=dem(c,-18)
    check(!named('prism-A')&&points.count===count*6&&colors.count===count*6,'seis vértices por celda')
    if(stage===75){
      const radar=named('radar')
      eq(radar.props.position,[0,0,-29],'base del radar')
      eq(objects(radar).find(n=>n.type==='group'&&n.props['position-y']!==undefined).props,
        {'position-y':h},'centro del sensor')
    }
    for(let i=0;i<count;i++){
      const heights=elevations[i],x=east(i),y=north(i)
      const diff=heights-original[i]
      const category=stage===74
        ?(diff< -1e-8?'cut':diff>1e-8?'fill':'same')
        :(model.before[i]===5?(model.mask[i]===5?'seen':'lost'):(model.mask[i]===5?'gained':'hidden'))
      classes[category]=(classes[category]??0)+1
      const expectedHue={seen:'#4d9d8e',hidden:'#665583',gained:'#e4ce81',lost:'#cb839e'}[category]
      const hue=expectedHue?new THREE.Color(expectedHue):null
      for(const [k,[dx,dy]] of [[-1,-1],[1,-1],[1,1],[-1,-1],[1,1],[-1,1]].entries()){
        const j=i*6+k
        eq({east:points.getX(j),north:-points.getZ(j),up:points.getY(j)},
          {east:x+dx*.5,north:y+dy*.5,up:heights},[stage,t,i,k],{up:1e-6})
        const r=colors.getX(j),g=colors.getY(j),b=colors.getZ(j)
        if(hue){
          eq({rg:r/g,bg:b/g},{rg:hue.r/hue.g,bg:hue.b/hue.g},[stage,t,i,k],{rg:1e-6,bg:1e-6})
        }else{
          if(category==='same')check(b>g&&g>r,[stage,t,i,'fondo neutro'])
          if(category==='cut')check(r>g&&r>b,[stage,t,i,'retiro'])
          if(category==='fill')check(g>r&&g>b,[stage,t,i,'depósito'])
        }
        vertices++
      }
    }
    const wall=geom.walls.getAttribute('color'),gray=new THREE.Color('#384653')
    for(let k=0;k<wall.count;k++){
      eq({r:wall.getX(k),g:wall.getY(k),b:wall.getZ(k)},
        {r:gray.r,g:gray.g,b:gray.b},['pared',stage,k],{r:1e-7,g:1e-7,b:1e-7})
    }
    Object.values(geom).forEach(g=>g.dispose())
  }
  return {vertices,classes}
})
test(68,'Plano posterior completo y fijo, incluso al inicio',({eq})=>{
  for(const c of trials)for(const t of [-18,-10,-6,14]){
    const rear=objects(world(68,c,t).named('joint-rear'))
    eq(rear.find(n=>n.type==='mesh').props.position,[0,18,4],[c,t])
    eq(rear.find(n=>n.type==='planeGeometry').props.args,[3*c.width,6],[c,t])
  }
})
test(72,'Ápices y contactos consecutivos en rebotes inferiores a 0,1 s',({eq,check})=>{
  const out=cascade(base,14)
  let jumps=0
  for(const [i,b] of out.entries()){
    const p=plan(base,i)
    const hits=b.path.flatMap((v,k)=>v[2]===3?[k]:[])
    check(hits.length===b.hits,[i,hits,b.hits])
    for(let j=1;j<hits.length;j++){
      const mid=b.path.slice(hits[j-1]+1,hits[j])
      const height=Math.max(...mid.map(v=>v[2]))-3
      const target=15*base.e**(2*j)
      eq({height},{height:target},[i,j,p.nodes[j].t])
      if(2*p.nodes[j].v/G<.1)jumps++
    }
  }
  check(jumps===3,jumps)
  return {jumps,peak:15*base.e**8,interval:2*T*base.e**4}
})
// Panel real y descargas en memoria. El DOM local no renderiza WebGL.
async function panel(){
  const {JSDOM}=require('jsdom')
  const dom=new JSDOM('<body></body>',{url:'http://localhost'})
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement})
  const {cleanup,render,fireEvent,act}=require('@testing-library/react')
  const {CascadeLab}=load("export { CascadeLab } from './CascadeLab'")
  const original=globalThis.Blob
  globalThis.Blob=class extends original{
    constructor(parts,options){super(parts,options);this.raw=parts.join('')}
  }
  let file
  const save=(name,blob)=>{file={name,text:blob.raw}}
  const one=q=>document.querySelector(q)
  const many=q=>[...document.querySelectorAll(q)]
  const click=q=>fireEvent.click(typeof q==='string'?one(q):q)
  const change=(label,v)=>fireEvent.change(one('[aria-label="'+label+'"]'),{target:{value:String(v)}})
  const tab=stage=>click(many('.cs-nav button')[stage-66])
  function capture(assert,stage,expected){
    file=undefined
    click('.cs-dialog .bench-export')
    assert.check(file.name==='S'+stage+'.csv',file.name)
    compare(csv(file.text),expected,assert,file.name)
    return file.text
  }
  render(React.createElement(CascadeLab,{save}))
  const dialog=one('.cs-dialog')
  dialog.showModal=()=>dialog.setAttribute('open','')
  await act(async()=>{click('.cs-open')})
  const speed=Math.abs(expected(base,2.9)[0].vz).toFixed(2).replace('.',',')
  const values=['4,44 m','96,0 m³','168,0 m²','1,23 m','2 de 3','1',speed+' m/s','288,0 m³','288,0 m³','1228 de 1840']
  for(let stage=66;stage<=last;stage++)test(stage,'Indicador principal y exportación desde el panel',assert=>{
    tab(stage)
    const shown=one('.cs-dialog .rf-metric strong').textContent
    assert.check(shown===values[stage-66],{shown,required:values[stage-66]})
    const expected=exportRows(stage)
    const initial=capture(assert,stage,expected)
    if(stage<74){
      click('.cascade-scene__layer')
      assert.check(initial===capture(assert,stage,expected),'cambio de cifras al ocultar la capa')
      click('.cascade-scene__layer')
    }else{
      click('.cs-clock button')
      capture(assert,stage,exportRows(stage,base,-18))
    }
    return {shown}
  })
  test(70,'Cambio de reloj y salida exacta de C',assert=>{
    tab(70)
    change('Horas previas',-4)
    capture(assert,70,exportRows(70,base,-4))
    change('Segundos desde A',.5)
    capture(assert,70,exportRows(70,base,.5))
    click(many('.cs-dialog aside button').find(b=>b.textContent==='Salida C'))
    capture(assert,70,exportRows(70,base,Math.sqrt(6/G)+.6,8,'C'))
    click('.cs-dialog .bench-head button')
  })
  test(75,'Altura del radar y escenario de baja fricción',assert=>{
    tab(75)
    for(const [label,v] of [['Cota del radar',3],['Restitución',0],['Fricción',.1],['Salida lateral',2],['Salida norte',4]])change(label,v)
    capture(assert,75,exportRows(75,skid,14,3))
    click('.cs-dialog .bench-head button')
    capture(assert,75,exportRows(75))
  })
  cleanup()
  globalThis.Blob=original
  dom.window.close()
}

console.log('Máximos absolutos por campo y sprint',JSON.stringify(maxima))
console.log(JSON.stringify({totals,counts,nTests,failures}))
process.exitCode=failures?1:0
