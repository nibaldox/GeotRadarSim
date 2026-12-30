import { Html, Line, OrbitControls } from '@react-three/drei'
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from 'react'
import * as THREE from 'three'
import { buildTerrainMeshGeometry } from '../components/TerrainViewer'
import { LOSCellState } from '../types/api'
import { getMaxElevation, getMinElevation } from '../utils/terrain'
import { pickNode, point, sample, type Bench, type Motion } from './bench'
import type { Enu } from './temporal'
import './BenchScene.css'

type Station = { id: string; index: number; kind: 'P' | 'G' }
type ScenePoint = [number, number, number]
type Dynamic = {
  coords: Float64Array
  scale: number
  states: Record<number, number>
  axis?: Enu
  pivot?: Enu
  mask?: Uint8Array
}

type Props = {
  b: Bench
  stations: Station[]
  active: string
  onPick: (index: number) => void
  time: number
  mode: Motion
  angle: number
  showMotion: boolean
  dynamic?: Dynamic
}

const MOTION_SCALE = 500
const BASE_Y = -8
const GRID_SPACING = 20
const STATION_COLORS = { P: '#ffad58', G: '#64edde' }
const SHADOW_COLOR = '#ff9baf'
const AXIS_COLOR = '#d2c5ff'
const MAGNITUDE_COLORS = ['#293763', '#31597d', '#38828d', '#64a993', '#a1c682', '#f1df88']
const PALETTE = MAGNITUDE_COLORS.map(color => new THREE.Color(color))
const MAGNITUDE_GRADIENT = `linear-gradient(90deg, ${MAGNITUDE_COLORS.join(', ')})`
const VISIBILITY_COLORS = { shadow: '#493566', visible: '#478f8b', changed: '#f3d36b', other: '#435269' }
const VISIBILITY_PALETTE = {
  shadow: new THREE.Color(VISIBILITY_COLORS.shadow),
  visible: new THREE.Color(VISIBILITY_COLORS.visible),
  changed: new THREE.Color(VISIBILITY_COLORS.changed),
  other: new THREE.Color(VISIBILITY_COLORS.other),
}
const NUMBER = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 3 })
const UP = new THREE.Vector3(0, 1, 0)
const HOME_DIRECTION = new THREE.Vector3(.44, .64, 1).normalize()

function toScene([east, north, up]: Enu, b: Bench, minElevation: number): ScenePoint {
  return [east - b.bounds.min_x, up - minElevation, b.bounds.min_y - north]
}

