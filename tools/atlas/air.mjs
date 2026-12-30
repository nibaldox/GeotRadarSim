// ATLAS. Desde la raíz del repositorio: node ruta/validar.mjs frontend [últimoSprint]
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {isDeepStrictEqual as equal} from 'node:util'
const base=resolve(process.argv[2]??'.')
const dir=resolve(base,'src/geolab')
const require=createRequire(resolve(base,'package.json'))
const {buildSync}=require('esbuild')
const latest=29
const stage=Number(process.argv[3]??latest)
if(!Number.isInteger(stage)||stage<25||stage>latest)throw RangeError('Sprint fuera de alcance')
const near=(x,y,tol=1e-8)=>Number.isFinite(x)&&Math.abs(x-y)<=tol*(1+Math.abs(y))
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length
const rms=a=>Math.sqrt(mean(a.map(x=>x*x)))
const maxAbs=a=>Math.max(...a.map(Math.abs))
let passed=0, failed=0
function check(name,ok,evidence=''){
  if(ok)passed++
  else failed++
  console.log(ok?'OK':'FALLO',name,typeof evidence==='string'?evidence:JSON.stringify(evidence))
}
function load(...paths){
  const modules=paths.map(path=>{
    const sha=createHash('sha256').update(readFileSync(resolve(dir,path))).digest('hex')
    console.log(path,sha.slice(0,12))
    return 'export * from "./'+path+'"'
  })
  const {outputFiles}=buildSync({
    stdin:{contents:modules.join('\n'),loader:'ts',resolveDir:dir},platform:'node',
    define:{'import.meta.url':JSON.stringify('http://localhost/geolab/module.tsx')},write:false,format:'cjs',bundle:true,packages:'external',jsx:'automatic',loader:{'.css':'empty'},
  })
  const module={exports:{}}
  new Function('module','exports','require',outputFiles[0].text)(module,module.exports,require)
  return module.exports
}
// Oráculo de posición. Integra v(t) por cuadratura de Gauss-Legendre sobre
// intervalos de 5 min. No utiliza la función integrada de producción.
function synthetic(T,p,cut,gain=-18,offset=0){
  const nodes=[0,.5384693101056831,-.5384693101056831,.906179845938664,-.906179845938664]
  const weights=[.5688888888888889,.4786286704993665,.4786286704993665,.2369268850561891,.2369268850561891]
  const v=t=>gain/T*(1-t/T)**(-p)
  let los=offset
  return Array.from({length:Math.round(cut*12)+1},(_,i)=>{
    if(i)for(let j=0;j<5;j++)los+=v((2*i-1+nodes[j])/24)*weights[j]/24
    return Object.freeze({time:i/12,los})
  })
}
function setupDom(){
  const {JSDOM}=require('jsdom')
  const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'http://localhost'})
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,Node:dom.window.Node})
  const {createElement}=require('react')
  const {render,cleanup,fireEvent}=require('@testing-library/react')
  function mount(View,props){
    const files=[]
    const save=(name,blob)=>files.push({name,blob})
    const page=render(createElement(View,{...props,save}))
    const query=css=>[...page.container.querySelectorAll(css)]
    async function csv(){
      const button=query('button').find(b=>/csv/i.test(b.textContent))
      if(!button)throw Error('No se encuentra el botón CSV')
      fireEvent.click(button)
      const text=await files.at(-1).blob.text()
      const [keys,...rows]=text.trim().split(/\r?\n/).map(row=>row.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s=>s.replace(/^"|"$/g,'').replace(/""/g,'"')))
      return rows.map(row=>Object.fromEntries(keys.map((k,i)=>[k,row[i]])))
    }
    return {...page,query,csv,fireEvent}
  }
  return {mount,cleanup,close:()=>dom.window.close()}
}
// Oráculo estadístico. La covarianza se estima entre realizaciones en puntos
// físicos fijos. No hace falta conocer la construcción espectral usada.
function fieldTests(makeAir){
  const n=32768, sigma=1.375, L=173, tau=2.125
  const points=[
    [0,0,0],[L/2,0,0],[0,L,0],[-L*.6,L*.8,0],[0,0,tau],[L,0,tau],
    [2*L,0,0],[0,0,4*tau],[548,-276,13.25],[548+L,-276,13.25],[548,-276,13.25+tau]
  ]
  const maxMean=.03, maxCov=.04
  console.log('Campo · banco fijado',JSON.stringify({n,sigma,L,tau,maxMean,maxCov,points}))
  const avg=points.map(()=>0), prod=points.map(()=>points.map(()=>0))
  const values=new Set(), tangents=[[],[],[]], h=1e-4
  for(let i=0;i<n;i++){
    const seed=i<n/2?i:(Math.imul(i,0x9e3779b1)>>>0)
    const sample=makeAir(seed,sigma,L,tau)
    const z=points.map(pt=>sample(...pt)/sigma)
    values.add(z[0])
    for(let axis=0;axis<3;axis++){
      const dt=axis===2?h*tau:h*L
      const plus=points[8].slice(), minus=plus.slice()
      plus[axis]+=dt
      minus[axis]-=dt
      tangents[axis].push((sample(...plus)-sample(...minus))/(2*h*sigma))
    }
    for(const [k,v] of z.entries()){
      avg[k]+=v/n
      for(let j=0;j<=k;j++)prod[k][j]+=v*z[j]/n
    }
  }
  const C=(k,j)=>prod[k][j]-avg[k]*avg[j]
  const covariance=(a,b)=>Math.exp(-.5*(((a[0]-b[0])/L)**2+((a[1]-b[1])/L)**2+((a[2]-b[2])/tau)**2))
  const diag=avg.map((_,k)=>C(k,k)), pairs=[]
  for(let k=1;k<points.length;k++)for(let j=0;j<k;j++){
    const expected=covariance(points[k],points[j])
    pairs.push({k,j,expected,observed:C(k,j),error:C(k,j)-expected})
  }
  check('Realizaciones distintas y medias normalizadas',values.size===n&&maxAbs(avg)<maxMean,{unique:values.size,maxAbsMean:maxAbs(avg)})
  check('Varianza normalizada en 11 puntos',maxAbs(diag.map(x=>x-1))<maxCov,{min:Math.min(...diag),max:Math.max(...diag)})
  for(const [k,j] of [[1,0],[2,0],[3,0],[4,0],[5,0],[6,0],[7,0],[9,8],[10,8]]){
    const pair=pairs.find(p=>p.k===k&&p.j===j)
    check('Covarianza / σ² · puntos '+j+' y '+k,Math.abs(pair.error)<maxCov,pair)
  }
  const worst=pairs.sort((a,b)=>Math.abs(b.error)-Math.abs(a.error))[0]
  check('Covarianza / σ² en los 55 pares',Math.abs(worst.error)<maxCov,worst)
  const gradient=tangents.map(arr=>rms(arr)**2)
  check('Pendientes espaciales y temporales normalizadas',gradient.every(g=>Math.abs(g-1)<maxCov),gradient)
  const invalid=[[-1,1,1,1],[.5,1,1,1],[0,-1,1,1],[0,1,0,1],[0,1,1,0],[0,1,1,Infinity],[0,NaN,1,1]]
  check('Rechazo de configuraciones inválidas',invalid.every(params=>{
    try { makeAir(...params);return false }catch(e){ return e instanceof RangeError }
  }))
  const field=makeAir(18,sigma,L,tau), other=makeAir(18,sigma,L,tau)
  const zero=makeAir(18,0,L,tau), scaled=makeAir(18,2*sigma,3*L,4*tau)
  const first=points.map(p=>field(...p))
  check('Muestreo independiente del orden y el futuro',equal(first,points.toReversed().map(p=>other(...p)).reverse())&&
    equal(first,points.map(p=>field(...p))))
  check('σ nula y reescalamiento conjunto de mm, m y h',points.every(([x,y,t],i)=>
    zero(x,y,t)===0&&near(scaled(3*x,3*y,4*t),2*first[i])))
}
async function test25(dom){
  const {makeAir}=load('airField.ts')
  fieldTests(makeAir)
  await ui25(dom,makeAir)
}
const changeInput=(page,target,value)=>page.fireEvent.change(target,{target:{value:String(value)}})
const getAttr=(el,name)=>Number(el.getAttribute(name))
const format=(n,d=2)=>n.toFixed(d).replace('.',',')
async function ui25({mount,cleanup},makeAir){
  const {AirView}=load('AirView.tsx')
  const page=mount(AirView,{})
  const {query}=page
  const [time,east,north]=query('input[type=range]')
  const colors=['#29499b','#2478bc','#349fc5','#54bec9','#9bdbd3','#e6e9dc','#f6d39e','#f5aa65','#ed794a','#d94843','#a52544']
  for(const [seed,sigma,L,tau,t] of [[25,.5,60,4,20],[25,.5,60,4,0],[105,.15,240,1,11],[61,0,20,2,9]]){
    for(const [i,n] of [seed,sigma,L,tau].entries())changeInput(page,query('.air-settings select')[i],n)
    changeInput(page,time,t)
    const f=makeAir(seed,sigma,L,tau), rows=await page.csv(), rects=query('.air-map rect')
    const expected=Array.from({length:1025},(_,k)=>{
      const x=k%41*10,y=240-Math.floor(k/41)*10
      return {x,y,value:f(x,y,t)}
    })
    check('CSV del mapa 41 × 25 · semilla '+seed+', t = '+t,rows.length===1025&&expected.every(({x,y,value},k)=>{
      const r=rows[k]
      return +r.x_m===x&&+r.y_m===y&&+r.time_h===t&&+r.seed===seed&&+r.sigma_mm===sigma&&
        +r.length_m===L&&+r.tau_h===tau&&+r.air_mm===value&&r.air_mm!==''
    }))
    check('Mapa · signo, color y orientación · semilla '+seed+', t = '+t,rects.length===1025&&
      expected.every(({x,y,value},k)=>{
        const r=rects[k],q=sigma===0?0:value/sigma
        const index=[-2.25,-1.75,-1.25,-.75,-.25,.25,.75,1.25,1.75,2.25].filter(a=>a<=q).length
        return getAttr(r,'x')===x&&getAttr(r,'y')===240-y&&r.getAttribute('fill')===colors[index]
      }))
    let aligned=true
    for(const [x,y] of [[0,240],[230,110],[400,0]]){
      changeInput(page,east,x/10);changeInput(page,north,y/10)
      const [marker]=query('.air-map circle')
      aligned&&=getAttr(marker,'cx')===x+5&&getAttr(marker,'cy')===245-y&&query('h2')[0].textContent===format(f(x,y,t),3)+' mm'
    }
    check('Selección de tres nodos y lectura en mm · semilla '+seed+', t = '+t,aligned&&
      !/NaN|Infinity/.test(page.container.innerHTML))
  }
  cleanup()
}
// Los dos extremos de la región de mínimos de la suma de desviaciones
// absolutas se determinan contando rangos. No se ordenan las observaciones.
function middle(values){
  const centers=values.filter(x=>values.filter(y=>y<x).length<=values.length/2&&values.filter(y=>y>x).length<=values.length/2)
  return .5*Math.min(...centers)+.5*Math.max(...centers)
}
function refOracle(target,refs){
  return target.map(({time,los},i)=>{
    const finite=refs.map(r=>r[i].los).filter(Number.isFinite)
    const n=finite.length, air=n<3?null:middle(finite)
    const mad=air===null?null:middle(finite.map(x=>Math.abs(x-air)))
    return {time,n,air,mad,los:air===null||!Number.isFinite(los)?null:los-air}
  })
}
const frozen=rows=>Object.freeze(rows.map(row=>Object.freeze({...row})))
const nullable=(x,y)=>y===null?x===null:x!==null&&near(x,y)
const reject=fn=>{try{fn();return false}catch(e){return e instanceof RangeError}}
function compensateTests(compensate){
  const tuple=[null,-3,0,2,11,NaN,Infinity]
  const n=tuple.length**5
  const target=frozen(Array.from({length:n},(_,j)=>({time:j/12,los:[null,0,1,-1,NaN,Infinity][j%6]})))
  const refs=Object.freeze(Array.from({length:5},(_,k)=>frozen(target.map(({time},i)=>({
    time,los:tuple[Math.floor(i/(tuple.length**k))%tuple.length]
  })))))
  const expected=refOracle(target,refs), actual=compensate(target,refs)
  for(let count=0;count<=5;count++){
    let total=0, errors=0, empty=0
    for(const [j,r] of expected.entries()){
      if(r.n!==count)continue
      total++
      if(r.los===null)empty++
      const a=actual[j]
      if(!a||!['time','n','air','mad','los'].every(k=>a[k]===r[k]))errors++
    }
    check('Mediana, MAD, signo y ausencias · '+count+' referencias finitas',total>0&&errors===0,{total,empty,errors})
  }
  check('Sin referencias no se inventa una corrección',equal(compensate(target.slice(0,11),[]),refOracle(target.slice(0,11),[])))
  check('Permutación de referencias y recorte temporal',equal(compensate(target,refs.toReversed()),actual)&&
    [1,10,456,16401].every(n=>equal(compensate(target.slice(0,n),refs.map(r=>r.slice(0,n))),actual.slice(0,n))))
  const series=synthetic(24,.8,20)
  const drift=t=>12*(t/20)**2-.5*Math.cos(1.21*t)+3
  const contaminated=series.map(({time,los})=>({time,los:los+drift(time)}))
  const controls=[0,1,-1,4,-4].map(b=>series.map(({time})=>({time,los:drift(time)+b})))
  const clean=compensate(contaminated,controls)
  check('Retiro de señal común no lineal en una serie de aproximación',
    clean.every((r,i)=>near(r.los,series[i].los)&&near(r.mad,1)),{errorMm:maxAbs(clean.map((r,i)=>r.los-series[i].los))})
  const poison=series.map(({time})=>({time,los:1e6*(time+1)}))
  for(const k of [1,2,3]){
    const healthy=Array(5-k).fill(controls[0]), bad=Array(k).fill(poison)
    const out=compensate(contaminated,[...bad,...healthy])
    const delta=maxAbs(out.map((r,i)=>r.los-series[i].los))
    check('Referencias sesgadas en bloque · '+k+'/5',out.every((r,i)=>r.mad===0&&near(r.air,k<3?drift(r.time):poison[i].los)),
      {maxErrorMm:delta,MADmax:maxAbs(out.map(r=>r.mad))})
  }
  check('Rechazo de tiempos con desfase, faltantes, duplicados y desorden',
    [()=>compensate(target,[target.slice(1)]),()=>compensate(target,[target.map(r=>({...r,time:r.time+1e-5}))]),
      ()=>compensate(target.toReversed(),[]),()=>compensate([target[0],target[0]],[]),()=>compensate([{time:NaN,los:1}],[])].every(reject))
}
async function test26(dom){
  const {compensate}=load('compensate.ts')
  compensateTests(compensate)
  await ui26(dom)
}
const defaultScene={seed:25,sigma:.5,length:60,tau:4,time:20}
function referenceScene(makeAir,cfg=defaultScene,drift=8,progressive=false,mask=31,bad=false,gap=[]){
  const field=makeAir(cfg.seed,cfg.sigma,cfg.length,cfg.tau)
  const ideal=synthetic(24,1,Math.floor(12*cfg.time)/12,18)
  const truth=ideal.map(r=>progressive?r.los:.65*r.time)
  const channel=(x,y,velocity)=>ideal.map(({time},i)=>({
    time,los:velocity===null&&time>=gap[0]&&time<gap[1]?null:
      (velocity===null?truth[i]:time*velocity)+field(x,y,time)+time*time*drift/400
  }))
  const target=channel(200,120,null)
  const refs=[[180,120],[220,120],[200,140],[200,100],[220,140]].map(([x,y],i)=>channel(x,y,bad&&i===0?.5:0))
  const corrected=refOracle(target,refs.filter((_,i)=>mask&(2**i)))
  return {target,refs,truth,corrected}
}
const csvNum=(c,v)=>v===null?c==='':c!==''&&near(Number(c),v)
function linesOK(page,series){
  const lines=page.query('svg path[fill=none]')
  const all=series.flat().map(r=>r.los).filter(Number.isFinite)
  const min=Math.min(0,...all),max=Math.max(1,...all),end=Math.max(1,...series.flat().map(r=>r.time))
  return series.every((data,i)=>{
    const points=lines[i]?.getAttribute('d').trim().split(/\s+/).filter(Boolean)??[]
    let count=0
    for(const [j,row] of data.entries()){
      if(row.los===null)continue
      const p=points[count++]
      if(p?.[0]!==(!j||data[j-1].los===null?'M':'L'))return false
      const [x,y]=p.slice(1).split(',').map(Number)
      if(!near((x-54)*end/620,row.time)||!near(min+(145-y)*(max-min)/125,row.los))return false
    }
    return count===points.length
  })
}
async function ui26({mount,cleanup}){
  const {ReferenceView,makeAir,scene}=load('ReferenceView.tsx','airField.ts','airScene.ts')
  const previous=scene({...defaultScene,time:8})
  const prefix=scene({...defaultScene,time:8.08})
  check('Corte entre muestras sin acceso futuro',equal(previous,prefix)&&prefix.target.at(-1).time===8)
  for(const [cfg,mask,bad] of [[defaultScene,31,false],[defaultScene,31,true],[defaultScene,15,true],
      [{...defaultScene,sigma:0,time:12},7,true],[defaultScene,3,false]]){
    const page=mount(ReferenceView,cfg)
    const boxes=page.query('input[type=checkbox]')
    for(let k=0;k<5;k++)if(!(mask&(2**k)))page.fireEvent.click(boxes[k])
    if(bad)page.fireEvent.click(boxes[5])
    const {target,refs,truth,corrected}=referenceScene(makeAir,cfg,8,false,mask,bad)
    const title=' · máscara '+mask+' · R1 móvil '+bad
    const csv=await page.csv()
    check('Reloj, coordenadas, objetivo, R1–R5, mediana, MAD y corrección CSV'+title,
      csv.length===target.length&&csv.every((r,i)=>{
        const o=corrected[i]
        return +r.seed===cfg.seed&&+r.sigma_mm===cfg.sigma&&+r.length_m===cfg.length&&+r.tau_h===cfg.tau&&+r.mask===mask&&r.contaminated===String(bad)&&+r.n===o.n&&+r.time_h===o.time&&
          csvNum(r.true_mm,truth[i])&&csvNum(r.raw_mm,target[i].los)&&csvNum(r.corrected_mm,o.los)&&
          csvNum(r.air_mm,o.air)&&csvNum(r.mad_mm,o.mad)&&refs.every((a,j)=>csvNum(r['R'+(j+1)+'_mm'],a[i].los))
      }))
    const rmse=s=>rms(s.map((r,i)=>r.los-truth[i]))
    const valid=corrected[0].los!==null
    const data=page.container.textContent
    check('Curvas, escalas y RMSE'+title,
      linesOK(page,[target,corrected.map(r=>({...r,los:r.air})),corrected])&&
      data.includes('Bruta '+format(rmse(target),3)+' mm')&&
      data.includes('Corregida '+(valid?format(rmse(corrected),3)+' mm':'—'))&&
      (valid||data.includes('Sin corrección')),{raw:rmse(target),after:valid?rmse(corrected):null})
    cleanup()
  }
}
function signals(rows){return rows.map(({time,los})=>Object.freeze({time,los}))}
async function test27({mount,cleanup}){
  const {discriminate,DriftView,selectModel,scene}=load('discriminate.ts','DriftView.tsx','modelChoice.ts','airScene.ts')
  const accelerating=synthetic(24,1,20,18)
  const control=frozen(accelerating.map(({time})=>({time,los:5-.5*time})))
  for(const [input,output,status] of [[control,control,'none'],[accelerating,control,'common'],
    [control,accelerating,'emerges'],[accelerating,accelerating,'persists']]){
    const d=discriminate(input,output)
    const agrees=(v,rows)=>rows===control?v===null:v!==null&&Math.abs(v-24)*60<.5
    check('Tabla de decisión · '+status,d.outcome===status&&agrees(d.original,input)&&agrees(d.adjusted,output),d)
  }
  const gaps=[0,123,240].flatMap(k=>[null,NaN,Infinity].map(los=>accelerating.map((r,i)=>i===k?{...r,los}:r)))
  check('Ausencias en cualquiera de los dos canales',gaps.every(series=>
    discriminate(series,accelerating).outcome==='insufficient'&&discriminate(accelerating,series).outcome==='insufficient'))
  const short=accelerating.slice(0,12), skipped=accelerating.filter((_,i)=>i!==17)
  check('Longitud insuficiente, huecos implícitos y desfases',
    discriminate(short,short).outcome==='insufficient'&&discriminate(skipped,skipped).outcome==='insufficient'&&
    reject(()=>discriminate(skipped,accelerating))&&reject(()=>discriminate(accelerating.slice(1),accelerating.slice(0,-1))))
  const labels={insufficient:'insuficientes',common:'desaparece',emerges:'aparece solo',persists:'persiste',none:'Ninguna'}
  const at=x=>x===null?'Sin emisión':format(x)+' h'
  for(const cfg of [{...defaultScene,sigma:0},defaultScene,{...defaultScene,time:0}]){
    const page=mount(DriftView,cfg)
    const stats=[]
    let seriesOK=true
    for(const progressive of [false,true])for(const drift of [-8,0,4,8,12]){
      changeInput(page,page.query('select')[0],+progressive)
      changeInput(page,page.query('select')[1],drift)
      const {target,corrected}=scene(cfg,drift,progressive)
      const [raw,adjusted]=[target,corrected].map(r=>selectModel(signals(r)).fit?.failureH??null)
      const expected=cfg.time===0?'insufficient':(['none','emerges','common','persists'][2*Number(raw!==null)+Number(adjusted!==null)])
      const k=page.query('.vv-kpis b').map(el=>el.textContent)
      const [r]=await page.csv()
      const ok=+r.cut_h===cfg.time&&+r.drift20_mm===drift&&+r.seed===cfg.seed&&+r.sigma_mm===cfg.sigma&&
        +r.tau_h===cfg.tau&&+r.length_m===cfg.length&&csvNum(r.raw_h,raw)&&csvNum(r.adjusted_h,adjusted)&&r.outcome===expected&&
        csvNum(r.reference_h,progressive?24:null)&&k[0]===at(raw)&&k[1]===at(adjusted)&&
        k[2]===format(corrected.at(-1).air)+' mm'&&k[3]===format(corrected.at(-1).mad,3)+' mm'&&
        page.query('[role=status]')[0].textContent.includes(labels[expected])&&
        linesOK(page,[target,corrected.map(r=>({...r,los:r.air})),corrected])
      seriesOK&&=ok
      stats.push({progressive,drift,raw,adjusted,expected,ok})
    }
    check('Selector sin verdad, diagnósticos, SVG y CSV · σ = '+cfg.sigma+', corte '+cfg.time,seriesOK,stats)
    if(!cfg.sigma)check('Control y falla ideales tras retirar las cinco derivas',
      stats.every(r=>r.progressive?r.adjusted!==null&&Math.abs(60*(r.adjusted-24))<=.5:r.adjusted===null))
    cleanup()
  }
}
// Autómata hacia delante. Conserva el bloque de tiempos regulares más
// reciente ante cada nuevo dato y vacía su memoria cuando pierde una lectura.
function recoveryOracle(rows,selectModel){
  let active=[]
  for(const row of rows){
    if(!Number.isFinite(row.los)){active=[];continue}
    if(active.length&&Math.abs((row.time-active.at(-1).time)*12-1)>1.2e-7)active=[]
    active.push(row)
  }
  const samples=active.length,startH=active[0]?.time??null
  const spanH=samples?(samples-1)/12:0
  const failureH=spanH>=4?selectModel(signals(active)).fit?.failureH??null:null
  const state=!samples?'offline':spanH<4?'collecting':failureH===null?'rejected':
    samples===rows.length?'continuous':'recovered'
  return {samples,startH,spanH,state,failureH}
}
async function test28({mount,cleanup}){
  const {recover,RecoveryView,scene,selectModel}=load('recovery.ts','RecoveryView.tsx','airScene.ts','modelChoice.ts')
  const full=synthetic(24,1,20,18)
  const split=full.map(r=>r.time>=12&&r.time<14?{...r,los:null}:r)
  for(const [index,state,samples] of [[132,'continuous',133],[144,'offline',0],[167,'offline',0],[168,'collecting',1],
    [215,'collecting',48],[216,'recovered',49],[240,'recovered',73]]){
    const r=recover(split.slice(0,index+1))
    check('Frontera temporal · corte de '+index+' pasos de 5 min',r.samples===samples&&r.state===state&&
      (samples>=49?r.failureH!==null&&Math.abs(r.failureH-24)*60<.5:r.failureH===null),r)
  }
  const expected=recover(split)
  const adversarial=split.map(r=>r.time<12?{...r,los:1e5*Math.sin(9*r.time)}:r)
  check('Censura de todo el tramo previo y detección de hueco sin filas',
    equal(expected,recover(adversarial))&&equal(expected,recover(split.filter(r=>r.los!==null))))
  const extra=[...split,{time:20+1/12,los:NaN}]
  check('Reinicio y relojes fuera de dominio',recover(extra).state==='offline'&&recover([]).state==='offline'&&
    recover(split.map((r,i)=>i===235?{...r,los:Infinity}:r)).samples===5&&
    reject(()=>recover(split.toReversed()))&&reject(()=>recover([...split,split.at(-1)]))&&
    reject(()=>recover([{time:NaN,los:1}])))
  const labels={offline:'Sin lectura',collecting:'Reuniendo datos',recovered:'Reanudado',continuous:'Continuo',rejected:'Sin ajuste'}
  const cases=[[0,14,true],[11,14,true],[12,14,true],[13,14,true],[14,14,true],[17,14,true],[18,14,true],[20,14,true],
    [20,16,true],[20,18,true],[20,20,true],[20,13,false],[20,14,true,.5]]
  for(const [time,back,moving,sigma=0] of cases){
    const cfg={...defaultScene,sigma,time}
    const page=mount(RecoveryView,cfg)
    changeInput(page,page.query('select')[0],+moving);changeInput(page,page.query('select')[1],back)
    const {corrected}=scene(cfg,8,moving,31,false,[12,back])
    const forecast=recoveryOracle(corrected,selectModel)
    const {samples,spanH,startH,state,failureH}=forecast
    const active=corrected.map((r,i)=>i<corrected.length-samples?{...r,los:null}:r)
    const csv=await page.csv()
    const k=page.query('.vv-kpis b').map(el=>el.textContent)
    const region=page.query('.r28 i')[0],gap=page.query('.r28 span')[0]
    const match=k[0]===labels[state]&&k[1]===format(spanH)+' h'&&k[2]===String(samples)&&
      k[3]===(failureH===null?'Sin emisión':format(failureH)+' h')
    const bar=!samples?!region:region&&near(parseFloat(region.style.left),5*startH)&&near(parseFloat(region.style.width),5*spanH)
    const mask=csv.length===corrected.length&&csv.every((r,i)=>+r.time_h===corrected[i].time&&
      csvNum(r.corrected_mm,corrected[i].los)&&r.in_segment===String(active[i].los!==null)&&
      +r.cut_h===time&&+r.return_h===back&&csvNum(r.estimate_h,failureH)&&r.state===state&&
      csvNum(r.reference_h,moving?24:null)&&+r.seed===cfg.seed&&+r.sigma_mm===sigma&&+r.length_m===cfg.length&&+r.tau_h===cfg.tau)
    check('Tramos SVG, CSV y estado · corte '+time+' h, retorno '+back+' h, progresivo '+moving+', σ '+sigma,
      mask&&match&&bar&&parseFloat(gap.style.left)===60&&parseFloat(gap.style.width)===(back-12)*5&&
      parseFloat(page.query('.r28 b')[0].style.left)===5*time&&linesOK(page,[corrected,active]),forecast)
    cleanup()
  }
}
function workerHarness(file){
  const state={inputs:[],outputs:[]}
  globalThis.self={}
  load(file)
  globalThis.Worker=class {
    constructor(url){
      if(!url.pathname.endsWith('/'+file)) throw Error('Worker no previsto')
    }
    postMessage(data){
      state.inputs.push(data)
      self.postMessage=result=>{
        state.outputs.push(result)
        this.onmessage({data:result})
      }
      self.onmessage({data})
    }
    terminate(){}
  }
  return state
}
// Huellas de la proyección de los archivos originales validacion-500.csv y
// validacion-1000.csv preservados en el Sprint 24. Se eliminan las comillas y
// se serializa JSON.stringify de las listas de campos de texto, sin cabecera,
// columnas 1 a 10 y 12 (orden original). No se ejecuta el motor del 24 para
// producir el patrón contra el que se verifica el lote del 29.
const sprint24csv={500:'1bd5e193662678199695576af634ae2a9cf31e17481d33c4f48518fbac9d9a08',
  1000:'bf0530583872c532dc71f8583c0bff4788af06786698ed677b2c59e09771e0ce'}
