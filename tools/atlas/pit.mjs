#!/usr/bin/env node
// ATLAS · GEOLAB S76–85. Ejecutar desde la raíz del repositorio.
// node tools/atlas/pit.mjs frontend 85 [directorio/Ejemplos]
// Sólo la salida bajo prueba utiliza el código del simulador. Los oráculos
// trabajan sobre fixtures sintéticos propios y no consumen sus resultados.
import {createRequire} from 'node:module'
import {existsSync,readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
const frontend=resolve(process.argv[2]??'frontend')
const src=resolve(frontend,'src/geolab'), last=Number(process.argv[3]??85), examples=process.argv[4]
if(!Number.isInteger(last)||last<76||last>85)throw RangeError('Indicar un sprint entre 76 y 85')
const require=createRequire(resolve(frontend,'package.json'))
const esbuild=require('esbuild')
const sha=path=>createHash('sha256').update(readFileSync(path)).digest('hex')
console.log('ATLAS 76–'+last,process.version,'esbuild',esbuild.version,'oráculo',sha(process.argv[1]))
for(const file of ['pitBlock.ts','pitChange.ts','PitScene.tsx','PitLab.tsx','VoightView.tsx','../components/TerrainViewer.tsx','../services/terrainEngine.ts','../workers/losWorker.ts']){
  if(existsSync(resolve(src,file)))console.log(file,sha(resolve(src,file)))
}
function bundle(contents,scope={},resolveDir=src){
  const {outputFiles}=esbuild.buildSync({
    stdin:{contents,loader:'tsx',resolveDir},platform:'node',external:['*?worker&url'],bundle:true,write:false,
    format:'cjs',jsx:'automatic',packages:'external',loader:{'.css':'empty'},logLevel:'silent'
  })
  const ref={exports:{}}
  new Function('module','exports','require',...Object.keys(scope),outputFiles[0].text)(ref,ref.exports,x=>x.includes('?worker&url')?'':require(x),...Object.values(scope))
  return ref.exports
}
const {zone,hull,normal,PIT_DEFAULT}=bundle("export * from './pitBlock'")
const totals={},counts={},maxima={}
let nTests=0,failures=0
function test(stage,title,run){
  if(stage>last)return
  const errors=maxima[stage]??={},tally=totals[stage]??=[0,0]
  let n=0,bad=0,first,detail
  function check(ok,context){
    n++
    if(!ok){bad++;first??=context}
  }
  function eq(a,b,key,where,eps=1e-8){
    if(typeof b==='number'&&Number.isFinite(a)&&Number.isFinite(b)){
      let d=Math.abs(a-b)
      if(['trend','aspect'].includes(key)&&a>=0&&a<360)d=Math.min(d,360-d)
      const field=/^\d+$/.test(key)?'vectores':key
      if(d>0)errors[field]=Math.max(errors[field]??0,d)
      check(d<=eps,{where,key,a,b,d,eps})
    }else check(Object.is(a,b)||a===b,{where,key,a,b})
  }
  function row(actual,expected,where,eps={}){
    for(const [key,v] of Object.entries(expected))eq(actual?.[key],v,key,where,eps[key]??tolerance(key))
  }
  const tolerance=key=>['volume','removed','exported','placed','volume_m3'].includes(key)?1e-6:
    ['x','y','z','base','thickness','delta','slope','aspect','trend','plunge','rmse'].includes(key)?1e-8:1e-9
  function rows(actual,expected,where,eps={}){
    eq(actual?.length,expected.length,'filas',where,0)
    expected.forEach((r,i)=>row(actual?.[i],r,[where,i],eps))
  }
  try{detail=run({row,rows,check,eq})}catch(e){check(false,e.stack)}
  const ok=n>0&&bad===0
  counts[stage]=(counts[stage]??0)+n
  tally[0]+=Number(ok);tally[1]++
  nTests++;failures+=Number(!ok)
  console.log(ok?'OK':'FALLO',stage,title,JSON.stringify({n,bad,first,detail}))
}
const seq=(n,f)=>Array.from({length:n},(_,i)=>f(i))
const sum=a=>a.reduce((s,x)=>s+x,0)
const dot=(a,b)=>sum(a.map((x,i)=>x*b[i]))
const norm=a=>Math.sqrt(dot(a,a))
const unit=a=>a.map(x=>x/norm(a))
const pick=(o,keys)=>Object.fromEntries(keys.split(' ').map(k=>[k,o[k]]))
const rejected=fn=>{try{fn()}catch(e){return e instanceof RangeError}return false}
const d=Math.PI/180,deg=x=>x/d
const az=(e,n)=>((90-deg(Math.atan2(n,e)))%360+360)%360
const base={j1:{strike:90,dip:25},j2:{strike:145,dip:50},friction:20,depth:20,shape:'bowl'}
const configs=['bowl','plane','wedge'].flatMap(shape=>[5,20,40].map(depth=>({...base,shape,depth})))
const plane={...base,j1:{strike:90,dip:45},shape:'plane'}
const wedge={...plane,j2:{strike:180,dip:45},shape:'wedge'}
function bench(cols,rows,h,fn,x=0,y=0,radar=[0,0,20]){
  const grid=seq(rows,r=>seq(cols,c=>fn(c*h,r*h,c,r)))
  const bounds={min_x:x,min_y:y,max_x:x+h*(cols-1),max_y:y+h*(rows-1)}
  return {grid,bounds,resolution:h,radar,base:radar,coverage:{grid_rows:rows,grid_cols:cols,cell_states:new Uint8Array(rows*cols).fill(5)}}
}
function absolute(b,pts){return pts.map(([x,y])=>[b.bounds.min_x+b.resolution*x,b.bounds.min_y+b.resolution*y])}
const flat=bench(7,7,2,()=>100)
const tilted=bench(9,8,2,(x,y)=>100+y)
const raised=bench(9,8,2,(x,y)=>850-2*x+1.5*y,400000,7300000)
const curved=bench(19,17,2.5,(x,y,i,j)=>(i===6&&j===6||i===12&&j===11)?NaN:350+0.2*x+0.8*y+.02*x*x-.03*y*y,390040.125,7258332.75)
const demo=bench(121,101,5,(x,y)=>Math.min(0,(x-300)**2/600+0.0024*(y-250)**2-150),0,0,[300,25,20])
const square=[[1,1],[1,5],[5,5],[5,1]],wide=[[-2,-1],[12,-1],[12,9],[-2,9]]
const scatter=[[3,1],[6,1],[2,4],[4,3],[1,1],[5,4],[6,1],[3,1],[0,5],[3,3]]
const demoPoly=[[215,355],[310,335],[395,380],[355,455],[235,435]]
const trials=[[flat,absolute(flat,square)],[tilted,absolute(tilted,wide)],[raised,absolute(raised,scatter)],
  [curved,absolute(curved,[[1,5],[5,1],[16,1],[17,13],[9,15],[2,11]])],[demo,demoPoly]]

// Todas las rectas de apoyo inducidas por P. Una arista sólo se acepta si
// los demás puntos quedan a la izquierda o entre ambos extremos.
function boundary(points){
  const p=[...new Map(points.map(v=>[v.join(),v])).values()]
  const edges=[]
  for(const a of p)for(const b of p){
    if(a===b)continue
    const dx=b[0]-a[0],dy=b[1]-a[1]
    const side=([x,y])=>dx*(y-a[1])-dy*(x-a[0])
    const between=([x,y])=>(x-a[0])*(x-b[0])+(y-a[1])*(y-b[1])<=0
    if(p.every(v=>side(v)>0||side(v)===0&&between(v)))edges.push({a,b,side})
  }
  if(edges.length<3)return []
  const out=[edges[0]]
  while(out.length<edges.length)out.push(edges.find(e=>e.a===out.at(-1).b))
  return out
}
function selected(b,pts){
  const edges=boundary(pts),v=[]
  const {grid_rows:rows,grid_cols:cols}=b.coverage
  if(edges.length<3)return []
  for(let r=1;r<rows-1;r++)for(let c=1;c<cols-1;c++){
    const [[x,y]]=absolute(b,[[c,r]]),z=b.grid[r][c]
    if(Number.isFinite(z)&&edges.every(e=>e.side([x,y])>=0))v.push({i:r*cols+c,x,y,z})
  }
  return v
}
// QR por Gram-Schmidt sobre columnas centradas. E se ortogonaliza respecto
// de N, después se despejan los coeficientes en orden inverso.
function fit(v){
  const mean=k=>v[0][k]+sum(v.map(a=>a[k]-v[0][k]))/v.length
  const x=mean('x'),y=mean('y'),z=mean('z')
  const E=v.map(a=>a.x-x),N=v.map(a=>a.y-y),U=v.map(a=>a.z-z)
  const q=unit(N),k=dot(E,q),F=E.map((e,i)=>e-q[i]*k)
  const ge=dot(U,F)/dot(F,F),gn=(dot(U,q)-ge*k)/norm(N)
  const slope=deg(Math.atan(norm([ge,gn]))),aspect=slope<1e-10?0:az(-ge,-gn)
  const rmse=norm(U.map((u,i)=>u-E[i]*ge-N[i]*gn))/Math.sqrt(v.length)
  return {x,y,z,slope,aspect,rmse,ge,gn}
}
const gradient=j=>[-Math.cos(d*j.strike)*Math.tan(d*j.dip),Math.sin(d*j.strike)*Math.tan(d*j.dip)]
function solid(b,pts,c){
  const nodes=selected(b,pts),f=fit(nodes)
  const area=nodes.length*b.resolution**2
  const pos=p=>[p.x-f.x,p.y-f.y]
  const radius=Math.max(...nodes.map(p=>norm(pos(p))))
  const cells=nodes.map(node=>{
    const p=pos(node)
    const h=j=>f.z-c.depth+dot(gradient(j),p)
    const base=c.shape==='plane'?h(c.j1):
      c.shape==='wedge'?Math.max(h(c.j1),h(c.j2)):
      f.z+dot([f.ge,f.gn],p)+c.depth*((norm(p)/radius)**2-1)
    return {...node,base,thickness:Math.max(0,node.z-base)}
  })
  const volume=sum(cells.map(p=>p.thickness*b.resolution**2))
  return {face:pick(f,'x y z slope aspect rmse'),cells,area,volume,polygon:boundary(pts).map(e=>e.a)}
}
function polygonMatch(got,expected){
  if(got.length!==expected.length)return false
  if(!got.length)return true
  const k=expected.findIndex(v=>v[0]===got[0][0]&&v[1]===got[0][1])
  return k!==-1&&[-1,1].some(sign=>got.every((p,i)=>{
    const v=expected[(k+sign*i+got.length)%got.length]
    return v[0]===p[0]&&v[1]===p[1]
  }))
}
test(76,'Envolventes, duplicados, alineados, concavidad y orden',({check})=>{
  for(const p of [[],[[1,2]],[[1,2],[1,2],[3,4],[5,6]],scatter,square,...trials.map(t=>t[1])]){
    const ref=boundary(p).map(e=>e.a)
    for(const input of [p,[...p].reverse(),[...p,...p]]){
      const actual=hull(input)
      check(polygonMatch(actual,ref),{input,actual,ref})
    }
  }
})
test(76,'Selección de centros y descarte del borde y huecos',({eq,rows,check})=>{
  const selectedCounts=[]
  for(const [b,p] of trials){
    const a=zone(b,p,base),v=selected(b,p)
    rows(a.cells,v,'nodos')
    eq(a.area,v.length*b.resolution**2,'area','selección')
    check(polygonMatch(a.polygon,boundary(p).map(e=>e.a)),'envolvente del modelo')
    selectedCounts.push(v.length)
  }
  return {selectedCounts}
})
test(76,'Rechazo de puntos o apoyos insuficientes',({check})=>{
  for(const p of [[],[[1,2],[2,2]],[[0,1],[1,2],[2,3]],[[0,0],[1,0],[0,1]],[[1,1],[5,1],[3,1.2]]]){
    check(rejected(()=>zone(flat,absolute(flat,p),base)),p)
  }
})
test(77,'Caras exactas, rumbo descendente y traslación ENU',({row})=>{
  const cases=[
    [0,0,0,0],[1,0,45,270],[0,1,45,180],[0,-1,45,0],[-1,0,45,90],
    [-1,1,deg(Math.atan(Math.SQRT2)),135],[1,-1,deg(Math.atan(Math.SQRT2)),315]
  ]
  for(const [ge,gn,slope,aspect] of cases){
    const b=bench(7,7,2,(x,y)=>3200+x*ge+y*gn,450000,7150000)
    row(zone(b,absolute(b,square),base).face,{x:450006,y:7150006,z:3200+6*ge+6*gn,slope,aspect,rmse:0},[ge,gn])
  }
})
test(77,'Ajuste QR en coordenadas absolutas y RMSE vertical',({row})=>{
  for(const [b,p] of trials)row(zone(b,p,base).face,solid(b,p,base).face,p[0])
})
test(78,'Normales ENU unitarias ortogonales al rumbo y al buzamiento',({row,eq,check})=>{
  let normals=0
  for(let strike=0;strike<360;strike+=5)for(let dip=10;dip<=80;dip+=5){
    const j={strike,dip},a=normal(j)
    const s=[Math.sin(d*strike),Math.cos(d*strike),0]
    const down=[s[1]*Math.cos(d*dip),-s[0]*Math.cos(d*dip),-Math.sin(d*dip)]
    row(a,unit([...gradient(j).map(x=>-x),1]),j)
    eq(dot(a,s),0,'n·s',j,1e-12);eq(dot(a,down),0,'n·b',j,1e-12)
    eq(norm(a),1,'longitud',j,1e-12);check(a[2]>0,j);normals++
  }
  return {normals}
})
test(78,'Pivote de ambas juntas y sentido de descenso',({rows})=>{
  for(const j1 of [base.j1,base.j2,{strike:355,dip:80}]){
    const c={...plane,j1}
    rows(zone(raised,trials[2][1],c).cells,solid(raised,trials[2][1],c).cells,j1)
  }
})
test(79,'Espesores estrictamente positivos y bases sin recorte',({row,check})=>{
  const c={...plane,j1:{strike:0,dip:80},depth:5}
  const actual=zone(flat,trials[0][1],c),expected=solid(flat,trials[0][1],c)
  expected.cells.forEach((v,i)=>row(actual.cells[i],v,i))
  check(actual.cells.some(p=>p.base>p.z&&p.thickness===0),'base superior a la superficie')
  check(actual.cells.some(p=>p.thickness>0),'sin material')
  return {positive:expected.cells.filter(p=>p.thickness>0).length}
})
test(79,'J1 plana, cuña y tazón en cinco geometrías',({rows})=>{
  let cells=0
  for(const [b,p] of trials)for(const c of configs){
    const expected=solid(b,p,c)
    rows(zone(b,p,c).cells,expected.cells,[p[0],c.shape,c.depth])
    cells+=expected.cells.length
  }
  return {cells}
})
test(80,'Volúmenes analíticos y área de raster',({row})=>{
  // 25 prismas de 4 m². Promedio de r²/R²=1/2. Para la cuña,
  // max(x,y) sobre {-4,-2,0,2,4}² suma 40 m.
  for(const [c,volume] of [[plane,2000],[base,1000],[wedge,1840]]){
    row(zone(flat,trials[0][1],c),{volume,area:100},c.shape)
  }
})
test(80,'Suma de prismas y ley de semejanza cúbica',({row,eq})=>{
  for(const [b,p] of trials)for(const c of configs){
    const expected=solid(b,p,c)
    row(zone(b,p,c),pick(expected,'area volume'),[p[0],c.shape,c.depth])
  }
  for(const c of [base,plane,wedge]){
    const big=bench(9,8,4,(x,y)=>200+y)
    const a=zone(tilted,trials[1][1],c),b=zone(big,absolute(big,wide),{...c,depth:2*c.depth})
    eq(b.volume,8*a.volume,'escala 3D',c.shape,1e-6)
  }
})
test(82,'Profundidad, simetría de cuña y cambio de superficie',({eq,rows})=>{
  for(const [b,p] of trials){
    const a=zone(b,p,plane),v=zone(b,p,wedge),w=zone(b,p,{...wedge,j1:wedge.j2,j2:wedge.j1})
    rows(v.cells,w.cells,'simetría J1/J2')
    eq(v.volume<=a.volume+1e-8,true,'cuña contenida en J1',p[0])
    for(const shape of ['plane','bowl','wedge']){
      const vv=[5,10,20,40].map(depth=>zone(b,p,{...base,shape,depth}).volume)
      eq(vv.every((u,i)=>!i||u>=vv[i-1]-1e-8),true,'monotonía',[vv,shape])
    }
  }
})

// El rumbo de la línea de intersección se resuelve en planta mediante la
// igualdad de las dos cotas, sin usar el producto de normales del simulador.
function mechanisms(face,c){
  const down=t=>[Math.sin(t*d),Math.cos(t*d)]
  const versor=down(face.aspect)
  const apparent=t=>deg(Math.atan2(dot(versor,down(t))*Math.sin(face.slope*d),Math.cos(face.slope*d)))
  const aligned=t=>dot(versor,down(t))>=Math.cos((20+1e-9)*d)
  const slide=(t,p)=>p-c.friction>1e-9&&apparent(t)-p>1e-9
  const trend=(c.j1.strike+90)%360,plunge=c.j1.dip
  const planar={kind:'planar',trend,plunge,ok:aligned(trend)&&slide(trend,plunge)}
  const topple={kind:'topple',trend,plunge,ok:aligned(trend+180)&&plunge+apparent(trend+180)-90-c.friction>1e-9}
  const wedge={kind:'wedge',trend:null,plunge:null,ok:false}
  const a=gradient(c.j1),b=gradient(c.j2),v=[a[1]-b[1],b[0]-a[0]]
  const fall=-dot(a,v)
  if(norm(v)>1e-11&&Math.abs(fall)>1e-11){
    const direction=v.map(u=>u*Math.sign(fall))
    wedge.trend=az(...direction)
    wedge.plunge=deg(Math.atan(Math.abs(fall)/norm(v)))
    wedge.ok=slide(wedge.trend,wedge.plunge)
  }
  return [planar,wedge,topple]
}
test(81,'Ventanas angulares, fricción y salida a cara libre',({rows,eq})=>{
  const results=[0,0,0]
  let cases=0
  for(const [b,p] of trials){
    const ref=solid(b,p,base).face
    for(const strike of [0,10,65,70,75,90,110,115,160,200,250,270,290,355]){
      for(const dip of [10,20,25,40,45,65,70,80])for(const friction of [10,20,40]){
        const c={...base,j1:{strike,dip},friction}
        const actual=zone(b,p,c),expected=mechanisms(ref,c)
        rows(actual.checks,expected,[p[0],strike,dip,friction])
        expected.forEach((v,i)=>{if(v.ok)results[i]++});cases++
      }
    }
  }
  eq(results.every(x=>x>0&&x<cases),true,'ambos dictámenes',results)
  return {cases,results}
})
test(81,'Casos de igualdad, paralelismo, oposición y cuña simétrica',({row,eq})=>{
  const p=trials[1][1]
  const check=(s,a)=>zone(tilted,p,{...base,j1:{strike:s,dip:a}}).checks
  for(const [s,a,ok] of [[90,20,false],[90,45,false],[90,25,true],[70,25,true],[69.99,25,false],[110,44,false]]){
    eq(check(s,a)[0].ok,ok,'planar',[s,a])
  }
  for(const [s,a,ok] of [[270,65,false],[270,65.01,true],[290,80,true],[290.01,80,false]]){
    eq(check(s,a)[2].ok,ok,'vuelco',[s,a])
  }
  for(const j2 of [base.j1,{strike:90,dip:65},{strike:270,dip:35}]){
    row(zone(tilted,p,{...base,j2}).checks[1],{trend:null,plunge:null,ok:false},j2)
  }
  const j1={strike:45,dip:45},j2={strike:135,dip:45}
  for(const [a,b] of [[j1,j2],[j2,j1]]){
    row(zone(tilted,p,{...base,j1:a,j2:b}).checks[1],
      {trend:180,plunge:deg(Math.atan(Math.SQRT1_2)),ok:true},[a,b])
  }
})
test(82,'Entradas fuera de dominio y protección de planos verticales',({check})=>{
  for(const bad of [{depth:-3},{depth:NaN},{shape:'otro'},{friction:90},{j1:{strike:0,dip:90}},{j2:{strike:0,dip:90}}]){
    check(rejected(()=>zone(tilted,trials[1][1],{...wedge,...bad})),bad)
  }
})
const {demoPit,preset,advance,request,records,encodePit,decodePit}=bundle("export * from './pitChange'")
const north=[[235,380],[285,340],[365,370],[370,430],[280,455],[230,425]]
const dtm=demoPit(),pts=preset(dtm,'N'),obj=zone(dtm,pts,PIT_DEFAULT),ref=solid(demo,north,base)
const checks=mechanisms(ref.face,base)
test(76,'Rajo demo de 600 × 500 m y huella norte',({row,rows,eq})=>{
  row(dtm.bounds,demo.bounds,'dominio')
  row(dtm.radar,demo.radar,'radar')
  eq(dtm.resolution,5,'paso','demo')
  rows(dtm.grid,demo.grid,'paraboloide')
  rows(pts,north,'puntos')
  rows(obj.cells,ref.cells.map(v=>pick(v,'i x y z')),'centros')
  eq(obj.area,ref.area,'area','demo')
  return {centers:ref.cells.length,area:ref.area}
})
test(76,'Robustez de borde a error de redondeo ENU',({eq})=>{
  const perturbed=north.map(([x,y])=>[x/600*600,y])
  const after=zone(dtm,perturbed,base)
  eq(after.cells.length,ref.cells.length,'centros','borde en máquina')
  const shifted=north.map(([x,y])=>[x===365?x-.00001:x,y])
  eq(zone(dtm,shifted,base).cells.length,selected(demo,shifted).length,'centros','fuera por 10 µm')
})
test(77,'Talud norte de referencia',({row})=>{row(obj.face,ref.face,'demo');return ref.face})
test(78,'Juntas de referencia',({row})=>{
  row(PIT_DEFAULT.j1,base.j1,'J1');row(PIT_DEFAULT.j2,base.j2,'J2')
})
test(79,'Huella positiva del caso base',({rows})=>{
  rows(obj.cells,ref.cells,'demo')
  return {positive:ref.cells.filter(v=>v.thickness>0).length,max:Math.max(...ref.cells.map(v=>v.thickness))}
})
test(80,'Área y volumen del caso base',({row})=>{
  row(obj,pick(ref,'area volume'),'demo')
  return pick(ref,'area volume')
})
test(81,'Direcciones y resultados en el talud norte',({rows})=>{rows(obj.checks,checks,'demo');return checks})
test(82,'Comparación de las tres bases en la demo',({row})=>{
  const values={}
  for(const shape of ['plane','wedge','bowl']){
    const c={...base,shape},z=solid(demo,north,c)
    values[shape]=z.volume
    row(zone(dtm,pts,c),{volume:z.volume},shape)
  }
  return values
})

// El volumen recibido es el área de intersección de dos cuadrados trasladados
// por el espesor de origen. Sólo se acepta el interior válido del dominio.
function transfer(b,z,hour,runout){
  const {grid_cols:cols,grid_rows:rows}=b.coverage,r=b.resolution
  const a=d*(90-z.face.aspect),de=Math.cos(a)*runout,dn=Math.sin(a)*runout
  const f=hour*hour/576,removed=f*z.volume
  const delta=new Float64Array(cols*rows)
  const overlap=(x,i)=>Math.max(0,Math.min(x+r/2,(i+.5)*r)-Math.max(x-r/2,(i-.5)*r))
  let placed=0
  for(const v of z.cells){
    const x=v.x-b.bounds.min_x+de,y=v.y-b.bounds.min_y+dn,h=v.thickness*f
    delta[v.i]-=h
    for(let i=Math.round(x/r)-1;i<=Math.round(x/r)+1;i++){
      for(let j=Math.round(y/r)-1;j<=Math.round(y/r)+1;j++){
        if(i<1||i>=cols-1||j<1||j>=rows-1||!Number.isFinite(b.grid[j][i]))continue
        const volume=overlap(x,i)*overlap(y,j)*h
        placed+=volume
        delta[j*cols+i]+=volume/(r*r)
      }
    }
  }
  const grid=b.grid.map((row,j)=>row.map((v,i)=>v+delta[j*cols+i]))
  return {grid,delta,hour,progress:f,removed,placed,exported:removed-placed,states:[],initial:[]}
}
function compareFrame(a,b,r,{eq,row,rows}){
  const ctx=[b.hour,r]
  row(a,pick(b,'hour progress removed placed exported'),ctx)
  rows(a.grid,b.grid,ctx)
  eq(a.delta.length,b.delta.length,'largo',ctx)
  b.delta.forEach((v,i)=>eq(a.delta[i],v,'delta',[ctx,i]))
  eq(a.removed-a.placed-a.exported,0,'cierre bruto',ctx,1e-6)
  eq(sum(a.delta)*r*r+a.exported,0,'cierre neto',ctx,1e-6)
}
const initial=transfer(demo,ref,0,100),mid=transfer(demo,ref,18,100),final=transfer(demo,ref,24,100)
test(83,'Intersección de huellas, solapes, huecos y salida del dominio',assert=>{
  let n=0,partial=0
  for(const [b,p] of trials.slice(0,4))for(const c of [plane,wedge,base]){
    const z=solid(b,p,c),actual=zone(b,p,c)
    for(const s of [0,.3,1,3.55,8.1,60])for(const h of [0,6,12,18,24]){
      const expected=transfer(b,z,h,s)
      compareFrame(advance(b,actual,h,s),expected,b.resolution,assert)
      if(expected.exported>1e-6&&expected.placed>1e-6)partial++
      n++
    }
  }
  assert.check(partial>0,'sin salida parcial')
  return {n,partial}
})
test(83,'Cortes de tiempo y tres distancias de transferencia',assert=>{
  const data=[]
  for(const s of [60,100,140])for(const hour of [0,6,12,18,24]){
    const a=advance(dtm,obj,hour,s),expected=transfer(demo,ref,hour,s)
    compareFrame(a,expected,5,assert)
    assert.eq(a.states.length+a.initial.length,0,'estados sin medir',hour)
    if(s===100)data.push({hour,progress:a.progress,removed:a.removed,placed:a.placed,exported:a.exported,
      cut:a.delta.filter(v=>v< -1e-8).length,fill:a.delta.filter(v=>v>1e-8).length,
      min:Math.min(...a.delta),max:Math.max(...a.delta)})
  }
  assert.rows(dtm.grid,demo.grid,'terreno intacto')
  return data
})
test(83,'Tiempo no válido o distancia negativa',({check})=>{
  for(const [t,s] of [[-1,1],[25,100],[NaN,0],[0,-1],[0,Infinity]]){
    check(rejected(()=>advance(dtm,obj,t,s)),[t,s])
  }
})

// Cruce directo de los lados E, N y diagonal de la malla con el rayo.
// En cada arista basta interpolar dos vértices. Entre aristas la diferencia
// de altura es afín. Un tramo sin cuadrilátero válido impide afirmar visual.
function traceMask(b,grid){
  const {grid_cols:cols,grid_rows:rows}=b.coverage
  const [e,n,up]=b.radar,h=b.resolution
  const x0=(e-b.bounds.min_x)/h,y0=(n-b.bounds.min_y)/h
  if(x0<0||x0>cols-1||y0<0||y0>rows-1)throw Error('Oráculo limitado a sensores dentro de la huella DEM')
  const valid=grid.map((row,j)=>row.map((v,i)=>Number.isFinite(v)&&Number.isFinite(row[i+1])&&
    Number.isFinite(grid[j+1]?.[i])&&Number.isFinite(grid[j+1]?.[i+1])))
  const holes=grid.some(row=>row.some(v=>!Number.isFinite(v)))
  function ray(index){
    const X=index%cols,Y=Math.floor(index/cols),target=grid[Y][X]
    if(!Number.isFinite(target))return 0
    const u=X-x0,v=Y-y0
    const times=[0,1]
    for(const [first,last] of [[x0,X],[y0,Y],[x0+y0,X+Y]]){
      for(let k=Math.floor(Math.min(first,last))+1;k<Math.max(first,last);k++)times.push((k-first)/(last-first))
    }
    times.sort((a,b)=>a-b)
    let gap=false
    for(let k=1;k<times.length;k++){
      const t=times[k-1],s=times[k],m=(t+s)/2
      if(s-t<1e-13)continue
      const x=x0+u*m,y=y0+v*m
      let i=Math.min(cols-2,Math.floor(x)),j=Math.min(rows-2,Math.floor(y))
      if(holes&&!valid[j]?.[i]){
        const nearby=[[i-1,j],[i,j-1],[i-1,j-1]].find(([c,r])=>
          Math.abs(x-c-.5)<=.5+1e-12&&Math.abs(y-r-.5)<=.5+1e-12&&valid[r]?.[c])
        if(!nearby){gap=true;continue}
        ;[i,j]=nearby
      }
      const se=grid[j][i+1],nw=grid[j+1][i],sw=grid[j][i],ne=grid[j+1][i+1]
      const lower=x+y-i-j<1
      // Plano por tres nodos de cada triángulo, evaluado en ambas aristas.
      const de=lower?se-sw:ne-nw,dn=lower?nw-sw:ne-se
      const offset=se+de*(x0-i-1)+dn*(y0-j)-up
      const rate=u*de+v*dn-target+up
      if(offset+t*rate>1e-8||offset+s*rate>1e-8)return 4
    }
    return gap?3:5
  }
  return seq(rows*cols,ray)
}
const scope={postMessage(v){this.response=v}}
if(last>=84)bundle("import '../workers/losWorker'",{self:scope})
function measured(b,grid){
  const data=request(b,grid)
  scope.response=undefined
  scope.onmessage({data})
  if(!scope.response?.cell_states)throw Error(scope.response?.error??'Sin respuesta LOS')
  return scope.response.cell_states
}
function maskStats(a,b){
  const count=(arr,k)=>arr.filter(v=>v===k).length
  return {before:count(a,5),after:count(b,5),shadow:count(b,4),unknown:count(b,3),noData:count(b,0),
    lost:a.filter((v,i)=>v===5&&b[i]===4).length,gained:a.filter((v,i)=>v===4&&b[i]===5).length}
}
function sameMask(a,b,ctx,{eq}){
  eq(a.length,b.length,'longitud',ctx)
  b.forEach((v,i)=>eq(a[i],v,'estado',[ctx,i],0))
}
const beforeMask=last>=84?traceMask(demo,demo.grid):[],afterMask=last>=84?traceMask(demo,final.grid):[]
const actualBefore=last>=84?measured(dtm,dtm.grid):[],actualAfter=last>=84?measured(dtm,advance(dtm,obj,24,100).grid):[]
test(84,'Petición al motor original y geometría del sensor',({row,eq})=>{
  const cfg=request(dtm,dtm.grid)
  row(cfg.bounds,demo.bounds,'dominio visual')
  row(cfg.radar_position,demo.radar,'radar')
  row(cfg.radar_config,{min_range_m:0,max_range_m:1e7,elevation_min_deg:-90,elevation_max_deg:90,scan_pattern:'SAR360'},'filtros')
  eq(cfg.engine,'ts','motor','radar')
})
test(84,'Rayo por rayo, máscara inicial y final en la demo',assert=>{
  sameMask(actualBefore,beforeMask,'inicial',assert)
  sameMask(actualAfter,afterMask,'final',assert)
  return maskStats(beforeMask,afterMask)
})
test(84,'Recálculo en otros instantes, bases y recorridos',assert=>{
  const stats=[]
  for(const [c,t,s] of [[base,18,100],[plane,24,60],[wedge,24,140]]){
    const a=advance(dtm,zone(dtm,pts,c),t,s)
    const v=traceMask(demo,transfer(demo,solid(demo,north,c),t,s).grid)
    sameMask(measured(dtm,a.grid),v,[c.shape,t,s],assert)
    stats.push({shape:c.shape,t,s,...maskStats(beforeMask,v)})
  }
  return stats
})
test(84,'Huecos en el terreno y rayo indeterminado',assert=>{
  const b=bench(21,19,5,(x,y,i,j)=>j===9&&i>=9&&i<=11?NaN:(i===4&&j>5?38:.1*x+.01*y),500,800,[550,805,18])
  const v=traceMask(b,b.grid)
  sameMask(measured(b,b.grid),v,'huecos',assert)
  for(const k of [0,3,4,5])assert.check(v.includes(k),['estado ausente',k])
  return maskStats(v,v)
})

const scenario={vertices:north,settings:base,hour:24,runout:100}
function sameRecipe(a,b,{rows,row}){
  rows(a.vertices,b.vertices,'vértices')
  row(a,pick(b,'hour runout'),'tiempo y desplazamiento')
  row(a.settings,pick(b.settings,'friction depth shape'),'configuración')
  for(const k of ['j1','j2'])row(a.settings[k],b.settings[k],k)
}
test(85,'Restauración de terreno, juntas, parámetros y balance',assert=>{
  for(const settings of configs){
    const r={...scenario,settings,hour:settings.shape==='wedge'?7:24,runout:settings.shape==='plane'?60:140}
    const file=encodePit(dtm,r),doc=JSON.parse(file)
    assert.rows(doc.terrain.grid,demo.grid,'malla')
    assert.row(doc.terrain.radar,demo.radar,'sensor')
    sameRecipe(doc.recipe,r,assert)
    const a=decodePit(dtm,file)
    sameRecipe(a,r,assert)
    const z=zone(dtm,a.vertices,a.settings)
    compareFrame(advance(dtm,z,a.hour,a.runout),transfer(demo,solid(demo,north,settings),r.hour,r.runout),5,assert)
  }
})
test(85,'Rechazo de cambios de terreno, instrumento y controles inválidos',({check})=>{
  const original=encodePit(dtm,scenario)
  const invalid=[
    q=>q.version++,q=>q.terrain.x++,q=>q.terrain.y--,q=>q.terrain.r++,q=>q.terrain.grid[2][3]+=.01,
    q=>q.terrain.radar[2]++,q=>q.recipe.hour=25,q=>q.recipe.hour=18.5,q=>q.recipe.runout=35,q=>q.recipe.settings.depth=41,
    q=>q.recipe.settings.j2.strike=360,q=>q.recipe.settings.j1.dip=0,q=>q.recipe.settings.friction=0,
    q=>q.recipe.vertices=[[]],q=>q.recipe.vertices[0][0]=-1,q=>q.recipe.settings.shape='error'
  ]
  for(const change of invalid){
    const obj=JSON.parse(original)
    change(obj)
    let refused=false
    try{decodePit(dtm,JSON.stringify(obj))}catch{refused=true}
    check(refused,String(change))
  }
  return {invalid:invalid.length}
})
function expectedRows(stage){
  if(stage<=82){
    const params={stage,step:5,hour:0,runout:100,shape:'bowl',depth:20,strike1:90,dip1:25,strike2:145,dip2:50,friction:20}
    const fields={...pick(ref.face,'slope aspect rmse'),...pick(ref,'area volume'),
      planar:checks[0].ok,wedge:checks[1].ok,topple:checks[2].ok}
    return ref.cells.map(cell=>({...params,...cell,...fields}))
  }
  const frame=stage===83?mid:final
  const thickness=new Map(ref.cells.map(v=>[v.i,v.thickness]))
  return demo.grid.flatMap((row,r)=>row.map((z,c)=>{
    const i=r*121+c
    return {stage,i,x:c*5,y:r*5,z,thickness:thickness.get(i)??null,hour:frame.hour,runout:100,
      delta:frame.delta[i],current:frame.grid[r][c],initial:stage===83?null:beforeMask[i],state:stage===83?null:afterMask[i]}
  }))
}
function compareRecords(actual,expected,ctx,{eq,rows}){
  const keys=x=>Object.keys(x).sort().join(',')
  eq(keys(actual[0]),keys(expected[0]),'esquema',ctx)
  rows(actual,expected,ctx)
  return {rows:expected.length,fields:expected.length*Object.keys(expected[0]).length}
}
// CSV del propio simulador. Las únicas cadenas en las filas son los nombres
// de las tres formas de base. Un campo vacío conserva null y jamás se toma por 0.
function csv(text){
  const [header,...lines]=text.trimEnd().split(/\r?\n/)
  const names=header.replace(/^\uFEFF/,'').split(',')
  if(new Set(names).size!==names.length)throw Error('Columnas repetidas')
  return lines.map((line,index)=>{
    const values=line.split(',')
    if(values.length!==names.length)throw Error('Largo irregular en fila '+(index+2))
    return Object.fromEntries(names.map((k,i)=>{
      const v=values[i]
      return [k,v===''?null:v.startsWith('"')||v==='true'||v==='false'?JSON.parse(v):Number(v)]
    }))
  })
}
function currentFrame(stage){
  const a=advance(dtm,obj,stage<83?0:stage===83?18:24,100)
  if(stage>83){a.initial=actualBefore;a.states=actualAfter}
  return a
}
for(let stage=76;stage<=last;stage++){
  const expected=expectedRows(stage)
  test(stage,'Registros exportables y esquema',assert=>
    compareRecords(records(stage,dtm,obj,base,currentFrame(stage),100),expected,stage,assert))
  if(examples)test(stage,'Descarga S'+stage+'.csv',assert=>{
    const file=resolve(examples,'S'+stage+'.csv')
    const stat=compareRecords(csv(readFileSync(file,'utf8')),expected,stage,assert)
    return {...stat,sha256:sha(file)}
  })
}
if(examples&&existsSync(resolve(examples,'Rajo85.json')))test(85,'Receta de ejemplo y recálculo del relieve',assert=>{
  const file=resolve(examples,'Rajo85.json')
  const a=decodePit(dtm,readFileSync(file,'utf8'))
  sameRecipe(a,scenario,assert)
  const z=zone(dtm,a.vertices,a.settings),f=advance(dtm,z,a.hour,a.runout)
  compareFrame(f,final,5,assert)
  sameMask(measured(dtm,f.grid),afterMask,'malla restaurada',assert)
  return {sha256:sha(file)}
})
test(83,'Exportación de datos ausentes y celdas fuera de zona',({row,eq})=>{
  const p=trials[3][1],z=zone(curved,p,base),frame=advance(curved,z,24,60)
  const rows=records(83,curved,z,base,frame,60)
  for(const index of [6*19+6,11*19+12])row(rows[index],
    {z:null,thickness:null,delta:null,current:null,initial:null,state:null},index)
  eq(rows[0].thickness,null,'espesor fuera de zona','esquina')
  eq(rows[0].delta,0,'cambio en borde','esquina')
})

// Inspección de los datos llevados a WebGL antes de la proyección y el sombreado.
// Se exponen en memoria las funciones internas, sin alterar el repositorio.
  const {JSDOM}=require('jsdom')
  const dom=new JSDOM('<body></body>',{url:'http://localhost'})
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement})
const scene=bundle(readFileSync(resolve(src,'PitScene.tsx'),'utf8')+
  '\nexport {model,buildSurface,drape,overlayTexture,BlockAndBase,FaceFit,JointPlane,Kinematics,Radar}')
