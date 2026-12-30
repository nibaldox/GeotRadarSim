import { Edges, Html, Line, OrbitControls } from '@react-three/drei'
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from 'react'
import * as THREE from 'three'
import type { Block, Config, Id, Vec } from './cascade'
import type { Surface } from './cascadeMap'
import './CascadeScene.css'

type Props = { c: Config; blocks: Block[]; stage: number; active: Id; pick: (id: Id) => void; model: Surface }
type CameraView = 'orbit' | 'plan'
type CameraScope = 'crest' | 'bank' | 'dem'
type Panel = { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number; color: string }

const INK = {
  A: { fill: '#bd8750', edge: '#ffe0a5', accent: '#ffc479' },
  B: { fill: '#458e87', edge: '#b2f9e5', accent: '#84e3ce' },
  C: { fill: '#8c6ea9', edge: '#f2dbff', accent: '#dbb0f4' },
}

const PHASE: Record<Block['phase'], string> = {
  crack: 'Fractura', slide: 'Deslizamiento', wait: 'Retenido', air: 'En vuelo',
  bounce: 'Rebote', skid: 'Deslizamiento en piso', rest: 'En reposo',
}

const MAP = {
  fixed: '#46535c', raised: '#65727b', wall: '#384653', cut: '#d77c72', fill: '#53c9b4',
  visible: '#4d9d8e', shadow: '#665583', opened: '#e4ce81', blocked: '#cb839e',
}

const HEIGHT = 6
const DEPTH = 4
const FRACTURE = '#ff887d'
const JOINT = '#87dedb'
const RADAR = '#f6db91'
const number = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2 })

const SCENE_LIMITS: Vec[] = [
  [-20, -14, 21], [20, -14, 21], [-20, -4, 21], [20, -4, 21],
  [-20, 0, 15], [20, 0, 15], [-20, 32, 0], [20, 32, 0],
  [-20, -14, -2], [20, -14, -2], [-20, 32, -2], [20, 32, -2],
]
const CREST_LIMITS: Vec[] = [
  [-11, -9, 21], [11, -9, 21], [-11, 0, 22], [11, 0, 22],
  [-11, 7, 13], [11, 7, 13], [-11, -4, 14], [11, -4, 14],
]
const BANK_LIMITS: Vec[] = [
  [-17, -11, 21], [17, -11, 21], [-17, -4, 21], [17, -4, 21],
  [-17, 0, 15], [17, 0, 15], [-18, 29, 0], [18, 29, 0],
]

/** Este, Norte, altura en metros a coordenadas del visor con Y vertical. */
export function scenePoint([east, north, elevation]: Vec): Vec {
  return [east, elevation, -north]
}

function quad(points: Vec[], target: number[]) {
  for (const offset of [0, 1, 2, 0, 2, 3]) target.push(...scenePoint(points[offset]!))
}

function surfaceGeometry(vertices: number[], colors: number[]) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  return geometry
}

function makeRock(panels: Panel[]) {
  const vertices: number[] = []
  const colors: number[] = []
  const tone = new THREE.Color()
  const color = new THREE.Color()
  for (const { x0, x1, y0, y1, z0, z1, color: base } of panels) {
    tone.set(base)
    const vertical = y0 === y1
    const uCount = Math.max(2, Math.ceil((x1 - x0) / 2))
    const span = vertical ? z1 - z0 : y1 - y0
    const vCount = Math.max(2, Math.ceil(span / (vertical ? .65 : 2)))
    for (let u = 0; u < uCount; u++) {
      for (let v = 0; v < vCount; v++) {
        const a = THREE.MathUtils.lerp(x0, x1, u / uCount)
        const b = THREE.MathUtils.lerp(x0, x1, (u + 1) / uCount)
        const low = span * v / vCount
        const high = span * (v + 1) / vCount
        const points: Vec[] = vertical
          ? [[b, y0, z0 + low], [a, y0, z0 + low], [a, y0, z0 + high], [b, y0, z0 + high]]
          : [[a, y0 + low, z0], [b, y0 + low, z0], [b, y0 + high, z0], [a, y0 + high, z0]]
        quad(points, vertices)
        for (const index of [0, 1, 2, 0, 2, 3]) {
          const [x, y, z] = points[index]!
          const strata = Math.cos(z * 3.5 + x * .16) * .052 + Math.sin(z * .96 - x * .13) * .059
          const grain = Math.sin(x * 3.29 + y * 2.3 + z * 7.8) * .028
          const mottling = Math.sin(x * .32 + y * .41) * .065 + Math.cos(x * .74 - y * .69) * .032
          color.copy(tone).multiplyScalar(1 + grain + (vertical ? strata : mottling))
          colors.push(color.r, color.g, color.b)
        }
      }
    }
  }
  return surfaceGeometry(vertices, colors)
}