function buildSurface(b: Bench) {
  const rows = b.grid.length
  const cols = b.grid[0]!.length
  const width = (cols - 1) * b.resolution
  const depth = (rows - 1) * b.resolution
  const minElevation = getMinElevation(b.grid)
  const height = getMaxElevation(b.grid) - minElevation
  const span = Math.max(width, depth, height)
  const mesh = buildTerrainMeshGeometry(b.grid, b.resolution, minElevation)
  const positions = mesh.getAttribute('position')
  const normals = mesh.getAttribute('normal')
  const colors = new Float32Array(positions.count * 3)
  const low = new THREE.Color('#927859')
  const high = new THREE.Color('#c3a378')
  const rock = new THREE.Color('#9b6551')
  const color = new THREE.Color()

  for (let index = 0; index < positions.count; index++) {
    const elevation = positions.getY(index) / Math.max(1, height)
    const slope = THREE.MathUtils.smoothstep(1 - normals.getY(index), .06, .55)
    const east = positions.getX(index)
    const north = -positions.getZ(index)
    const texture = .04 * Math.sin(east * .2 + north * .27) + .025 * Math.cos(east * 1.9 - north * 2.1)
    color.copy(low).lerp(high, elevation).lerp(rock, slope * .62)
    color.multiplyScalar(1 + texture).toArray(colors, index * 3)
  }
  mesh.setAttribute('color', new THREE.BufferAttribute(colors, 3))

  const stride = Math.max(1, Math.round(GRID_SPACING / b.resolution))
  const gridSpacing = stride * b.resolution
  const gridVertices: number[] = []
  const edgeVertices: number[] = []
  const gridNodes: number[] = []
  const edgeNodes: number[] = []
  const skirtVertices: number[] = []
  const skirtIndices: number[] = []
  const perimeter: number[] = []

  function hasQuad(row: number, col: number) {
    return Number.isFinite(b.grid[row]?.[col]) && Number.isFinite(b.grid[row]?.[col + 1]) &&
      Number.isFinite(b.grid[row + 1]?.[col]) && Number.isFinite(b.grid[row + 1]?.[col + 1])
  }

  function addGridSegment(start: number, end: number) {
    gridNodes.push(start, end)
    gridVertices.push(
      positions.getX(start), positions.getY(start) + .13, positions.getZ(start),
      positions.getX(end), positions.getY(end) + .13, positions.getZ(end),
    )
  }
  for (let row = stride; row < rows - 1; row += stride) {
    for (let col = 0; col < cols - 1; col++) {
      if (hasQuad(row - 1, col) || hasQuad(row, col)) addGridSegment(row * cols + col, row * cols + col + 1)
    }
  }
  for (let col = stride; col < cols - 1; col += stride) {
    for (let row = 0; row < rows - 1; row++) {
      if (hasQuad(row, col - 1) || hasQuad(row, col)) addGridSegment(row * cols + col, (row + 1) * cols + col)
    }
  }

  for (let col = 0; col < cols; col++) perimeter.push(col)
  for (let row = 1; row < rows; row++) perimeter.push(row * cols + cols - 1)
  for (let col = cols - 2; col >= 0; col--) perimeter.push((rows - 1) * cols + col)
  for (let row = rows - 2; row > 0; row--) perimeter.push(row * cols)

  perimeter.forEach((start, offset) => {
    const end = perimeter[(offset + 1) % perimeter.length]!
    const row = Math.min(Math.floor(start / cols), Math.floor(end / cols), rows - 2)
    const col = Math.min(start % cols, end % cols, cols - 2)
    if (!hasQuad(row, col)) return

    const left = new THREE.Vector3().fromBufferAttribute(positions, start)
    const right = new THREE.Vector3().fromBufferAttribute(positions, end)
    const vertex = skirtVertices.length / 3
    edgeNodes.push(start, end)
    edgeVertices.push(left.x, left.y + .12, left.z, right.x, right.y + .12, right.z)
    skirtVertices.push(left.x, left.y, left.z, left.x, BASE_Y, left.z,
      right.x, right.y, right.z, right.x, BASE_Y, right.z)
    skirtIndices.push(vertex, vertex + 1, vertex + 2, vertex + 2, vertex + 1, vertex + 3)
  })

  const grid = new THREE.BufferGeometry()
  grid.setAttribute('position', new THREE.Float32BufferAttribute(gridVertices, 3))
  const edge = new THREE.BufferGeometry()
  edge.setAttribute('position', new THREE.Float32BufferAttribute(edgeVertices, 3))
  const skirt = new THREE.BufferGeometry()
  skirt.setAttribute('position', new THREE.Float32BufferAttribute(skirtVertices, 3))
  skirt.setIndex(skirtIndices)
  skirt.computeVertexNormals()

  const center = new THREE.Vector3(width / 2, height * .46, -depth / 2)
  const position = center.clone().addScaledVector(HOME_DIRECTION, span * 2)
  return { mesh, grid, edge, skirt, gridNodes, edgeNodes, gridSpacing, minElevation, width, depth, height, span, center, position }
}

type Surface = ReturnType<typeof buildSurface>