const React=require('react'),{renderToStaticMarkup}=require('react-dom/server')
const m=scene.model(dtm)
function inspect(name,params={}){
  let el
  const props={b:dtm,m,zone:obj,span:180,...params}
  function Read(){el=scene[name](props);return null}
  renderToStaticMarkup(React.createElement(Read))
  return el.type===React.Fragment?React.Children.toArray(el.props.children):[el]
}
const vec=(e,n,u)=>[e,u,-n]
const fromScene=({x,y,z})=>[x,-z,y+m.datum]
function downhill(trend,plunge){
  const h=Math.cos(plunge*d),a=(90-trend)*d
  return vec(h*Math.cos(a),h*Math.sin(a),-Math.sin(plunge*d))
}
for(const stage of [76,83,84,85])test(stage,'Vértices, cotas y triangulación del terreno 3D',({row,eq})=>{
  const frame=currentFrame(stage),expected=stage===76?initial:stage===83?mid:final
  const g=scene.buildSurface(dtm,m,frame.grid)
  const pos=g.mesh.getAttribute('position'),idx=g.mesh.getIndex()
  eq(pos.count,12221,'vértices',stage)
  eq(idx.count,72000,'índices',stage)
  for(let i=0;i<12221;i++){
    const c=i%121,r=Math.floor(i/121)
    row({e:pos.getX(i),n:-pos.getZ(i),u:pos.getY(i)-150},
      {e:c*5,n:r*5,u:expected.grid[r][c]},i,{u:1e-5})
    if(c<120&&r<100){
      const offset=(r*120+c)*6
      const quad=[i,i+1,i+121,i+1,i+122,i+121]
      for(let k=0;k<6;k++)eq(idx.getX(offset+k),quad[k],'triángulo',[r,c,k],0)
    }
  }
  Object.values(g).forEach(g=>g.dispose())
  return {positions:12221,triangles:24000}
})
test(76,'Exclusión de cuadriláteros sin datos y perímetro de zona',({check,eq})=>{
  const g=scene.buildSurface(curved,scene.model(curved),curved.grid),idx=g.mesh.getIndex()
  eq(idx.count,6*(18*16-8),'índices','dos huecos interiores')
  for(const i of idx.array)check(Number.isFinite(curved.grid[Math.floor(i/19)][i%19]),i)
  Object.values(g).forEach(g=>g.dispose())
  const trace=scene.drape(dtm,m,dtm.grid,obj.polygon,true,0)
  const length=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])
  let perimeter=0
  for(let i=0;i<trace.length;i+=2)perimeter+=length(fromScene(trace[i]),fromScene(trace[i+1]))
  eq(perimeter,sum(north.map((a,i)=>length(a,north[(i+1)%north.length]))),'perímetro','planta')
  return {perimeter}
})
test(77,'Orientación y cota de la cara en el visor',({row,eq})=>{
  const nodes=inspect('FaceFit'),f=fit(ref.cells)
  const vertices=nodes.find(el=>el.props.vertices).props.vertices
  const arrow=nodes.find(el=>el.props.direction)
  row(arrow.props.direction.toArray(),downhill(f.aspect,f.slope),'flecha de descenso')
  for(let k=0;k<vertices.length;k+=3){
    const [x,u,y]=vertices.slice(k,k+3)
    eq(u+m.datum,f.z+f.ge*(x-f.x)+f.gn*(-y-f.y),'plano',k)
  }
})
test(78,'Pivote, orientación y trazas de las dos juntas',({eq,check})=>{
  const f=ref.face
  let traces=0
  for(const key of ['j1','j2']){
    const j=base[key],p=inspect('JointPlane',{joint:j,depth:20,second:key==='j2'})
    const verts=p.find(el=>el.props.vertices).props.vertices
    const h=(x,y)=>f.z-20+dot(gradient(j),[x-f.x,y-f.y])
    const center=[0,0,0]
    for(let k=0;k<verts.length;k+=3){
      const [x,u,z]=verts.slice(k,k+3)
      eq(u+m.datum,h(x,-z),'plano',key)
      center[0]+=x/6;center[1]-=z/6;center[2]+=(u+m.datum)/6
    }
    eq(center[0],f.x,'pivote E',key);eq(center[1],f.y,'pivote N',key);eq(center[2],f.z-20,'pivote U',key)
    for(const q of p.find(el=>el.props.segments)?.props.points??[]){
      const [x,y,z]=fromScene(q)
      eq(z-m.span*.0014,h(x,y),'traza',key)
      traces++
    }
  }
  check(traces>0,'sin intersecciones terreno-junta')
  return {traces}
})
test(79,'Prismas del bloque',({eq})=>{
  const cells=ref.cells.filter(v=>v.thickness>0)
  const coords=inspect('BlockAndBase',{base:false})[0].props.vertices
  eq(coords.length,90*cells.length,'coordenadas',79)
  for(const [i,cell] of cells.entries()){
    const points=seq(30,k=>coords.slice(i*90+k*3,i*90+k*3+3))
    for(const [x,y,z] of points){
      eq(Math.abs(x-cell.x),2.5,'semiancho',i)
      eq(Math.abs(-z-cell.y),2.5,'semifondo',i)
      eq(Math.min(Math.abs(y+m.datum-cell.base),Math.abs(y+m.datum-cell.z)),0,'cota de vértice',i)
    }
    eq(Math.max(...points.map(v=>v[1]))+m.datum,cell.z,'superior',i)
    eq(Math.min(...points.map(v=>v[1]))+m.datum,cell.base,'inferior',i)
  }
  return {vertices:coords.length/3}
})
test(82,'Cotas de base y continuidad de los escalones entre vecinos',({eq,check})=>{
  const coords=inspect('BlockAndBase',{base:true})[0].props.vertices
  const faces=new Map(),edge=(x,y)=>x+','+y
  for(const cell of ref.cells){
    faces.set(edge(cell.x,cell.y),[cell.base,cell.base])
    for(const other of ref.cells){
      if(other.i>=cell.i||Math.abs(other.base-cell.base)<=1e-8)continue
      if(Math.hypot(other.x-cell.x,other.y-cell.y)!==5)continue
      faces.set(edge((cell.x+other.x)/2,(cell.y+other.y)/2),[Math.min(cell.base,other.base),Math.max(cell.base,other.base)])
    }
  }
  eq(coords.length,18*faces.size,'coordenadas',82)
  for(let i=0;i<coords.length;i+=18){
    const values=axis=>seq(6,j=>coords[i+j*3+axis])
    const mid=v=>(Math.max(...v)+Math.min(...v))/2
    const x=mid(values(0)),y=-mid(values(2)),up=values(1)
    const k=edge(x,y),limits=faces.get(k)
    check(!!limits,['cara fuera de malla',k])
    if(!limits)continue
    eq(Math.min(...up)+m.datum,limits[0],'base inferior',k)
    eq(Math.max(...up)+m.datum,limits[1],'base superior',k)
    for(const u of up)eq(Math.min(...limits.map(z=>Math.abs(z-u-m.datum))),0,'escalón',k)
    faces.delete(k)
  }
  eq(faces.size,0,'caras faltantes',82)
  return {vertices:coords.length/3,steps:coords.length/18-ref.cells.length}
})
test(81,'Vectores cinemáticos, sentido y compatibilidad',({row,eq})=>{
  const arrows=inspect('Kinematics').filter(el=>el.props.direction)
  eq(arrows.length,checks.length,'flechas',81)
  eq(arrows[0].props.start.distanceTo(arrows[2].props.start)>0,true,'inicios separados',81)
  checks.forEach((v,i)=>{
    row(arrows[i].props.direction.toArray(),downhill(v.trend,v.plunge),v.kind)
    eq(arrows[i].props.solid,v.ok,'compatible',v.kind)
  })
})
test(84,'Posición del radar visual en ENU',({row})=>{
  row(fromScene(inspect('Radar')[0].props.position),demo.radar,'sensor')
})
for(const stage of [79,80,82,83,84,85])test(stage,'Textura de clasificación por nodo',({eq,check})=>{
  const frame=currentFrame(stage)
  const texture=scene.overlayTexture(m,obj,stage,frame,false)
  const data=texture.image.data,delta=stage===83?mid.delta:final.delta
  const heights=new Map(ref.cells.map(v=>[v.i,v.thickness]))
  const max=Math.max(...heights.values())
  for(let i=0;i<12221;i++){
    const color=(data[4*i]<<16)|(data[4*i+1]<<8)|data[4*i+2],alpha=data[4*i+3]
    if(stage===79||stage===82)eq(alpha,heights.get(i)>0?255:0,'máscara',i,0)
    if(stage===80){
      eq(alpha,heights.has(i)?239:0,'mapa',i,0)
      if(heights.get(i)===max)eq(color,0xfee698,'espesor máximo',i,0)
      if(heights.has(i))check(color!==0,i)
    }
    if(stage===83||stage===85){
      const changed=Math.abs(delta[i])>1e-8
      eq(alpha,changed?238:0,'transparencia',i,0)
      if(changed)eq(color,delta[i]<0?0xf2756b:0x56d7ad,'cambio',i,0)
    }
    if(stage===84){
      eq(alpha,251,'transparencia',i,0)
      eq(color,afterMask[i]===5?0x3f9c92:0xed91bf,'visual',i,0)
    }
  }
  texture.dispose()
})