function addLine(vertices: number[], a: Vec, b: Vec) {
  vertices.push(...scenePoint(a), ...scenePoint(b))
}

function lineGeometry(points: number[]) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  return geometry
}

function makeBench() {
  const rock = makeRock([
    { x0: -20, x1: 20, y0: -14, y1: -4, z0: 21, z1: 21, color: '#8f7e68' },
    { x0: -20, x1: 20, y0: -4, y1: -4, z0: 15, z1: 21, color: '#88745c' },
    { x0: -20, x1: 20, y0: -4, y1: 0, z0: 15, z1: 15, color: '#a48a6d' },
    { x0: -20, x1: 20, y0: 0, y1: 0, z0: 0, z1: 15, color: '#89745e' },
    { x0: -20, x1: 20, y0: 0, y1: 32, z0: 0, z1: 0, color: '#726758' },
  ])
  const skirtPositions: number[] = []
  const perimeter: Vec[] = [[-20, 32, 0], [20, 32, 0], [20, 0, 0], [20, 0, 15], [20, -4, 15],
    [20, -4, 21], [20, -14, 21], [-20, -14, 21], [-20, -4, 21], [-20, -4, 15], [-20, 0, 15], [-20, 0, 0]]
  const outlinePositions: number[] = []
  const gridPositions: number[] = []
  for (let i = 0; i < perimeter.length; i++) {
    const a = perimeter[i]!
    const b = perimeter[(i + 1) % perimeter.length]!
    if (a[0] !== b[0] || a[1] !== b[1]) quad([a, b, [b[0], b[1], -2], [a[0], a[1], -2]], skirtPositions)
    addLine(outlinePositions, a, b)
  }
  for (const [y, z] of [[-4, 21], [-4, 15], [0, 15], [0, 0]] as const) addLine(outlinePositions, [-20, y, z], [20, y, z])
  for (const [start, end, z] of [[-14, -4, 21], [-4, 0, 15], [0, 32, 0]] as const) {
    for (let x = -15; x <= 15; x += 5) addLine(gridPositions, [x, start, z + .012], [x, end, z + .012])
    for (let y = Math.ceil(start / 5) * 5; y < end; y += 5) {
      if (y > start) addLine(gridPositions, [-20, y, z + .013], [20, y, z + .013])
    }
  }
  const skirt = lineGeometry(skirtPositions)
  skirt.computeVertexNormals()
  return { rock, skirt, outline: lineGeometry(outlinePositions), grid: lineGeometry(gridPositions) }
}

function FixedBench() {
  const geometry = useMemo(makeBench, [])
  useEffect(() => () => Object.values(geometry).forEach(item => item.dispose()), [geometry])
  return <group name="banco-fijo">
    <mesh geometry={geometry.rock}><meshStandardMaterial vertexColors side={THREE.DoubleSide} roughness={1} /></mesh>
    <mesh geometry={geometry.skirt}><meshStandardMaterial color="#52473d" side={THREE.DoubleSide} roughness={1} /></mesh>
    <lineSegments geometry={geometry.outline}>
      <lineBasicMaterial color="#f5d7ab" depthWrite={false} transparent opacity={.34} />
    </lineSegments>
    <lineSegments geometry={geometry.grid}>
      <lineBasicMaterial color="#f7e2c4" depthWrite={false} transparent opacity={.19} />
    </lineSegments>
  </group>
}

