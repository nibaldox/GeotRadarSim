import {it,expect} from 'vitest'
import {height,profile,rockBench} from './rockTerrain'
import {deposit} from './rockMap'
import type {Rock} from './rocks'
const r:Rock={id:0,d:1,mass:Math.PI/6*2600,x:20.25,y:19.5,z:24.5,vx:0,vy:0,vz:0,state:'rest',place:'B1'}
it('mantiene tres bancos y las cotas de las dos bermas',()=>{
 for(let w=3;w<=10;w++){
  const b=rockBench(w)
  for(const [x,z] of profile(w))expect(b.grid[20]![x]).toBe(z)
  expect(height(14,w)).toBe(30)
  expect(height(30+2*w,w)).toBe(6)
 }
 expect(()=>rockBench(0)).toThrow()
})
it('acumula solo material en reposo y no modifica la malla original',()=>{
 const b=rockBench(6)
 const frame=deposit(b,{time:10,rocks:[r,{...r,id:1},{...r,id:2,state:'flight'}]},25)
 expect(frame.placed).toBeCloseTo(2*Math.PI/6*1.25,10)
 expect(frame.delta[19*101+20]).toBeCloseTo(frame.placed*0.375,10)
 expect(b.grid[19]![20]).toBe(24)
 expect(frame.exported).toBe(0)
 expect(frame.removed).toBe(0)
})
it('contabiliza huellas parciales y evita propagar valores no finitos',()=>{
 const b=rockBench(6),at=(x:number)=>deposit(b,{time:1,rocks:[{...r,x}]},0)
 expect(at(-.25).exported).toBeCloseTo(Math.PI/24,12)
 expect(at(100).exported).toBe(0)
 expect(at(101).placed).toBe(0)
 expect(()=>at(NaN)).toThrow()
})