// El panel opera en DOM local, con Worker en memoria que entrega los estados
// del propio motor TypeScript. El renderizado WebGL no se simula en el DOM.
async function panel(){
  const {cleanup,render,fireEvent,act}=require('@testing-library/react')
  class MemoryWorker{
    postMessage(data){
      scope.onmessage({data})
      this.onmessage({data:scope.response})
    }
    terminate(){}
  }
  const {PitLab}=bundle("export {PitLab} from './PitLab'",{Worker:MemoryWorker,URL:class URL{}})
  const one=q=>document.querySelector(q),many=q=>[...document.querySelectorAll(q)]
  const click=q=>fireEvent.click(typeof q==='string'?one(q):q)
  const wait=async()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,180))})
  let file
  class Capture extends Blob{constructor(parts,options){super(parts,options);this.content=parts.join('')}}
  const Native=globalThis.Blob
  globalThis.Blob=Capture
  try{
    render(React.createElement(PitLab,{save:(name,blob)=>{file={name,text:blob.content}}}))
    const dialog=one('.pit-dialog')
    dialog.showModal=()=>dialog.setAttribute('open','')
    await act(async()=>{click('.pit-open')})
    const values=['11.550 m²','35,7°','180,0° / 235,0°','11.550 m²','153.888 m³','2 de 3','-112,58 m','86.562 m³','12.096','153.888 m³']
    for(let stage=76;stage<=last;stage++){
      click(many('.pit-nav button')[stage-76])
      const initialDisabled=one('.pit-dialog .bench-export').disabled
      if(stage>=84)await wait()
      test(stage,'Indicador y descarga desde el panel',assert=>{
        const shown=one('.pit-dialog .rf-metric strong').textContent
        assert.eq(shown,values[stage-76],'indicador',stage)
        if(stage===84)assert.check(initialDisabled,'descarga habilitada con máscara pendiente')
        file=undefined
        click('.pit-dialog .bench-export')
        assert.eq(file?.name,'S'+stage+'.csv','nombre',stage)
        compareRecords(csv(file.text),expectedRows(stage),stage,assert)
        return {shown}
      })
    }
    if(last===85){
      test(85,'Descarga de la receta desde el panel',assert=>{
        click(many('.pit-dialog aside button').find(el=>el.textContent==='Guardar ensayo'))
        assert.eq(file.name,'Rajo85.json','archivo',85)
        sameRecipe(decodePit(dtm,file.text),scenario,assert)
      })
      fireEvent.change(one('[aria-label="Tiempo"]'),{target:{value:'0'}})
      const pending=one('.pit-dialog .bench-export').disabled
      await wait()
      test(85,'Invalidación de máscara anterior al cambiar el reloj',assert=>{
        assert.check(pending,'descarga habilitada con máscara caducada')
        click('.pit-dialog .bench-export')
        const original=expectedRows(85).map(v=>({...v,hour:0,delta:0,current:v.z,state:v.initial}))
        compareRecords(csv(file.text),original,'origen',assert)
      })
    }
  }finally{
    cleanup();globalThis.Blob=Native;dom.window.close()
  }
}
await panel()
console.log('Máximos absolutos por campo y sprint',JSON.stringify(maxima))
console.log(JSON.stringify({totals,counts,nTests,failures}))
process.exitCode=failures?1:0