export function buildCascadeDem(model: Surface, stage: number) {
  const { size, cols, rows, x0, y0, initial, current, before, mask } = model
  const topVertices: number[] = []
  const topColors: number[] = []
  const wallVertices: number[] = []
  const wallColors: number[] = []
  const gridVertices: number[] = []
  const color = new THREE.Color()
  const rock = new THREE.Color(MAP.fixed)
  const raised = new THREE.Color(MAP.raised)
  const cut = new THREE.Color(MAP.cut)
  const fill = new THREE.Color(MAP.fill)
  const wall = new THREE.Color(MAP.wall)
  const floor = -2
  const half = size / 2

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const index = row * cols + col
      const x = x0 + col * size
      const y = y0 + row * size
      const z = current[index]!
      const delta = z - initial[index]!
      const west = x - half
      const east = x + half
      const south = y - half
      const north = y + half
      color.copy(rock).lerp(raised, Math.min(z / 21, 1))
      if (stage === 74 && Math.abs(delta) > 1e-8) {
        color.lerp(delta < 0 ? cut : fill, .58 + .42 * Math.min(Math.abs(delta) / 6, 1))
      }
      if (stage === 75 && (mask[index] === 4 || mask[index] === 5)) {
        const visible = mask[index] === 5
        const changed = (before[index] === 4 || before[index] === 5) && before[index] !== mask[index]
        color.set(visible ? (changed ? MAP.opened : MAP.visible) : (changed ? MAP.blocked : MAP.shadow))
        color.multiplyScalar(.9 + .1 * Math.min(z / 21, 1))
      }
      const sw: Vec = [west, south, z]
      const se: Vec = [east, south, z]
      const ne: Vec = [east, north, z]
      const nw: Vec = [west, north, z]
      quad([sw, se, ne, nw], topVertices)
      for (let i = 0; i < 6; i++) topColors.push(color.r, color.g, color.b)

      const appendWall = (a: Vec, b: Vec, adjacent: number) => {
        if (Math.abs(z - adjacent) < 1e-8) return
        quad([a, b, [b[0], b[1], adjacent], [a[0], a[1], adjacent]], wallVertices)
        for (let i = 0; i < 6; i++) wallColors.push(wall.r, wall.g, wall.b)
      }
      appendWall(se, ne, col + 1 < cols ? current[index + 1]! : floor)
      appendWall(ne, nw, row + 1 < rows ? current[index + cols]! : floor)
      if (col === 0) appendWall(nw, sw, floor)
      if (row === 0) appendWall(sw, se, floor)
      if (col % 5 === 0 || col === cols - 1 || stage === 74 && Math.abs(delta) > 1e-8) {
        addLine(gridVertices, [west, south, z + .014], [west, north, z + .014])
      }
      if (row % 5 === 0 || row === rows - 1 || stage === 74 && Math.abs(delta) > 1e-8) {
        addLine(gridVertices, [west, south, z + .014], [east, south, z + .014])
      }
    }
  }
  return {
    top: surfaceGeometry(topVertices, topColors),
    walls: surfaceGeometry(wallVertices, wallColors),
    grid: lineGeometry(gridVertices),
  }
}

function Dem({ model, stage }: Pick<Props, 'model' | 'stage'>) {
  const geometry = useMemo(() => buildCascadeDem(model, stage), [model, stage])
  useEffect(() => () => Object.values(geometry).forEach(item => item.dispose()), [geometry])
  return <group name="dem">
    <mesh name="dem-cells" geometry={geometry.top}>
      <meshStandardMaterial vertexColors roughness={.91} />
    </mesh>
    <mesh name="dem-walls" geometry={geometry.walls}>
      <meshStandardMaterial vertexColors side={THREE.DoubleSide} roughness={1} />
    </mesh>
    <lineSegments geometry={geometry.grid}>
      <lineBasicMaterial color="#d4e9ee" transparent opacity={.19} depthWrite={false} />
    </lineSegments>
  </group>
}