function pairedSummary(rows){
  const controls=rows.filter(r=>r.group==='control')
  const failures=rows.filter(r=>r.group!=='control')
  const gaps=rows.filter(r=>r.group==='interruption')
  const diff=(list,key)=>list.filter(r=>Number.isFinite(r[key])).map(r=>(r[key]-r.truth)*60)
  const common=failures.filter(r=>Number.isFinite(r.raw)&&Number.isFinite(r.final))
  const mae=errors=>errors.length?mean(errors.map(Math.abs)):null
  const count=(a,key)=>a.filter(r=>Number.isFinite(r[key])).length
  const result={controls:controls.length,failures:failures.length,gaps:gaps.length,resumed:count(gaps,'final'),
    shared:common.length,lost:count(failures,'raw')-common.length,gained:count(failures,'final')-common.length}
  for(const k of ['raw','final']){
    const e=diff(failures,k), matched=diff(common,k)
    result[k]={fp:count(controls,k),emitted:e.length,mae:mae(e),late:e.filter(x=>x>1).length}
    result[k+'Error']=mae(matched)
    result[k+'Balance']={bias:e.length?mean(e):null,lateShared:matched.filter(t=>t>1).length}
  }
  return result
}
function closeObject(actual,expected){
  return Object.keys(expected).every(k=>expected[k]&&typeof expected[k]==='object'?closeObject(actual[k],expected[k]):
    Number.isFinite(expected[k])?Number.isInteger(expected[k])?actual[k]===expected[k]:near(actual[k],expected[k]):actual[k]===expected[k])
}
function auditStats(rows,cohort,pairStats,page){
  const subset=rows.filter(r=>r.cohort===cohort)
  const totals=pairedSummary(subset)
  const {rawBalance,finalBalance,...metrics}=totals
  const {raw,final,shared,gaps,failures,controls,lost,gained,rawError,finalError}=metrics
  const title=cohort+' · '+subset.length
  check('Conteos y errores pareados · '+title,closeObject(pairStats(rows,cohort),metrics)&&
    controls*5===subset.length&&gaps===controls&&metrics.resumed===0&&
    subset.every(r=>r.final===r.corrected&&(!Number.isFinite(r.final)||r.final>20)),totals)
  if(subset.length===1000){
    for(const name of ['ideal','noise','perturbation','interruption','control']){
      const group=subset.filter(r=>r.group===name)
      const {rawBalance,finalBalance,...expected}=pairedSummary(group)
      check('Desglose independiente · '+cohort+' · '+name,group.length===200&&
        closeObject(pairStats(group,cohort),expected),{...expected,rawBalance,finalBalance})
    }
    const strata=[-1,0,1].map(sign=>{
      const controls=subset.filter(r=>r.group==='control'&&Math.sign(r.drift??0)===sign)
      return {sign,count:controls.length,raw:controls.filter(r=>r.raw!==null).length,final:controls.filter(r=>r.final!==null).length}
    })
    check('Controles por signo · '+cohort,strata.reduce((n,r)=>n+r.count,0)===controls&&
      strata.reduce((n,r)=>n+r.raw,0)===raw.fp&&strata.reduce((n,r)=>n+r.final,0)===final.fp,strata)
  }
  const text=page.container.textContent
  const detail=page.query('.breakdown29')[0].textContent
  check('Desglose visible de MAE por grupo y tardíos · '+title,
    ['ideal','noise','perturbation'].every(g=>{
      const c=pairedSummary(subset.filter(r=>r.group===g))
      return detail.includes(c.shared+' casos · '+format(c.rawError)+' → '+format(c.finalError)+' min')
    })&&detail.includes(raw.late+'/'+raw.emitted+' → '+final.late+'/'+final.emitted))
  const counts=page.query('.pair29 strong').map(el=>el.textContent)
  const bars=page.query('.pair29 i').map(el=>parseFloat(el.style.width))
  const kpis=page.query('.vv-kpis b').map(el=>el.textContent)
  check('Barras, denominadores y MAE común en pantalla · '+title,
    counts[0]===raw.fp+' → '+final.fp+' / '+controls&&counts[1]===raw.emitted+' → '+final.emitted+' / '+failures&&
    [raw.fp/controls,final.fp/controls,raw.emitted/failures,final.emitted/failures].every((v,i)=>near(bars[i],v*100,1e-5))&&
    kpis[0]===String(lost)&&kpis[1]===String(gained)&&kpis[2]===failures-final.emitted+' / '+failures&&
    kpis[3]===metrics.resumed+' / '+gaps&&text.includes('ambos métodos · '+shared)&&
    text.includes(format(rawError,1)+' → '+format(finalError,1)+' min'))
}
async function test29({mount,cleanup}){
  const {StressView,pairStats}=load('StressView.tsx','pairStats.ts','paired.ts')
  const {AirView}=load('AirView.tsx')
  const tabs=mount(AirView,{})
  tabs.fireEvent.click(tabs.query('.air-nav button')[3])
  changeInput(tabs,tabs.query('.air-clock input')[0],17)
  check('Contador de espera en la vista integrada',tabs.container.textContent.includes('37/49 lecturas')&&
    tabs.container.textContent.includes('Faltan 1,00 h'))
  changeInput(tabs,tabs.query('.air-clock input')[0],12)
  check('Ausencia al corte en la vista integrada',tabs.container.textContent.includes('Sin dato al corte'))
  tabs.fireEvent.click(tabs.query('.air-nav button')[4])
  check('La validación usa un corte propio de 20 h',!tabs.query('.air-clock').length&&
    !tabs.query('.air-settings').length&&tabs.container.textContent.includes('Corte de 20 h'))
  cleanup()
  const worker=workerHarness('pairs.worker.ts')
  const page=mount(StressView,{})
  for(const count of [1000,500]){
    changeInput(page,page.query('select')[0],count)
    check('Sin descarga antes de ejecutar · '+count,page.query('button').find(b=>/csv/i.test(b.textContent)).disabled)
    page.fireEvent.click(page.query('button').find(b=>/Ejecutar/.test(b.textContent)))
    const rows=worker.outputs.at(-1),csv=await page.csv()
    const base=rows.filter(r=>r.cohort==='baseline'), spatial=rows.filter(r=>r.cohort==='spatial')
    check('Worker y emparejamiento uno a uno · '+count,
      equal(worker.inputs.at(-1),{seed:24,count})&&base.length===count&&spatial.length===count&&
      new Set(base.map(r=>r.id)).size===count&&new Set(base.map(r=>r.seed)).size===count&&new Set(base.map(r=>r.airSeed)).size===count&&
      base.every((b,i)=>equal(b.parameters,spatial[i].parameters)&&
        ['seed','id','airSeed','group','drift','driftMagnitude','driftSign','truth'].every(k=>b[k]===spatial[i][k])&&
        b.driftMagnitude===(b.drift===null?null:Math.abs(b.drift))&&b.driftSign===(b.drift===null?null:Math.sign(b.drift))))
    check('CSV conservando vacíos y parámetros · '+count,csv.length===2*count&&csv.every((r,i)=>{
      const {parameters,...data}=rows[i]
      return Object.keys(data).every(k=>r[k]===String(data[k]??''))&&+r.runSeed===24&&+r.cutH===20&&
        +r.fieldSigma===(r.cohort==='baseline'?0:.5)&&+r.scaleM===60&&+r.tauH===4&&
        ['p','amplitude','noiseSigma','interruptionH','lastObservationH'].every(k=>r[k]===String(parameters[k]??''))
    }))
    const projection=csv.filter(r=>r.cohort==='baseline').map(r=>[
      r.id,r.seed,r.group,r.truth,r.p,r.amplitude,r.noiseSigma,r.lastObservationH,r.interruptionH,r.drift,r.raw])
    const digest=createHash('sha256').update(JSON.stringify(projection)).digest('hex')
    check('Identidad con el CSV original del Sprint 24 · '+count,digest===sprint24csv[count],digest)
    for(const [i,name] of ['baseline','spatial'].entries()){
      page.fireEvent.click(page.query('.air-nav button')[i])
      auditStats(rows,name,pairStats,page)
    }
    if(count===500)check('Banco corto idéntico al prefijo de ambos ensayos',equal(rows,worker.outputs[0].slice(0,1000)))
    else replay29(base,spatial)
  }
  cleanup()
}

