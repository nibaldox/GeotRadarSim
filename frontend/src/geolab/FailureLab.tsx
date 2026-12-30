import {TieLab} from './TieLab'
import {AirView} from './AirView'
import {ValidationView} from './ValidationView'
import {CalibrationView} from './CalibrationView'
import {ChoiceView} from './ChoiceView'
import {ModelsView} from './ModelsView'
import {VoightView} from './VoightView'
import {AuditView} from './AuditView'
import { DatasetView } from './DatasetView'
import { RadarView } from './RadarView'
import {defaultZones} from './zones'
import { ZonesView } from './ZonesView'
import { MonteCarlo } from './MonteCarlo'
import { AdaptiveView } from './AdaptiveView'
import { MatrixView } from './MatrixView'
import { Backtest } from './Backtest'
import { useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { caseLabels, failureCase, type CaseName } from './failureCases'
import { predict } from './forecast'
import { ForecastView } from './ForecastView'
import type { MeasuredRow } from './instrument'
import type { PixelSource } from './pixels'
import './FailureLab.css'

type Props = {
  source?: MeasuredRow[]
  pixels?: PixelSource
  reference?: number | null
  save: (filename:string, blob:Blob) => void
}
export function FailureLab(props:Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [opened,setOpened] = useState(false)
  return <>
    <button type="button" className="btn-compact primary failure-trigger" onClick={() => {
      setOpened(true)
      dialog.current?.showModal()
    }}>Pronóstico de falla</button>
    {createPortal(<dialog className="failure-dialog" ref={dialog} aria-label="Pronóstico de falla" onClose={() => setOpened(false)}>
      {opened && <FailureBody {...props} close={() => dialog.current?.close()} />}
    </dialog>,document.body)}
  </>
}

const fmt = new Intl.NumberFormat('es-CL',{maximumFractionDigits:3})
function FailureBody({source,pixels,reference,save,close}:Props & {close:()=>void}) {
  const ids = useMemo(() => Array.from(new Set(source?.map(r=>r.radar))),[source])
  const [zones,setZones] = useState(defaultZones)
  const [tab,setTab] = useState('forecast')
  const [which,setWhich] = useState<CaseName|'active'>(source ? 'active' : 'noise')
  const [radar,setRadar] = useState(ids[0] ?? '')
  const [pixel,setPixel] = useState('')
  const [target,setTarget] = useState(24)
  const [speed,setSpeed] = useState(60)
  const [fit,setFit] = useState(180)
  const [cursor,setCursor] = useState(20)
  const [reveal,setReveal] = useState(false)
  const active = which==='active'
  const series = useMemo(() => {
    if (which !== 'active') return failureCase(which,target)
    const truth = reference ?? null
    if (pixels?.history && pixel !== '') {
      const flat = Number(pixel)
      if (!Number.isInteger(flat) || flat<0 || !pixels.frame(radar,0).indices.includes(flat)) return { observed:[],truth }
      return {observed:pixels.history(radar,flat,0).map(({time,los})=>({time,los})),truth}
    }
    return {observed:source?.filter(r=>r.radar===radar).map(r=>({time:r.time_h,los:r.los_mm})) ?? [],truth}
  },[source,which,target,radar,reference,pixel,pixels])
  const truth = reveal ? series.truth : null
  const last = series.observed.length - 1
  const dt = series.observed[1]?.time ?? 1/12
  const index = Math.max(0,Math.min(last,Math.round(cursor/dt)))
  const rows = useMemo(()=>series.observed.slice(0,index+1),[series,index])
  const cutoff = rows[index]?.time ?? 0
  const forecast = useMemo(()=>rows.length >= 2 ? predict(rows,speed,fit) : null,[rows,speed,fit])
  function exportObservations() {
    save('lecturas-los.jsonl',new Blob([rows.map(r=>JSON.stringify({ time_h:r.time,los_mm:r.los })).join('\n')+'\n'],{type:'application/x-ndjson'}))
  }
  return <>
    <header className="failure-head"><div><small>GEOLAB · ENSAYO SINTÉTICO</small><h2>Pronóstico de falla</h2></div>
      <button type="button" className="btn-compact" onClick={close}>Cerrar</button></header>
    <nav className="failure-nav" aria-label="Análisis de falla">
      <button type="button" aria-pressed={tab==='forecast'} onClick={()=>setTab('forecast')}>Velocidad inversa</button>
      <button type="button" aria-pressed={tab==='history'} onClick={()=>setTab('history')}>Retrospectiva</button>
      <button type="button" aria-pressed={tab==='matrix'} onClick={()=>setTab('matrix')}>Comparar escenarios</button>
      <button type="button" aria-pressed={tab==='adaptive'} onClick={() => setTab('adaptive')}>Adaptativa</button>
      <button type="button" aria-pressed={tab==='mc'} onClick={() => setTab('mc')}>Monte Carlo</button>
      <button type="button" aria-pressed={tab==='zones'} onClick={() => setTab('zones')}>Polígonos</button>
      <button type="button" aria-pressed={tab==='multi'} onClick={() => setTab('multi')}>Multirradar</button>
      <button type="button" aria-pressed={tab==='batch'} onClick={() => setTab('batch')}>Datos VIGÍA</button>
      <button type="button" aria-pressed={tab==='audit'} onClick={()=>setTab('audit')}>Auditoría</button>
      <button type="button" aria-pressed={tab==='voight'} onClick={()=>setTab('voight')}>Voight</button>
      <button type="button" aria-pressed={tab==='models'} onClick={()=>setTab('models')}>Modelos</button>
      <button type="button" aria-pressed={tab==='choice'} onClick={()=>setTab('choice')}>Selección</button>
      <button type="button" aria-pressed={tab==='calibrate'} onClick={()=>setTab('calibrate')}>Calibración</button>
      <button type="button" aria-pressed={tab==='validate'} onClick={()=>setTab('validate')}>Validación</button>
      <button type="button" aria-pressed={tab==='air'} onClick={()=>setTab('air')}>Atmósfera</button>
      <button type="button" aria-pressed={tab==='tie'} onClick={()=>setTab('tie')}>Multisensor</button>
    </nav>
    {tab==='tie' ? <TieLab save={save}/> : tab==='air' ? <AirView save={save}/> :
     tab==='validate' ? <ValidationView save={save}/> :
     tab==='calibrate' ? <CalibrationView save={save}/> :
     tab==='audit' ? <AuditView save={save}/> :
     tab==='batch' ? <DatasetView save={save}/> :
     tab==='multi' ? <RadarView zones={zones} source={source} save={save}/> :
     tab==='zones' ? <ZonesView initial={zones} onChange={setZones} save={save}/> : <>
    <div className="failure-controls">
      {tab!=='matrix' && <>
      <label>Serie LOS<select value={which} onChange={e=>{setWhich(e.target.value as typeof which);setReveal(false);setCursor(20)}}>
        {source && <option value="active">Simulación actual</option>}
        {Object.entries(caseLabels).map(([name,text])=><option key={name} value={name}>{['voight','models','choice'].includes(tab)?text.replace('exponente ', 'p = '):text}</option>)}
      </select></label>
      {active && <label>Radar del pronóstico<select value={radar} onChange={e=>setRadar(e.target.value)}>
        {ids.map(id=><option key={id}>{id}</option>)}</select></label>}
      {active && pixels?.history && <label>Píxel DTM<input type="number" min="0" step="1" value={pixel} placeholder="Media" onChange={e=>setPixel(e.target.value)}/></label>}
      {!active && series.truth!==null && <label>Colapso (h)<select value={target} onChange={e=>setTarget(Number(e.target.value))}>
        {[12,18,24,30,36].map(h=><option key={h}>{h}</option>)}</select></label>}
      </>}
      {tab!=='adaptive' && tab!=='choice' && tab!=='models' && tab!=='voight' && <>
      <label>Velocidad (min)<select value={speed} onChange={e=>setSpeed(Number(e.target.value))}>
        {[30,60,120,180].map(m=><option key={m}>{m}</option>)}</select></label>
      <label>Ajuste inverso (min)<select value={fit} onChange={e=>setFit(Number(e.target.value))}>
        {[60,120,180,360,720].map(m=><option key={m}>{m}</option>)}</select></label>
      </>}
      {tab!=='matrix' && <label className="failure-reveal"><input type="checkbox" disabled={series.truth===null} checked={reveal && series.truth!==null}
        onChange={e=>setReveal(e.target.checked)}/>Ver referencia</label>}
    </div>
    {tab==='matrix' ? <MatrixView speed={speed} fit={fit} save={save}/> : last<0 ? <p role="alert">Elige un índice DTM del polígono o deja el campo en blanco para usar la media.</p> : <>
      <label className="failure-time"><span>Corte <b>{fmt.format(cutoff)} h</b></span>
        <input type="range" aria-label="Corte del pronóstico" min={0} max={last} value={index}
          onChange={e=>setCursor(series.observed[Number(e.target.value)]!.time)} />
        <span>{rows.length} muestras</span></label>
      {tab==='choice' ? <ChoiceView rows={rows} truth={truth} save={save}/> :
       tab==='models' ? <ModelsView rows={rows} truth={truth} save={save}/> :
       tab==='voight' ? <VoightView rows={rows} truth={truth} save={save}/> :
       tab==='mc' ? <MonteCarlo rows={rows} truth={truth} speed={speed} fit={fit} save={save}/> :
       tab==='adaptive' ? <AdaptiveView rows={rows} truth={truth} save={save} apply={(s,f)=>{setSpeed(s);setFit(f);setTab('forecast')}}/> :
       tab==='history' ? <Backtest rows={rows} truth={truth} speedMin={speed} fitMin={fit} save={save} /> : forecast ? <>
        <ForecastView rows={rows} forecast={forecast} cutoff={cutoff} truth={truth}/>
        <div className="failure-actions">
          <button type="button" className="btn-compact" onClick={exportObservations}>Lecturas JSONL</button>
          <button type="button" className="btn-compact" onClick={()=>save('pronostico-'+Math.round(cutoff*60)+'min.json',
            new Blob([JSON.stringify({cutoff_h:cutoff, speed_min:speed,fit_min:fit, ...forecast,
              ...(truth!==null && {reference_h:truth})},null,2)],{type:'application/json'}))}>Pronóstico JSON</button>
        </div>
      </> : <p>Avanza el corte para reunir lecturas.</p>}
      <p className="failure-note">Horas desde el inicio. Solo se usan lecturas hasta el corte. La referencia se usa para evaluar el error. Ensayo sintético sin validez para decisiones operacionales.</p>
    </>}
    </>}
  </>
}