function Radar({ position }: { position: Vec }) {
  const [x, y, z] = position
  const column = Math.max(0, z - .42)
  return <group name="radar" position={scenePoint([x, y, 0])}>
    <mesh position-y={.12}>
      <cylinderGeometry args={[.71, .9, .24, 20]} /><meshStandardMaterial color="#596673" roughness={.93} />
    </mesh>
    <mesh position-y={column / 2 + .2}>
      <cylinderGeometry args={[.1, .17, column, 12]} /><meshStandardMaterial color="#a5b5bb" roughness={.82} />
    </mesh>
    <group position-y={z}>
      <mesh rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[.48, .77, .3, 24]} /><meshStandardMaterial color={RADAR} roughness={.58} />
      </mesh>
      <mesh position-z={.19}>
        <ringGeometry args={[.45, .72, 28]} /><meshBasicMaterial color="#fff0b6" side={THREE.DoubleSide} />
      </mesh>
      <mesh position-z={.24}>
        <sphereGeometry args={[.18, 14, 10]} /><meshStandardMaterial color="#ffe9a8" />
      </mesh>
    </group>
    <Html center position={[0, z + 1.4, 0]} className="cascade-scene__anchor" style={{ pointerEvents: 'none' }}>
      <div className="cascade-scene__radar">Radar · {number.format(z)} m</div>
    </Html>
  </group>
}

function Prism({ block, width, selected, pick, canPick }: {
  block: Block; width: number; selected: boolean; pick: (id: Id) => void; canPick: () => boolean
}) {
  const tone = INK[block.id]
  function select(event: ThreeEvent<MouseEvent>) {
    if (event.button !== 0 || event.delta > 5 || !canPick()) return
    event.stopPropagation()
    pick(block.id)
  }
  return <group name={`prism-${block.id}`} position={scenePoint([block.x, block.y, block.z + HEIGHT / 2])}>
    <mesh onClick={select}>
      <boxGeometry args={[width, HEIGHT, DEPTH]} />
      <meshStandardMaterial color={tone.fill} roughness={.86} metalness={.03} polygonOffset polygonOffsetFactor={-1} />
      <Edges color={tone.edge} threshold={20} lineWidth={selected ? 2.1 : 1.2}
        transparent opacity={selected ? .91 : .59} depthWrite={false} />
    </mesh>
    <Html center position={[0, HEIGHT * .20, -DEPTH / 2 - .08]} className="cascade-scene__anchor" style={{ pointerEvents: 'none' }}>
      <span className="cascade-scene__tag" data-id={block.id} data-selected={selected} aria-hidden="true">{block.id}</span>
    </Html>
  </group>
}

function Crack({ block, width, quiet }: { block: Block; width: number; quiet: boolean }) {
  if (block.depth <= 0) return null
  const x = block.id === 'A' ? 0 : block.id === 'B' ? -width : width
  const west = x - width / 2
  const east = x + width / 2
  const roof = 21
  const tip = roof - block.depth
  const points: Vec[] = [[west, -4, tip], [west, -4, roof], [east, -4, roof], [east, -4, tip], [west, -4, tip]]
  return <group name={`fracture-${block.id}`}>
    <mesh position={scenePoint([x, -4, (roof + tip) / 2])} renderOrder={8}>
      <planeGeometry args={[width, block.depth]} />
      <meshBasicMaterial color={FRACTURE} side={THREE.DoubleSide} transparent
        opacity={quiet ? .08 : .16} depthTest={false} depthWrite={false} />
    </mesh>
    <Line points={points.map(scenePoint)} color={FRACTURE} lineWidth={quiet ? 1.15 : 1.65}
      dashed dashSize={.37} gapSize={.22} transparent opacity={quiet ? .65 : .92} depthTest={false} depthWrite={false} renderOrder={9} />
    <Line points={[scenePoint([west, -4, tip]), scenePoint([east, -4, tip])]} color="#ffb09c"
      lineWidth={quiet ? 1.1 : 2.15} transparent opacity={quiet ? .55 : .95} depthTest={false} depthWrite={false} renderOrder={10} />
  </group>
}

