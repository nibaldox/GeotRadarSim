// Caja negra. Sin dependencias del simulador ni claves de respuesta.
import {readFileSync} from 'node:fs'
const rows=JSON.parse(readFileSync(new URL('piloto.json',import.meta.url),'utf8'))
for (const {id,input:i,output:o} of rows) {
  let observed,expected
  if ('radar_m' in i) {
    const r=i.target_m.map((x,k)=>x-i.radar_m[k])
    expected=r.reduce((s,x,k)=>s+x*i.movement_mm[k],0)/Math.hypot(...r)
    observed=o.los_mm
  } else if ('cut_min' in i) {
    const prefix=i.los_mm.filter((_,k)=>i.t_min[k]<=i.cut_min)
    expected=prefix.reduce((a,b)=>a+b,0)/prefix.length
    observed=o.mean_to_cut_mm
  } else if ('t_min' in i) {
    expected=60*(i.los_mm[1]-i.los_mm[0])/(i.t_min[1]-i.t_min[0])
    observed=o.v_mm_hr
  } else if ('visible' in i) {
    expected=i.visible?i.projected_mm:null
    observed=o.observed_mm
  } else if (i.group_by==='case_id') {
    const members=Object.values(o).flatMap(a=>[...new Set(a)])
    expected=0
    observed=members.length-new Set(members).size
  } else throw Error(id)
  const ok=observed===expected||[observed,expected].every(Number.isFinite)&&Math.abs(observed-expected)<=1e-8*(1+Math.abs(expected))
  console.log(id,ok?'CONFORME':'BLOQUEADO',{expected,observed})
}
