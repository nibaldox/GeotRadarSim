type Vector = readonly [number,number,number]
type Terrain = { grid:number[][], bounds:{min_x:number,min_y:number}, resolution:number }
type Coverage = { grid_rows:number, grid_cols:number, cell_states:Uint8Array }

// Usar el terreno y la posición originales de cada análisis individual.
export function observe(t:Terrain, radar:Vector, coverage:Coverage, i:number, mm:Vector) {
  const {grid_rows:rows,grid_cols:cols,cell_states:states}=coverage
  const row=Math.floor(i/cols), col=i%cols
  if (!Number.isInteger(i) || i<0 || i>=rows*cols || rows!==t.grid.length ||
      t.grid[row]?.length!==cols || states.length!==rows*cols) throw RangeError('Grilla incompatible')
  const state=states[i]!
  if (state>5) throw RangeError('Estado desconocido')
  if (state!==5) return {state,los_mm:null}
  const x=t.bounds.min_x+col*t.resolution-radar[0]
  const y=t.bounds.min_y+row*t.resolution-radar[1]
  const z=t.grid[row]![col]!-radar[2]
  const d=Math.hypot(x,y,z)
  if (!(t.resolution>0 && d>0 && Number.isFinite(d))) throw RangeError('LOS indefinida')
  const value=x/d*mm[0]+y/d*mm[1]+z/d*mm[2]
  if (!Number.isFinite(value)) throw RangeError('Movimiento inválido')
  return {state,los_mm:value}
}
