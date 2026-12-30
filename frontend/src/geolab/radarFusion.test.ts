import {it,expect} from 'vitest'
import {combine,fusion,projection,stations} from './radarFusion'
import {defaultZones,zoneStates} from './zones'

it('reconstruye la magnitud firmada sin cancelar proyecciones opuestas',()=>{
  const factors=stations.map(r=>projection(120,90,75,r.position))
  expect(factors[0]).toBeGreaterThan(0)
  expect(factors[1]).toBeLessThan(0)
  expect(combine(factors.map(f=>-8*f),factors).estimated).toBeCloseTo(-8,9)
  expect(combine([0,0,null],[1,1,1]).estimated).toBe(0)
  expect(combine([1,2,null],[1,0.1,1]).estimated).toBeNull()
})
it('conserva huecos y recupera una guía sintética a partir de dos radares',()=>{
  const zone=zoneStates(defaultZones,0)[0]!
  const setup={zone:zone.id,active:[true,true,true],sigma:0,azimuth:45,outage:true}
  const output=fusion(defaultZones,setup,204)
  expect(output.records[204]!.measurements[1]).toBeNull()
  expect(output.records[204]!.estimated).toBeCloseTo(zoneStates(defaultZones,17)[0]!.los!,7)
  expect(fusion(defaultZones,{...setup,active:[false,true,false]},204).records[204]!.estimated).toBeNull()
})