// Reproducción de la secuencia uniforme de las referencias mediante aritmética
// modular de enteros largos. La covarianza del campo se ensaya en test25.
function streamKey(x){
  const mod=z=>z&0xffffffffn
  let y=mod(BigInt(x))
  y=mod((y^(y>>16n))*0x85ebca6bn)
  y=mod((y^(y>>13n))*0xc2b2ae35n)
  return Number(y^(y>>16n))
}
function residual(seed,index){
  const mod=z=>z&0xffffffffn
  function u(j){
    const state=mod(BigInt(seed)+0x6d2b79f5n*BigInt(j+1))
    const a=mod((state^(state>>15n))*(state|1n))
    const b=a^mod(a+(a^(a>>7n))*(a|61n))
    return (Number(b^(b>>14n))+.5)/4294967296
  }
  return .05*Math.sqrt(-2*Math.log(u(index*2)))*Math.cos(2*Math.PI*u(index*2+1))
}
function replay29(base,spatial){
  const {selectModel,simulateIndependentCase,makeAir}=load('modelChoice.ts','calibration.ts','airField.ts')
  const root=streamKey(24^0xffac7109)
  const keys=new Set(base.map(r=>r.seed))
  let longest=0,returned=0,tests=0,diff=0,gapCount=0
  const noise=[]
  for(const [i,b] of base.entries()){
    const key=root+6*i
    for(let j=0;j<=5;j++)keys.add(streamKey(key+j))
    if(b.airSeed!==streamKey(key))diff++
    const {rows,parameters}=simulateIndependentCase(24,'stress',i,b.group,.05)
    if(!equal(parameters,b.parameters))diff++
    if(b.group==='interruption'){
      const {samples,failureH}=recoveryOracle(rows,selectModel)
      gapCount++
      if(samples)returned++
      longest=Math.max(longest,samples)
      if(samples>=49||failureH!==null||b.final!==null||spatial[i].final!==null)diff++
    }
    // 5 casos iniciales de cada bloque de 100, un ejemplo por familia.
    if(i%100>=5)continue
    const sites=[[180,120],[220,120],[200,140],[200,100],[220,140]]
    const signals=sites.map((_,j)=>rows.map(({time},k)=>{
      const z=residual(streamKey(key+j+1),k)
      noise.push(z)
      return {time,los:(b.drift??0)*(time/20)**2+z}
    }))
    for(const sample of [b,spatial[i]]){
      const air=makeAir(sample.airSeed,sample===b?0:.5,60,4)
      const overlay=(series,[x,y])=>series.map(({time,los})=>({time,los:los===null?null:los+air(x,y,time)}))
      const target=overlay(rows,[200,120])
      const corrected=refOracle(target,signals.map((s,j)=>overlay(s,sites[j])))
      const raw=selectModel(target).fit?.failureH??null, final=recoveryOracle(corrected,selectModel).failureH
      tests++
      if(raw!==sample.raw||final!==sample.final)diff++
    }
  }
  check('Separación de semillas objetivo, referencias y campo',keys.size===7000,{unique:keys.size})
  check('Disponibilidad tras la interrupción en ambas condiciones',gapCount===200&&returned===89&&longest<49,{gapCount,returned,longest})
  check('100 series reconstruidas y parámetros de 1.000 pares',tests===100&&diff===0&&Math.abs(mean(noise))<.001&&
    Math.abs(rms(noise)-.05)<.001,{tests,diff,noiseN:noise.length,noiseRms:rms(noise),noiseMean:mean(noise)})
}
const dom=setupDom()
if(stage>=25)await test25(dom)
if(stage>=26)await test26(dom)
if(stage>=27)await test27(dom)
if(stage>=28)await test28(dom)
if(stage>=29)await test29(dom)
dom.close()
console.log({stage,passed,failed})
process.exitCode=failed?1:0
