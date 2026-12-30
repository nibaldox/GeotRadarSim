// GEOLAB · ATLAS. Desde la raíz del repositorio con Node 24 y las
// dependencias del frontend instaladas: node ruta/tie.mjs frontend [40…44] [ruta a Ejemplos]
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'
const base = resolve(process.argv[2] ?? 'frontend')
const src = resolve(base,'src/geolab')
const require = createRequire(resolve(base,'package.json'))
const {buildSync} = require('esbuild')
const stage = Number(process.argv[3] ?? 44)
if (!Number.isInteger(stage) || stage<40 || stage>44) throw RangeError('Se admite un sprint del 40 al 44')
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex')
console.log('ATLAS amarre',stage,'Node',process.version,'script SHA-256',sha(process.argv[1]))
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
const locations=[[180,120],[220,120],[200,140],[200,100],[220,140]]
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
const mid=values=>{
  const pivots=values.filter(v=>values.filter(x=>x<v).length*2<=values.length&&values.filter(x=>x>v).length*2<=values.length)
  return Math.min(...pivots)/2+Math.max(...pivots)/2
}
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
// Calcula una muestra normal por índice absoluto. No depende del estado,
// de la visibilidad anterior ni del orden de recorrido de la serie.
function normal(seed,stream,idx){
  const s=BigInt(seed)
  const start=s^((s>>32n)*0x85ebca6bn)^(BigInt(stream)*0x9e3779b1n)
  const u=j=>{
    const x=BigInt.asUintN(32,start+0x6d2b79f5n*BigInt(idx*2+j))
    const y=BigInt.asUintN(32,(x^(x>>15n))*(x|1n))
    const z=BigInt.asUintN(32,y^(y+(y^(y>>7n))*(y|61n)))
    return (Number(z^(z>>14n))*2+1)/8589934592
  }
  return Math.sqrt(-2*Math.log(u(1)))*Math.sin((.5+2*u(2))*Math.PI)
}
function combine(radar,external,prism,gnss){
  // La razón de varianzas es 4/25. La solución minimiza
  // 25(x-p)^2 + 4(x-g)^2, con el término correspondiente si hay una sola medida.
  const fused=gnss===null?prism:prism===null?gnss:prism+4*(gnss-prism)/29
  const residual=fused===null||external===null?null:fused-external
  const corrected=fused===null||radar===null?null:fused+radar
  const flag=residual===null?null:(fused < -1.5 || fused > 1.5) && residual>=-1 && residual<=1
  return {fused,residual,corrected,flag}
}
const witnesses=[[160,120],[240,120],[200,160]]
function model(seed=25,speed=.5,mode='full',sigma=.5,onlyLast=false){
  const field=wind({seed,sigma,length:60,tau:4})
  return seq(onlyLast?1:241,j=>{
    const i=onlyLast?240:j,minutes=5*i,time=minutes/60
    const motion=minutes<=480?0:(minutes-480)*speed/60
    const air=([x,y])=>field(x,y,time)
    // La deriva cuadrática desaparece al diferenciar dos mediciones simultáneas.
    const center=mid(locations.map(air))+motion
    const radar=truth[i]+air([200,120])-center
    const visible=mode==='full'||mode==='gap'&&(minutes<960||minutes>=1080)
    const external=visible?center-mid(witnesses.map((p,k)=>air(p)+normal(seed,k+1,i)/10)):null
    // El incremento radial sobre la base estable de 500 m es el
    // desplazamiento LOS más el error, ambos expresados directamente en mm.
    const prism=visible&&minutes%15===0?motion+.4*normal(seed,4,minutes/15):null
    const [e,n,u]=visible&&minutes%30===0?
      [3*motion/5+normal(seed,5,minutes/30),4*motion/5+normal(seed,6,minutes/30),2*normal(seed,7,minutes/30)]:
      [null,null,null]
    const gnss=e===null?null:(3*e+4*n)/5
    return {time,truth:truth[i],motion,radar,external,prism,e,n,u,gnss,...combine(radar,external,prism,gnss)}
  })
}
const match=(a,b,keys=Object.keys(b))=>a!==undefined&&keys.every(k=>typeof b[k]==='number'?near(a[k],b[k]):a[k]===b[k])
const keys=[['time','truth','motion','radar','external'],['prism'],['e','n','u','gnss'],['fused','residual','corrected','flag']]
const prod=load('tie.ts','network.ts','airScene.ts','airField.ts')
const {tie}=prod
const full=tie()
const gap=tie(25,.5,'gap')
const off=tie(25,.5,'off')
const modes=['full','gap','off']
const times=xs=>xs.map(r=>r.time)
const count=(xs,k)=>xs.filter(r=>r[k]!==null).length
function checkSources(){
  const samples=[]
  for(const [seed,sigma] of [[25,.5],[0,0],[224,1],[2**32+25,.5],[Number.MAX_SAFE_INTEGER,1]]){
    for(const speed of [0,.5,-.5,.125])for(const mode of modes){
      const actual=tie(seed,speed,mode,sigma),q=model(seed,speed,mode,sigma)
      samples.push({seed,speed,mode,sigma,actual,q})
    }
  }
  for(let j=0;j<Math.min(stage-39,4);j++){
    const errors=[]
    for(const {actual,q,...params} of samples){
      const idx=q.findIndex((r,i)=>!match(actual[i],r,keys[j]))
      if(idx>=0||actual.length!==241)errors.push({params,idx,actual:actual[idx],q:q[idx]})
    }
    check(40+j+' · Oráculo independiente por índice de muestra · '+keys[j].join(', '),!errors.length,
      {cases:samples.length,epochs:samples.length*241,errors:errors.slice(0,1)})
  }
}
checkSources()
check('40 · Configuración por defecto y repetibilidad',same(full,tie(25,.5,'full',.5))&&same(full,tie()))
check('40 · Rechazo de entradas físicas inválidas',[
  [-1],[.5],[Infinity],[2**53],[25,NaN],[25,0,'bad'],[25,0,'full',-1]
].every(args=>throws(()=>tie(...args))))
check('40 · Pérdida de testigos en [16,18) y retorno sin desfase',
  same(times(gap.filter(r=>r.external===null)),seq(24,i=>16+i/12))&&off.every(r=>r.external===null)&&
  full.every((r,i)=>gap[i].radar===r.radar&&off[i].radar===r.radar&&
  (i>=192&&i<216||same(r,gap[i]))),
  {valid:[full,gap,off].map(xs=>count(xs,'external'))})
