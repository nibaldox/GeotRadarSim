// ATLAS. Desde la raíz del repositorio: node ruta/validar.mjs frontend [últimoSprint]
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {isDeepStrictEqual as equal} from 'node:util'
const base=resolve(process.argv[2]??'frontend')
const dir=resolve(base,'src/geolab')
const require=createRequire(resolve(base,'package.json'))
const {buildSync}=require('esbuild')
const latest=34
const stage=Number(process.argv[3]??latest)
if(!Number.isInteger(stage)||stage<30||stage>latest)throw RangeError('Sprint fuera de alcance')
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
const changeInput=(page,target,value)=>page.fireEvent.change(target,{target:{value:String(value)}})
const format=(n,d=2)=>n.toFixed(d).replace('.',',')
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
// Oráculo hacia atrás. El factor 1/n de las energías se cancela. Las normas
// euclidianas mantienen por separado las contribuciones de cada instante.
function adaptOracle(target,refs){
  const base=refOracle(target,refs)
  return base.map((r,i)=>{
    if(r.air===null)return {...r,weight:null}
    const component=[],noise=[]
    for(let k=i;k>=0&&i-k<12&&base[k].air!==null;k--){
      component.push(base[k].air)
      noise.push(Math.max(0.05,base[k].mad*1.4826))
    }
    const S=Math.hypot(...component), N=Math.hypot(...noise)
    const weight=S===0?0:Math.max(0,(S-N)*(S+N)/(S*S))
    const los=Number.isFinite(target[i].los)?target[i].los-r.air*weight:null
    return {...r,los,weight}
  })
}
const series=(n,fn)=>frozen(Array.from({length:n},(_,k)=>({time:k/12,los:fn(k)})))
const matchRows=(actual,expected)=>actual.length===expected.length&&expected.every((r,i)=>
  Object.keys(r).every(k=>k==='n'||k==='time'?r[k]===actual[i][k]:nullable(actual[i][k],r[k])))
