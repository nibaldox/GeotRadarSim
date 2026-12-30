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
const latest=24
const stage=Number(process.argv[3]??latest)
if(!Number.isInteger(stage)||stage<20||stage>latest)throw RangeError('Sprint fuera de alcance')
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
function test20(){
  const {fitVoight,failureCase}=load('voight.ts','failureCases.ts')
  const tolerances={Tmin:.5,dp:.002,losMm:.01,holdoutMm:.02}
  console.log('Sprint 20 · tolerancias de recuperación ideal',tolerances)
  for(const [T,p,cut,gain,offset] of [[24,.8,20],[24,1,20],[24,1.2,20],[19.375,.925,16,13,5],[27.625,1.137,22,-21,11]]){
    const full=synthetic(T,p,cut+1,gain,offset)
    const prefix=Object.freeze(full.slice(0,-12))
    const fit=fitVoight(prefix)
    const e=fit&&{
      Tmin:(fit.failureH-T)*60,dp:fit.p-p,alpha:fit.alpha,rmse:fit.rmse,
      losMm:maxAbs(prefix.map(r=>fit.at(r.time)-r.los)),
      holdoutMm:maxAbs(full.slice(-12).map(r=>fit.at(r.time)-r.los)),
    }
    check('Ajuste libre · T='+T+' h, p='+p+', corte '+cut+' h',fit&&fit.failureH>cut&&
      near(e.alpha,1+1/fit.p)&&Object.keys(tolerances).every(k=>Math.abs(e[k])<=tolerances[k])&&
      near(e.rmse,rms(prefix.map(r=>fit.at(r.time)-r.los))),e)
  }
  const base=synthetic(24,1,20)
  const fixed=fitVoight(base,true)
  check('Modelo logarítmico · p=1 y α=2',fixed?.p===1&&fixed.alpha===2&&
    Math.abs(fixed.failureH-24)*60<=tolerances.Tmin&&maxAbs(base.map(r=>fixed.at(r.time)-r.los))<=tolerances.losMm,
    {T:fixed?.failureH,rmse:fixed?.rmse})
  const guarded=base.map(({time,los})=>Object.freeze({time,los,
    get failureH(){throw Error('Lectura de verdad sintética')},
    get truth(){throw Error('Lectura de etiqueta')},
    get power(){throw Error('Lectura de exponente')},
  }))
  const a=fitVoight(base), b=fitVoight(guarded)
  check('Sin acceso a referencia, potencia ni etiquetas',!!a&&!!b&&
    ['p','alpha','failureH','rmse'].every(k=>a[k]===b[k])&&a.at(21)===b.at(21))
  const invalid=[
    [],base.slice(0,2),[...base,{time:20.1,los:null}],[...base,{time:20.1,los:NaN}],
    [...base,base.at(-1)],[...base].reverse(),
  ]
  for(const fixed of [false,true]){
    check('Datos insuficientes, última muestra inválida o reloj inválido · p fijo '+fixed,
      invalid.every(rows=>fitVoight(rows,fixed)===null))
    for(const name of ['stable','linear','pulse']){
      const rows=failureCase(name).observed
      const issued=[]
      for(let i=0;i<rows.length;i+=6){
        const fit=fitVoight(rows.slice(0,i+1),fixed)
        if(fit)issued.push({cut:rows[i].time,T:fit.failureH})
      }
      check('Control '+name+' · 49 cortes, p fijo '+fixed,issued.length===0,issued)
    }
  }
  const shifted=base.map(({time,los})=>({time:time+32,los:4-2*los}))
  const shiftedFit=fitVoight(shifted)
  check('Invariancia al trasladar el reloj y reescalar LOS con cambio de signo',a&&shiftedFit&&
    Math.abs(60*(shiftedFit.failureH-a.failureH-32))<=.001&&
    near(shiftedFit.p,a.p,1e-6)&&near(shiftedFit.at(53),4-2*a.at(21),1e-6))
  const noisy=base.map(({time,los},i)=>({time,los:los+.03*Math.cos(i/3)+.02*Math.sin(i/13)}))
  for(const mode of [false,true]){
    const f=fitVoight(noisy,mode)
    check('RMSE sobre las 241 observaciones con ruido y dominio de at(t) · p fijo '+mode,
      f&&near(f.rmse,rms(noisy.map(r=>r.los-f.at(r.time))))&&
      [f.failureH,f.failureH+1,NaN,Infinity].every(t=>Number.isNaN(f.at(t))),
      {T:f?.failureH,rmse:f?.rmse})
  }
  for(const p of [.8,1,1.2]){
    const full=synthetic(24,p,23)
    const errors=[], fixedErrors=[]
    for(let cut=12;cut<=23;cut++){
      const prefix=full.slice(0,cut*12+1)
      const free=fitVoight(prefix), fixed=fitVoight(prefix,true)
      if(free)errors.push(60*(free.failureH-24))
      if(fixed)fixedErrors.push(60*(fixed.failureH-24))
    }
    check('Reproducción ideal 12 a 23 h · p='+p,errors.length===12&&
      maxAbs(errors)<=tolerances.Tmin,{maxMin:maxAbs(errors),fixedN:fixedErrors.length,
      fixedBiasMin:mean(fixedErrors),fixedMAEMin:mean(fixedErrors.map(Math.abs))})
  }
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
async function ui20({mount,cleanup}){
  const {VoightView}=load('VoightView.tsx')
  const rows=synthetic(24,.8,20)
  const values=[]
  const charts=[]
  for(const truth of [23,25,null]){
    const page=mount(VoightView,{rows,truth})
    const [record]=await page.csv()
    const chart=page.query('svg')[0]
    const [history,forecast]=page.query('polyline').map(p=>p.getAttribute('points').split(' ').map(pair=>pair.split(',').map(Number)))
    values.push(record)
    charts.push(chart.outerHTML)
    check('Vista y CSV · referencia '+truth,
      +record.cut_h===20&&Math.abs(+record.failure_h-24)<.5/60&&Math.abs(+record.p-.8)<.002&&
      Math.abs(+record.alpha-2.25)<.002&&+record.rmse_mm<.01&&
      (truth===null?record.error_min===''&&record.reference_h==='':+record.reference_h===truth&&near(+record.error_min,60*(+record.failure_h-truth)))&&
      !/NaN|Infinity/.test(page.container.innerHTML)&&history.length===241&&forecast.length>=2&&
      history[0][1]<history.at(-1)[1]&&equal(history.at(-1),forecast[0])&&forecast.at(-1)[1]>forecast[0][1]&&
      forecast.at(-1)[0]>forecast[0][0]&&/mm/.test(page.container.textContent)&&/α/.test(page.container.textContent))
    cleanup()
  }
  check('Mismo ajuste y gráfica con referencia cambiada u oculta',
    charts.every(x=>x===charts[0])&&['failure_h','rmse_mm','p','alpha'].every(k=>values.every(r=>r[k]===values[0][k])))
  const missing=mount(VoightView,{rows:rows.map((r,i)=>i===95?{...r,los:null}:r),truth:24})
  check('Ausencia intermedia obliga a abstenerse sin gráfica',/sin emisión/i.test(missing.container.textContent)&&!missing.query('svg').length)
  cleanup()
}

// Mínimos cuadrados con matrices centradas. Se evalúan dos procedimientos
// distintos: el cruce de dos rectas sucesivas y una raíz de la derivada de SSE.
function leastSquares(x,y){
  const u=mean(x), v=mean(y)
  const xx=x.map(t=>t-u)
  const b=mean(xx.map((t,i)=>t*(y[i]-v)))/mean(xx.map(t=>t*t))
  return {a:v-b*u,b,residual:y.map((obs,i)=>obs-v-b*xx[i])}
}
function inverseOracle(rows){
  const x=[], y=[]
  for(let i=rows.length-37;i<rows.length;i++){
    const samples=rows.slice(i-12,i+1)
    const times=samples.map(r=>r.time)
    const {b}=leastSquares(times,samples.map(r=>r.los))
    x.push(mean(times))
    y.push(1/Math.abs(b))
  }
  const {a,b}=leastSquares(x,y)
  return -a/b
}
function fixedOracle(rows){
  const subset=Array.from({length:33},(_,k)=>rows[Math.round(k*(rows.length-1)/32)])
  const derivative=T=>{
    const {b,residual}=leastSquares(subset.map(r=>Math.log(T-r.time)),subset.map(r=>r.los))
    return -2*b*mean(residual.map((e,i)=>e/(T-subset[i].time)))
  }
  let lo=rows.at(-1).time+1e-4, hi=5*rows.at(-1).time
  if(!(derivative(lo)<0&&derivative(hi)>0))throw Error('El intervalo del oráculo no encierra una raíz')
  for(let k=0;k<55;k++){
    const mid=(lo+hi)/2
    if(derivative(mid)>0)hi=mid
    else lo=mid
  }
  return (lo+hi)/2
}
async function test21({mount,cleanup}){
  const {compareModels,ModelsView}=load('comparison.ts','ModelsView.tsx','forecast.ts')
  for(const p of [.8,1,1.2]){
    const rows=synthetic(24,p,20)
    const want=[inverseOracle(rows),fixedOracle(rows),24]
    const result=compareModels(rows)
    const delta=result.map((r,i)=>r.failureH!==null?60*(r.failureH-want[i]):Infinity)
    check('Tres pronósticos al mismo corte · p='+p,result.length===3&&Math.abs(delta[0])<1e-6&&
      Math.abs(delta[1])<.001&&Math.abs(delta[2])<.5&&result[0].rmse===null&&
      result[0].alpha===2&&result[1].alpha===2&&near(result[2].alpha,1+1/p,1e-5),
      {oracleH:want,deltaMin:delta,errorsMin:result.map(r=>60*(r.failureH-24))})
    for(const truth of [null,24,31]){
      const page=mount(ModelsView,{rows,truth})
      const csv=await page.csv()
      const width=page.query('.m21-bar i').map(i=>parseFloat(i.style.width))
      const lines=page.query('.m21-bar em').map(i=>parseFloat(i.style.left))
      const duration=Math.max(21,truth??0,...result.map(r=>r.failureH))+.25-20
      check('Barras y CSV de comparación · p='+p+', T='+truth,csv.length===3&&width.length===3&&
        csv.every((r,i)=>r.model===result[i].model&&+r.cut_h===20&&near(+r.estimate_h,result[i].failureH)&&
          near(+r.alpha,result[i].alpha)&&(i===0?r.rmse_mm==='':near(+r.rmse_mm,result[i].rmse))&&
          near(width[i]*duration/100+20,result[i].failureH,1e-5)&&
          (truth===null?r.error_min===''&&r.reference_h==='':+r.reference_h===truth&&near(+r.error_min,60*(result[i].failureH-truth))))&&
        (truth===null?!lines.length:lines.length===3&&lines.every(x=>near(x*duration/100+20,truth,1e-5))))
      cleanup()
    }
  }
  const hole=synthetic(24,1,20).map((r,i)=>i===5?{...r,los:null}:r)
  const mixed=compareModels(hole)
  check('Hueco remoto · inversa reciente válida y dos abstenciones',mixed[0].failureH!==null&&mixed.slice(1).every(r=>r.failureH===null))
  const control=mount(ModelsView,{rows:hole.map(r=>({time:r.time,los:2*r.time})),truth:null})
  const records=await control.csv()
  check('Control lineal sin barras ficticias ni tiempos cero',records.length===3&&
    records.every(r=>r.estimate_h===''&&r.error_min===''&&r.reason.length>0)&&!control.query('.m21-bar i').length)
  cleanup()
}
async function test22({mount,cleanup}){
  const {selectModel,ChoiceView,fitVoight}=load('modelChoice.ts','ChoiceView.tsx','voight.ts')
  const base=synthetic(24,.8,20)
  const training=base.slice(0,192)
  const T=fixedOracle(training)
  const {a,b}=leastSquares(training.map(r=>Math.log(T-r.time)),training.map(r=>r.los))
  const predicted=t=>a+b*Math.log(T-t)
  // En la reserva, la mezcla de curvas da la razón exacta entre ambos RMSE.
  for(const ratio of [0,.89,.91,2]){
    const rows=base.map((r,i)=>i<192?r:{time:r.time,los:(r.los+ratio*predicted(r.time))/(1+ratio)})
    const expectedFixed=rms(rows.slice(192).map(r=>r.los-predicted(r.time)))
    const expectedFree=expectedFixed*ratio
    const expectedChoice=ratio<.9?'free':'fixed'
    const out=selectModel(rows), refit=fitVoight(rows,expectedChoice==='fixed')
    check('Reserva 192/49 · razón teórica libre/fijo '+ratio,
      out.training===192&&out.validation===49&&near(out.fixed,expectedFixed,1e-5)&&near(out.free,expectedFree,1e-5)&&
      out.chosen===expectedChoice&&out.fit&&refit&&near(out.fit.failureH,refit.failureH)&&near(out.fit.alpha,refit.alpha),
      {fixed:out.fixed,free:out.free,chosen:out.chosen,T:out.fit?.failureH})
    const page=mount(ChoiceView,{rows,truth:24})
    const [csv]=await page.csv()
    const bars=page.query('.v22line i').map(i=>parseFloat(i.style.width))
    check('CSV y partición de reserva · razón '+ratio,+csv.train_n===192&&+csv.validation_n===49&&
      csv.chosen===expectedChoice&&near(+csv.estimate_h,refit.failureH)&&near(+csv.error_min,(refit.failureH-24)*60)&&
      near(+csv.fixed_rmse_mm,expectedFixed,1e-5)&&near(+csv.free_rmse_mm,expectedFree,1e-5)&&
      near(parseFloat(page.query('.v22split div')[0].style.width),192/241*100,1e-5)&&
      bars.length===2&&near(bars[1]/bars[0],ratio,1e-4))
    cleanup()
  }
  const after=selectModel(synthetic(24,1.2,23))
  check('Cruce fijo dentro de reserva · solo se admite el libre',after.fixed===null&&after.chosen==='free')
  const bad=[2,191,192,240].map(index=>base.map((row,i)=>i===index?{...row,los:null}:row))
  bad.push(base.slice(0,7),base.map(r=>({time:r.time,los:3})))
  check('Abstención por huecos a ambos lados del corte, historial corto o reposo',
    bad.every(rows=>{const r=selectModel(rows);return r.fit===null&&r.chosen===null&&r.fixed===null&&r.free===null}))
  const exact=[]
  for(let cut=12;cut<=23;cut++){
    const result=selectModel(synthetic(24,1,cut))
    exact.push({cut,chosen:result.chosen,error:result.fit?60*(result.fit.failureH-24):Infinity})
  }
  check('Magnitud del error en modelo logarítmico',maxAbs(exact.map(x=>x.error))<.5&&exact.every(x=>x.chosen==='fixed'),
    {cortesQuePrefierenLibre:exact.filter(x=>x.chosen==='free').map(x=>x.cut)})
  const hidden=mount(ChoiceView,{rows:base,truth:null})
  const [csv]=await hidden.csv()
  check('Sin referencia en la selección',csv.chosen==='free'&&csv.reference_h===''&&csv.error_min===''&&
    Math.abs(+csv.estimate_h-24)*60<.5)
  cleanup()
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
let calibration23
async function test23({mount,cleanup}){
  const {conformalRadius,runCalibration,simulateIndependentCase,selectModel,CalibrationView}=
    load('calibration.ts','modelChoice.ts','CalibrationView.tsx')
  const samples=Object.freeze([8,4,2,2,8,2,1,7,9])
  check('Rangos finitos, empates y tamaño insuficiente',conformalRadius(samples,.9)===9&&
    conformalRadius(samples,.4)===2&&conformalRadius(samples.slice(1),.9)===null&&
    conformalRadius([], .8)===null)
  const worker=workerHarness('calibration.worker.ts')
  const page=mount(CalibrationView,{})
  page.fireEvent.click(page.query('button').find(b=>b.textContent.includes('Ejecutar')))
  calibration23=worker.outputs[0]
  const csv=await page.csv()
  const grid=page.query('.v23grid button')
  check('Worker, 100 celdas de evaluación y 200 registros CSV',equal(worker.inputs[0],{seed:23,noiseSigma:.05,coverage:.9})&&
    grid.length===100&&csv.length===200&&grid.every((b,i)=>b.dataset.result===String(calibration23.cases[i+100].covered))&&
    csv.every((r,i)=>r.id===calibration23.cases[i].id&&+r.runSeed===23&&+r.nominalCoverage===.9&&+r.cutoffH===20&&
      near(+r.radiusH,calibration23.radiusH)&&r.covered===String(calibration23.cases[i].covered??'')))
  page.fireEvent.change(page.query('select')[0],{target:{value:'0.8'}})
  check('Cambio de parámetros invalida resultados y descarga',!page.query('.v23grid button').length&&
    page.query('button').find(b=>/csv/i.test(b.textContent)).disabled)
  cleanup()
  for(const result of [calibration23,runCalibration({noiseSigma:.2}),runCalibration({noiseSigma:1})]){
    const c=result.cases.filter(x=>x.split==='calibration')
    const e=result.cases.filter(x=>x.split==='evaluation')
    const score=x=>Math.abs(x.failureH-x.predictionH)
    const scores=c.filter(x=>x.predictionH!==null).map(score)
    // Primer radio que contiene al menos el 90 % de n+1 errores. Sin ordenar.
    const eligible=scores.filter(x=>10*scores.filter(y=>y<=x).length>=9*(scores.length+1))
    const radius=eligible.length?Math.min(...eligible):null
    const issued=e.filter(x=>x.predictionH!==null)
    const covered=x=>x.failureH>=x.predictionH-radius&&x.failureH<=x.predictionH+radius
    const hits=radius===null?0:issued.filter(covered).length
    const rate=!issued.length||radius===null?null:hits/issued.length
    check('Separación y radio 90 % · σ='+result.noiseSigma,c.length===100&&e.length===100&&
      new Set(result.cases.map(r=>r.id)).size===200&&new Set(result.cases.map(r=>r.seed)).size===200&&
      new Set(result.cases.map(r=>[r.failureH,r.p,r.amplitude].join('/'))).size===200&&
      result.calibrationEmitted===scores.length&&result.calibrationAbstentions===100-scores.length&&
      result.radiusH===radius&&result.widthH===(radius===null?null:2*radius)&&
      c.every(x=>x.lowerH===null&&x.upperH===null&&x.covered===null),
      {n:scores.length,rank:Math.ceil(.9*(scores.length+1)),radius})
    check('Intervalos y cobertura condicional · σ='+result.noiseSigma,
      result.evaluationEmitted===issued.length&&result.evaluationAbstentions===100-issued.length&&
      result.evaluationCovered===hits&&result.empiricalCoverage===rate&&
      e.every(x=>x.predictionH===null||radius===null?x.lowerH===null&&x.upperH===null&&x.covered===null:
        near(x.lowerH,x.predictionH-radius)&&near(x.upperH,x.predictionH+radius)&&x.covered===covered(x)),
      {hits,count:issued.length,rate})
  }
  let mismatches=0
  const residuals=[]
  for(const [i,r] of calibration23.cases.entries()){
    const {rows,parameters}=simulateIndependentCase(23,r.split,i%100,'noise',.05)
    const expected=synthetic(r.failureH,r.p,20,r.failureH*r.amplitude)
    const selected=selectModel(rows.map(({time,los})=>({time,los})))
    if(rows.length!==241||rows.some((row,j)=>row.time!==j/12||row.los===null||Object.keys(row).length!==2)||
      parameters.seed!==r.seed||r.failureH<22||r.failureH>32||r.p<.75||r.p>1.25||r.amplitude<.3||r.amplitude>1.2||
      selected.chosen!==r.chosen||(selected.fit?.failureH??null)!==r.predictionH||
      r.errorH!==(r.predictionH===null?null:r.predictionH-r.failureH))mismatches++
    for(const [j,row] of rows.entries())residuals.push(row.los-expected[j].los)
  }
  check('200 prefijos sin etiquetas, 48.200 residuos contra cuadratura',
    !mismatches&&Math.abs(mean(residuals))<.001&&Math.abs(rms(residuals)-.05)<.001,
    {mismatches,mean:mean(residuals),rms:rms(residuals)})
}
async function test24({mount,cleanup}){
  const {ValidationView,simulateIndependentCase,selectModel,FailureLab}=load(
    'validation.ts','ValidationView.tsx','calibration.ts','modelChoice.ts','FailureLab.tsx','VoightView.tsx')
  // Recorre la ruta del diálogo real incluyendo fuente, fecha de corte y leyenda.
  const lab=mount(FailureLab,{})
  const dialog=document.querySelector('dialog')
  dialog.showModal=()=>dialog.open=true
  lab.fireEvent.click(lab.query('button')[0])
  for(const name of ['Voight','Modelos','Selección']){
    lab.fireEvent.click([...dialog.querySelectorAll('nav button')].find(b=>b.textContent===name))
    const picker=dialog.querySelector('select')
    check('Selector LOS de '+name+' · potencias p explícitas',
      picker.querySelector('[value=slow]').textContent.includes('p = 0,8')&&
      picker.querySelector('[value=fast]').textContent.includes('p = 1,2'))
    if(name==='Voight'){
      lab.fireEvent.change(picker,{target:{value:'clean'}})
      for(const i of [180,240]){
        lab.fireEvent.change(dialog.querySelector('input[type=range]'),{target:{value:String(i)}})
        const [line,curve]=[...dialog.querySelectorAll('.vv svg polyline')].map(r=>r.getAttribute('points').split(' '))
        const marker=dialog.querySelector('.vv svg path[stroke-dasharray]').getAttribute('d')
        check('Corte vertical de Voight · '+i/12+' h',line.length===i+1&&line.at(-1)===curve[0]&&
          near(parseFloat(marker.slice(1)),parseFloat(curve[0]))&&
          dialog.textContent.includes('Línea vertical · corte '+i/12+',00 h'))
      }
    }
  }
  cleanup()
  const worker=workerHarness('validation.worker.ts')
  const page=mount(ValidationView,{})
  const groups=['ideal','noise','perturbation','interruption','control']
  const numeric=(x,y)=>y===null?x===null:near(x,y)
  const countTrue=(a,f)=>a.reduce((n,r)=>n+Number(f(r)),0)
  const format=(v,k,unit='')=>v===null?'—':(v*k).toFixed(1).replace(/^-0[.]0$/,'0.0').replace('.',',')+unit
  const calibration=calibration23
  const radius=calibration.radiusH
  for(const count of [1000,500]){
    if(count===500)page.fireEvent.change(page.query('select')[0],{target:{value:'500'}})
    page.fireEvent.click(page.query('button').find(b=>b.textContent.includes('Ejecutar')))
    const result=worker.outputs.at(-1)
    const rows=result.cases
    const combined=rows.concat(calibration.cases)
    check('Semillas y parámetros disjuntos en tres bancos · '+count,
      equal(worker.inputs.at(-1),{seed:24,count})&&result.seed===24&&result.count===count&&
      result.nominalCoverage===.9&&result.lateThresholdH*60===1&&result.cutoffH===20&&
      result.radiusH===radius&&rows.length===count&&
      new Set(combined.map(r=>r.seed)).size===combined.length&&new Set(combined.map(r=>r.id)).size===combined.length&&
      new Set(combined.map(r=>[r.failureH,r.p,r.amplitude].join('/'))).size===combined.length)
    const table=page.query('.v24row:not(.v24head)')
    for(const [i,group] of groups.entries()){
      const sub=rows.filter(r=>r.group===group)
      const g=result.groups.find(g=>g.group===group)
      const emitted=sub.filter(r=>r.predictionH!==null)
      const n=emitted.length, isControl=group==='control'
      const errors=isControl?[]:emitted.map(r=>60*(r.predictionH-r.failureH))
      const m=errors.length
      const mae=m?mean(errors.map(Math.abs)):null,bias=m?mean(errors):null
      const late=countTrue(errors,x=>x>1), hits=countTrue(errors,x=>Math.abs(x)<=60*radius)
      const lateRate=m?late/m:null,coverage=m?hits/m:null
      const coveredByLimits=r=>r.lowerH<=r.failureH&&r.failureH<=r.upperH
      const flags=sub.every(r=>{
        const issued=r.predictionH!==null, valid=issued&&!isControl
        return (r.failureH===null)===isControl&&
          numeric(r.errorH,valid?r.predictionH-r.failureH:null)&&r.falsePositive===(isControl?issued:null)&&
          r.late===(valid?60*(r.predictionH-r.failureH)>1:null)&&r.covered===(valid?coveredByLimits(r):null)&&
          numeric(r.lowerH,issued?r.predictionH-radius:null)&&numeric(r.upperH,issued?r.predictionH+radius:null)
      })
      check('Recuento independiente '+group+' · '+count,flags&&sub.length===count/5&&g.count===sub.length&&
        g.emitted===n&&g.abstentions===sub.length-n&&g.forecastRate===n/sub.length&&
        numeric(g.maeH,m?mae/60:null)&&numeric(g.biasH,m?bias/60:null)&&g.lateCount===late&&
        g.coverage===coverage&&g.lateRate===lateRate&&g.falsePositiveCount===(isControl?n:0)&&
        g.falsePositiveRate===(isControl?n/sub.length:null),
        {n,total:sub.length,maeMin:mae,biasMin:bias,late,hits,coverage,fp:isControl?n:null})
      const displayed=[...table[i].querySelectorAll('span')].map(s=>s.textContent)
      check('Tabla y barra '+group+' · '+count,equal(displayed,
        [format(mae,1),format(bias,1),format(lateRate,100,' %'),format(coverage,100,' %')])&&
        near(parseFloat(table[i].querySelector('i').style.width),100*n/sub.length,1e-5))
    }
    const allControl=rows.filter(r=>r.group==='control')
    const fpAll=countTrue(allControl,r=>r.predictionH!==null)
    const kpis=page.query('.vv-kpis b').map(b=>b.textContent)
    check('Resumen de falsas emisiones, sin cero negativo · '+count,
      kpis[2]===format(fpAll/allControl.length,100,' %')&&
      page.container.textContent.includes(fpAll+'/'+allControl.length+' falsas emisiones')&&
      !table.some(row=>[...row.querySelectorAll('span')].some(s=>s.textContent==='-0,0')))
    const csv=await page.csv()
    check('CSV completo con parámetros y banderas · '+count,csv.length===count&&csv.every((r,i)=>
      +r.runSeed===24&&+r.calibrationSeed===23&&+r.cutoffH===20&&+r.nominalCoverage===.9&&+r.radiusH===radius&&
      +r.lateThresholdH===1/60&&Object.keys(rows[i]).every(key=>r[key]===String(rows[i][key]??''))))
    for(const sign of [-1,0,1]){
      const sub=rows.filter(r=>r.group==='control'&&Math.sign(r.perturbation??0)===sign)
      const label=['Deriva negativa','Sin deriva','Deriva positiva'][sign+1]
      const fp=countTrue(sub,r=>r.predictionH!==null)
      check('Controles y desglose en pantalla · '+label+' · '+count,
        page.container.textContent.includes(label+' '+fp+'/'+sub.length),{total:sub.length,fp})
    }
    if(count===500)check('Los 500 ensayos repiten el primer tramo de 1.000',equal(rows,worker.outputs[0].cases.slice(0,500)))
    if(count===1000){
      let mismatch=0, returned=0, gaps=0
      const noise=[]
      for(const [i,r] of rows.entries()){
        const {rows:series,parameters}=simulateIndependentCase(24,'stress',i,r.group,.05)
        const decision=selectModel(series.map(({time,los})=>({time,los})))
        if(parameters.seed!==r.seed||(decision.fit?.failureH??null)!==r.predictionH||decision.chosen!==r.chosen)mismatch++
        const ideal=r.failureH!==null?synthetic(r.failureH,r.p,20,r.failureH*r.amplitude):null
        const missing=series.filter(x=>x.los===null)
        if(r.group==='interruption'){
          if(missing.length<6||missing[0]?.time!==r.interruptionH||r.predictionH!==null)mismatch++
          if(series.at(-1).los!==null)returned++
          gaps++
        }else if(missing.length)mismatch++
        if(r.lastObservationH!==series.filter(x=>x.los!==null).at(-1)?.time)mismatch++
        for(const [j,x] of series.entries()){
          if(x.los===null)continue
          const signal=ideal?ideal[j].los:r.amplitude*x.time
          const residual=x.los-signal-(r.perturbation??0)*(x.time/20)**2
          if(r.group==='ideal'){if(!near(residual,0))mismatch++}
          else noise.push(residual)
        }
      }
      check('Regeneración de 1.000 prefijos, deriva y ausencias',!mismatch&&gaps===200&&returned>0&&returned<200&&
        Math.abs(rms(noise)-.05)<.001&&Math.abs(mean(noise))<.001,{mismatch,gaps,returned,rms:rms(noise),mean:mean(noise)})
    }
  }
  cleanup()
}
test20()
const dom=setupDom()
await ui20(dom)
if(stage>=21)await test21(dom)
if(stage>=22)await test22(dom)
if(stage>=23)await test23(dom)
if(stage>=24)await test24(dom)
dom.close()
console.log({stage,passed,failed})
process.exitCode=failed?1:0
