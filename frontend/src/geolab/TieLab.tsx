import {useState} from 'react'
import type {SaveFile} from './VoightView'
import {TieView} from './TieView'
import {CheckTieView} from './CheckTieView'
import './AirView.css'

const tabs=['Testigos','Prisma','GNSS','Fusión','Validación cruzada']
export function TieLab({save}:{save:SaveFile}){
 const [stage,choose]=useState(40)
 return <section className="vv air tie-lab">
  <nav className="air-nav" aria-label="Ensayos multisensor">
   {tabs.map((title,i)=><button key={title} type="button" aria-pressed={stage===40+i} onClick={()=>choose(40+i)}>{title}</button>)}
  </nav>
  {stage===44?<CheckTieView save={save}/>:<TieView stage={stage} save={save}/>}
  <p className="air-note">Ensayo sintético independiente de la malla 3D · LOS positiva al alejarse del radar · Sin uso operacional.</p>
 </section>
}
