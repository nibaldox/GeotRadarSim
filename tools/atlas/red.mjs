// GEOLAB · ATLAS. Desde la raíz del repositorio con Node 24 y las
// dependencias del frontend instaladas: node ruta/red.mjs frontend [35…39] [ruta a Ejemplos]
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'
const base = resolve(process.argv[2] ?? 'frontend')
const src = resolve(base,'src/geolab')
const require = createRequire(resolve(base,'package.json'))
const {buildSync} = require('esbuild')
const stage = Number(process.argv[3] ?? 39)
if (!Number.isInteger(stage) || stage<35 || stage>39) throw RangeError('Se admite un sprint del 35 al 39')
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex')
console.log('ATLAS red',stage,'Node',process.version,'script SHA-256',sha(process.argv[1]))
function load(...files){
  const entry = files.map(file=>{
    console.log(file,sha(resolve(src,file)))
    return 'export * from "./'+file+'"'
  }).join('\n')
  const {outputFiles} = buildSync({
    stdin:{contents:entry,loader:'tsx',resolveDir:src},platform:'node',format:'cjs',
    write:false,bundle:true,packages:'external',jsx:'automatic',loader:{'.css':'empty'},
    define:{'import.meta.url':JSON.stringify('http://localhost/geolab/view.tsx')}
  })
  const module={exports:{}}
  new Function('module','exports','require',outputFiles[0].text)(module,module.exports,require)
  return module.exports
}
let passed=0,failed=0,largest=0
function check(title,ok,detail=undefined){
  if(ok)passed++;else failed++
  console.log(ok?'OK':'FALLO',title,detail===undefined?'':JSON.stringify(detail))
}
const finite=Number.isFinite
function near(a,b){
  if(b===null)return a===null
  if(!finite(a)||!finite(b))return false
  largest=Math.max(largest,Math.abs(a-b))
  return Math.abs(a-b)<=1e-8*(1+Math.abs(b))
}
const throws=fn=>{try{fn();return false}catch(err){return err instanceof RangeError}}
const seq=(n,f)=>Array.from({length:n},(_,i)=>f(i))
const baseCfg={seed:25,sigma:.5,length:60,tau:4,time:20}
const locations=[[180,120],[220,120],[200,140],[200,100],[220,140]]
const sectors=[[0,1],[2],[3,4]]
// Segunda implementación del campo. Aritmética modular exacta para la secuencia.
// Superposición de dos funciones trigonométricas sin fases ni amplitudes polares.
function wind({seed,sigma,length,tau}){
  if(!sigma)return ()=>0
  const mod=v=>v&0xffffffffn
  const start=mod(BigInt(seed)^((BigInt(seed)>>32n)*0x85ebca6bn))
  let i=0n
  function u(){
    const v=mod(start+(++i)*0x6d2b79f5n)
    const a=mod((v^(v>>15n))*(v|1n))
    const b=a^mod(a+(a^(a>>7n))*(a|61n))
    return Number(b^(b>>14n))/4294967296
  }
  const modes=seq(40,()=>seq(3,()=>{
    const radius=Math.sqrt(-2*Math.log1p(-u())),theta=2*Math.PI*u()
    return [radius*Math.cos(theta),radius*Math.sin(theta)]
  }).flat())
  return (x,y,t)=>modes.reduce((s,[a,b,h,k,w])=>{
    const z=(h*x+k*y)/length+w*t/tau
    return s+a*Math.cos(z)+b*Math.sin(z)
  },0)*sigma/Math.sqrt(40)
}
// Integra v=18/(24-t) mm/h con cuadratura Gauss-Legendre en pasos de 5 min.
const truth=[0]
for(let i=1;i<=240;i++){
  const t=(i-.5)/12
  const v=x=>18/(24-t-x/24)
  const dv=(5*v(-Math.sqrt(.6))+8*v(0)+5*v(Math.sqrt(.6)))/216
  truth.push(truth.at(-1)+dv)
}
function series(cfg,from=0){
  const air=wind(cfg)
  return seq(Math.floor(cfg.time*12)+1-from,k=>{
    const i=from+k,time=i/12,drift=time*time/100
    const refs=locations.map(([x,y])=>drift+air(x,y,time))
    const raw=truth[i]+drift+air(200,120,time)
    return {time,raw,refs,truth:truth[i]}
  })
}
const mid=values=>{
  const pivots=values.filter(v=>values.filter(x=>x<v).length*2<=values.length&&values.filter(x=>x>v).length*2<=values.length)
  return Math.min(...pivots)/2+Math.max(...pivots)/2
}
// Sin ordenar valores. Para cinco referencias, cada división 2+N contiene un
// par. Cuenta cada par y su complemento una sola vez, aun con cuatro lecturas.
function options(refs){
  const present=refs.flatMap((x,j)=>finite(x)?[j]:[])
  const cuts=[]
  for(const i of present)for(const j of present){
    if(j<=i||present.length<4||present.length===4&&i!==present[0])continue
    const pair=[i,j],remaining=present.filter(id=>id!==i&&id!==j)
    const diff=pair.flatMap(p=>remaining.map(q=>refs[p]-refs[q]))
    const gap=Math.max(Math.min(...diff),-Math.max(...diff))
    if(gap<0)continue
    const id=[pair.join(''),remaining.join('')].sort().join('|')
    cuts.push({gap,id})
  }
  return cuts
}
function oracle(samples,k=0,mask=31,speed=.5){
  const history=[]
  return samples.map(({time,raw,refs})=>{
    const values=refs.map((x,j)=>finite(x)&&mask&(1<<j)?x+(j<k&&time>8?(time-8)*speed:0):null)
    const cuts=options(values)
    const current=new Set(cuts.filter(c=>c.gap>1).map(c=>c.id))
    history.push(current)
    const split=history.length>=3&&[...current].some(id=>history.at(-2).has(id)&&history.at(-3).has(id))
    const gap=cuts.length?Math.max(...cuts.map(c=>c.gap)):null
    const available=values.filter(finite)
    const medians=sectors.map(ids=>ids.map(j=>values[j]).filter(finite)).map(xs=>xs.length?mid(xs):null)
    const result={time,raw,median:available.length>=3?mid(available):null,split,gap,
      groups:cuts.filter(c=>c.gap===gap).map(c=>c.id),sectors:medians,sector:null,idw:null,low:null,high:null}
    if(split||medians.includes(null))return result
    // R1…R4 están a 20 m. R5 a 20√2 m. Multiplicar por 800 y
    // duplicar valores de peso dos equivale a usar 1/d² dentro del sector.
    const local=sectors.map(ids=>ids.flatMap(j=>values[j]===null?[]:Array(j===4?1:2).fill(values[j])))
    const z=local.map(values=>values.reduce((sum,x)=>sum+x)/values.length)
    const total=z[0]+z[1]+z[2]
    result.sector=mid(medians)
    result.idw=total/3
    result.low=(total-Math.max(...z))/2
    result.high=(total-Math.min(...z))/2
    return result
  })
}
const normalize=label=>label.split('|').map(s=>s.replace(/[^1-5]/g,'').split('').map(v=>v-1).sort().join('')).sort().join('|')
function fieldsOK(a,q,n=stage){
  if(!a||a.split!==q.split||a.time!==q.time||!near(a.median,q.median)||!near(a.gap,q.gap)||!near(a.raw,q.raw))return false
  if(!q.groups.length?a.groups!=='':!q.groups.includes(normalize(a.groups)))return false
  if(n>=36&&(!q.sectors.every((x,i)=>near(a.sectors[i],x))||!near(a.sector,q.sector)))return false
  if(n>=37&&!near(a.idw,q.idw))return false
  if(n>=38&&(!near(a.low,q.low)||!near(a.high,q.high)))return false
  return true
}
function compare(a,q,n=stage){
  if(a.length!==q.length)return {received:a.length,expected:q.length}
  const i=q.findIndex((row,i)=>!fieldsOK(a[i],row,n))
  return i===-1?null:{i,actual:a[i],expected:q[i]}
}
const {networkStep,network}=load('network.ts','airScene.ts','airField.ts')
function replay(readings,raw=10){
  const input=readings.map((r,i)=>({time:i/12,raw,refs:Object.freeze(r)}))
  const state=new Map()
  const a=input.map(r=>networkStep(r.time,r.raw,r.refs,state))
  const q=oracle(input)
  return {a,q,diff:compare(a,q)}
}
function run35(){
  const x=[0,0,2,2,2], y=[0,2,0,2,2],rev=[2,2,0,0,0],z=[0,0,0,2,2],four=[0,0,2,2,null]
  for(const [label,readings,flags] of [
    ['Dos lecturas y entrada al bloqueo',[x,x,x,x],'0011'],
    ['Igualdad de 1 mm',Array(4).fill([1,1,2,2,2]),'0000'],
    ['Brecha apenas superior a 1 mm',Array(3).fill([0,0,1.00000001,2,3]),'001'],
    ['Aislada 1 + 4',Array(3).fill([0,2,2,2,2]),'000'],
    ['Mismos tamaños, otro grupo',[x,y,x,y,y,y],'000001'],
    ['Inversión de signo y orden',[x,rev,x],'001'],
    ['Pérdida y retorno',[x,x,four,four,four,x,x,x],'00001001'],
    ['Dos particiones, persiste la brecha menor',[x,[0,0,2,5,5],[0,0,2,5,5],z,z],'00111'],
    ['Tramo sin información',[x,x,[null,null,null,null,null],x,x,x],'000001']
  ]){
    const {a,diff}=replay(readings)
    const got=a.map(r=>Number(r.split)).join('')
    check('35 · '+label,!diff&&flags===got,{got,flags,diff})
  }
  const alphabet=[null,NaN,-2,0,1,2,4]
  const grid=seq(alphabet.length**5,i=>seq(5,j=>alphabet[Math.floor(i/alphabet.length**j)%alphabet.length]))
  const {a,diff}=replay(grid.flatMap(row=>[row,row,row]))
  const blocked=a.filter((row,i)=>i%3===2&&row.split).length
  check('35–'+Math.min(stage,38)+' · Combinaciones exhaustivas con duplicados, ausencias, ambos signos y persistencia',!diff,
    {patterns:grid.length,samples:a.length,blocked,diff})
  check('35 · Parámetros inválidos',[-1,6,1.5,NaN].every(k=>throws(()=>network(baseCfg,k)))&&
    [-1,32,.5].every(mask=>throws(()=>network(baseCfg,1,mask)))&&throws(()=>network(baseCfg,1,31,Infinity)))
  const clean={...baseCfg,sigma:0}
  for(let k=0;k<=5;k++){
    const {rows}=network(clean,k)
    const start=rows.find(r=>r.split)?.time??null
    const bias=rows.at(-1).raw-rows.at(-1).median-truth.at(-1)
    check('35 · Sin ruido, k='+k,near(start,k===2||k===3?10.25:null)&&near(bias,k>=3?-6:0),{start,bias})
  }
  const errors=[]
  let n=0
  for(const cfg of [baseCfg,clean,{...baseCfg,seed:61,sigma:1,length:20,tau:1},{...baseCfg,seed:512,sigma:.15,length:240,tau:8}]){
    const expected=series(cfg)
    for(let k=0;k<=5;k++)for(const speed of [.5,-.375]){
      const q=oracle(expected,k,31,speed)
      const {rows,truth:actualTruth}=network(cfg,k,31,speed)
      n+=q.length
      const diff=compare(rows,q)
      if(diff||!truth.every((x,i)=>near(actualTruth[i],x)))errors.push({cfg,k,speed,diff})
      for(const cut of [0,8,10,10.25,17.75]){
        const short=network({...cfg,time:cut},k,31,speed)
        if(!same(short.rows,rows.slice(0,cut*12+1))||!same(short.truth,actualTruth.slice(0,cut*12+1)))errors.push({cfg,k,speed,cut})
      }
    }
  }
  check('35–'+Math.min(38,stage)+' · Campo independiente, cinemática, signos y causalidad en 240 prefijos',errors.length===0,{n,errors:errors.slice(0,2)})
}
function run36(){
  let n=0,unsupported=0
  const errors=[],expected=series(baseCfg)
  for(let mask=0;mask<=31;mask++){
    const q=oracle(expected,1,mask)
    const {rows}=network(baseCfg,1,mask)
    const diff=compare(rows,q)
    n+=rows.length
    if(rows.every(x=>x.sector===null))unsupported++
    if(diff)errors.push({mask,diff})
  }
  check('36 · Las 32 máscaras, incluida pérdida plena de sectores',!errors.length&&unsupported===23,{n,unsupported,errors:errors.slice(0,2)})
  const {a,diff}=replay([[0,2,4,5,7],[2,null,8,4,8],[1,2,null,3,4]],null)
  check('36 · Mediana por sector y diagnóstico independiente de la LOS ausente',!diff&&a.every(r=>r.raw===null)&&
    a[0].sector===4&&a[1].sector===6&&a[2].sector===null,{a,diff})
}
function run37(){
  const weights=[1/6,1/6,1/3,2/9,1/9]
  const got=weights.map((_,j)=>networkStep(0,0,seq(5,i=>+(i===j))).idw)
  check('37 · Impulsos unitarios, tres sectores equiponderados',got.every((x,j)=>near(x,weights[j])),{weights,got})
  const {a,diff}=replay([[5,5,5,5,5],[7,7,7,7,7],[2,null,-2,null,8],[0,0,2,2,2]])
  check('37 · Traslación, huecos y renormalización local',!diff&&near(a[1].idw-a[0].idw,2)&&near(a[2].idw,8/3),{a,diff})
}
function run38(){
  const {a,diff}=replay([[2,4,9,-2,1],[4,4,4,4,4],[1,null,7,null,5]])
  check('38 · Extremos, caso degenerado y omisión de un sector',!diff&&near(a[0].low,1)&&near(a[0].high,6)&&
    near(a[1].low,4)&&near(a[1].high,4)&&near(a[2].low,3)&&near(a[2].high,6),{a,diff})
  const last=network({...baseCfg,sigma:0},5).rows.at(-1)
  check('38 · Sesgo común sin bloqueo y con amplitud nula',!last.split&&near(last.low,10)&&near(last.high,10)&&
    near(last.raw-last.idw-truth.at(-1),-6),{last,truth:truth.at(-1)})
}
run35()
if(stage>=36)run36()
if(stage>=37)run37()
if(stage>=38)run38()
function parseCSV(text){
  const [headers,...rows]=text.trimEnd().split(/\r?\n/).map(row=>row.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s=>s.replace(/^"|"$/g,'').replace(/""/g,'"')))
  if(rows.some(row=>row.length!==headers.length))throw Error('Número de columnas CSV incoherente')
  return rows.map(row=>Object.fromEntries(headers.map((h,i)=>[h,row[i]])))
}
const csvOK=(r,q)=>r!==undefined&&Object.entries(q).every(([key,value])=>{
  if(typeof value==='number')return r[key]!==''&&near(+r[key],value)
  return r[key]===String(value??'')
})
function domTools(){
  const {JSDOM}=require('jsdom')
  const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'http://localhost'})
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,Node:dom.window.Node})
  const {createElement}=require('react')
  const {render,cleanup,fireEvent}=require('@testing-library/react')
  function mount(View,props){
    let data=null
    const save=(_,blob)=>{data=blob}
    const page=render(createElement(View,{...props,save}))
    const nodes=css=>[...page.container.querySelectorAll(css)]
    const button=text=>nodes('button').find(b=>b.textContent.includes(text))
    const change=(j,value)=>fireEvent.change(nodes('select')[j],{target:{value:String(value)}})
    async function csv(){
      data=null
      fireEvent.click(button('CSV'))
      return parseCSV(await data.text())
    }
    return {nodes,csv,button,change,click:target=>fireEvent.click(target)}
  }
  return {mount,cleanup,close:()=>dom.window.close()}
}
const fmt=(v,d=3)=>v===null?'—':v.toFixed(d).replace('.',',')
const dom=domTools()
function bank(sigma,length){
  const result=[]
  for(let seed=25;seed<=1024;seed++){
    const observations=series({seed,sigma,length,tau:4,time:20},238)
    const actual=observations.at(-1).raw-truth[240]
    for(let k=0;k<=5;k++){
      const last=oracle(observations,k).at(-1)
      const err=x=>x===null?null:actual-x
      result.push({seed,sigma,length,tau:4,k,time_h:20,split:last.split,median_mm:err(last.median),sector_mm:err(last.sector),
        idw_mm:err(last.idw),inside:last.low===null?null:Math.max(last.low-actual,actual-last.high)<=1e-10})
    }
  }
  return result
}
function summary(rows){
  const out=seq(6,k=>({k,n:0,blocked:0,used:0,median:0,sector:0,idw:0,inside:0}))
  for(const row of rows){
    const group=out[row.k]
    group.n++
    if(row.split)group.blocked++
    if(![row.median_mm,row.sector_mm,row.idw_mm].every(finite))continue
    if(row.inside)group.inside++
    group.used++
    for(const key of ['median','sector','idw'])group[key]+=(Math.abs(row[key+'_mm'])-group[key])/group.used
  }
  for(const group of out)if(!group.used)group.median=group.sector=group.idw=null
  return out
}
const match=(a,q)=>a!==undefined&&Object.entries(q).every(([k,v])=>typeof v==='number'&&!Number.isInteger(v)?near(a[k],v):a[k]===v)
async function run39(){
  const {benchmarkNet,netSummary,BenchmarkNetView}=load('benchmarkNet.ts','BenchmarkNetView.tsx')
  const none=netSummary([])
  check('39 · Denominadores vacíos y parámetros inválidos',same(none,summary([]))&&
    [-1,0,1.2,1001].every(n=>throws(()=>benchmarkNet(.5,60,n)))&&
    throws(()=>benchmarkNet(-1,60,1))&&throws(()=>benchmarkNet(.5,0,1)))
  const state={}
  globalThis.self={}
  load('benchmarkNet.worker.ts')
  globalThis.Worker=class {
    constructor(url){if(!url.pathname.endsWith('/benchmarkNet.worker.ts'))throw Error('Worker no previsto')}
    postMessage(data){
      state.params=data
      self.postMessage=value=>{state.rows=value;this.onmessage({data:value})}
      self.onmessage({data})
    }
    terminate(){}
  }
  const page=dom.mount(BenchmarkNetView,{})
  for(const [mode,[sigma,length]] of [[.5,60],[1,30]].entries()){
    const label='39 · σ='+sigma+', L='+length+' m · '
    page.change(0,mode)
    check(label+'CSV desactivado antes de ejecutar',page.button('CSV').disabled)
    page.click(page.button('Ejecutar'))
    const expected=bank(sigma,length)
    const errors=expected.flatMap((q,i)=>match(state.rows[i],q)?[]:[{i,a:state.rows[i],q}])
    check(label+'Reconstrucción del campo, bloqueo, error firmado y pertenencia a la banda',
      same(state.params,{sigma,length})&&state.rows.length===6000&&!errors.length,{n:expected.length,errors:errors.slice(0,2)})
    const computed=netSummary(state.rows),report=summary(expected)
    check(label+'MAE condicional, recuentos y denominadores',report.every((q,i)=>match(computed[i],q)),report)
    const csv=await page.csv()
    check(label+'Filas CSV, signo y ausencias',csv.length===expected.length&&expected.every((q,i)=>csvOK(csv[i],q)),csv.length)
    const lines=page.nodes('.line39').slice(1)
    check(label+'Tabla, resultados ausentes y denominadores visibles',lines.length===6&&report.every((s,i)=>{
      const got=[...lines[i].querySelectorAll('span')].map(node=>node.textContent)
      return same(got,[s.k+' de 5',String(s.blocked),String(s.used),fmt(s.median),fmt(s.sector),fmt(s.idw),s.used?s.inside+' / '+s.used:'—'])
    }))
    const got=state.rows
    const full=seq(6,k=>got.filter(row=>row.k===k).reduce((sum,row)=>sum+Math.abs(row.median_mm)/1000,0))
    check(label+'Efecto de trasladar juntas las cinco referencias',seq(1000,i=>i*6).every(i=>{
      const a=got[i],b=got[i+5]
      return a.split===b.split&&['median_mm','sector_mm','idw_mm'].every(key=>near(b[key],a[key]===null?null:a[key]-6))
    }),{maeMedianAll:full})
    const prefix=benchmarkNet(sigma,length,10)
    check(label+'Diez semillas, ventana truncada frente a historia completa',same(prefix,got.slice(0,60))&&prefix.every(row=>{
      const last=network({...baseCfg,sigma,length,seed:row.seed},row.k).rows.at(-1)
      return row.split===last.split&&['median','sector','idw'].every(key=>near(row[key+'_mm'],last[key]===null?null:last.raw-truth.at(-1)-last[key]))
    }))
  }
  dom.cleanup()
}
if(stage===39)await run39()
function expectedCSV(n,q,i,k,cut,mask){
  const air=q.raw-truth[i]
  const corrected=x=>x===null?null:q.raw-x
  return {
    time_h:q.time,cut_h:cut,seed:25,sigma_mm:.5,length_m:60,tau_h:4,moving_refs:k,mask,
    raw_los_mm:q.raw,simulated_displacement_mm:truth[i],simulated_air_mm:air,
    median_air_mm:q.median,median_corrected_los_mm:corrected(q.median),median_los_error_mm:q.median===null?null:air-q.median,gap_mm:q.gap,persistent_split:q.split,
    ...(n>35?{sector_1_air_mm:q.sectors[0],sector_2_air_mm:q.sectors[1],sector_3_air_mm:q.sectors[2],
      sector_median_air_mm:q.sector,sector_corrected_los_mm:corrected(q.sector),sector_los_error_mm:q.sector===null?null:air-q.sector}:{}),
    ...(n>36?{idw_air_mm:q.idw,idw_corrected_los_mm:corrected(q.idw),idw_los_error_mm:q.idw===null?null:air-q.idw}:{}),
    ...(n===38?{sensitivity_low_air_mm:q.low,sensitivity_high_air_mm:q.high}:{})
  }
}
function verifyCSV(n,csv,rows,k,cut,mask){
  if(csv.length!==rows.length)return {n:csv.length,expected:rows.length}
  for(let i=0;i<rows.length;i++){
    const q=rows[i],r=csv[i],v=expectedCSV(n,q,i,k,cut,mask)
    if(!csvOK(r,v)||(q.groups.length?!q.groups.includes(normalize(r.group_partition)):r.group_partition!==''))
      return {i,received:r,expected:v}
  }
  return null
}
function chartOK(page,n,rows,cut){
  const ticks=page.nodes('.net-axis-y span').map(s=>Number(s.textContent.replace(',','.')))
  const top=ticks[0],bottom=ticks.at(-1)
  const dx=i=>600*i/(12*cut), reverse=y=>bottom+(162-y)*(top-bottom)/154
  const guides=page.nodes('.net-plot-svg .net-guide')
  if(!ticks.every((v,j)=>near(reverse(+guides[j].getAttribute('y1')),v)))return 'marcas Y'
  const times=page.nodes('.net-axis-x span').map(s=>parseFloat(s.textContent))
  if(times.length!==5||!times.every((v,i)=>near(v,cut*i/4)))return 'marcas X'
  const runs=fun=>{
    const output=[]
    let run=[]
    rows.forEach((q,i)=>{
      const v=fun(q,i)
      if(v===null){run=[];return}
      if(!run.length)output.push(run)
      run.push([dx(i),v])
    })
    return output
  }
  function points(el,expected){
    const got=el.tagName==='circle'?[[+el.getAttribute('cx'),+el.getAttribute('cy')]]:
      el.getAttribute('points').trim().split(/\s+/).map(pair=>pair.split(',').map(Number))
    return expected.length===got.length&&expected.every(([x,v],i)=>near(got[i][0],x)&&near(reverse(got[i][1]),v))
  }
  const values=n===35?[q=>q.gap,(q,i)=>q.raw-truth[i]-q.median,()=>1]:
    [q=>q.median,(q,i)=>q.raw-truth[i],q=>n===36?q.sector:q.idw]
  const curves=values.flatMap(f=>runs(f))
  const elements=page.nodes('.net-plot-svg polyline, .net-plot-svg circle')
  if(curves.length!==elements.length||!curves.every((curve,i)=>points(elements[i],curve)))return 'curvas'
  const bands=page.nodes('.net-plot-svg polygon')
  if(n===38){
    const highs=runs(q=>q.high),lows=runs(q=>q.low)
    if(highs.length!==bands.length||!highs.every((curve,i)=>points(bands[i],[...curve,...lows[i].reverse()])))return 'banda'
  }else if(bands.length)return 'banda inesperada'
  const splits=runs(q=>q.split?1:null),rects=page.nodes('.net-plot-svg .net-split-fill')
  if(splits.length!==rects.length||!splits.every((run,i)=>{
    const x=+rects[i].getAttribute('x'),w=+rects[i].getAttribute('width')
    return near(x,Math.max(0,run[0][0]-dx(.5)))&&near(x+w,Math.min(600,run.at(-1)[0]+dx(.5)))
  }))return 'sombreado'
  return null
}
function metricsOK(page,n,last,cut,mask){
  const air=last.raw-truth[cut*12]
  const mm=x=>x===null?'—':fmt(x,2)+' mm'
  const est=n===36?last.sector:last.idw
  const count=last.sectors.filter(finite).length
  const vals=n===35?[last.gap,last.median,air-last.median,air].map(mm):
    n===38?[last.idw,last.low,last.high,last.low===null?null:last.high-last.low].map(mm):
    [mm(est),mm(last.median),count+' / 3',mm(est===null?null:air-est)]
  const got=page.nodes('.net-kpis dd').map(e=>e.textContent)
  if(!same(vals,got))return {expected:vals,got}
  if(n===35&&!last.groups.includes(normalize(page.nodes('.net-groups')[0].textContent)))return 'grupos'
  if(n===36&&!same(last.sectors.map(mm),page.nodes('.net-sector-list strong').map(e=>e.textContent)))return 'medianas sectoriales'
  if(n===37){
    const dots=page.nodes('.net-map circle')
    if(dots.length!==5||!dots.every((dot,i)=>{
      const j=Number(dot.parentElement.querySelector('text').textContent.slice(1))-1
      return j===i&&near((+dot.getAttribute('cx')-117)/2.8+200,locations[i][0])&&
        near((88-Number(dot.getAttribute('cy')))/2.8+120,locations[i][1])&&
        (dot.getAttribute('fill')!=='none')===Boolean(mask&(1<<i))
    }))return 'mapa'
  }
  return null
}
async function checkPanels(){
  const {NetworkView}=load('NetworkView.tsx')
  const original=series(baseCfg)
  for(let n=35;n<=Math.min(38,stage);n++){
    const page=dom.mount(NetworkView,{...baseCfg,stage:n})
    const settings=[...[8,12,16,20].flatMap(t=>[0,1,2,3,4,5].map(k=>[t,k,31])),
      ...(n>=36?[27,13,4,0,15].map(m=>[20,1,m]):[])]
    const errors=[]
    let exported=0
    for(const [cut,k,mask] of settings){
      page.change(0,k);page.change(1,cut)
      page.nodes('input[type=checkbox]').forEach((box,i)=>{if(box.checked!==Boolean(mask&(1<<i)))page.click(box)})
      const rows=oracle(original.slice(0,cut*12+1),k,mask)
      const csv=await page.csv()
      exported+=csv.length
      const diff=verifyCSV(n,csv,rows,k,cut,mask)
      const plot=chartOK(page,n,rows,cut)
      const metrics=metricsOK(page,n,rows.at(-1),cut,mask)
      if(diff||plot||metrics)errors.push({cut,k,mask,diff,plot,metrics})
    }
    check(n+' · React, indicadores, proyección inversa de SVG y CSV',!errors.length,
      {scenarios:settings.length,exported,failures:errors.length,errors:errors.slice(0,2)})
    dom.cleanup()
  }
}
await checkPanels()
dom.close()
if(process.argv[4]){
  const examples=resolve(process.argv[4])
  const source=series(baseCfg)
  function external(name){
    const file=resolve(examples,name+'.csv')
    console.log(name+'.csv',sha(file))
    return parseCSV(readFileSync(file,'utf8'))
  }
  for(const [i,name] of ['Separacion35','Sectores36','Interpolacion37','Sensibilidad38'].entries()){
    if(i+35>stage)break
    const csv=external(name)
    const {cut_h:cut,moving_refs:k,mask}=csv[0]
    const rows=oracle(source.slice(0,cut*12+1),+k,+mask)
    const diff=verifyCSV(i+35,csv,rows,+k,+cut,+mask)
    check('Exportación de navegador · '+name,!diff,{rows:csv.length,diff})
  }
  if(stage>=39)for(const [sigma,length] of [[.5,60],[1,30]]){
    const csv=external('red-'+length+'m'),rows=bank(sigma,length)
    check('39 · Exportación de navegador, '+length+' m',csv.length===rows.length&&rows.every((r,i)=>csvOK(csv[i],r)),csv.length)
  }
}
console.log({stage,passed,failed,maxAbs:largest})
process.exitCode=failed?1:0