function Joint({ x, name }: { x: number; name: string }) {
  const points: Vec[] = [[x, -4, 15], [x, -4, 21], [x, 0, 21], [x, 0, 15], [x, -4, 15]]
  return <group name={name}>
    <mesh position={scenePoint([x, -2, 18])} rotation-y={Math.PI / 2} renderOrder={6}>
      <planeGeometry args={[4, 6]} />
      <meshBasicMaterial color={JOINT} side={THREE.DoubleSide} transparent opacity={.12} depthTest={false} depthWrite={false} />
    </mesh>
    <Line points={points.map(scenePoint)} color={JOINT} lineWidth={1.6} dashed dashSize={.38} gapSize={.22}
      transparent opacity={.86} depthTest={false} depthWrite={false} renderOrder={7} />
  </group>
}

function RearJoint({ width }: { width: number }) {
  const edge = width * 1.5
  const points: Vec[] = [[-edge, -4, 15], [-edge, -4, 21], [edge, -4, 21], [edge, -4, 15], [-edge, -4, 15]]
  return <group name="joint-rear">
    <mesh position={scenePoint([0, -4, 18])} renderOrder={6}>
      <planeGeometry args={[2 * edge, HEIGHT]} />
      <meshBasicMaterial color={JOINT} side={THREE.DoubleSide} transparent opacity={.1} depthTest={false} depthWrite={false} />
    </mesh>
    <Line points={points.map(scenePoint)} color={JOINT} lineWidth={1.7} dashed dashSize={.38} gapSize={.22}
      transparent opacity={.9} depthTest={false} depthWrite={false} renderOrder={7} />
  </group>
}

function Traces({ blocks, active }: Pick<Props, 'blocks' | 'active'>) {
  return <group name="trayectorias">
    {blocks.map(block => {
      if (block.path.length < 2) return null
      const tone = INK[block.id]
      const selected = block.id === active
      const contacts = block.path.filter(([,, z], i) =>
        i > 0 && Math.abs(z - HEIGHT / 2) < 1e-8 && block.path[i - 1]![2] > HEIGHT / 2 + 1e-8)
      return <group key={block.id} name={`trace-${block.id}`}>
        {selected && <Line points={block.path.map(scenePoint)} color="#17232c" lineWidth={4}
          transparent opacity={.8} depthTest={false} depthWrite={false} renderOrder={3} />}
        <Line points={block.path.map(scenePoint)} color={tone.accent} lineWidth={selected ? 2.4 : 1.6}
          transparent opacity={selected ? .98 : .75} depthTest={false} depthWrite={false} renderOrder={4} />
        {contacts.map((position, i) => <mesh key={i} position={scenePoint(position)} renderOrder={5}>
          <sphereGeometry args={[selected ? .21 : .16, 10, 8]} />
          <meshBasicMaterial color={tone.edge} depthTest={false} depthWrite={false} />
        </mesh>)}
      </group>
    })}
  </group>
}

