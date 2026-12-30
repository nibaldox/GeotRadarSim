// ATLAS · Verificación independiente del banco de terreno sintético.
// Node 24 + dependencias de frontend. Desde la raíz del proyecto:
// node tools/atlas/bench.mjs frontend [45…49] [directorio con los CSV]
import {createRequire} from 'node:module'
import {readFileSync,existsSync} from 'node:fs'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
const root=resolve(process.argv[2]??'frontend')
const src=resolve(root,'src/geolab')
const require=createRequire(resolve(root,'package.json'))
const esbuild=require('esbuild')
const last=Number(process.argv[3]??49)
if(!Number.isInteger(last)||last<45||last>49)throw RangeError('Se requiere un sprint del 45 al 49')
const sha=p=>createHash('sha256').update(readFileSync(p)).digest('hex')
console.log('ATLAS 45–'+last,'Node',process.version,'esbuild',esbuild.version,'SHA-256',sha(process.argv[1]))
const files=['bench.ts','benchCompare.ts']
for(const file of [...files,'mechanisms.ts','los.ts','BenchScene.tsx','BenchLab.tsx']){
  if(existsSync(resolve(src,file)))console.log(file,sha(resolve(src,file)))
}
function bundle(input){
  const res=esbuild.buildSync({
    stdin:{contents:input,loader:'tsx',resolveDir:src},platform:'node',format:'cjs',jsx:'automatic',
    bundle:true,write:false,packages:'external',loader:{'.css':'empty'},
    define:{'import.meta.url':JSON.stringify('http://localhost/geolab/bench.ts')},
  })
  const module={exports:{}}
  new Function('module','exports','require',res.outputFiles[0].text)(module,module.exports,require)
  return module.exports
}
const {demoBench,point,pickNode,sample,track,comparePair,...utils}=bundle(files.map(f=>'export * from "./'+f+'"').join('\n'))
const bySprint={}
let total=0,failed=0,worst=0
const seq=(n,f)=>Array.from({length:n},(_,i)=>f(i))
const dist=(a,b)=>Math.hypot(...a.map((v,k)=>v-b[k]))
const sub=(a,b)=>a.map((v,k)=>v-b[k])
const sum=(a,b)=>a.map((v,k)=>v+b[k])
const mul=(a,q)=>a.map(v=>v*q)
const dot=(a,b)=>a.reduce((v,x,i)=>v+x*b[i],0)
const len=v=>Math.sqrt(dot(v,v))
function test(s,title,exec){
  if(s>last)return
  let count=0,max=0,errors=0,example
  const assert=(pass,context)=>{
    count++
    if(!pass){errors++;example??=context}
  }
  const verify=(actual,expected,context)=>{
    for(const k of Object.keys(expected)){
      const value=actual?.[k],ref=expected[k]
      const comparable=Number.isFinite(ref)&&Number.isFinite(value)
      const numeric=comparable&&!['a','z','index','time','time_h','state'].includes(k)
      max=Math.max(max,comparable?Math.abs(value-ref):0)
      assert(numeric?Math.abs(value-ref)<=1e-8:value===ref,{context,k,value,ref})
    }
  }
  let detail
  try{detail=exec(assert,verify)}catch(e){assert(false,e.stack)}
  const ok=errors===0&&count>0
  total++
  worst=Math.max(worst,max)
  if(!ok)failed++
  bySprint[s]??=[0,0]
  bySprint[s][0]+=+ok
  bySprint[s][1]++
  console.log(ok?'OK':'FALLO',s,title,JSON.stringify({count,max,errors,example,detail}))
}
const rejects=fn=>{try{fn();return false}catch(err){return err instanceof RangeError}}
const C=121,R=81,D=2,N=C*R
const defaults=[{id:'P1',kind:'P',index:28*C+32},{id:'G1',kind:'G',index:53*C+78},{id:'P2',kind:'P',index:36*C+92}]
const modes=['local','translation','rotation','combined']
const b=demoBench()
const radar=[120,-100,100],base=[40,-62,97]
const ids=seq(N,i=>i)
const cols=i=>i%C,rows=i=>(i-i%C)/C
// Verificación geométrica de la máscara sin reutilizar el trazador del motor.
// Basta cotejar la altura a la entrada y salida de cada triángulo. Tanto
// el rayo como la cara son afines. En unidades de celda todas las aristas
// se encuentran en E, N o E+N entero. Se omite el propio punto final.
function visible(z,i,observer=radar){
  const [rx,ry,rz]=observer
  const u=cols(i),v=rows(i),A=rx/D-u,B=ry/D-v,H=rz-z[v][u]
  function cuts(start,slope,upper){
    if(!slope)return false
    for(let k=start+Math.sign(slope);k>=0&&k<=upper;k+=Math.sign(slope)){
      const t=(k-start)/slope
      if(t>1)break
      const x=u+t*A,y=v+t*B
      if(x< -1e-10||y< -1e-10||x>C-1+1e-10||y>R-1+1e-10)continue
      const c=Math.max(0,Math.min(C-2,Math.floor(x))),r=Math.max(0,Math.min(R-2,Math.floor(y)))
      const dx=x-c,dy=y-r
      const ground=dx+dy<=1?
        z[r][c]*(1-dx-dy)+z[r][c+1]*dx+z[r+1][c]*dy:
        z[r+1][c+1]*(dx+dy-1)+z[r][c+1]*(1-dy)+z[r+1][c]*(1-dx)
      if(ground-z[v][u]-t*H>1e-9)return true
    }
    return false
  }
  return !(cuts(v,B,R-1)||cuts(u,A,C-1)||cuts(u+v,A+B,C+R-2))
}
// Modelo de seis bancos. Se suman las caras completas más la fracción de
// la cara activa, sin acumular incrementos parciales del simulador.
function position(i){
  const x=2*cols(i),y=2*rows(i),s=Math.sin(Math.PI*x/120),c=1-2*s*s
  const z0=45+y*2/125+.65*s*Math.cos(Math.PI*y/80)+.25*c
  const past=Math.min(126,Math.max(0,y-22-2.2*s-1.4*c))
  const fraction=Math.min(1,(past%21)/6)
  return [x,y,z0+14*(Math.floor(past/21)+fraction)]
}
const points=ids.map(position)
const grid=seq(R,r=>seq(C,c=>points[r*C+c][2]))
const states=ids.map(i=>visible(grid,i)?5:4)
const center=40*C+60
test(45,'DEM, radar y base prismática',(ok,eq)=>{
  eq(b.radar,radar);eq(b.base,base)
  eq(b.coverage,{grid_rows:R,grid_cols:C})
  eq(b,{resolution:D})
  for(const i of ids)eq(point(b,i),points[i],i)
  return {n:N,start:points[0],end:points.at(-1)}
})
test(45,'Instalación en todos los nodos y ajustes a la celda vecina',(ok)=>{
  for(const i of ids){
    const [x,y]=points[i]
    for(const sign of [-1,0,1]){
      const px=Math.max(0,Math.min(240,x+.999*sign)),py=Math.max(0,Math.min(160,y-.999*sign))
      ok(pickNode(b,px,py)===i,{i,px,py})
    }
    if(x<240&&y<160)ok(pickNode(b,x+1,y+1)===i+C+1,{i,x,y})
  }
})
test(45,'Bordes, índices y coordenadas inválidas',(ok)=>{
  for(const [x,y] of [[-1e-9,0],[10,-1e-8],[240.01,60],[1,160.01],[NaN,0],[1,Infinity]])ok(pickNode(b,x,y)===null,{x,y})
  const gaps=structuredClone(b)
  for(const missing of [NaN,Infinity,-Infinity]){
    gaps.grid[0][0]=missing
    ok(pickNode(gaps,0,0)===null,'instalación sin cota')
    ok(rejects(()=>point(gaps,0)),'coordenadas inválidas')
    ok(rejects(()=>sample(gaps,0,24,'local',0)),'observación sin cota')
  }
  for(const i of [-1,N,1.2,NaN,Infinity])ok(rejects(()=>point(b,i)),i)
})
test(45,'Máscara por intersección de aristas y rayos',(ok,eq)=>{
  const mismatches=[]
  for(const i of ids)if(states[i]!==b.coverage.cell_states[i])mismatches.push(i)
  ok(mismatches.length===0,mismatches.slice(0,10))
  const shadow=states.filter(v=>v===4).length
  ok(shadow>0&&shadow<N,{shadow})
  return {shadow,visible:N-shadow,mismatches:mismatches.length,default:defaults.map(s=>[s.id,s.index,states[s.index]])}
})
const offset=[400000,7500000,2080]
const shifted={...b,bounds:{min_x:offset[0],min_y:offset[1]},grid:grid.map(row=>row.map(z=>z+offset[2])),
  radar:sum(radar,offset),base:sum(base,offset)}
