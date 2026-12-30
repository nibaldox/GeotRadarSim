import {tie} from './tie'

export const rates=[0,.5,-.5] as const

/** Comparación pareada. El indicador no utiliza la verdad ni condiciona la corrección continua. */
export function checkTie(sigma=.5,count=200){
 if(![.5,1].includes(sigma)||!Number.isInteger(count)||count<1||count>200)throw RangeError('Ensayo fuera de rango')
 return rates.flatMap(speed=>Array.from({length:count},(_,i)=>{
  const seed=25+i
  const rows=tie(seed,speed,'full',sigma)
  const r=rows[rows.length-1]!
  if(r.time!==20)throw Error('Se requiere el corte común de 20 h')
  return {seed,speed,sigma,...r,
    radarError:r.radar===null?null:r.radar-r.truth,
    correctedError:r.corrected===null?null:r.corrected-r.truth,
    gatedError:r.flag===null||r.radar===null||r.fused===null?null:r.radar+(r.flag?r.fused:0)-r.truth}
 }))
}
export type CheckRows=ReturnType<typeof checkTie>

export function summarizeTie(rows:CheckRows){
 return rates.map(speed=>{
  const group=rows.filter(r=>r.speed===speed)
  const shared=group.filter(r=>r.radarError!==null&&r.correctedError!==null&&r.gatedError!==null)
  const mae=(key:'radarError'|'correctedError'|'gatedError')=>shared.length?
    shared.reduce((sum,r)=>sum+Math.abs(r[key]!),0)/shared.length:null
  return {speed,n:group.length,used:shared.length,available:group.filter(r=>r.flag!==null).length,
   flagged:group.filter(r=>r.flag===true).length,radar:mae('radarError'),corrected:mae('correctedError'),gated:mae('gatedError')}
 })
}