function CameraRig({ view, scope, reset }: { view: CameraView; scope: CameraScope; reset: number }) {
  const { camera, size, invalidate } = useThree()
  const orbit = useRef<ComponentRef<typeof OrbitControls>>(null)
  const last = useRef<{ view: CameraView; scope: CameraScope; reset: number; zoom: number } | null>(null)
  useLayoutEffect(() => {
    const controls = orbit.current
    if (!controls || !(camera instanceof THREE.OrthographicCamera) || !size.width || !size.height) return
    const direction = view === 'plan' ? new THREE.Vector3(0, 1, .001) : new THREE.Vector3(.52, .72, -1)
    direction.normalize()
    const right = new THREE.Vector3(0, 1, 0).cross(direction).normalize()
    const up = direction.clone().cross(right).normalize()
    const frame = scope === 'crest' ? CREST_LIMITS : scope === 'bank' && view !== 'plan' ? BANK_LIMITS : SCENE_LIMITS
    const limits = frame.map(point => new THREE.Vector3(...scenePoint(point)))
    const horizontal = limits.map(point => point.dot(right))
    const vertical = limits.map(point => point.dot(up))
    const minX = Math.min(...horizontal)
    const maxX = Math.max(...horizontal)
    const minY = Math.min(...vertical)
    const maxY = Math.max(...vertical)
    const zoom = Math.min(size.width * .87 / (maxX - minX), size.height * .87 / (maxY - minY))
    if (!last.current || last.current.view !== view || last.current.scope !== scope || last.current.reset !== reset) {
      const target = new THREE.Vector3(0, 8, -8)
      target.addScaledVector(right, (maxX + minX) / 2 - target.dot(right))
      target.addScaledVector(up, (maxY + minY) / 2 - target.dot(up))
      controls.target.copy(target)
      camera.position.copy(target).addScaledVector(direction, 100)
      camera.zoom = zoom
    } else {
      camera.zoom *= zoom / last.current.zoom
    }
    camera.far = 350
    camera.updateProjectionMatrix()
    controls.update()
    last.current = { view, scope, reset, zoom }
    invalidate()
  }, [camera, invalidate, reset, scope, size.height, size.width, view])

  return <OrbitControls ref={orbit} makeDefault enableDamping={false} minZoom={2}
    maxZoom={70} minPolarAngle={.0001} maxPolarAngle={Math.PI * .49} />
}

function World({ c, stage, blocks, active, pick, model, view, reset, layers, canPick }: Props & {
  view: CameraView; reset: number; layers: boolean; canPick: () => boolean
}) {
  const dem = stage >= 74
  const scope = dem ? 'dem' : stage < 69 && blocks.every(block => block.phase === 'crack' || block.phase === 'slide') ? 'crest' : 'bank'
  return <>
    <hemisphereLight args={['#f3f7ff', '#788393', 1.75]} />
    <directionalLight color="#fff2df" position={[-22, 34, -17]} intensity={2.05} />
    <directionalLight color="#c9e5ff" position={[19, 19, 25]} intensity={.85} />
    {dem ? <Dem model={model} stage={stage} /> : <>
      <FixedBench />
      {blocks.map(block => <Prism key={block.id} block={block} width={c.width} selected={active === block.id} pick={pick} canPick={canPick} />)}
      {stage <= 68 && layers && blocks.map(block => (stage < 68 || block.depth < HEIGHT) &&
        <Crack key={block.id} block={block} width={c.width} quiet={stage === 68} />)}
      {stage === 68 && layers && <>
        <RearJoint width={c.width} />
        <Joint name="joint-west-edge" x={-3 * c.width / 2} />
        <Joint name="joint-west" x={-c.width / 2} />
        <Joint name="joint-east" x={c.width / 2} />
        <Joint name="joint-east-edge" x={3 * c.width / 2} />
      </>}
      {stage >= 69 && layers && <Traces blocks={blocks} active={active} />}
    </>}
    {stage === 75 && <Radar position={model.radar} />}
    <CameraRig view={view} scope={scope} reset={reset} />
  </>
}

function MapLegend({ stage }: { stage: number }) {
  const items = stage === 74
    ? [[MAP.cut, 'Retiro'], [MAP.fill, 'Depósito'], [MAP.fixed, 'Sin cambio']]
    : [[MAP.visible, 'Visible'], [MAP.shadow, 'Sombra'], [MAP.opened, 'Gana visibilidad'], [MAP.blocked, 'Pierde visibilidad']]
  return <ul className="cascade-scene__keys" aria-label={stage === 74 ? 'Cambios de cota' : 'Cobertura de radar'}>
    {items.map(([color, label]) => <li key={label}><i style={{ background: color }} aria-hidden="true" />{label}</li>)}
  </ul>
}