const reverse=tie(25,-.5)
const rest=tie(25,0)
const clean=tie(25,.5,'full',0)
check('40 · Inicio a las 8 h, desplazamiento rígido y signos opuestos',full.every((r,i)=>{
  const extra=i<=96?0:(i-96)/24
  return near(clean[i].radar-truth[i],-extra)&&near(r.radar-rest[i].radar,-extra)&&
    near(reverse[i].radar-rest[i].radar,extra)&&near(r.external-rest[i].external,extra)&&near(reverse[i].external-rest[i].external,-extra)
}),{target:truth[240],radarClean:clean[240].radar,radar:full[240].radar,external:full[240].external})
function cadence(k,step){
  return [full,gap,off].every((xs,j)=>same(times(xs.filter(r=>r[k]!==null)),
    seq(1200/step+1,i=>step*i).filter(m=>!j||j===1&&(m<960||m>=1080)).map(m=>m/60)))
}
if(stage>=41){
  check('41 · Prisma cada 15 min y vacío sin interpolación',cadence('prism',15),{valid:[full,gap,off].map(xs=>count(xs,'prism'))})
  check('41 · Incremento de distancia de 500 m y simetría firmada',full.every((r,i)=>r.prism===null||
    near(r.prism-reverse[i].prism,2*r.motion)&&r.prism===clean[i].prism),{prism:full[240].prism,range_m:500+full[240].prism/1000})
}
if(stage>=42){
  check('42 · ENU simultáneo cada 30 min y nulos sincronizados',['e','n','u','gnss'].every(k=>cadence(k,30)),
    {valid:[full,gap,off].map(xs=>count(xs,'gnss'))})
  check('42 · Desplazamiento diferencial radial y vertical invariante',full.every((r,i)=>r.gnss===null||
    near(r.e-reverse[i].e,1.2*r.motion)&&near(r.n-reverse[i].n,1.6*r.motion)&&r.u===reverse[i].u&&
    near(r.gnss-reverse[i].gnss,2*r.motion)&&near((3*r.e+4*r.n)/5,r.gnss)),{enu:[full[240].e,full[240].n,full[240].u],los:full[240].gnss})
}
if(stage>=43){
  check('43 · Sin arrastre de valor, indicador ternario y corrección independiente del indicador',
    ['fused','corrected','residual','flag'].every(k=>cadence(k,15))&&
    full.every(r=>r.fused===null||near(r.corrected-r.radar,r.fused)&&near(r.residual+r.external,r.fused))&&
    full.some(r=>r.flag===false&&Math.abs(r.fused)>.01&&r.corrected!==r.radar),{last:full[240]})
  const strong=tie(25,.5,'full',1)
  check('43 · La atmósfera no participa en los pesos de fusión',full.every((r,i)=>r.fused===strong[i].fused)&&
    full.some((r,i)=>r.external!==strong[i].external))
}
if(stage>=43){
  const {tieStep}=prod
  const set=[null,-7.75,-5,-2.5,-2,-1.5,-.5,0,.5,1.5,2,2.5,5,7.75]
  const sample=[]
  for(const radar of [null,0,-1,1])for(const external of set)for(const prism of set)for(const gnss of set)
    sample.push([radar,external,prism,gnss])
  for(const sign of [1,-1])for(const delta of [-1e-9,0,1e-9]){
    sample.push([null,1.5*sign,(1.5+delta)*sign,null],[3,sign*(1-delta),null,2*sign])
  }
  let n=0
  const failures=[]
  for(const args of sample){
    const a=tieStep(...args),q=combine(...args)
    if(!match(a,q)){
      n++
      if(failures.length<3)failures.push({args,a,q})
    }
  }
  check('43 · Cuatro entradas, ambas fuentes o una sola, signos, ausencias y umbrales exactos',!n,{total:sample.length,failed:n,failures})
  for(const args of [[0,1.5,.5,7.75],[0,1.5,2.5,2.5]]){
    const a=tieStep(...args),q=combine(...args)
    check('43 · Regresión de redondeo en decisión binaria',match(a,q),{args,a,q})
  }
}
const speeds=[0,.5,-.5]
const bank=new Map()
function controls(sigma){
  if(bank.has(sigma))return bank.get(sigma)
  const rows=speeds.flatMap(speed=>seq(200,i=>{
    const seed=25+i
    const r=model(seed,speed,'full',sigma,true)[0]
    const radarError=r.radar-truth[240]
    const correctedError=radarError+r.fused
    const gatedError=r.flag?correctedError:radarError
    return {seed,speed,sigma,...r,radarError,correctedError,gatedError}
  }))
  bank.set(sigma,rows)
  return rows
}
function summary(rows){
  return speeds.map(speed=>{
    const group={speed,n:0,used:0,available:0,flagged:0,radar:null,corrected:null,gated:null}
    for(const row of rows){
      if(row.speed!==speed)continue
      group.n++
      if(row.flag!==null)group.available++
      if(row.flag===true)group.flagged++
      const names=['radar','corrected','gated']
      if(names.some(name=>!finite(row[name+'Error'])))continue
      group.used++
      for(const name of names){
        const prev=group[name]??0
        group[name]=prev+(Math.abs(row[name+'Error'])-prev)/group.used
      }
    }
    return group
  })
}
function compareRows(actual,q,csv=false){
  if(!actual||actual.length!==q.length)return {expected:q.length,actual:actual?.length}
  const i=q.findIndex((r,i)=>csv?!csvOK(actual[i],r):!match(actual[i],r))
  return i<0?null:{i,a:actual[i],expected:q[i]}
}
async function run44(){
  const {checkTie,summarizeTie,CheckTieView}=load('checkTie.ts','CheckTieView.tsx')
  check('44 · Límites de tamaño y ruido',[-1,0,1.5,201,NaN].every(k=>throws(()=>checkTie(.5,k)))&&
    [.25,-.5,2].every(s=>throws(()=>checkTie(s,1))))
  const mixed=controls(.5).slice(0,5).map((r,i)=>i===0?{...r,flag:null,gatedError:null}:i===1?{...r,correctedError:null}:r)
  check('44 · Ausencias, grupos vacíos y denominadores diferentes',[[],mixed].every(rows=>!compareRows(summarizeTie(rows),summary(rows))),summary(mixed))
  const state={}
  globalThis.self={}
  load('checkTie.worker.ts')
  globalThis.Worker=class {
    constructor(url){if(!url.pathname.endsWith('/checkTie.worker.ts'))throw Error('Worker inesperado')}
    postMessage(data){
      state.params=data
      self.postMessage=value=>{state.rows=value;this.onmessage({data:value})}
      self.onmessage({data})
    }
    terminate(){}
  }
  const page=dom.mount(CheckTieView,{})
  for(const sigma of [.5,1]){
    const label='44 · σ='+sigma+' mm · '
    page.change(0,sigma)
    check(label+'Exportación inactiva sin resultados',page.button('CSV').disabled)
    page.click(page.button('Ejecutar'))
    const q=controls(sigma)
    const diff=compareRows(state.rows,q)
    check(label+'Cálculo independiente de todas las columnas y semillas',same(state.params,{sigma})&&!diff,{n:q.length,diff})
    const report=summary(q)
    check(label+'MAE pareados, detecciones y denominadores',!compareRows(summarizeTie(state.rows),report),report)
    const csv=await page.csv()
    const issues=compareRows(csv,q,true)
    check(label+'CSV reproducible de React',!issues,{n:csv.length,issues})
    const lines=page.nodes('.tr44').slice(1)
    check(label+'Tabla, barras a escala y recuentos',lines.length===3&&lines.every((line,i)=>{
      const g=report[i]
      const values=[g.radar,g.corrected,g.gated]
      const expected=[['Control','+6 mm','−6 mm'][i],g.flagged+' / '+g.available,g.used+' / '+g.n,...values.map(v=>fmt(v))]
      const elements=[...line.querySelectorAll('i')]
      return same([...line.children].map(el=>el.textContent),expected)&&elements.length===3&&
        elements.every((el,j)=>near(parseFloat(el.style.width),values[j]/6.5*100))
    }))
    const rows=state.rows
    check(label+'Pareamiento exacto entre velocidades a 20 h',seq(200,i=>i).every(i=>{
      const rest=rows[i],pos=rows[200+i],neg=rows[400+i]
      return [pos,neg].every(r=>r.seed===rest.seed&&near(r.radarError-rest.radarError,-r.motion)&&
        near(r.correctedError,rest.correctedError)&&near(r.external-rest.external,r.motion)&&near(r.residual,rest.residual))
    }))
  }
  dom.cleanup()
}
if(stage>=44)await run44()
const mm=x=>x===null?'—':fmt(x,2)+' mm'
function points(nodes){
  return nodes.map(node=>[+node.getAttribute('cx'),+node.getAttribute('cy')])
}
function chart(page,n,rows,mode){
  const cut=rows.at(-1).time
  const ticks=page.nodes('.tie-axis-y span').map(el=>+el.textContent.replace(',','.'))
  const guides=page.nodes('.tie-plot svg > line').filter(el=>el.getAttribute('x1')!==el.getAttribute('x2'))
  if(ticks.length<2||guides.length!==ticks.length)return 'eje vertical'
  const x=t=>4+t*27.6
  const invert=y=>ticks.at(-1)+(180-y)*(ticks[0]-ticks.at(-1))/170
  if(!guides.every((el,i)=>near(invert(+el.getAttribute('y1')),ticks[i])))return 'marcas Y'
  const labels=page.nodes('.tie-axis-x span')
  if(labels.length!==6||!labels.every((el,i)=>near(parseFloat(el.style.left)*5.6,x(4*i))&&parseFloat(el.textContent)===4*i))return 'marcas X'
  if(!near(+page.nodes('.tie-cursor')[0]?.getAttribute('x1'),x(cut)))return 'corte'
  const shade=page.nodes('.tie-gap')[0]
  if(Boolean(shade)!==(mode==='gap'&&cut>=16)||shade&&
    (!near(+shade.getAttribute('x'),x(16))||!near(+shade.getAttribute('width'),Math.max(1,x(Math.min(18,cut))-x(16)))))return 'interrupción'
  const channels=n===43?['truth','radar','corrected']:['motion',['external','prism','gnss'][n-40]]
  if(!same(page.nodes('.tie-plot [data-series]').map(el=>el.dataset.series),channels))return 'series'
  for(const col of channels){
    const scope='.tie-plot [data-series="'+col+'"]'
    const samples=rows.filter(r=>r[col]!==null)
    const delta=({prism:15,gnss:30,corrected:15}[col]??5)/60
    const runs=[]
    for(const row of samples){
      if(!runs.length||row.time-runs.at(-1).at(-1).time>delta+.00001)runs.push([])
      runs.at(-1).push(row)
    }
    const matchPoints=(pairs,expected)=>pairs.length===expected.length&&pairs.every(([cx,cy],i)=>near(cx,x(expected[i].time))&&near(invert(cy),expected[i][col]))
    const paths=page.nodes(scope+' polyline').map(el=>el.getAttribute('points').trim().split(/\s+/).map(pair=>pair.split(',').map(Number)))
    const multiple=runs.filter(r=>r.length>1)
    if(paths.length!==multiple.length||!paths.every((p,i)=>matchPoints(p,multiple[i])))return 'polilínea '+col
    const dots=points(page.nodes(scope+' circle:not(.tie-cut-point)'))
    const expected=delta>5/60?samples:runs.filter(r=>r.length===1).flat()
    if(!matchPoints(dots,expected))return 'puntos '+col
    if(!matchPoints(points(page.nodes(scope+' .tie-cut-point')),rows.at(-1)[col]===null?[]:rows.slice(-1)))return 'punto final '+col
  }
  return null
}
function details(page,n,r){
  const text=sel=>page.nodes(sel).map(el=>el.textContent)
  const got=text('.tie-metrics dd')
  const want=n===43?[r.fused,r.residual,r.corrected].map(mm):
    [mm(r.motion),mm(r[['external','prism','gnss'][n-40]]),n===40?(r.external===null?'0 de 3':'3 de 3'):n===41?'15 min':'30 min']
  if(!same(got,want))return {got,want}
  if(n===40){
    const map=points(page.nodes('.tie-diagram circle'))
    const rects=page.nodes('.tie-diagram rect').map(el=>[+el.getAttribute('x')+4,+el.getAttribute('y')+4])
    if(map.length!==5||rects.length!==3||![...map,...rects].every(([cx,cy],i)=>{
      const [e,north]=[...locations,...witnesses][i]
      return near((cx-57)/2.25+160,e)&&near((169-cy)/2.25+100,north)
    })||page.nodes('.tie-diagram .tie-unavailable').length!==(r.external===null?3:0))return 'mapa'
  }
  if(n===41){
    const q=r.prism===null?'—':fmt(500+r.prism/1000,6)+' m'
    if(text('.tie-readout strong')[0]!==q)return 'distancia'
  }
  if(n===42){
    const coords=points(page.nodes('.tie-gnss-diagram circle')).slice(2)
    if(!same(text('.tie-enu dd'),[r.e,r.n,r.u].map(mm)))return 'lectura ENU'
    if(r.gnss===null)return coords.length?'vector sin lectura':null
    const scale=56/Math.max(1,Math.abs(r.e),Math.abs(r.n),Math.abs(r.gnss))
    if(coords.length!==2||!coords.every(([px,py],i)=>near((px-140)/scale,i?r.gnss*3/5:r.e)&&
      near((82-py)/scale,i?r.gnss*4/5:r.n)))return 'vector y proyección'
  }
  if(n===43){
    const weights=r.fused===null?[null,null]:r.gnss===null?[100,0]:r.prism===null?[0,100]:[2500/29,400/29]
    if(!same(text('.tie-weights b'),weights.map(v=>v===null?'—':fmt(v,1)+' %'))||
      !same(text('.tie-weights span'),[r.prism,r.gnss].map(v=>v===null?'Sin lectura':mm(v)))||
      page.nodes('.tie-check [data-flag]')[0]?.dataset.flag!==String(r.flag))return 'pesos o criterio'
  }
  return null
}
function exportRows(rows,speed,mode,n){
  return rows.map(r=>({...r,seed:25,speed,mode,cut_h:rows.at(-1).time,sigma_mm:.5}))
}
async function panels(){
  const {TieView}=load('TieView.tsx')
  for(let n=40;n<=Math.min(43,stage);n++){
    const page=dom.mount(TieView,{stage:n})
    const hours=page.nodes('#tie-time option').map(el=>+el.value)
    const errors={csv:[],details:[],chart:[]}
    let tests=0,total=0
    for(const speed of speeds)for(const mode of modes){
      const expected=model(25,speed,mode)
      page.change(1,speed)
      page.change(2,mode)
      for(const cut of hours){
        page.change(0,cut)
        const rows=expected.filter(r=>r.time<=cut)
        const csv=await page.csv()
        const expectedRows=exportRows(rows,speed,mode,n)
        const checks={csv:compareRows(csv,expectedRows,true),details:details(page,n,rows.at(-1)),chart:chart(page,n,rows,mode)}
        for(const [k,diff] of Object.entries(checks))if(diff)errors[k].push({speed,mode,cut,diff})
        tests++
        total+=csv.length
      }
    }
    for(const [key,label] of Object.entries({csv:'CSV al corte y evidencia de ausencias',details:'Indicadores y esquema',chart:'Proyección inversa del SVG, tiempos y cortes'})){
      const issues=errors[key]
      check(n+' · '+label,tests>=54&&!issues.length,{tests,...(key==='csv'?{total}:{}),failures:issues.length,sample:issues.slice(0,1)})
    }
    dom.cleanup()
  }
}
await panels()
dom.close()
if(process.argv[4]){
  const loadCSV=name=>{
    const path=resolve(process.argv[4],name+'.csv')
    console.log(name+'.csv',sha(path))
    return parseCSV(readFileSync(path,'utf8'))
  }
  for(const [j,name] of ['Testigos40','Prisma41','GNSS42','Fusion43'].entries()){
    if(stage<j+40)break
    const rows=loadCSV(name)
    const diff=compareRows(rows,exportRows(model(),.5,'full',j+40),true)
    check(name+' · Descarga de navegador',!diff,{n:rows.length,diff})
  }
  if(stage===44)for(const sigma of [.5,1]){
    const name='multisensor-'+(sigma*10)
    const rows=loadCSV(name)
    const diff=compareRows(rows,controls(sigma),true)
    check(name+' · Descarga de navegador',!diff,{n:rows.length,diff})
  }
}
console.log({stage,passed,failed,maxAbs:largest})
process.exitCode=failed?1:0
