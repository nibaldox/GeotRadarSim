import { useMemo } from 'react'
import { matrix, matrixCsv } from './matrix'
import { caseLabels } from './failureCases'
import './MatrixView.css'

const fmt = new Intl.NumberFormat('es-CL',{maximumFractionDigits:2})
const val = (n:number|null) => n===null?'—':fmt.format(n)

export function MatrixView({speed,fit,save}:{speed:number;fit:number;save:(name:string,b:Blob)=>void}) {
  const data=useMemo(()=>matrix(speed,fit),[speed,fit])
  const runs=data.flatMap(r=>r.runs)
  const controls=data.filter(r=>r.control)
  const falseCuts=controls.reduce((sum,r)=>sum+r.issued,0)
  const tested=controls.reduce((sum,r)=>sum+r.total,0)
  return <section className="forecast-matrix">
    <header><div><h3>Prueba comparativa</h3>
      <p>9 escenarios · {runs.length} ensayos · cadencia de 5 min · cortes hasta las 20 h</p></div>
      <button type="button" className="btn-compact" onClick={()=>save('matriz-'+speed+'-'+fit+'.csv',
        new Blob([matrixCsv(data,speed,fit)],{type:'text/csv;charset=utf-8'}))}>Descargar matriz CSV</button>
    </header>
    <div className="fm-banner"><b>Colapso de referencia a las 24 h</b>
      <span>Controles sin colapso · {falseCuts} emisiones falsas en {tested} cortes evaluables</span></div>
    <table>
      <thead><tr><th>Escenario</th><th>Ensayos</th><th>Emisiones / cortes</th><th>Error absoluto<br/>medio (min)</th><th>Pronóstico medio<br/>al corte de 20 h</th><th>Emisiones<br/>a las 20 h</th></tr></thead>
      <tbody>{data.map(row=><tr key={row.name} className={row.control?'control-row':''}>
        <th>{caseLabels[row.name]}</th>
        <td data-label="Ensayos">{row.runs.length}</td>
        <td data-label="Emisiones / cortes">{row.issued} / {row.total}
          <div className="fm-track"><i style={{width:(row.total ? row.issued/row.total*100 : 0)+'%'}}/></div></td>
        <td data-label="Error medio abs. (min)">{val(row.mae)}</td>
        <td data-label="Pronóstico a las 20 h">{row.last===null?'—':val(row.last)+' h'}</td>
        <td data-label="Emisiones a las 20 h">{row.lastCount} / {row.runs.length}</td>
      </tr>)}</tbody>
    </table>
    <p>Se aplica la misma configuración a todos los casos. Los ensayos con perturbaciones usan cinco semillas fijas. Se evalúa cada 30 min tras completar las dos ventanas. Las barras indican frecuencia de emisión, no exactitud.</p>
    <p>El error incluye solo pronósticos emitidos en casos con colapso. Cada emisión en un control cuenta como un corte falso. Las ventanas se solapan. Estos resultados sintéticos no validan alarmas operacionales.</p>
  </section>
}