export function CascadeScene(props: Props) {
  const { blocks, stage, active, pick, model } = props
  const [view, setView] = useState<CameraView>('orbit')
  const [reset, setReset] = useState(0)
  const [hiddenStage, setHiddenStage] = useState<number | null>(null)
  const press = useRef<{ id: number; x: number; y: number; dragged: boolean } | null>(null)
  const layers = stage !== hiddenStage
  const dem = stage >= 74
  const selected = blocks.find(block => block.id === active)
  const layer = stage === 68 ? 'Fractura y juntas' : stage < 68 ? 'Fractura' : 'Trayectorias'
  const canvasFallback = <p className="cascade-scene__fallback">El visor 3D requiere WebGL 2.</p>
  return <figure className="cascade-scene" data-stage={stage}>
    <div className="cascade-scene__bar">
      <div className="cascade-scene__heading">
        <h3>{dem ? 'Modelo de elevación' : 'Banco 3D'}</h3>
        <span>{dem ? `Celdas de ${number.format(model.size)} m` : 'Escala 1:1 en los tres ejes'}</span>
      </div>
      <div className="cascade-scene__controls" role="group" aria-label="Controles del visor">
        <button type="button" aria-pressed={view === 'orbit'} onClick={() => { setView('orbit'); setReset(value => value + 1) }}>3D</button>
        <button type="button" aria-pressed={view === 'plan'} onClick={() => { setView('plan'); setReset(value => value + 1) }}>Planta</button>
        {!dem && <button className="cascade-scene__layer" type="button" aria-pressed={layers}
          onClick={() => setHiddenStage(layers ? stage : null)}>{layer}</button>}
        <button type="button" className="cascade-scene__reset" title="Restablecer vista" aria-label="Restablecer vista"
          onClick={() => setReset(value => value + 1)}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.65"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 4H5l-1 1v3m12-4h3l1 1v3M4 16v3l1 1h3m12-4v3l-1 1h-3" />
            <circle cx="12" cy="12" r="3.2" />
          </svg>
        </button>
      </div>
    </div>
    <div className="cascade-scene__plot">
      {typeof WebGL2RenderingContext === 'undefined' ? canvasFallback : <div className="cascade-scene__canvas"
        onPointerDownCapture={event => {
          if (event.isPrimary) press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: event.button !== 0 }
          else if (press.current) press.current.dragged = true
        }}
        onPointerMoveCapture={event => {
          const current = press.current
          if (current?.id === event.pointerId && Math.hypot(event.clientX - current.x, event.clientY - current.y) > 5) current.dragged = true
        }}
        onPointerCancelCapture={() => { press.current = null }}>
        <Canvas orthographic frameloop="demand" dpr={[1, 1.5]} camera={{ near: .1, position: [24, 35, -48] }} fallback={canvasFallback}>
          <World {...props} view={view} reset={reset} layers={layers} canPick={() => press.current?.dragged === false} />
        </Canvas>
      </div>}
      {stage <= 68 && layers && <span className="cascade-scene__xray">
        <i aria-hidden="true" />{stage === 68 ? 'Juntas y plano posterior · rayos X' : 'Plano posterior · rayos X'}
      </span>}
      <span className="cascade-scene__hint">
        <span className="cascade-scene__mouse">Arrastra para rotar · Rueda para acercar</span>
        <span className="cascade-scene__touch">Desliza para rotar · Pellizca para acercar</span>
      </span>
    </div>
    <figcaption className="cascade-scene__caption">
      {dem ? <MapLegend stage={stage} /> : <>
        <div className="cascade-scene__blocks" role="group" aria-label="Seleccionar bloque">
          {blocks.map(block => <button key={block.id} type="button" data-id={block.id} aria-label={`Bloque ${block.id}`}
            aria-pressed={active === block.id} onClick={() => pick(block.id)}><i aria-hidden="true" />{block.id}</button>)}
        </div>
        {selected && <span className="cascade-scene__selection">Bloque <strong>{selected.id}</strong> · {PHASE[selected.phase]}</span>}
      </>}
    </figcaption>
  </figure>
}