function auditAdapt(adaptAir){
  const target=series(31,i=>i===5?null:i===17?Infinity:1-i/10)
  for(const level of [0,-.05,.05,.1,-.1,3,-3]){
    const common=series(31,()=>level)
    const refs=[common,common,common]
    const actual=adaptAir(target,refs)
    const weight=Math.abs(level)<=.05?0:1-(.05/level)**2
    check('Piso, signo LOS y ausencias con mediana '+level+' mm',matchRows(actual,adaptOracle(target,refs))&&
      actual.every(r=>near(r.weight,weight)),{weight:actual.at(-1).weight})
  }
  const refs=[-2,-1,0,1,2].map((j,k)=>series(31,i=>{
    if(i===14&&k<3)return null
    if(i===24&&k===4)return NaN
    const bias=i===0||i===13?-1e3:Math.cos(1.5*i)
    return bias+(i%2?.02:.8)*j
  }))
  const actual=adaptAir(target,refs)
  check('Exclusión de la muestra 13 hacia atrás y reinicio tras dos referencias válidas',
    matchRows(actual,adaptOracle(target,refs))&&actual[14].weight===null&&actual[15].weight<.999,
    [11,12,13,14,15].map(i=>[i,actual[i].weight]))
  check('Causalidad en todos los cortes y permutación',equal(actual,adaptAir(target,refs.toReversed()))&&
    actual.every((_,i)=>equal(actual.slice(0,i+1),adaptAir(target.slice(0,i+1),refs.map(x=>x.slice(0,i+1))))))
  check('Componente común independiente del movimiento',adaptAir(series(31,()=>-1e4),refs).every(({weight},i)=>actual[i].weight===weight))
  check('Rechazo de tiempos duplicados, no finitos, desordenados o desalineados',
    [[target[0],target[0]],[{time:NaN,los:0}],target.toReversed()].every(r=>reject(()=>adaptAir(r,[])))&&
    reject(()=>adaptAir(target,[target.slice(1)]))&&reject(()=>adaptAir(target,[target.map(r=>({...r,time:r.time+.001}))])))
  const options=[null,0,-2,.04,.08,1,NaN]
  const length=options.length**5
  const synthetic=series(length,i=>i%11===0?null:Math.sin(.01*i))
  const candidates=Array.from({length:5},(_,j)=>series(length,i=>options[Math.floor(i/(7**j))%7]))
  const predicted=adaptAir(synthetic,candidates)
  const oracle=adaptOracle(synthetic,candidates)
  check('Todas las combinaciones del alfabeto de siete valores, cinco referencias',
    matchRows(predicted,oracle)&&predicted.every(r=>r.weight===null||r.weight>=0&&r.weight<=1),
    {rows:length,noWeight:oracle.filter(r=>r.weight===null).length,noLOS:oracle.filter(r=>r.los===null).length})
  const still=series(241,()=>0), moving=series(241,i=>i/24)
  for(const n of [2,3]){
    const refs=Array(n).fill(moving).concat(Array(5-n).fill(still))
    const final=adaptAir(still,refs).at(-1)
    check('Ensayo de sesgo colectivo · '+n+'/5',final.mad===0&&(n===2?final.los===0:final.los< -9.99),
      {los:final.los,weight:final.weight,mad:final.mad})
  }
}
async function test30(dom){
  const {adaptAir}=load('adaptAir.ts','compensate.ts')
  auditAdapt(adaptAir)
  const {AdaptiveAirView,makeAir}=load('AdaptiveAirView.tsx','airScene.ts','ReferenceView.tsx','airField.ts')
  for(const cfg of [defaultScene,{...defaultScene,sigma:0},{...defaultScene,time:0},
    {seed:512,sigma:1,length:20,tau:1,time:8}]){
    const page=dom.mount(AdaptiveAirView,cfg)
    const summary=[]
    for(const drift of [-8,0,4,8,12]){
      changeInput(page,page.query('select')[0],drift)
      const {target,refs,truth,corrected}=referenceScene(makeAir,cfg,drift)
      const adapted=adaptOracle(target,refs)
      const csv=await page.csv(), bars=page.query('.strip30 i')
      const errors=[target,corrected,adapted].map(data=>rms(data.map((r,i)=>r.los-truth[i])))
      const metrics=[format(100*adapted.at(-1).weight,1)+' %',...errors.map(x=>format(x,3)+' mm')]
      const ok=equal(metrics,page.query('.vv-kpis b').map(b=>b.textContent))&&linesOK(page,[target,corrected,adapted])&&
        csv.length===target.length&&bars.length===target.length&&csv.every((r,i)=>{
          const a=adapted[i]
          return csvNum(r.time_h,a.time)&&+r.seed===cfg.seed&&+r.sigma_mm===cfg.sigma&&+r.length_m===cfg.length&&
            +r.tau_h===cfg.tau&&csvNum(r.drift20_mm,drift)&&csvNum(r.raw_mm,target[i].los)&&
            csvNum(r.median_mm,a.air)&&csvNum(r.mad_mm,a.mad)&&csvNum(r.weight,a.weight)&&
            csvNum(r.fixed_mm,corrected[i].los)&&csvNum(r.adaptive_mm,a.los)&&csvNum(r.truth_mm,truth[i])&&
            near(parseFloat(bars[i].style.height),100*a.weight,1e-5)
        })
      summary.push({drift,ok,metrics})
    }
    check('Curvas SVG, pesos, RMSE y CSV · '+JSON.stringify(cfg),summary.every(row=>row.ok),summary)
    dom.cleanup()
  }
}
function signals(rows){return rows.map(({time,los})=>Object.freeze({time,los}))}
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
// Reconstrucción directa de los residuos en cada submatriz de 24 columnas.
function stableOracle(refs){
  const clock=refs[0]??[]
  const spatial=refOracle(clock,refs)
  const scores=[]
  const filtered=refs.map((ref,j)=>{
    scores[j]={available:0,deviation:null,selected:false}
    const diff=ref.map(({los},k)=>Number.isFinite(los)&&spatial[k].air!==null?los-spatial[k].air:null)
    return ref.map(({time,los},k)=>{
      const part=diff.slice(Math.max(0,k-23),k+1)
      const sample=part.filter(Number.isFinite)
      const available=sample.length/part.length
      const deviation=sample.length?rms(sample):null
      const selected=diff[k]!==null&&sample.length>=12&&5*sample.length>=4*part.length&&deviation<=.75
      scores[j]={available,deviation,selected}
      return {time,los:selected?los:null}
    })
  })
  return {filtered,scores}
}
function pipelineOracle(target,refs,selectModel){
  const {filtered,scores}=stableOracle(refs)
  const rows=adaptOracle(target,filtered)
  const result=recoveryOracle(rows,selectModel)
  return {rows,scores,selected:scores.filter(s=>s.selected).length,result,predictionH:result.failureH}
}
async function test31({mount,cleanup}){
  const {stableRefs,pipeline,selectModel}=load('stableRefs.ts','pipeline.ts','recovery.ts','modelChoice.ts')
  const compare=refs=>{
    const expected=stableOracle(refs), actual=stableRefs(refs)
    return equal(actual.filtered,expected.filtered)&&actual.scores.length===expected.scores.length&&expected.scores.every((s,i)=>{
      const a=actual.scores[i]
      return a.selected===s.selected&&near(a.available,s.available)&&nullable(a.deviation,s.deviation)
    })
  }
  check('Sin referencias o sin historial',compare([])&&compare([[],[]])&&compare([series(30,()=>0)]))
  for(const [n,skip,offset,miss,should] of [[11,0,0,false,false],[12,0,.75,false,true],[12,0,.750001,false,false],
    [15,3,.75,false,true],[16,4,.75,false,false],[24,5,0,false,false],[24,4,.75,false,true],
    [24,0,0,true,false],[25,5,0,false,true]]){
    const clean=series(n,()=>0)
    const test=series(n,i=>i<skip||miss&&i===n-1?null:offset)
    const refs=[clean,clean,clean,test]
    const score=stableRefs(refs).scores[3]
    check('Borde de selección · '+JSON.stringify({n,skip,offset,miss}),compare(refs)&&score.selected===should,score)
  }
  const refs=Array.from({length:5},(_,j)=>series(288,i=>{
    if((i+13*j)%21===6)return NaN
    if((i+8*j)%43===9||i%101===1&&j<3)return null
    return Math.sin(i*.17+j)*(.5+j*.15)-.015*i+(j<2&&i>230?1.5:0)
  }))
  const test=stableRefs(refs)
  check('288 cortes de cinco series con huecos, sesgos y valores no finitos',refs[0].every((_,i)=>{
    const cut=refs.map(row=>row.slice(0,i+1))
    return compare(cut)&&equal(stableRefs(cut).filtered,test.filtered.map(row=>row.slice(0,i+1)))
  }))
  const permuted=stableRefs(refs.toReversed())
  check('Orden de estaciones y rechazo de relojes desalineados',equal(permuted.filtered,test.filtered.toReversed())&&
    equal(permuted.scores,test.scores.toReversed())&&[ [refs[0].toReversed()],[refs[0],refs[1].slice(1)],
    [[refs[0][0],refs[0][0]]],[[{time:NaN,los:1}]],[refs[0],refs[1].map(r=>({...r,time:r.time+.001}))] ].every(s=>reject(()=>stableRefs(s))))
  const goal=synthetic(24,1,20,18),clean=series(241,()=>0),shift=series(241,i=>i/24)
  for(const n of [2,3]){
    const refs=Array(n).fill(shift).concat(Array(5-n).fill(clean))
    const p=pipeline(clean,refs)
    check('Desplazamiento colectivo de '+n+'/5 estaciones',compare(refs)&&
      p.scores.every((s,i)=>s.selected===(n===2?i>=2:i<3))&&matchRows(p.rows,pipelineOracle(clean,refs,selectModel).rows),
      {selected:p.scores.map(s=>s.selected),los:p.rows.at(-1).los})
  }
  for(const [n,samples] of [[11,0],[12,1],[59,48],[60,49],[241,230]]){
    const target=goal.slice(0,n), refs=Array(5).fill(clean.slice(0,n))
    const p=pipeline(target,refs), q=pipelineOracle(target,refs,selectModel)
    check('Continuidad tras calentamiento · '+n+' lecturas',p.result.samples===samples&&p.result.state===q.result.state&&
      matchRows(p.rows,q.rows)&&nullable(p.predictionH,q.predictionH)&&
      (n===241?Math.abs(p.predictionH-24)*60<.5:p.predictionH===null),p.result)
  }
  const fast=pipeline(synthetic(10,1,59/12,18),Array(5).fill(clean.slice(0,60)))
  check("Ajuste posible con 49 lecturas y falla a las 10 h",fast.result.samples===49&&Math.abs(fast.predictionH-10)*60<.5,fast.result)
  const {StabilityView,makeAir}=load('StabilityView.tsx','airField.ts')
  for(const cfg of [defaultScene,{...defaultScene,time:0},{...defaultScene,time:1},{...defaultScene,time:18},
    {seed:61,sigma:1,length:20,tau:1,time:20}]){
    const page=mount(StabilityView,cfg)
    const results=[]
    for(const mode of ['stable','move','gap']){
      changeInput(page,page.query('select')[0],mode)
      const {target,refs}=referenceScene(makeAir,cfg,4)
      refs[0]=refs[0].map(({time,los})=>({time,los:mode==='gap'&&time>=18?null:los+(mode==='move'?Math.max(0,time-8)/2:0)}))
      const q=pipelineOracle(target,refs,selectModel), last=q.rows.at(-1)
      const csv=await page.csv(), display=page.query('.s31row')
      const text=page.container.textContent
      const ok=csv.length===5&&display.length===5&&text.includes(q.selected+' de 5 referencias admitidas')&&
        text.includes(last.los===null?'Sin corrección':'LOS corregida '+format(last.los,3)+' mm')&&
        q.scores.every((s,j)=>{
          const r=csv[j], node=display[j], bar=node.querySelector('i')
          return +r.ref===j+1&&csvNum(r.cut_h,cfg.time)&&r.mode===mode&&+r.seed===cfg.seed&&
            +r.sigma_mm===cfg.sigma&&+r.length_m===cfg.length&&+r.tau_h===cfg.tau&&csvNum(r.availability,s.available)&&
            csvNum(r.rms_mm,s.deviation)&&r.selected===String(s.selected)&&csvNum(r.weight,last.weight)&&
            csvNum(r.corrected_mm,last.los)&&node.textContent.includes(s.selected?'Admitida':'Excluida')&&
            node.textContent.includes(format(s.available*100,0)+' % útil')&&
            node.textContent.includes(s.deviation===null?'Sin dato':format(s.deviation,3)+' mm')&&
            near(parseFloat(bar.style.width),Math.min(100,(s.deviation??0)*100/1.5),1e-5)
        })
      results.push({mode,ok,admitted:q.selected,R1:q.scores[0],los:last.los})
    }
    check('Disponibilidad, RMS, decisión y CSV · '+JSON.stringify(cfg),results.every(r=>r.ok),results)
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
// Optimización directa en cada punto de quiebre de la pérdida (sin ordenar por
// rango los errores). Si el mínimo es plano se escoge el menor adelanto.
const penalty=(hours,ratio)=>60*Math.abs(hours)*(hours>0?ratio:1)
function costOracle(rows,ratio){
  const e=rows.filter(r=>r.split==='calibration'&&r.predictionH!==null).map(r=>r.predictionH-r.truth)
  const scores=[0,...e.filter(x=>x>0)].map(x=>[x,mean(e.map(t=>penalty(t-x,ratio)))])
  const loss=Math.min(...scores.map(x=>x[1]))
  return Math.min(...scores.filter(x=>near(x[1],loss,1e-12)).map(x=>x[0]))
}
function base32(simulateIndependentCase,selectModel){
  return ['calibration','evaluation'].flatMap(split=>Array.from({length:100},(_,i)=>{
    const {rows,parameters}=simulateIndependentCase(32,split,i,'noise',.05)
    const predictionH=selectModel(signals(rows)).fit?.failureH??null
    return {id:split+'-'+(i+1),split,seed:parameters.seed,truth:parameters.failureH,predictionH}
  }))
}
function metric32(rows,ratio,key){
  const signed=rows.filter(r=>r.split==='evaluation'&&r[key]!==null).map(r=>(r[key]-r.truth)*60)
  return [signed.filter(x=>x>1).length,signed.filter(x=>x< -1).length,mean(signed.map(Math.abs)),mean(signed.map(x=>penalty(x/60,ratio)))]
}
async function test32({mount,cleanup}){
  const {CostView,calibrateCost,asymmetricLoss,advanceForecast,simulateIndependentCase,selectModel}=
    load('CostView.tsx','asymmetric.ts','calibration.ts','modelChoice.ts')
  check('Rechazo de costes inválidos',[NaN,0,.99,10.01,Infinity].every(x=>reject(()=>calibrateCost(x))))
  check('Recorte al corte, abstención y orientación del coste',
    advanceForecast(null,1,20)===null&&advanceForecast(21,4,20)===20&&advanceForecast(22,.25,20)===21.75&&
    asymmetricLoss(0,3)===0&&asymmetricLoss(-.5,3)===30&&asymmetricLoss(.5,3)===90&&near(asymmetricLoss(.01,3),1.8))
  const base=base32(simulateIndependentCase,selectModel)
  check('200 semillas diferentes, dominios disjuntos y observaciones hasta las 20 h',
    new Set(base.map(r=>r.seed)).size===200&&base.every((r,i)=>{
      const expected=(i>=100?2**30:0)+Number((32n*0x85ebca6bn+BigInt(i%100))%(2n**30n))
      return r.seed===expected&&r.truth>=22&&r.truth<32&&(r.predictionH===null||r.predictionH>20)
    }))
  const worker=workerHarness('cost.worker.ts'),page=mount(CostView,{})
  let last=0
  for(const ratio of [1,2,3,5,10]){
    changeInput(page,page.query('select')[0],ratio)
    const button=s=>page.query('button').find(x=>x.textContent.includes(s))
    check('Limpieza de resultados al elegir λ = '+ratio,button('CSV').disabled&&page.query('.cost32').length===0)
    page.fireEvent.click(button('Ejecutar'))
    const result=worker.outputs.at(-1)
    const expected=costOracle(base,ratio)
    const rows=base.map(b=>{
      const {predictionH,truth}=b
      const adjustedH=predictionH===null?null:predictionH-Math.min(expected,predictionH-20)
      const errorH=predictionH===null?null:predictionH-truth,adjustedErrorH=adjustedH===null?null:adjustedH-truth
      return {...b,errorH,adjustedH,adjustedErrorH,baseLoss:errorH===null?null:penalty(errorH,ratio),
        adjustedLoss:adjustedErrorH===null?null:penalty(adjustedErrorH,ratio)}
    })
    check('Mínimo empírico con calibración exclusiva · λ = '+ratio,
      equal(worker.inputs.at(-1),{ratio})&&result.ratio===ratio&&result.cutoffH===20&&near(result.advanceH,expected)&&
      result.advanceH>=last&&result.rows.length===200&&rows.every((r,i)=>Object.keys(r).every(k=>
        typeof r[k]==='number'?near(result.rows[i][k],r[k]):result.rows[i][k]===r[k])),
      {advanceMin:expected*60,floor:rows.filter(r=>r.adjustedH===20).length})
    last=result.advanceH
    const csv=await page.csv()
    check('200 casos conservados en CSV · λ = '+ratio,csv.length===200&&rows.every((row,i)=>{
      const r=csv[i]
      return +r.ratio===ratio&&+r.cutoffH===20&&csvNum(r.advanceH,expected)&&Object.keys(row).every(k=>
        typeof row[k]==='string'?r[k]===row[k]:csvNum(r[k],row[k]))
    }))
    const a=metric32(rows,ratio,'predictionH'),b=metric32(rows,ratio,'adjustedH')
    const display=page.query('.c32row').slice(1)
    const count=rows.filter(r=>r.split==='evaluation'&&r.predictionH!==null).length
    check('Evaluación independiente, barras y minutos · λ = '+ratio,
      page.container.textContent.includes(count+' de 100 emisiones')&&page.container.textContent.includes(format(expected*60,1)+' min')&&
      display.length===4&&display.every((row,i)=>[a[i],b[i]].every((value,j)=>{
        const el=row.querySelectorAll('span')[j+1]
        return el.textContent===format(value,i<2?0:1)&&near(parseFloat(el.querySelector('i').style.width),100*value/Math.max(1e-6,a[i],b[i]),1e-5)
      })),{count,base:a,adjusted:b})
  }
  cleanup()
}
function contaminationOracle(cfg,count,speed,moving,makeAir,selectModel){
  const {target,refs,truth}=referenceScene(makeAir,cfg,4,moving)
  for(let j=0;j<count;j++)for(const r of refs[j])if(r.time>8)r.los+=speed*(r.time-8)
  const {rows,scores,selected,predictionH}=pipelineOracle(target,refs,selectModel)
  const last=rows.at(-1),mask=scores.map(s=>Number(s.selected)).join('')
  const included=last.time<=8||!speed?0:scores.slice(0,count).filter(s=>s.selected).length
  return {count,selected,included,predictionH,mask,error:last.los===null?null:last.los-truth.at(-1),mad:last.mad,weight:last.weight}
}
async function test33({mount,cleanup}){
  const {pollution,ContaminationView,makeAir,selectModel}=load('pollution.ts','ContaminationView.tsx','airField.ts','modelChoice.ts')
  check('Parámetros fuera de rango',[-1,6,.5,Infinity,NaN].every(n=>reject(()=>pollution(defaultScene,n,.5,false)))&&
    reject(()=>pollution(defaultScene,2,Infinity,true)))
  const counts=[0,1,2,3,4,5]
  check('Antes de comenzar, movimiento nulo o corte previo a una nueva muestra',
    counts.every(n=>pollution({...defaultScene,time:8.01},n,.5,false).included===0&&
      pollution(defaultScene,n,0,false).included===0))
  for(const cfg of [defaultScene,{...defaultScene,time:0},{...defaultScene,time:8},{...defaultScene,time:9},
    {...defaultScene,sigma:0},{seed:61,sigma:1,length:20,tau:1,time:20}]){
    const page=mount(ContaminationView,cfg)
    for(const moving of [false,true]){
      changeInput(page,page.query('select')[0],+moving)
      const errors=[],details=[]
      for(const speed of [-.5,.15,.5,1]){
        changeInput(page,page.query('select')[1],speed)
        const csv=await page.csv(),display=page.query('.line33').slice(1)
        if(csv.length!==6||display.length!==6)errors.push('longitud')
        for(const count of counts){
          const expected=contaminationOracle(cfg,count,speed,moving,makeAir,selectModel)
          const {selected,included,predictionH,mask,error,mad,weight}=expected
          const r=csv[count], row=display[count]
          if(speed===.5)details.push({mask,included,error,predictionH})
          const num=predictionH===null?r.predictionH==='':r.predictionH!==''&&Math.abs(predictionH-Number(r.predictionH))<1e-4
          const match=+r.count===count&&+r.selected===selected&&+r.included===included&&r.mask===mask&&
            num&&csvNum(r.error,error)&&csvNum(r.mad,mad)&&csvNum(r.weight,weight)&&csvNum(r.time,cfg.time)&&
            +r.seed===cfg.seed&&+r.sigma===cfg.sigma&&+r.length===cfg.length&&+r.tau===cfg.tau&&+r.speed===speed&&
            r.moving===String(moving)&&csvNum(r.truthH,moving?24:null)
          const ok=[...row.querySelectorAll('.refs33 span')].every((el,j)=>
            el.className===(mask[j]==='0'?'off':j<count&&cfg.time>8?'bad':'ok'))&&
            row.querySelector('[data-k="Admitidas"]').textContent===selected+' / 5'&&
            row.querySelector('[data-k="Error LOS"]').textContent===(error===null?'—':format(error)+' mm')&&
            row.querySelector('[data-k="Pronóstico"]').textContent===(predictionH===null?'Sin emisión':format(predictionH)+' h')
          if(!match||!ok)errors.push({count,speed,match,ok,expected,r})
        }
      }
      check('24 combinaciones en React y CSV · '+JSON.stringify({...cfg,moving}),!errors.length,
        errors.length?errors.slice(0,2):{speed:.5,details})
    }
    cleanup()
  }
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
// Huellas obtenidas del CSV pares-1000.csv del Sprint 29, y su prefijo de
// 500 pares, proyectando id, seed, airSeed, cohort, group, truth, drift,
// raw y final en JSON numérico, con ausencias a null y orden original.
const sprint29={
  500:'e4fec9215383a1d46d2b59858399e70361a915db33b8a566790a4658e806ab7f',
  1000:'46325499eaaa5b577680ee1fcd647640d18460dfdc29061d11ce7076c03e184d'
}
const names34=['baseline','spatial','adverse']
const keys34=['raw','fixed','adaptive','adjusted']
function summary34(rows,advance){
  const out={controls:0,failures:0,common:0,lost:0,gained:0,
    methods:keys34.map(key=>({key,emitted:0,fp:0,late:0,pairedLate:0,mae:0,pairedMae:0}))}
  for(const row of rows){
    const vector=[row.raw,row.fixed,row.adaptive,row.adaptive===null?null:Math.max(20,row.adaptive-advance)]
    const matched=vector.every(Number.isFinite)
    if(row.group==='control')out.controls++
    else{
      out.failures++
      if(matched)out.common++
      if(row.fixed!==null&&row.adaptive===null)out.lost++
      if(row.fixed===null&&row.adaptive!==null)out.gained++
    }
    vector.forEach((value,j)=>{
      if(value===null)return
      const stats=out.methods[j]
      if(row.group==='control'){stats.fp++;return}
      const minutes=60*(value-row.truth)
      stats.emitted++
      stats.late+=Number(minutes>1)
      stats.mae+=Math.abs(minutes)
      if(matched){
        stats.pairedLate+=Number(minutes>1)
        stats.pairedMae+=Math.abs(minutes)
      }
    })
  }
  for(const v of out.methods){
    v.mae=v.emitted?v.mae/v.emitted:null
    v.pairedMae=out.common?v.pairedMae/out.common:null
  }
  return out
}
function replay34(rows,simulateIndependentCase,makeAir,selectModel){
  const root=streamKey(24^0xffac7109)
  const sites=[[180,120],[220,120],[200,140],[200,100],[220,140]]
  const seeds=new Set(), errors=[]
  let replayed=0,largest=0
  for(let i=0;i<1000;i++){
    const key=root+i*6
    const first=rows[i*3]
    seeds.add(first.seed)
    for(let k=0;k<=5;k++)seeds.add(streamKey(key+k))
    if(streamKey(key)!==first.airSeed)errors.push({i,field:true})
    // 40 índices en dos bloques separados. Cubren las veinte combinaciones
    // de familia y número de referencias móviles dos veces.
    if(i%500>=20)continue
    const {rows:goal,parameters}=simulateIndependentCase(24,'stress',i,first.group,.05)
    if(parameters.perturbation!==first.drift||parameters.seed!==first.seed||parameters.failureH!==first.truth)errors.push({i,parameters})
    const noise=sites.map((s,j)=>goal.map((r,k)=>residual(streamKey(key+j+1),k)))
    for(const [j,params] of [[0,60,4],[.5,60,4],[1,30,2]].entries()){
      const air=makeAir(first.airSeed,...params)
      const target=goal.map(({time,los})=>({time,los:los===null?null:los+air(200,120,time)}))
      const refs=sites.map(([x,y],site)=>goal.map(({time},k)=>{
        const trend=(parameters.perturbation??0)*(time/20)**2
        const move=j===2&&site<i%4&&time>8?(time-8)/2:0
        return {time,los:(j===2?.6:1)*trend+noise[site][k]+move+air(x,y,time)}
      }))
      const expected={raw:selectModel(target).fit?.failureH??null,
        fixed:recoveryOracle(refOracle(target,refs),selectModel).failureH}
      const p=pipelineOracle(target,refs,selectModel)
      expected.adaptive=p.predictionH
      const actual=rows[i*3+j]
      replayed++
      if(actual.selected!==p.selected)errors.push({i,j,selected:p.selected})
      for(const k of Object.keys(expected)){
        const a=actual[k],b=expected[k]
        if(a===null||b===null){if(a!==b)errors.push({i,j,k,a,b});continue}
        largest=Math.max(largest,Math.abs(a-b))
        if(!Number.isFinite(a)||!Number.isFinite(b)||Math.abs(a-b)>1e-4)errors.push({i,j,k,a,b})
      }
    }
  }
  check('7.000 semillas y reconstrucción de 120 series con los tres métodos',
    seeds.size===7000&&replayed===120&&errors.length===0,{replayed,largest,seeds:seeds.size,errors:errors.slice(0,3)})
}
function same34(actual,expected){
  return Object.keys(expected).every(k=>k==='methods'?actual.methods.length===expected.methods.length&&
    expected.methods.every((v,j)=>same34(actual.methods[j],v)):
    ['mae','pairedMae'].includes(k)?nullable(actual[k],expected[k]):actual[k]===expected[k])
}
async function test34({mount,cleanup}){
  const {AdverseView,evaluateGroup,runAdverse,simulateIndependentCase,makeAir,selectModel}=
    load('AdverseView.tsx','adverse.ts','adverseSummary.ts','calibration.ts','airField.ts','modelChoice.ts')
  check('Rechazo de tamaños y semillas inválidos',reject(()=>runAdverse(-1,500))&&reject(()=>runAdverse(24,0))&&reject(()=>runAdverse(24,501)))
  const advance=costOracle(base32(simulateIndependentCase,selectModel),3)
  check('Grupo vacío, métricas nulas y conteos en cero',same34(evaluateGroup([],advance),summary34([],advance)))
  const worker=workerHarness('adverse.worker.ts'), page=mount(AdverseView,{})
  for(const count of [1000,500]){
    changeInput(page,page.query('select')[0],count)
    const button=s=>page.query('button').find(x=>x.textContent.includes(s))
    check('CSV desactivado antes de ejecutar · '+count,button('CSV').disabled)
    page.fireEvent.click(button('Ejecutar'))
    const {rows,advanceH}=worker.outputs.at(-1)
    const csv=await page.csv()
    check('Alineación de tripletas y condición adversa · '+count,
      equal(worker.inputs.at(-1),{seed:24,count})&&near(advanceH,advance)&&rows.length===count*3&&
      rows.every((r,index)=>{
        const i=Math.floor(index/3),c=index%3,baseline=rows[i*3]
        return r.cohort===names34[c]&&r.id==='stress-'+(i+1)&&r.contaminated===(c===2?i%4:0)&&
          ['seed','truth','airSeed','drift'].every(k=>r[k]===baseline[k])&&r.selected>=0&&r.selected<=5&&
          r.group===['ideal','noise','perturbation','interruption','control'][i%5]&&(r.group==='control')===(r.truth===null)&&
          [r.raw,r.fixed,r.adaptive].every(x=>x===null||Number.isFinite(x)&&x>20)
      }),{advanceH,rows:rows.length})
    const projected=rows.filter(r=>r.cohort!=='adverse').map(r=>[r.id,r.seed,r.airSeed,r.cohort,r.group,r.truth,r.drift,r.raw,r.fixed])
    const digest=createHash('sha256').update(JSON.stringify(projected)).digest('hex')
    check('Reproducción de resultados del Sprint 29 · '+count,digest===sprint29[count],digest)
    check('CSV con método físico, ajuste independiente, controles y vacíos · '+count,csv.length===rows.length&&rows.every((r,i)=>{
      const item=csv[i]
      return +item.cutoffH===20&&+item.runSeed===24&&+item.ratio===3&&csvNum(item.advanceH,advance)&&
        csvNum(item.adjusted,r.adaptive===null?null:Math.max(20,r.adaptive-advance))&&Object.keys(r).every(k=>item[k]===String(r[k]??''))
    }))
    if(count===1000)replay34(rows,simulateIndependentCase,makeAir,selectModel)
    else check('El banco de 500 casos repite el prefijo del de 1.000',equal(rows,worker.outputs[0].rows.slice(0,1500)))
    for(const [j,name] of names34.entries()){
      const group=rows.filter(r=>r.cohort===name)
      const q=summary34(group,advance)
      const label=name+' · '+count
      check('Recuento y errores dentro y fuera de la intersección · '+label,
        same34(evaluateGroup(group,advanceH),q)&&q.controls===count/5&&q.failures===4*count/5,q)
      page.fireEvent.click(page.query('.air-nav button')[j])
      const table=page.query('.row34').slice(1)
      check('Barras y denominadores de pantalla · '+label,page.container.textContent.includes('MAE¹ (min, n='+q.common+')')&&table.length===4&&table.every((node,index)=>{
        const cells=[...node.querySelectorAll('span')].map(x=>x.textContent)
        const v=q.methods[index], bars=[...node.querySelectorAll('i')].map(b=>parseFloat(b.style.width))
        return equal(cells,[v.fp+' / '+q.controls,v.emitted+' / '+q.failures,v.pairedLate+' / '+q.common,format(v.pairedMae,1)])&&
          near(bars[0],v.fp*100/q.controls,1e-5)&&near(bars[1],v.emitted*100/q.failures,1e-5)
      })&&page.container.textContent.includes(q.lost+' solo con mediana y '+q.gained+' solo con adaptativa'))
      if(name==='adverse'&&count===1000){
        for(const k of [0,1,2,3]){
          const subset=group.filter(r=>r.contaminated===k)
          const stats=summary34(subset,advance)
          check('Desglose por estaciones móviles · '+k,stats.controls===50&&stats.failures===200&&same34(evaluateGroup(subset,advanceH),stats),stats)
        }
        for(const f of ['ideal','noise','perturbation','interruption','control']){
          const subset=group.filter(r=>r.group===f)
          const stats=summary34(subset,advance)
          check('Desglose adverso · '+f,subset.length===200&&same34(evaluateGroup(subset,advanceH),stats),stats)
        }
      }
    }
  }
  cleanup()
}
const dom=setupDom()
if(stage>=30)await test30(dom)
if(stage>=31)await test31(dom)
if(stage>=32)await test32(dom)
if(stage>=33)await test33(dom)
if(stage>=34)await test34(dom)
dom.close()
console.log({stage,passed,failed})
process.exitCode=failed?1:0
