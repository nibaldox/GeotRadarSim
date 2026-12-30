// Desde la raíz del repositorio, ejecutar node tools/atlas/revisar.mjs
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {existsSync} from 'node:fs'
const path=rel=>fileURLToPath(new URL(rel,import.meta.url))
if(!existsSync(path('../../frontend/src/geolab/auditCases.ts')))throw Error('Falta el módulo de auditoría de GEOLAB')
const pilot=spawnSync(process.execPath,[path('piloto.mjs')],{encoding:'utf8'})
if(pilot.status!==0)throw Error(pilot.stderr || 'Error de ejecución del piloto')
const ids=flag=>pilot.stdout.split('\n').filter(x=>x.split(' ')[1]===flag).map(x=>x.split(' ')[0]).sort().join(',')
if(ids('BLOQUEADO')!=='E1,R9,T2,U4,X3'||ids('CONFORME')!=='H7,L3,P6,W5,Z8')throw Error('El piloto no coincide con los diez casos de referencia')
console.log('Piloto de caja negra · 10/10')
const motor=spawnSync(process.execPath,[path('validar.mjs'),path('../../frontend')],{stdio:'inherit'})
process.exitCode=motor.status??1
if(motor.status===0){
  const tests=spawnSync(process.execPath,[path('voight.mjs'),path('../../frontend'),'24'],{stdio:'inherit'})
  process.exitCode=tests.status??1
}
if(process.exitCode===0){
  const air=spawnSync(process.execPath,[path('air.mjs'),path('../../frontend'),'29'],{stdio:'inherit'})
  process.exitCode=air.status??1
}
if(process.exitCode===0){
  const result=spawnSync(process.execPath,[path('adaptiveAir.mjs'),path('../../frontend'),'34'],{stdio:'inherit'})
  process.exitCode=result.status??1
}
if(process.exitCode===0){
  const network=spawnSync(process.execPath,[path('red.mjs'),path('../../frontend'),'39'],{stdio:'inherit'})
  process.exitCode=network.status??1
}
if(process.exitCode===0){
  const tie=spawnSync(process.execPath,[path('tie.mjs'),path('../../frontend'),'44'],{stdio:'inherit'})
  process.exitCode=tie.status??1
}
if(process.exitCode===0){
  const bench=spawnSync(process.execPath,[path('bench.mjs'),path('../../frontend'),'49'],{stdio:'inherit'})
  process.exitCode=bench.status??1
}
if(process.exitCode===0){
  const dynamic=spawnSync(process.execPath,[path('dynamic.mjs'),path('../../frontend'),'54'],{stdio:'inherit'})
  process.exitCode=dynamic.status??1
}
if(process.exitCode===0){
  const rupture=spawnSync(process.execPath,[path('rupture.mjs'),path('../../frontend'),'65'],{stdio:'inherit'})
  process.exitCode=rupture.status??1
}
if(process.exitCode===0){
  const cascade=spawnSync(process.execPath,[path('cascade.mjs'),path('../../frontend'),'75'],{stdio:'inherit'})
  process.exitCode=cascade.status??1
}
if(process.exitCode===0){
  const pit=spawnSync(process.execPath,[path('pit.mjs'),path('../../frontend'),'85'],{stdio:'inherit'})
  process.exitCode=pit.status??1
}
if(process.exitCode===0){
  const slide=spawnSync(process.execPath,[path('slide.mjs'),path('../../frontend'),'95'],{stdio:'inherit'})
  process.exitCode=slide.status??1
}
if(process.exitCode===0){
  const rocks=spawnSync(process.execPath,[path('rocks.mjs'),path('../../frontend'),'105'],{stdio:'inherit'})
  process.exitCode=rocks.status??1
}
if(process.exitCode===0){
  const flow=spawnSync(process.execPath,[path('flow.mjs'),path('../../frontend'),'115'],{stdio:'inherit'})
  process.exitCode=flow.status??1
}
if(process.exitCode===0){
  const echo=spawnSync(process.execPath,[path('echo.mjs'),path('../../frontend'),'125'],{stdio:'inherit'})
  process.exitCode=echo.status??1
}