test(45,'Instalación con origen trasladado en los tres ejes',(ok,eq)=>{
  for(const i of ids){
    const [x,y]=points[i]
    ok(pickNode(shifted,x,y)===i,i)
    eq(point(shifted,i),sum(points[i],offset),i)
  }
})
// Solución local por longitud de avance en el plano norte-arriba. La pendiente
// del vector se obtiene de la tangente. El ángulo no sale de (−π/2, π/2).
function local(x,y,t){
  const t0=6-3*y/80
  if(t<=t0)return [0,0,0]
  const a=(x-120)/57.6,b=(y-80)/44.8
  const length=35*Math.exp(-a*a)*Math.exp(-b*b)*((t-t0)/(24-t0))**2
  const slope=Math.tan(.3-.65*y/80),forward=length/Math.sqrt(1+slope*slope)
  return [0,-forward,forward*slope]
}
// Geometría polar. Cuerda tangente en la posición angular media.
function disp(i,t,mode,angle){
  const [x,y]=points[i]
  if(mode==='local')return local(x,y,t)
  const tr=[t/2,-t,-3*t/8]
  if(mode==='translation')return tr
  const half=angle*t/48000
  const az=Math.atan2(y-80,x-120)+half
  const arc=2000*Math.hypot(x-120,y-80)*Math.sin(half)
  const rot=[-arc*Math.sin(az),arc*Math.cos(az),0]
  return mode==='rotation'?rot:sum(rot,tr)
}
function expected(i,t,mode,angle,state=states[i],rx=radar,origin=base){
  const p=points[i],v=disp(i,t,mode,angle),[e,n,u]=v,a=sub(p,rx),r=mul(sub(p,origin),1000)
  return {index:i,time:t,state,e,n,u,length:len(v),los:state===5?dot(a,v)/len(a):null,prism:len(sum(r,v))-len(r)}
}
const focus=[...new Set([0,C-1,N-C,N-1,center,center+1,center-C,center+60,60,N-61,states.indexOf(4),...defaults.map(s=>s.index)])]
test(46,'Campo circular completo y propagación de norte a sur',(ok,eq)=>{
  for(const i of ids)for(const t of [0,1.5,3,5.75,6,12,24]){
    const [e,n,u]=disp(i,t,'local',0),f=sample(b,i,t,'local',.3)
    eq(f,{e,n,u,length:Math.hypot(e,n,u)},{i,t})
  }
  return {nodes:N,epochs:7,center24:sample(b,center,24,'local',0)}
})
test(46,'Instante de activación, aceleración y razón temporal',(ok,eq)=>{
  for(let j=0;j<R;j++){
    const i=C*j+60,t=6*(1-j/80)
    const f=x=>sample(b,i,x,'local',0).length
    eq({before:f(Math.max(0,t-.01)),on:f(t),mid:f((24+t)/2)},{before:0,on:0,mid:f(24)/4},i)
    ok(f(t+.01)>0,i)
  }
})
test(46,'Temporalidad y amplitud válidas',(ok)=>{
  for(const t of [0,24])ok(rejects(()=>sample(b,0,t,'inválido',0)),t)
  for(const t of [-.01,24.1,Infinity,NaN])ok(rejects(()=>sample(b,0,t,'local',0)),t)
  for(const angle of [-.301,.301,Infinity,NaN])ok(rejects(()=>sample(b,0,2,'rotation',angle)),angle)
})
const angles=[-.3,-.15,0,1e-8,.15,.3]
test(47,'Traslación, giro polar y combinación en toda la malla',(ok,eq)=>{
  for(const mode of modes.slice(1))for(const angle of [-.3,.3])for(const i of ids){
    const [e,n,u]=disp(i,24,mode,angle)
    eq(sample(b,i,24,mode,angle),{e,n,u,length:Math.hypot(e,n,u)},{i,mode,angle})
  }
  return {samples:N*6,right:sample(b,center+60,24,'rotation',.3)}
})
test(47,'Cambio de origen y continuidad a ángulo cero',(ok,eq)=>{
  for(const mode of modes)for(const angle of angles)for(const i of focus)for(const t of [0,.5,8,16.75,24]){
    eq(sample(shifted,i,t,mode,angle),expected(i,t,mode,angle),{i,t,mode,angle})
  }
})
function record(station,time,mode,angle,state=states[station.index]){
  const {id,index,kind}=station
  const [east_m,north_m,elevation_m]=points[index]
  const r=expected(index,time,mode,angle,state)
  return {id,kind,east_m,north_m,elevation_m,mode,angle_mrad:angle,time_h:time,index,state,radar_mm:r.los,
    prism_mm:kind==='P'?r.prism:null,east_mm:kind==='G'?r.e:null,north_mm:kind==='G'?r.n:null,up_mm:kind==='G'?r.u:null,norm_mm:r.length}
}
test(48,'LOS y rangos prismáticos independientes con desplazamiento no colineal',(ok,eq)=>{
  let maxDelta=0
  for(const mode of modes)for(const i of ids){
    const q=expected(i,24,mode,.3)
    eq(sample(b,i,24,mode,.3),q,{i,mode})
    const unit=sub(points[i],base),w=disp(i,24,mode,.3)
    maxDelta=Math.max(maxDelta,q.prism-dot(unit,w)/len(unit))
  }
  ok(maxDelta>1e-3,maxDelta)
  return {samples:4*N,maxExactMinusLinearMm:maxDelta}
})
test(48,'LOS positiva, negativa, transversal y estados 0 a 5',(ok,eq)=>{
  const control=structuredClone(b),v=[12,-24,-9]
  const result=[]
  for(const a of [v,mul(v,-1),[20,10,0]]){
    const p=points[center]
    control.radar=control.base=sub(p,a)
    for(let state=0;state<=5;state++){
      control.coverage.cell_states[center]=state
      const r=sample(control,center,24,'translation',0)
      eq(r,expected(center,24,'translation',0,state,control.radar,control.base),{a,state})
      if(state===5)result.push({los:r.los,prism:r.prism})
    }
  }
  ok(Math.abs(result[2].los)<1e-9&&result[2].prism>0,result[2])
  control.coverage.cell_states[center]=6
  ok(rejects(()=>sample(control,center,24,'local',0)),6)
  return result
})
test(48,'Canales, corte inclusivo y ausencias en las 25 horas enteras',(ok,eq)=>{
  const hidden=states.indexOf(4)
  const instruments=[...defaults,{id:'G2',kind:'G',index:hidden},{id:'P3',kind:'P',index:hidden}]
  let count=0
  for(const station of instruments)for(const mode of modes)for(const angle of [-.3,0,.15])for(let cut=0;cut<=24;cut++){
    const rows=track(b,station,cut,mode,angle)
    ok(rows.length===1+cut*2,{cut,n:rows.length})
    for(const [k,row] of rows.entries()){
      eq(row,record(station,k/2,mode,angle),{station,mode,angle,cut,k})
      count++
    }
  }
  for(const t of [NaN,-1,25,1.5])ok(rejects(()=>track(b,defaults[0],t,'local',0)),t)
  return {count,hidden}
})
// Referencia diferencial por distancias cartesianas directas en milímetros.
// Para movimiento rígido se usa exclusivamente la longitud de la cuerda y
// la identidad geométrica de conservación de distancias.
function pair(a,z,time,mode,angle){
  const x=points[a],y=points[z],r=mul(sub(y,x),1000)
  const v=sub(disp(z,time,mode,angle),disp(a,time,mode,angle))
  const L=len(r)
  const relative_mm=mode==='local'?len(v):mode==='translation'?0:2*Math.hypot(r[0],r[1])*Math.abs(Math.sin(time*angle/48000))
  const change_mm=mode==='local'?len(sum(r,v))-L:0
  return {a,z,time,mode,angle,baseline_m:L/1000,relative_mm,change_mm,strain_micro:change_mm*1e6/L}
}
test(49,'Deformación de pares, inversión del orden y conservación de distancias',(ok,eq)=>{
  let count=0,ext=0,comp=0,rigidMax=0,strainMax=0
  for(const a of focus)for(const z of focus){
    if(a===z)continue
    for(const mode of modes)for(const time of [0,2.5,8,16,24])for(const angle of angles){
      const p=pair(a,z,time,mode,angle),q=comparePair(b,a,z,time,mode,angle)
      eq(q,p,{a,z,time,mode,angle})
      if(mode==='local'){if(p.change_mm>0)ext++;if(p.change_mm<0)comp++}
      else {
        rigidMax=Math.max(rigidMax,Math.abs(q.change_mm))
        strainMax=Math.max(strainMax,Math.abs(q.strain_micro))
      }
      count++
    }
  }
  ok(ext>0&&comp>0,{ext,comp})
  return {count,ext,comp,rigidMax,strainMax}
})
test(49,'Anclaje del par P1–G1 y exclusión de base nula',(ok,eq)=>{
  const a=defaults[0].index,z=defaults[1].index
  ok(rejects(()=>comparePair(b,a,a,24,'local',0)),a)
  return modes.map(m=>{
    const q=comparePair(b,a,z,24,m,.15)
    eq(q,pair(a,z,24,m,.15),m)
    return q
  })
})
const names=['Estaciones45','Nodos46','Bloque47','Sincronia48','Diferencial49']
const tag={terrain:'demo',radar_e:120,radar_n:-100,radar_u:100,base_e:40,base_n:-62,base_u:97}
function exportExpected(s,until=24,mode='combined',angle=.15,stations=defaults){
  if(s===49)return modes.map(m=>({...tag,from:stations[0].id,to:stations[1].id,...pair(stations[0].index,stations[1].index,until,m,angle)}))
  return stations.flatMap(st=>seq(s===45?1:until*2+1,k=>({...tag,...record(st,k/2,s===46?'local':mode,angle)})))
}
function parseCSV(txt){
  const [head,...body]=txt.trim().split(/\r?\n/)
  const names=head.split(',')
  if(new Set(names).size!==names.length)throw Error('Columnas duplicadas')
  return body.map(line=>{
    const columns=line.split(',')
    if(columns.length!==names.length)throw Error('Número de columnas inconsistente')
    return Object.fromEntries(columns.map((col,j)=>[names[j],col===''?null:JSON.parse(col)]))
  })
}
function compareRows(ok,eq,rows,q){
  ok(rows.length===q.length,{n:rows.length,wanted:q.length})
  for(const [k,expected] of q.entries()){
    eq(rows[k],expected,k)
    ok(Object.keys(rows[k]??{}).length===Object.keys(expected).length,k)
  }
  return {rows:rows.length}
}
if(process.argv[4])for(let s=45;s<=last;s++){
  const name=names[s-45]+'.csv',file=resolve(process.argv[4],name)
  test(s,'Descarga '+name,(ok,eq)=>{
    const rows=parseCSV(readFileSync(file,'utf8'))
    return {...compareRows(ok,eq,rows,exportExpected(s)),sha256:sha(file)}
  })
}
// React y DOM en memoria. Sustituir solo el lienzo WebGL por un receptor
// de las propiedades y eventos. Se ejercitan los controles y el SVG reales.
async function panels(){
  const {JSDOM}=require('jsdom')
  const dom=new JSDOM('<!doctype html><body></body>',{url:'http://localhost'})
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement})
  const React=require('react'),{act,cleanup,render,fireEvent}=require('@testing-library/react')
  let scene,blob
  globalThis.captureScene=props=>{scene=props;return null}
  const code=readFileSync(resolve(src,'BenchLab.tsx'),'utf8').replace(/^const Scene=lazy.*$/m,'const Scene=globalThis.captureScene')
  if(!code.includes('globalThis.captureScene'))throw Error('Revisar adaptador para el nuevo lienzo')
  const {BenchLab}=bundle(code)
  render(React.createElement(BenchLab,{save:(_,data)=>blob=data,terrain:shifted}))
  const one=sel=>document.querySelector(sel),all=sel=>[...document.querySelectorAll(sel)]
  const click=el=>fireEvent.click(el)
  const button=text=>click(all('.bench-dialog button').find(e=>e.textContent===text))
  const tab=s=>click(all('.bench-nav button')[s-45])
  const change=(sel,v)=>fireEvent.change(one(sel),{target:{value:String(v)}})
  const setTime=t=>change('.bench-time input',t)
  const instrument=st=>button(st.id)
  const values=()=>all('.bench-side dd').map(e=>e.textContent)
  const fmt=(v,d=2)=>v.toFixed(d).replace('.',',')
  const mm=x=>x===null?'Sin lectura':fmt(x)+' mm'
  const download=async()=>{blob=null;click(one('.bench-export'));return parseCSV(await blob.text())}
  const dialog=one('.bench-dialog')
  dialog.showModal=()=>dialog.setAttribute('open','')
  click(one('.bench-open'))
  for(let s=45;s<=last;s++){
    tab(s)
    const rows=await download()
    test(s,'CSV del panel inicial',(ok,eq)=>compareRows(ok,eq,rows,exportExpected(s)))
  }
  test(45,'Ficha de estación y coordenadas en pantalla',(ok,eq)=>{
    tab(45)
    for(const st of defaults){
      instrument(st)
      eq(values(),points[st.index].map(x=>fmt(x)+' m'),st)
      ok(scene.active===st.id&&scene.time===0&&!scene.showMotion,st)
    }
  })
  const cases=[['local',.15],['translation',.15],['rotation',.3],['combined',-.15]]
  const params=(mode,angle)=>{
    change('[aria-label="Movimiento 3D"]',mode)
    if(one('[aria-label="Giro final"]'))change('[aria-label="Giro final"]',angle)
  }
  for(const s of [46,47,48]){
    test(s,s===48?'Indicadores e inversión de curvas SVG':'Ficha y parámetros remitidos al lienzo',(ok,eq)=>{
      tab(s)
      let configs=0
      for(const st of defaults)for(const [mode,angle] of s===46?cases.slice(0,1):cases){
        instrument(st)
        if(s>46)params(mode,angle)
        for(const t of [0,3,6,12,19,24]){
          setTime(t)
          const r=expected(st.index,t,mode,angle),context={st,mode,angle,t}
          const valuesMm=s===48?[r.los,st.kind==='P'?r.prism:r.length]:[r.e,r.n,r.u,r.length]
          eq(values(),valuesMm.map(mm),context)
          ok(scene.time===t&&scene.mode===mode&&scene.active===st.id&&scene.showMotion,context)
          if(['rotation','combined'].includes(mode))ok(scene.angle===angle,context)
          configs++
          if(s!==48)continue
          const q=seq(1+2*t,k=>record(st,k/2,mode,angle))
          const channels=['radar_mm',st.kind==='P'?'prism_mm':'norm_mm']
          const amp=Math.max(1,...channels.flatMap(ch=>q.map(x=>Math.abs(x[ch]??0))))
          const labels=all('.bench-side svg text').map(node=>node.textContent)
          eq(labels,[fmt(amp,1),fmt(0,1),fmt(-amp,1),'0 h','12 h','24 h'],context)
          const curves=all('.bench-side svg > path')
          ok(curves.length===2,context)
          for(const [j,ch] of channels.entries()){
            const points=curves[j].getAttribute('d').trim().split(/[ML]/).filter(x=>x).map(x=>x.trim().split(/\s+/).map(Number))
            ok(points.length===q.length,{context,ch,n:points.length})
            for(const [[x,y],k] of points.map((pt,k)=>[pt,k]))
              eq({h:(x-42)*24/249,v:(66-y)*amp/54},{h:k/2,v:q[k][ch]},{context,k,ch})
          }
        }
      }
      return {configs}
    })
  }
  test(49,'Tabla de los cuatro movimientos y cambio de estación de contraste',(ok,eq)=>{
    tab(49)
    instrument(defaults[0])
    let configs=0
    for(const z of defaults.slice(1)){
      change('[aria-label="Segunda estación"]',z.id)
      for(const angle of [-.3,0,.15])for(const time of [0,6,24]){
        params('combined',angle);setTime(time)
        const rows=all('.bench-side tbody tr')
        ok(rows.length===4,rows.length)
        for(const [idx,m] of modes.entries()){
          const q=pair(defaults[0].index,z.index,time,m,angle)
          const cells=[...rows[idx].querySelectorAll('td')].slice(1).map(td=>td.textContent)
          eq(cells,[fmt(q.relative_mm,3),fmt(q.change_mm,3)],{idx,time,z,angle})
          ok(one('.bench-side caption').textContent.includes(fmt(q.baseline_m)),z)
        }
        configs++
      }
    }
    return {configs}
  })
  // Sesión independiente. Primera referencia en sombra del DEM desplazado.
  const i=states.indexOf(4)
  test(45,'Instalación activa, duplicado, retiro y límite de diez estaciones',(ok,eq)=>{
    change('[aria-label="Terreno del ensayo"]',1)
    ok(one('.bench-export').disabled,'sin estaciones')
    const add=(kind,index)=>{
      button('+ '+kind)
      act(()=>scene.onPick(index))
    }
    add('GNSS',i)
    eq(values(),sum(points[i],offset).map(n=>fmt(n)+' m'),i)
    add('Prisma',i)
    ok(scene.stations.length===1&&scene.active==='G1','duplicado')
    button('Retirar G1')
    ok(scene.stations.length===0,'retiro')
    add('GNSS',i)
    for(let j=0;j<10;j++)add('Prisma',j)
    ok(scene.stations.length===10,'límite')
    for(let j=9;j>=1;j--){button('P'+j);button('Retirar P'+j)}
    ok(scene.stations.length===1&&scene.active==='G1','última estación')
  })
  if(last>=48){
    tab(48)
    setTime(6)
    const rows=await download()
    test(48,'Serie sin LOS en malla activa y corte 6 h',(ok,eq)=>{
      const [radar_e,radar_n,radar_u]=shifted.radar,[base_e,base_n,base_u]=shifted.base
      const [east_m,north_m,elevation_m]=sum(points[i],offset)
      const q=seq(13,k=>({...record({index:i,kind:'G',id:'G1'},k/2,'combined',.15),
        terrain:'active',radar_e,radar_n,radar_u,base_e,base_n,base_u,east_m,north_m,elevation_m}))
      eq(values(),['Sin lectura',mm(q.at(-1).norm_mm)],i)
      ok(!one('.bench-side svg > path').getAttribute('d').trim(),'trazo en sombra')
      return compareRows(ok,eq,rows,q)
    })
  }
  cleanup()
  dom.window.close()
}
await panels()
console.log(JSON.stringify({bySprint,total,failed,worst}))
process.exitCode=failed?1:0