function buildDynamicFrame(b: Bench, coords: Float64Array, scale: number) {
  const cols = b.grid[0]!.length
  const count = b.grid.length * cols
  const minElevation = getMinElevation(b.grid)
  const positions = new Float32Array(count * 3)
  const magnitudes = new Float64Array(count).fill(NaN)
  let maxMm: number | null = null
  let minY = 0
  let additionalHoles = false

  for (let index = 0; index < count; index++) {
    const col = index % cols
    const row = Math.floor(index / cols)
    const up = b.grid[row]![col]!
    if (!Number.isFinite(up)) continue

    const east = col * b.resolution
    const north = row * b.resolution
    const offset = index * 3
    const de = coords[offset]! - (b.bounds.min_x + east)
    const dn = coords[offset + 1]! - (b.bounds.min_y + north)
    const du = coords[offset + 2]! - up
    const magnitude = Math.hypot(de, dn, du) * 1000
    if (!Number.isFinite(magnitude)) {
      additionalHoles = true
      continue
    }

    positions[offset] = east + de * scale
    positions[offset + 1] = up - minElevation + du * scale
    positions[offset + 2] = -(north + dn * scale)
    minY = Math.min(minY, positions[offset + 1]!)
    magnitudes[index] = magnitude
    maxMm = Math.max(maxMm ?? 0, magnitude)
  }

  return { positions, magnitudes, maxMm, floorY: BASE_Y + minY, additionalHoles }
}

type DynamicFrame = ReturnType<typeof buildDynamicFrame>

function createDynamicGeometry(surface: Surface) {
  const mesh = surface.mesh.clone()
  const grid = surface.grid.clone()
  const edge = surface.edge.clone()
  const skirt = surface.skirt.clone()
  for (const geometry of [mesh, grid, edge, skirt]) {
    (geometry.getAttribute('position') as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage)
  }
  return { mesh, grid, edge, skirt }
}

function radarColor(state: number | undefined, initial: number | undefined) {
  if (state === LOSCellState.VISIBLE) return initial === LOSCellState.SHADOW ? VISIBILITY_PALETTE.changed : VISIBILITY_PALETTE.visible
  if (state === LOSCellState.SHADOW) return initial === LOSCellState.VISIBLE ? VISIBILITY_PALETTE.changed : VISIBILITY_PALETTE.shadow
  return VISIBILITY_PALETTE.other
}

