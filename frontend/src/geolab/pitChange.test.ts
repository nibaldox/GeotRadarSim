import {expect,it} from 'vitest'
import {demoPit,preset,advance,encodePit,decodePit,request,records} from './pitChange'
import {zone,PIT_DEFAULT} from './pitBlock'
const b=demoPit(),vertices=preset(b,'N'),z=zone(b,vertices,PIT_DEFAULT)
it('la extracción conserva el volumen y no muta el terreno',()=>{
 const backup=JSON.stringify(b.grid)
 for(const hour of [0,12,18,24]){
  const frame=advance(b,z,hour,100)
  expect(frame.removed).toBeCloseTo(z.volume*(hour/24)**2,6)
  expect(frame.placed+frame.exported).toBeCloseTo(frame.removed,6)
  expect(frame.delta.reduce((a,x)=>a+x,0)*25).toBeCloseTo(-frame.exported,6)
 }
 expect(JSON.stringify(b.grid)).toEqual(backup)
})
it('contabiliza bordes y huecos sin rellenar NoData',()=>{
 const g=advance(b,z,24,900)
 expect(g.exported).toBeCloseTo(z.volume,6)
 const hole=demoPit()
 const p=z.cells[0]!
 hole.grid[Math.floor(p.i/b.coverage.grid_cols)]![p.i%b.coverage.grid_cols]=NaN
 const test=advance(hole,z,24,0)
 expect(test.exported).toBeCloseTo(p.thickness*25,6)
 expect(()=>advance(b,z,25,10)).toThrow()
})
it('conserva resolución y posición del radar y exporta los estados sin inventar valores',()=>{
 const frame=advance(b,z,18,100)
 const input=request(b,frame.grid)
 expect(input.bounds).toEqual({min_x:0,min_y:0,max_x:600,max_y:500})
 expect(input.radar_position).toEqual(b.radar)
 expect(records(83,b,z,PIT_DEFAULT,frame,100)[0]).toMatchObject({state:null,initial:null})
 expect(records(80,b,z,PIT_DEFAULT,frame,100)).toHaveLength(z.cells.length)
})
it('reproduce el ensayo y rechaza sustitución de terreno o parámetros',()=>{
 const recipe={vertices,settings:PIT_DEFAULT,hour:18,runout:60}
 const json=encodePit(b,recipe)
 expect(decodePit(b,json)).toEqual(recipe)
 expect(()=>decodePit({...b,radar:[1,2,3]},json)).toThrow()
 expect(()=>decodePit(b,encodePit(b,{...recipe,hour:25}))).toThrow()
})