function updateDynamicGeometry(b: Bench, surface: Surface, frame: DynamicFrame, geometry: ReturnType<typeof createDynamicGeometry>, mask?: Uint8Array) {
  const { mesh, grid, edge, skirt } = geometry
  const { positions, magnitudes, maxMm, floorY, additionalHoles } = frame
  const meshPositions = mesh.getAttribute('position')
  const meshColors = mesh.getAttribute('color')
  const color = new THREE.Color()
  meshPositions.array.set(positions)

  for (let index = 0; index < magnitudes.length; index++) {
    if (mask) {
      const stateColor = radarColor(mask[index], b.coverage.cell_states[index])
      meshColors.setXYZ(index, stateColor.r, stateColor.g, stateColor.b)
      continue
    }
    const magnitude = magnitudes[index]!
    const colorIndex = maxMm && Number.isFinite(magnitude) ? magnitude / maxMm * (PALETTE.length - 1) : 0
    const low = Math.floor(colorIndex)
    color.copy(PALETTE[low]!).lerp(PALETTE[Math.min(low + 1, PALETTE.length - 1)]!, colorIndex - low)
    meshColors.setXYZ(index, color.r, color.g, color.b)
  }
  meshColors.needsUpdate = true

  const original = surface.mesh.getIndex()!
  const indices = mesh.getIndex()!
  if (additionalHoles) {
    let end = 0
    for (let offset = 0; offset < original.count; offset += 6) {
      const sw = original.getX(offset)
      const se = original.getX(offset + 1)
      const nw = original.getX(offset + 2)
      const ne = original.getX(offset + 4)
      if ([sw, se, nw, ne].some(index => !Number.isFinite(magnitudes[index]))) continue
      indices.array.set(original.array.subarray(offset, offset + 6), end)
      end += 6
    }
    indices.array.fill(0, end)
    indices.needsUpdate = true
    mesh.setDrawRange(0, end)
  } else if (mesh.drawRange.count !== Infinity) {
    indices.array.set(original.array)
    indices.needsUpdate = true
    mesh.setDrawRange(0, Infinity)
  }

  const cols = b.grid[0]!.length
  function hasQuad(row: number, col: number) {
    if (row < 0 || col < 0 || row >= b.grid.length - 1 || col >= cols - 1) return false
    const i = row * cols + col
    return Number.isFinite(magnitudes[i]) && Number.isFinite(magnitudes[i + 1]) &&
      Number.isFinite(magnitudes[i + cols]) && Number.isFinite(magnitudes[i + cols + 1])
  }
  function hasSegment(start: number, end: number) {
    if (!additionalHoles) return true
    const first = Math.min(start, end)
    const row = Math.floor(first / cols)
    const col = first % cols
    return hasQuad(row, col) || (Math.abs(end - start) === 1 ? hasQuad(row - 1, col) : hasQuad(row, col - 1))
  }
  function place(target: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, vertex: number, node: number, lift: number, y?: number) {
    const from = node * 3
    target.setXYZ(vertex, positions[from]!, y ?? positions[from + 1]! + lift, positions[from + 2]!)
  }

  const gridPositions = grid.getAttribute('position')
  let gridCount = 0
  for (let i = 0; i < surface.gridNodes.length; i += 2) {
    const start = surface.gridNodes[i]!
    const end = surface.gridNodes[i + 1]!
    if (!hasSegment(start, end)) continue
    place(gridPositions, gridCount++, start, .13)
    place(gridPositions, gridCount++, end, .13)
  }
  grid.setDrawRange(0, gridCount)

  const edgePositions = edge.getAttribute('position')
  const skirtPositions = skirt.getAttribute('position')
  let edgeCount = 0
  let skirtCount = 0
  for (let i = 0; i < surface.edgeNodes.length; i += 2) {
    const start = surface.edgeNodes[i]!
    const end = surface.edgeNodes[i + 1]!
    if (!hasSegment(start, end)) continue
    place(edgePositions, edgeCount++, start, .12)
    place(edgePositions, edgeCount++, end, .12)
    place(skirtPositions, skirtCount++, start, 0)
    place(skirtPositions, skirtCount++, start, 0, floorY)
    place(skirtPositions, skirtCount++, end, 0)
    place(skirtPositions, skirtCount++, end, 0, floorY)
  }
  edge.setDrawRange(0, edgeCount)
  skirt.setDrawRange(0, skirtCount * 1.5)

  mesh.computeVertexNormals()
  skirt.computeVertexNormals()
  for (const geometry of [mesh, grid, edge, skirt]) {
    geometry.getAttribute('position').needsUpdate = true
    geometry.computeBoundingSphere()
  }
}

function BenchCamera({ surface, reset }: { surface: Surface; reset: number }) {
  const { camera, size, invalidate } = useThree()
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null)
  const last = useRef<{ surface: Surface; reset: number; zoom: number } | null>(null)
  const { width, depth, height, span, position, center } = surface

  useLayoutEffect(() => {
    const rig = controls.current
    if (!rig || !(camera instanceof THREE.OrthographicCamera) || !size.width || !size.height) return

    const zoom = Math.min(
      size.width * .9 / (.92 * width + .4 * depth),
      size.height * .82 / (.21 * width + .52 * depth + .87 * (height - BASE_Y)),
    )
    rig.minZoom = zoom * .65
    rig.maxZoom = zoom * 4
    if (last.current?.surface !== surface || last.current.reset !== reset) {
      camera.position.copy(position)
      camera.zoom = zoom
      rig.target.copy(center)
    } else {
      camera.zoom *= zoom / last.current.zoom
    }
    camera.far = Math.max(100, span * 5)
    camera.updateProjectionMatrix()
    rig.update()
    last.current = { surface, reset, zoom }
    invalidate()
  }, [camera, center, depth, height, invalidate, position, reset, size.height, size.width, span, surface, width])

  return <OrbitControls ref={controls} makeDefault enableDamping={false} maxPolarAngle={Math.PI * .49} />
}

function MotionArrow({ e, n, u, active, markerScale }: { e: number; n: number; u: number; active: boolean; markerScale: number }) {
  // El motor entrega mm ENU. La escena usa metros y Norte corresponde a −Z.
  const offset = new THREE.Vector3(e, u, -n).multiplyScalar(MOTION_SCALE / 1000)
  const length = offset.length()
  if (!(length > 0 && Number.isFinite(length))) return null

  const headLength = Math.min(length * .36, (active ? 5 : 3.8) * markerScale)
  const shaftLength = length - headLength
  const shaftRadius = Math.min(length * .1, (active ? .62 : .39) * markerScale)
  const headRadius = Math.min(headLength * .53, (active ? 2.05 : 1.55) * markerScale)
  const rotation = new THREE.Quaternion().setFromUnitVectors(UP, offset.normalize())
  const color = active ? '#fff2b9' : '#d6ebff'

  return <group position={[0, 5.3 * markerScale, 0]} quaternion={rotation}>
    <mesh position={[0, shaftLength / 2, 0]} scale={[shaftRadius, shaftLength, shaftRadius]}>
      <cylinderGeometry args={[1, 1, 1, 10]} />
      <meshBasicMaterial color={color} toneMapped={false} />
    </mesh>
    <mesh position={[0, shaftLength + headLength / 2, 0]} scale={[headRadius, headLength, headRadius]}>
      <coneGeometry args={[1, 1, 10]} />
      <meshBasicMaterial color={color} toneMapped={false} />
    </mesh>
  </group>
}

function StationMarker({ station, b, surface, active, time, mode, angle, showMotion, frame, shadow, onPick, onSelect }: Pick<Props, 'b' | 'time' | 'mode' | 'angle' | 'showMotion'> & {
  station: Station
  surface: Surface
  active: boolean
  frame?: DynamicFrame
  shadow: boolean
  onPick: (event: ThreeEvent<MouseEvent>, index: number) => void
  onSelect: (index: number, keyboard: boolean) => void
}) {
  if (frame && !Number.isFinite(frame.magnitudes[station.index])) return null
  const offset = station.index * 3
  const position: ScenePoint = frame
    ? [frame.positions[offset]!, frame.positions[offset + 1]!, frame.positions[offset + 2]!]
    : toScene(point(b, station.index), b, surface.minElevation)
  const color = STATION_COLORS[station.kind]
  const ring = shadow ? SHADOW_COLOR : color
  const radius = active ? 3.25 : 2.55
  const markerScale = Math.max(1, surface.span / 290)
  const motion = showMotion && !frame ? sample(b, station.index, time, mode, angle) : null

  return <group position={position}>
    <group scale={markerScale} onClick={event => onPick(event, station.index)}>
      <mesh position={[0, 1.1, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[radius + .9, radius + (active ? 1.85 : 1.45), 32]} />
        <meshBasicMaterial color={ring} transparent opacity={active ? .93 : .65} side={THREE.DoubleSide} toneMapped={false} />
      </mesh>
      <mesh position={[0, 2.65, 0]}>
        <cylinderGeometry args={[.46, .7, 4.9, 9]} />
        <meshBasicMaterial color={color} toneMapped={false} />
      </mesh>
      {station.kind === 'P' ? <mesh position={[0, 5.25, 0]}>
        <octahedronGeometry args={[radius]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={.38} roughness={.56} />
      </mesh> : <>
        <mesh position={[0, 5.25, 0]}>
          <cylinderGeometry args={[radius, radius * .73, 1.95, 24]} />
          <meshStandardMaterial color={color} emissive={color} emissiveIntensity={.43} roughness={.54} />
        </mesh>
        <mesh position={[0, 6.24, 0]}>
          <cylinderGeometry args={[radius * .71, radius * .86, .5, 24]} />
          <meshBasicMaterial color="#cafff4" toneMapped={false} />
        </mesh>
      </>}
    </group>
    {motion && <MotionArrow e={motion.e} n={motion.n} u={motion.u} active={active} markerScale={markerScale} />}
    <Html position={[0, (active ? 10.5 : 9.4) * markerScale, 0]} occlude wrapperClass="bench-scene__tag-anchor" zIndexRange={active ? [20, 19] : [18, 1]}>
      {frame ? <button type="button" className="bench-scene__tag bench-scene__tag--select" data-kind={station.kind}
        data-active={active} data-shadow={shadow} aria-pressed={active}
        aria-label={`${station.id}${shadow ? ' · En sombra radar' : ''}`}
        onClick={event => {
          event.stopPropagation()
          onSelect(station.index, event.detail === 0)
        }}>
        {station.id}{shadow && <span className="bench-scene__tag-state">Sombra radar</span>}
      </button> : <span className="bench-scene__tag" data-kind={station.kind} data-active={active} aria-hidden="true">{station.id}</span>}
    </Html>
  </group>
}

function RotationAxis({ b, surface, axis, pivot }: { b: Bench; surface: Surface; axis: Enu; pivot: Enu }) {
  const direction = new THREE.Vector3(axis[0], axis[2], -axis[1])
  const start = new THREE.Vector3(...toScene(pivot, b, surface.minElevation))
  if (!Number.isFinite(direction.lengthSq()) || direction.lengthSq() === 0 || !start.toArray().every(Number.isFinite)) return null

  direction.normalize()
  const tip = start.clone().addScaledVector(direction, surface.span * .31)
  const tail = start.clone().addScaledVector(direction, -surface.span * .13)
  const headSize = Math.max(3, surface.span * .025)
  const rotation = new THREE.Quaternion().setFromUnitVectors(UP, direction)
  return <group>
    <Line points={[tail, start, tip]} color={AXIS_COLOR} lineWidth={1.5} dashed dashSize={surface.span * .019}
      gapSize={surface.span * .011} transparent opacity={.86} depthTest={false} depthWrite={false} renderOrder={2} />
    <mesh position={tip} quaternion={rotation} renderOrder={2}>
      <coneGeometry args={[headSize * .31, headSize, 10]} />
      <meshBasicMaterial color={AXIS_COLOR} depthTest={false} depthWrite={false} toneMapped={false} />
    </mesh>
    <mesh position={start} renderOrder={2}>
      <sphereGeometry args={[headSize * .25, 10, 8]} />
      <meshBasicMaterial color={AXIS_COLOR} depthTest={false} depthWrite={false} toneMapped={false} />
    </mesh>
  </group>
}

function shadowRay(b: Bench, surface: Surface, coords: Float64Array, index: number) {
  const offset = index * 3
  const start = toScene([coords[offset]!, coords[offset + 1]!, coords[offset + 2]!], b, surface.minElevation)
  const radar = toScene(b.radar, b, surface.minElevation)
  if (![...start, ...radar].every(Number.isFinite)) return null

  // Se recorta la visual física del radar al entorno del DEM, sin mover el instrumento.
  const direction = new THREE.Vector3(...radar).sub(new THREE.Vector3(...start))
  const margin = surface.span * .065
  const extents = [[-margin, surface.width + margin], [BASE_Y - margin, surface.height + margin], [-surface.depth - margin, margin]]
  let exit = 1
  for (let i = 0; i < start.length; i++) {
    const step = direction.getComponent(i)
    if (step === 0) continue
    const limit = extents[i]![step > 0 ? 1 : 0]!
    exit = Math.min(exit, (limit - start[i]!) / step)
  }
  if (!(exit > 0 && direction.lengthSq() > 0)) return null
  const end = new THREE.Vector3(...start).addScaledVector(direction, exit)
  return <Line points={[start, end]} color={SHADOW_COLOR} lineWidth={1.45} dashed dashSize={surface.span * .018}
    gapSize={surface.span * .011} transparent opacity={.64} depthTest={false} depthWrite={false} renderOrder={1} />
}

function TerrainScene({ reset, canPick, b, stations, active, onPick, time, mode, angle, showMotion, dynamic, frame }: Props & {
  reset: number
  canPick: () => boolean
  frame?: DynamicFrame
}) {
  const invalidate = useThree(state => state.invalidate)
  const surface = useMemo(() => buildSurface(b), [b])
  const deforming = frame !== undefined
  const movingGeometry = useMemo(() => deforming ? createDynamicGeometry(surface) : null, [deforming, surface])
  const { mesh, grid, edge, skirt } = movingGeometry ?? surface
  const { width, depth, gridSpacing, center } = surface
  const floorDivisions = Math.ceil(Math.max(width, depth) * 1.7 / gridSpacing)
  const activeShadow = stations.find(station => station.id === active && dynamic?.states[station.index] === LOSCellState.SHADOW)

  useEffect(() => () => {
    movingGeometry?.mesh.dispose()
    movingGeometry?.grid.dispose()
    movingGeometry?.edge.dispose()
    movingGeometry?.skirt.dispose()
  }, [movingGeometry])
  useEffect(() => () => {
    surface.mesh.dispose()
    surface.grid.dispose()
    surface.edge.dispose()
    surface.skirt.dispose()
  }, [surface])

  useLayoutEffect(() => {
    if (!movingGeometry || !frame) return
    updateDynamicGeometry(b, surface, frame, movingGeometry, dynamic?.mask)
    invalidate()
  }, [b, dynamic?.mask, frame, invalidate, movingGeometry, surface])

  const pick = (event: ThreeEvent<MouseEvent>, index: number | null) => {
    if (index === null || event.button !== 0 || event.delta > 5 || !canPick()) return
    event.stopPropagation()
    onPick(index)
  }

  return <>
    <hemisphereLight args={deforming ? ['#f4f8ff', '#4f6683', 1.6] : ['#fff4db', '#655673', 1.8]} />
    <directionalLight position={[-160, 175, 145]} intensity={deforming ? 1.65 : 2.25} color={deforming ? '#f8fbff' : '#ffe0b1'} />
    <directionalLight position={[290, 95, -195]} intensity={.9} color="#bad9fa" />
    <gridHelper args={[floorDivisions * gridSpacing, floorDivisions, '#354957', '#354957']}
      position={[center.x, (frame?.floorY ?? BASE_Y) - .28, center.z]} material-transparent material-opacity={.45} />
    <mesh geometry={skirt}>
      <meshStandardMaterial color={deforming ? '#253342' : '#453731'} roughness={1} />
    </mesh>
    <mesh geometry={mesh} onClick={deforming ? undefined : event => pick(event, pickNode(b, event.point.x, -event.point.z))}>
      <meshStandardMaterial vertexColors roughness={.94} />
    </mesh>
    <lineSegments geometry={grid}>
      <lineBasicMaterial color={deforming ? '#e3eaff' : '#f8d1a2'} transparent opacity={.18} depthWrite={false} />
    </lineSegments>
    <lineSegments geometry={edge}>
      <lineBasicMaterial color={deforming ? '#b5cddd' : '#edc395'} transparent opacity={.56} depthWrite={false} />
    </lineSegments>

    {dynamic?.axis && dynamic.pivot && <RotationAxis b={b} surface={surface} axis={dynamic.axis} pivot={dynamic.pivot} />}
    {dynamic && activeShadow && shadowRay(b, surface, dynamic.coords, activeShadow.index)}
    {stations.map(station => <StationMarker key={station.id} station={station} b={b} surface={surface}
      active={active === station.id} time={time} mode={mode} angle={angle} showMotion={showMotion} frame={frame}
      shadow={dynamic?.states[station.index] === LOSCellState.SHADOW} onPick={pick}
      onSelect={(index, keyboard) => { if (keyboard || canPick()) onPick(index) }} />)}
    <BenchCamera surface={surface} reset={reset} />
  </>
}

export function BenchScene(props: Props) {
  const [reset, setReset] = useState(0)
  const press = useRef<{ pointerId: number; x: number; y: number; dragged: boolean } | null>(null)
  const { b, dynamic } = props
  const coords = dynamic?.coords
  const scale = dynamic?.scale
  const frame = useMemo(() => coords && scale !== undefined ? buildDynamicFrame(b, coords, scale) : undefined, [b, coords, scale])

  return <div className="bench-scene" data-dynamic={Boolean(frame)} role="region" aria-label="Visor 3D del talud sintético">
    {typeof WebGL2RenderingContext === 'undefined' ? <p className="bench-scene__fallback">El visor necesita WebGL 2.</p> : <>
      <div className="bench-scene__canvas"
        onPointerDownCapture={event => {
          if (event.isPrimary) press.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, dragged: event.button !== 0 }
          else if (press.current) press.current.dragged = true
        }}
        onPointerMoveCapture={event => {
          const current = press.current
          if (current?.pointerId === event.pointerId && Math.hypot(event.clientX - current.x, event.clientY - current.y) > 5) current.dragged = true
        }}
        onPointerCancelCapture={() => { press.current = null }}>
        <Canvas orthographic frameloop="demand" dpr={[1, 1.5]} camera={{ near: .1 }}>
          <TerrainScene {...props} frame={frame} reset={reset} canPick={() => press.current?.dragged === false} />
        </Canvas>
      </div>
      {dynamic && frame && <DynamicLegend {...props} dynamic={dynamic} frame={frame} />}
      <button className="bench-scene__reset" type="button" onClick={() => setReset(value => value + 1)}
        title="Restablecer vista" aria-label="Restablecer vista">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3" />
          <circle cx="12" cy="12" r="3.2" />
        </svg>
      </button>
      <div className="bench-scene__hints">
        <span className="bench-scene__mouse">Arrastra para rotar · Rueda para acercar</span>
        <span className="bench-scene__touch">Desliza para rotar · Pellizca para acercar</span>
        {props.showMotion && !frame && <span className="bench-scene__motion">Desplazamiento ×{MOTION_SCALE}</span>}
      </div>
    </>}
  </div>
}

function DynamicLegend({ active, stations, dynamic, frame, time }: Pick<Props, 'active' | 'stations' | 'time'> & {
  dynamic: Dynamic
  frame: DynamicFrame
}) {
  const activeShadow = stations.some(station => station.id === active && dynamic.states[station.index] === LOSCellState.SHADOW)
  const otherStates = dynamic.mask?.some((state, index) => Number.isFinite(frame.magnitudes[index]) &&
    state !== LOSCellState.SHADOW && state !== LOSCellState.VISIBLE)

  return <section className="bench-scene__legend" aria-label={dynamic.mask ? 'Leyenda de visibilidad radar' : 'Leyenda de desplazamiento'}>
    <div className="bench-scene__legend-head">
      <strong>{dynamic.mask ? 'Visibilidad radar' : 'Magnitud 3D real'}</strong>
      <span>{NUMBER.format(time)} h</span>
    </div>
    {dynamic.mask ? <ul className="bench-scene__legend-keys">
      <li><i style={{ background: VISIBILITY_COLORS.visible }} />Visible</li>
      <li><i style={{ background: VISIBILITY_COLORS.shadow }} />En sombra</li>
      <li><i style={{ background: VISIBILITY_COLORS.changed }} />Cambio respecto a 0 h</li>
      {otherStates && <li><i style={{ background: VISIBILITY_COLORS.other }} />Otros estados</li>}
    </ul> : <>
      <div className="bench-scene__legend-ramp" aria-hidden="true" style={{ background: frame.maxMm ? MAGNITUDE_GRADIENT : MAGNITUDE_COLORS[0] }} />
      <div className="bench-scene__legend-range">
        <span>0 mm</span>
        <strong>{frame.maxMm === null ? 'Sin datos' : `Máx. ${NUMBER.format(frame.maxMm)} mm`}</strong>
      </div>
    </>}
    <div className="bench-scene__legend-foot">
      <span>Geometría ×{NUMBER.format(dynamic.scale)}</span>
      {!!(dynamic.axis && dynamic.pivot) && <span className="bench-scene__legend-axis">Eje de giro</span>}
      {activeShadow && <span className="bench-scene__legend-ray">Visual radar · escala real</span>}
    </div>
  </section>
}
