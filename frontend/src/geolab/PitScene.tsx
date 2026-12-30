import { Html, Line, OrbitControls } from '@react-three/drei'
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type RefObject } from 'react'
import * as THREE from 'three'
import { buildTerrainMeshGeometry } from '../components/TerrainViewer'
import { LOSCellState } from '../types/api'
import { getMaxElevation, getMinElevation } from '../utils/terrain'
import type { Bench } from './bench'
import { hull, normal, type Joint, type Settings, type XY, type Zone } from './pitBlock'
import type { PitFrame } from './pitChange'
import type { Parcel } from './pitFlow'
import './PitScene.css'

type Props = {
  fragments?: {x:number;y:number;z:number;d:number;selected:boolean}[]
  path?: {x:number;y:number;z:number}[]
  flow?: { items: Parcel[]; selected: number; trail: Parcel[]; probability?: Float64Array }
  b: Bench
  zone: Zone
  c: Settings
  stage: number
  frame: PitFrame
  edit: boolean
  points: XY[]
  onPoint: (p: XY) => void
}
type View = 'global' | 'zone' | 'plan'
type ColorKey = readonly [label: string, color: string]

const INK = {
  zone: '#fff0b1', draft: '#a4fff1', fit: '#7cedde', joint1: '#73e6ef', joint2: '#e2adff',
  block: '#ffc574', base: '#7adbd0', planar: '#ffce95', wedge: '#e3bbff', topple: '#8deaf0',
  loss: '#f2756b', gain: '#56d7ad', radar: '#fff3bd', visible: '#3f9c92', shadow: '#74648f',
  opened: '#f7df7b', blocked: '#ed91bf', other: '#576779',
  source: '#81f0dc', track: '#a0dcfd', selected: '#ffd193',
}
const THICKNESS = ['#385b85', '#4b9aad', '#8ed4ac', '#fee698']
const PROBABILITY = ['#6550b5', '#417fca', '#5cc6b3', '#ffe58e']
const NUMBER = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1 })
const DEG = Math.PI / 180
const UP = new THREE.Vector3(0, 1, 0)
const NO_RAYCAST = () => null
const ORBIT = new THREE.Vector3(.56, .83, 1).normalize()
const PLAN = new THREE.Vector3(0, 1, .00001).normalize()
const FALLBACK_CAMERA = { near: .1 }

function toScene(b: Bench, datum: number, east: number, north: number, up: number) {
  return new THREE.Vector3(east - b.bounds.min_x, up - datum, b.bounds.min_y - north)
}

function lineGeometry(vertices: number[]) {
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
}

function model(b: Bench) {
  const cols = b.grid[0]!.length
  const rows = b.grid.length
  const width = (cols - 1) * b.resolution
  const depth = (rows - 1) * b.resolution
  const datum = getMinElevation(b.grid)
  const height = getMaxElevation(b.grid) - datum
  const span = Math.max(b.resolution, width, depth, height)
  return { cols, rows, width, depth, datum, height, span, floor: -span * .035 }
}
type Model = ReturnType<typeof model>

function buildSurface(b: Bench, m: Model, grid: number[][]) {
  const mesh = buildTerrainMeshGeometry(grid, b.resolution, m.datum)
  const positions = mesh.getAttribute('position')
  const normals = mesh.getAttribute('normal')
  const colors = new Float32Array(positions.count * 3)
  const low = new THREE.Color('#645754')
  const high = new THREE.Color('#bb9a70')
  const rock = new THREE.Color('#986a53')
  const color = new THREE.Color()
  const rim: number[] = []
  const side: number[] = []

  for (let i = 0; i < positions.count; i++) {
    const y = positions.getY(i)
    const x = positions.getX(i)
    const z = positions.getZ(i)
    const earth = .042 * Math.sin(x * .063 + z * .14) + .036 * Math.cos(x * .44 - z * .38)
    color.copy(low).lerp(high, THREE.MathUtils.clamp(y / Math.max(1, m.height), 0, 1))
      .lerp(rock, THREE.MathUtils.smoothstep(1 - normals.getY(i), .045, .43) * .56)
      .multiplyScalar(1 + earth).toArray(colors, i * 3)
  }
  mesh.setAttribute('color', new THREE.BufferAttribute(colors, 3))

  function edge(row: number, col: number, nextRow: number, nextCol: number) {
    const i = row * m.cols + col
    const j = nextRow * m.cols + nextCol
    if (!Number.isFinite(grid[row]?.[col]) || !Number.isFinite(grid[nextRow]?.[nextCol])) return
    const quadRow = Math.min(row, nextRow, m.rows - 2)
    const quadCol = Math.min(col, nextCol, m.cols - 2)
    if (!isQuad(grid, quadRow, quadCol)) return
    const a = new THREE.Vector3().fromBufferAttribute(positions, i)
    const d = new THREE.Vector3().fromBufferAttribute(positions, j)
    rim.push(a.x, a.y + m.span * .0005, a.z, d.x, d.y + m.span * .0005, d.z)
    const floor = m.floor
    side.push(a.x, a.y, a.z, a.x, floor, a.z, d.x, d.y, d.z,
      d.x, d.y, d.z, a.x, floor, a.z, d.x, floor, d.z)
  }
  for (let col = 0; col < m.cols - 1; col++) {
    edge(0, col, 0, col + 1)
    edge(m.rows - 1, col + 1, m.rows - 1, col)
  }
  for (let row = 0; row < m.rows - 1; row++) {
    edge(row + 1, 0, row, 0)
    edge(row, m.cols - 1, row + 1, m.cols - 1)
  }
  const skirt = lineGeometry(side)
  skirt.computeVertexNormals()
  return { mesh, skirt, rim: lineGeometry(rim) }
}

function isQuad(grid: number[][], row: number, col: number) {
  return Number.isFinite(grid[row]?.[col]) && Number.isFinite(grid[row]?.[col + 1]) &&
    Number.isFinite(grid[row + 1]?.[col]) && Number.isFinite(grid[row + 1]?.[col + 1])
}

/** La diagonal SE–NO es la misma de la malla de terreno. */
function triangleHeight(grid: number[][], row: number, col: number, east: number, north: number) {
  const x = east - col
  const y = north - row
  const sw = grid[row]![col]!
  const se = grid[row]![col + 1]!
  const nw = grid[row + 1]![col]!
  const ne = grid[row + 1]![col + 1]!
  return x + y <= 1 ? sw * (1 - x - y) + se * x + nw * y : ne * (x + y - 1) + se * (1 - y) + nw * (1 - x)
}

function drape(b: Bench, m: Model, grid: number[][], polygon: XY[], closed: boolean, lift: number) {
  const lines: THREE.Vector3[] = []
  const res = b.resolution
  for (let i = 0; i < polygon.length - (closed ? 0 : 1); i++) {
    const [east, north] = polygon[i]!
    const [nextEast, nextNorth] = polygon[(i + 1) % polygon.length]!
    const x = (east - b.bounds.min_x) / res
    const y = (north - b.bounds.min_y) / res
    const dx = (nextEast - east) / res
    const dy = (nextNorth - north) / res
    const positions = [0, 1]
    for (const [start, increment] of [[x, dx], [y, dy], [x + y, dx + dy]] as const) {
      if (increment === 0) continue
      const end = start + increment
      for (let boundary = Math.ceil(Math.min(start, end)); boundary <= Math.max(start, end); boundary++) {
        const t = (boundary - start) / increment
        if (t > 0 && t < 1) positions.push(t)
      }
    }
    positions.sort((a, d) => a - d)
    for (let j = 1; j < positions.length; j++) {
      const a = positions[j - 1]!
      const d = positions[j]!
      if (d - a < 1e-8) continue
      const mid = (a + d) / 2
      const col = Math.min(m.cols - 2, Math.floor(x + dx * mid))
      const row = Math.min(m.rows - 2, Math.floor(y + dy * mid))
      if (!isQuad(grid, row, col)) continue
      for (const t of [a, d]) {
        const east = x + dx * t
        const north = y + dy * t
        lines.push(new THREE.Vector3(east * res, triangleHeight(grid, row, col, east, north) - m.datum + lift, -north * res))
      }
    }
  }
  return lines
}

function maxThickness(zone: Zone) {
  return zone.cells.reduce((max, cell) => Math.max(max, cell.thickness), 0)
}

function overlayTexture(m: Model, zone: Zone, stage: number, frame: PitFrame, edit: boolean, probability?: ArrayLike<number>) {
  const colors = new Uint8Array(m.cols * m.rows * 4)
  const tone = new THREE.Color()
  const ramp = THICKNESS.map(color => new THREE.Color(color))
  function set(i: number, color: THREE.ColorRepresentation, alpha: number) {
    tone.set(color)
    const offset = i * 4
    const srgb = tone.getHex()
    colors[offset] = srgb >> 16
    colors[offset + 1] = (srgb >> 8) & 255
    colors[offset + 2] = srgb & 255
    colors[offset + 3] = alpha
  }

  if (!edit && (stage === 79 || stage === 82)) {
    for (const cell of zone.cells) if (cell.thickness > 0) set(cell.i, 0, 255)
  }
  if (stage === 80) {
    const max = maxThickness(zone) || 1
    for (const cell of zone.cells) {
      const t = (ramp.length - 1) * cell.thickness / max
      const lo = Math.min(ramp.length - 1, Math.floor(t))
      const hi = Math.min(ramp.length - 1, lo + 1)
      set(cell.i, tone.copy(ramp[lo]!).lerp(ramp[hi]!, t - lo), 239)
    }
  }
  if (stage === 106) {
    for (const cell of zone.cells) set(cell.i, INK.source, 124)
  }
  if (stage === 83 || stage === 85 || stage === 110) {
    for (let i = 0; i < frame.delta.length; i++) {
      const delta = frame.delta[i]!
      if (Math.abs(delta) > 1e-8) set(i, delta < 0 ? INK.loss : INK.gain, 238)
    }
  }
  if (stage === 114 && probability) {
    const ramp = PROBABILITY.map(color => new THREE.Color(color))
    for (let i = 0; i < Math.min(probability.length, m.cols * m.rows); i++) {
      const chance = probability[i]!
      if (!Number.isFinite(chance) || chance <= 0) continue
      const t = THREE.MathUtils.clamp(chance, 0, 1) * (ramp.length - 1)
      const lo = Math.floor(t)
      const hi = Math.min(lo + 1, ramp.length - 1)
      set(i, tone.copy(ramp[lo]!).lerp(ramp[hi]!, t - lo), 242)
    }
  }
  if (stage === 84) {
    for (let i = 0; i < frame.states.length; i++) {
      const state = frame.states[i]
      const before = frame.initial[i]
      const swatch = state === LOSCellState.VISIBLE ? (before === LOSCellState.SHADOW ? INK.opened : INK.visible)
        : state === LOSCellState.SHADOW ? (before === LOSCellState.VISIBLE ? INK.blocked : INK.shadow) : INK.other
      set(i, swatch, 251)
    }
  }
  const texture = new THREE.DataTexture(colors, m.cols, m.rows, THREE.RGBAFormat)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.magFilter = texture.minFilter = THREE.NearestFilter
  texture.needsUpdate = true
  return texture
}

function TerrainMaterial({ b, m, mask }: { b: Bench; m: Model; mask: THREE.DataTexture }) {
  const overlay = useRef({ value: mask })
  const material = useMemo(() => {
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, toneMapped: false })
    material.onBeforeCompile = shader => {
      shader.uniforms.pitMask = overlay.current
      shader.uniforms.pitPixels = { value: new THREE.Vector2(m.cols, m.rows) }
      shader.uniforms.pitResolution = { value: b.resolution }
      shader.uniforms.pitContour = { value: Math.max(b.resolution, Math.ceil(m.height / 125) * 5) }
      shader.vertexShader = `varying vec3 pitLocal;\n${shader.vertexShader}`.replace('#include <begin_vertex>',
        '#include <begin_vertex>\npitLocal = transformed;')
      shader.fragmentShader = `uniform sampler2D pitMask;
        uniform vec2 pitPixels;
        uniform float pitResolution;
        uniform float pitContour;
        varying vec3 pitLocal;\n${shader.fragmentShader}`.replace('#include <color_fragment>', `#include <color_fragment>
        vec2 samplePoint = (vec2(pitLocal.x, -pitLocal.z) / pitResolution + 0.5) / pitPixels;
        vec4 mapped = texture2D(pitMask, samplePoint);
        if (mapped.a > 0.995) discard;
        diffuseColor.rgb = mix(diffuseColor.rgb, mapped.rgb, mapped.a);
        float relativeHeight = pitLocal.y / pitContour;
        float strip = abs(fract(relativeHeight + 0.5) - 0.5);
        float pixelWidth = fwidth(relativeHeight);
        float lineAmount = (1.0 - smoothstep(0.0, max(0.02, pixelWidth * 0.72), strip)) * smoothstep(0.001, 0.009, pixelWidth);
        diffuseColor.rgb *= (1.0 - lineAmount * mix(0.31, 0.17, mapped.a));`)
    }
    return material
  }, [b.resolution, m.cols, m.height, m.rows])
  const invalidate = useThree(state => state.invalidate)
  useLayoutEffect(() => { overlay.current.value = mask; invalidate() }, [invalidate, mask])
  useEffect(() => () => material.dispose(), [material])
  return <primitive object={material} attach="material" />
}

function BoxGeo({ vertices, color, opacity = 1, xray = false }: {
  vertices: number[]; color: string; opacity?: number; xray?: boolean
}) {
  const geometry = useMemo(() => {
    const mesh = lineGeometry(vertices)
    mesh.computeVertexNormals()
    return mesh
  }, [vertices])
  useEffect(() => () => geometry.dispose(), [geometry])
  return <mesh geometry={geometry} raycast={NO_RAYCAST} renderOrder={xray ? 2 : 0}>
    <meshStandardMaterial color={color} side={THREE.DoubleSide} transparent={opacity < 1} opacity={opacity}
      depthWrite={opacity === 1} depthTest={!xray} toneMapped={false} roughness={1} />
  </mesh>
}

function addQuad(vertices: number[], a: THREE.Vector3, d: THREE.Vector3, e: THREE.Vector3, f: THREE.Vector3) {
  vertices.push(...a.toArray(), ...d.toArray(), ...e.toArray(), ...a.toArray(), ...e.toArray(), ...f.toArray())
}

function BlockAndBase({ b, m, zone, base }: { b: Bench; m: Model; zone: Zone; base: boolean }) {
  const vertices = useMemo(() => {
    const vertices: number[] = []
    const half = b.resolution / 2
    const floorByIndex = new Map(zone.cells.map(cell => [cell.i, cell.base - m.datum]))
    for (const cell of zone.cells) {
      if (!base && cell.thickness <= 0) continue
      const height = base ? cell.base : cell.z
      const sw = toScene(b, m.datum, cell.x - half, cell.y - half, height)
      const se = toScene(b, m.datum, cell.x + half, cell.y - half, height)
      const ne = toScene(b, m.datum, cell.x + half, cell.y + half, height)
      const nw = toScene(b, m.datum, cell.x - half, cell.y + half, height)
      addQuad(vertices, sw, se, ne, nw)
      if (base) {
        for (const [a, d, neighbor] of [[se, ne, cell.i + 1], [ne, nw, cell.i + m.cols]] as const) {
          const adjacent = floorByIndex.get(neighbor)
          if (adjacent !== undefined && Math.abs(adjacent - a.y) > 1e-8) {
            addQuad(vertices, d, a, a.clone().setY(adjacent), d.clone().setY(adjacent))
          }
        }
        continue
      }
      const bottom = cell.base - m.datum
      const ring = [sw, se, ne, nw, sw]
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1]!
        const d = ring[i]!
        addQuad(vertices, d, a, a.clone().setY(bottom), d.clone().setY(bottom))
      }
    }
    return vertices
  }, [b, base, m.cols, m.datum, zone.cells])
  return <BoxGeo vertices={vertices} color={base ? INK.base : INK.block} />
}

function Tag({ position, children, color }: { position: THREE.Vector3; children: string; color: string }) {
  return <Html position={position} center wrapperClass="pit-scene__tag-anchor" zIndexRange={[4, 1]}>
    <span className="pit-scene__tag" style={{ color }} aria-hidden="true">{children}</span>
  </Html>
}

function arrowDirection(trend: number, plunge: number) {
  const az = trend * DEG
  const dip = plunge * DEG
  return new THREE.Vector3(Math.sin(az) * Math.cos(dip), -Math.sin(dip), -Math.cos(az) * Math.cos(dip))
}

function Arrow({ start, direction, length, color, solid, label }: {
  start: THREE.Vector3; direction: THREE.Vector3; length: number; color: string; solid: boolean; label?: string
}) {
  const tip = start.clone().addScaledVector(direction, length)
  const head = length * .16
  return <group>
    <Line points={[start, tip]} color={color} lineWidth={solid ? 2.45 : 1.65} raycast={NO_RAYCAST}
      dashed={!solid} dashSize={head * .55} gapSize={head * .45} depthTest={false} depthWrite={false} transparent
      opacity={solid ? 1 : .67} toneMapped={false} renderOrder={5} />
    <mesh position={tip} quaternion={new THREE.Quaternion().setFromUnitVectors(UP, direction)} raycast={NO_RAYCAST} renderOrder={6}>
      <coneGeometry args={[head * .36, head, 10]} />
      <meshBasicMaterial color={color} depthTest={false} depthWrite={false} toneMapped={false} />
    </mesh>
    {label && <Tag position={tip.clone().addScaledVector(direction, head * .72).addScaledVector(UP, head * .82)} color={color}>{label}</Tag>}
  </group>
}

function FaceFit({ b, m, zone, span }: { b: Bench; m: Model; zone: Zone; span: number }) {
  const { face, polygon } = zone
  const pivot = toScene(b, m.datum, face.x, face.y, face.z)
  const direction = arrowDirection(face.aspect, face.slope)
  const outline = polygon.map(([east, north]) => {
    const change = -Math.tan(face.slope * DEG) * ((east - face.x) * Math.sin(face.aspect * DEG) + (north - face.y) * Math.cos(face.aspect * DEG))
    return toScene(b, m.datum, east, north, face.z + change)
  })
  const vertices: number[] = []
  for (let i = 1; i < outline.length - 1; i++) vertices.push(...outline[0]!.toArray(), ...outline[i]!.toArray(), ...outline[i + 1]!.toArray())
  return <>
    <BoxGeo vertices={vertices} color={INK.fit} opacity={.36} xray />
    <Line points={[...outline, outline[0]!]} color={INK.fit} lineWidth={1.45} dashed dashSize={span * .034} gapSize={span * .022}
      depthTest={false} depthWrite={false} transparent opacity={.85} renderOrder={3} raycast={NO_RAYCAST} />
    {face.slope > 1e-8 && <Arrow start={pivot.clone().addScaledVector(UP, span * .032)} direction={direction} length={span * .46}
      color={INK.fit} solid label="Descenso" />}
  </>
}

function planeTrace(b: Bench, m: Model, grid: number[][], pivot: THREE.Vector3, unit: THREE.Vector3,
  strike: THREE.Vector3, dip: THREE.Vector3, half: number) {
  const points: THREE.Vector3[] = []
  const reach = half * Math.SQRT2
  const left = Math.max(0, Math.floor((pivot.x - reach) / b.resolution))
  const right = Math.min(m.cols - 2, Math.ceil((pivot.x + reach) / b.resolution))
  const south = Math.max(0, Math.floor((-pivot.z - reach) / b.resolution))
  const north = Math.min(m.rows - 2, Math.ceil((-pivot.z + reach) / b.resolution))
  const v = (row: number, col: number) => new THREE.Vector3(col * b.resolution, grid[row]![col]! - m.datum, -row * b.resolution)
  function crossTriangle(triangle: THREE.Vector3[]) {
    const cuts: THREE.Vector3[] = []
    for (let i = 0; i < 3; i++) {
      const start = triangle[i]!
      const end = triangle[(i + 1) % 3]!
      const a = unit.dot(start.clone().sub(pivot))
      const d = unit.dot(end.clone().sub(pivot))
      if (a === 0) cuts.push(start.clone())
      else if (a * d < 0) cuts.push(start.clone().lerp(end, a / (a - d)))
    }
    if (cuts.length !== 2) return
    const first = cuts[0]!
    const last = cuts[1]!
    const offset = first.clone().sub(pivot)
    const motion = last.clone().sub(first)
    let enter = 0
    let exit = 1
    for (const axis of [strike, dip]) {
      const a = offset.dot(axis)
      const step = motion.dot(axis)
      if (Math.abs(step) < 1e-9) {
        if (Math.abs(a) > half) return
        continue
      }
      const t1 = (-half - a) / step
      const t2 = (half - a) / step
      enter = Math.max(enter, Math.min(t1, t2))
      exit = Math.min(exit, Math.max(t1, t2))
    }
    if (exit > enter) points.push(first.clone().addScaledVector(motion, enter).addScaledVector(UP, m.span * .0014),
      first.clone().addScaledVector(motion, exit).addScaledVector(UP, m.span * .0014))
  }
  for (let row = south; row <= north; row++) for (let col = left; col <= right; col++) {
    if (!isQuad(grid, row, col)) continue
    const sw = v(row, col)
    const se = v(row, col + 1)
    const nw = v(row + 1, col)
    const ne = v(row + 1, col + 1)
    crossTriangle([sw, se, nw])
    crossTriangle([se, ne, nw])
  }
  return points
}

function JointPlane({ b, m, joint, zone, depth, span, second }: {
  b: Bench; m: Model; joint: Joint; zone: Zone; depth: number; span: number; second: boolean
}) {
  const { face } = zone
  const detail = useMemo(() => {
    const pivot = toScene(b, m.datum, face.x, face.y, face.z - depth)
    const half = span * .47
    const strike = arrowDirection(joint.strike, 0)
    const dip = arrowDirection(joint.strike + 90, joint.dip)
    const [e, n, u] = normal(joint)
    const unit = new THREE.Vector3(e, u, -n)
    const patch = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, d]) =>
      pivot.clone().addScaledVector(strike, a! * half).addScaledVector(dip, d! * half))
    const vertices: number[] = []
    addQuad(vertices, patch[0]!, patch[1]!, patch[2]!, patch[3]!)
    const tag = pivot.clone().addScaledVector(strike, (second ? -.83 : .84) * half).addScaledVector(dip, -half * .86)
    return { vertices, patch, trace: planeTrace(b, m, b.grid, pivot, unit, strike, dip, half), tag }
  }, [b, depth, face, joint, m, second, span])
  const color = second ? INK.joint2 : INK.joint1
  return <>
    <BoxGeo vertices={detail.vertices} color={color} opacity={.25} xray />
    <Line points={[...detail.patch, detail.patch[0]!]} color={color} lineWidth={1.25} raycast={NO_RAYCAST}
      transparent opacity={.8} dashed dashSize={span * .022} gapSize={span * .018} depthTest={false} depthWrite={false} renderOrder={3} />
    {detail.trace.length > 0 && <Line points={detail.trace} segments color={color} lineWidth={3} raycast={NO_RAYCAST}
      transparent opacity={.96} depthWrite={false} toneMapped={false} renderOrder={4} />}
    <Tag position={detail.tag} color={color}>{second ? 'J2' : 'J1'}</Tag>
  </>
}

function Kinematics({ b, m, zone, span }: { b: Bench; m: Model; zone: Zone; span: number }) {
  const start = toScene(b, m.datum, zone.face.x, zone.face.y, zone.face.z + span * .065)
  return <>{zone.checks.map((check, index) => {
    if (check.trend === null || check.plunge === null) return null
    const direction = arrowDirection(check.trend, check.plunge)
    const offset = check.kind === 'planar' ? -.095 : check.kind === 'topple' ? .095 : 0
    const origin = start.clone().addScaledVector(direction.clone().cross(UP).normalize(), span * offset)
    return <Arrow key={check.kind} start={origin} direction={direction} length={span * (.32 + index * .075)}
      color={INK[check.kind]} solid={check.ok} />
  })}</>
}

function Radar({ b, m }: { b: Bench; m: Model }) {
  const anchor = toScene(b, m.datum, ...b.radar)
  const length = Math.max(b.resolution * .55, m.span * .012)
  return <group position={anchor}>
    <mesh raycast={NO_RAYCAST}>
      <octahedronGeometry args={[length * .56]} />
      <meshBasicMaterial color={INK.radar} toneMapped={false} />
    </mesh>
    <mesh rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
      <ringGeometry args={[length * .96, length * 1.18, 32]} />
      <meshBasicMaterial color={INK.radar} side={THREE.DoubleSide} toneMapped={false} />
    </mesh>
    <Tag position={new THREE.Vector3(0, length * 2.2, 0)} color={INK.radar}>Radar</Tag>
  </group>
}

function zoneSize(b: Bench, zone: Zone) {
  const bbox = new THREE.Box2().setFromPoints(zone.polygon.map(([east, north]) => new THREE.Vector2(east, north)))
  const size = bbox.getSize(new THREE.Vector2())
  return Math.max(b.resolution * 5, size.x, size.y)
}

function focusBox(b: Bench, m: Model, zone: Zone, stage: number, view: View, span: number) {
  const bounds = new THREE.Box3()
  if (view !== 'zone') {
    bounds.min.set(0, m.floor, -m.depth)
    bounds.max.set(m.width, m.height, 0)
    if (stage === 84) bounds.expandByPoint(toScene(b, m.datum, ...b.radar))
    return bounds
  }
  for (const cell of zone.cells) {
    bounds.expandByPoint(toScene(b, m.datum, cell.x, cell.y, cell.z))
    if (stage === 79 || stage === 82) bounds.expandByPoint(toScene(b, m.datum, cell.x, cell.y, cell.base))
  }
  for (const [east, north] of zone.polygon) bounds.expandByPoint(toScene(b, m.datum, east, north, zone.face.z))
  if (stage === 78) bounds.expandByVector(new THREE.Vector3(span * .20, span * .13, span * .20))
  if (stage === 83 || stage === 85 || stage === 109 || stage === 110 || stage === 114) {
    // Mantiene el mismo encuadre durante el cambio de hora e incluye el recorrido configurable máximo.
    const offset = arrowDirection(zone.face.slope === 0 ? 0 : zone.face.aspect, 0).multiplyScalar(140)
    for (const [east, north] of zone.polygon) {
      const end = toScene(b, m.datum, east, north, zone.face.z).add(offset)
      end.x = THREE.MathUtils.clamp(end.x, 0, m.width)
      end.z = THREE.MathUtils.clamp(end.z, -m.depth, 0)
      const elevation = b.grid[Math.round(-end.z / b.resolution)]?.[Math.round(end.x / b.resolution)]
      if (elevation !== undefined && Number.isFinite(elevation)) end.y = elevation - m.datum
      bounds.expandByPoint(end)
    }
  }
  return bounds.expandByScalar(b.resolution * 1.7)
}

function CameraRig({ m, view, bounds, compass, revision }: {
  m: Model; view: View; bounds: THREE.Box3; compass: RefObject<HTMLDivElement | null>; revision: number
}) {
  const { camera, size, invalidate } = useThree()
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null)
  const updateCompass = () => {
    const rig = controls.current
    if (!rig || !compass.current) return
    const north = rig.target.clone().add(new THREE.Vector3(0, 0, -1)).project(camera)
    const origin = rig.target.clone().project(camera)
    const angle = Math.atan2((north.x - origin.x) * size.width, (north.y - origin.y) * size.height)
    compass.current.style.setProperty('--pit-north', `${angle}rad`)
  }

  useLayoutEffect(() => {
    const rig = controls.current
    if (!rig || !(camera instanceof THREE.OrthographicCamera) || !size.width || !size.height) return
    const direction = view === 'plan' ? PLAN : ORBIT
    const target = bounds.getCenter(new THREE.Vector3())
    const right = UP.clone().cross(direction).normalize()
    const vertical = direction.clone().cross(right)
    const extent = bounds.getSize(new THREE.Vector3()).multiplyScalar(.5)
    const across = 2 * (Math.abs(right.x) * extent.x + Math.abs(right.y) * extent.y + Math.abs(right.z) * extent.z)
    const rise = 2 * (Math.abs(vertical.x) * extent.x + Math.abs(vertical.y) * extent.y + Math.abs(vertical.z) * extent.z)
    const zoom = Math.min(size.width * .86 / Math.max(across, m.span * .06), size.height * .85 / Math.max(rise, m.span * .06))
    rig.target.copy(target)
    rig.minZoom = Math.min(zoom * .55, Math.min(size.width, size.height) / m.span * .56)
    rig.maxZoom = Math.max(zoom * 6, Math.min(size.width, size.height) / m.span * 16)
    camera.position.copy(target).addScaledVector(direction, Math.max(bounds.getSize(new THREE.Vector3()).length(), m.span) * 2)
    camera.zoom = zoom
    camera.near = Math.max(.001, m.span * .0001)
    camera.far = camera.position.distanceTo(target) + m.span * 6
    camera.updateProjectionMatrix()
    rig.update()
    updateCompass()
    invalidate()
  }, [bounds, camera, invalidate, m.span, revision, size.height, size.width, view])

  return <OrbitControls ref={controls} makeDefault enableDamping={false} enableRotate={view !== 'plan'}
    maxPolarAngle={Math.PI * .49} onChange={updateCompass} />
}

function Terrain({ fragments, path, flow, b, zone, c, stage, frame, edit, points, onPoint, view, canPick, compass, revision }: Props & {
  view: View; canPick: () => boolean; compass: RefObject<HTMLDivElement | null>; revision: number
}) {
  const m = useMemo(() => model(b), [b])
  const grid = stage >= 83 && stage !== 106 && stage !== 114 ? frame.grid : b.grid
  const surface = useMemo(() => buildSurface(b, m, grid), [b, grid, m])
  const probability = flow?.probability
  const mask = useMemo(() => overlayTexture(m, zone, stage, frame, edit, probability), [edit, frame, m, probability, stage, zone])
  const span = useMemo(() => zoneSize(b, zone), [b, zone])
  const bounds = useMemo(() => focusBox(b, m, zone, stage, view, span), [b, m, span, stage, view, zone])
  const outline = useMemo(() => drape(b, m, grid, zone.polygon, true, m.span * .0015), [b, grid, m, zone.polygon])
  const sketch = useMemo(() => {
    if (!edit || points.length < 2) return []
    const polygon = hull(points)
    return drape(b, m, grid, polygon.length >= 3 ? polygon : points, polygon.length >= 3, m.span * .003)
  }, [b, edit, grid, m, points])
  const dots = useMemo(() => edit ? points.map(([east, north]) => {
    const x = (east - b.bounds.min_x) / b.resolution
    const y = (north - b.bounds.min_y) / b.resolution
    const col = Math.min(Math.floor(x), m.cols - 2)
    const row = Math.min(Math.floor(y), m.rows - 2)
    return isQuad(grid, row, col) ? toScene(b, m.datum, east, north, triangleHeight(grid, row, col, x, y) + m.span * .004) : null
  }) : [], [b, edit, grid, m, points])
  const trail = flow?.trail
  const route = useMemo(() => trail?.filter(p => p.state !== 'out').map(p => toScene(b, m.datum, p.x, p.y, p.z)) ?? [], [b, m.datum, trail])

  useEffect(() => () => Object.values(surface).forEach(geometry => geometry.dispose()), [surface])
  useEffect(() => () => mask.dispose(), [mask])
  const divisions = 20
  const floorWidth = m.span * 1.8
  const pick = (event: ThreeEvent<MouseEvent>) => {
    if (event.button !== 0 || event.delta > 6 || !canPick()) return
    event.stopPropagation()
    onPoint([event.point.x + b.bounds.min_x, b.bounds.min_y - event.point.z])
  }

  return <>
    <hemisphereLight args={['#f5f6ed', '#796375', 1.34]} />
    <directionalLight position={[-.55 * m.span, m.span, .4 * m.span]} intensity={1.55} color="#fff2d9" />
    <directionalLight position={[m.span, m.span * .4, -m.span]} intensity={.50} color="#ccdfff" />
    <gridHelper args={[floorWidth, divisions, '#405a65', '#405a65']} position={[m.width / 2, m.floor - m.span * .002, -m.depth / 2]}
      material-transparent material-opacity={.44} raycast={NO_RAYCAST} />
    <mesh geometry={surface.skirt} raycast={NO_RAYCAST}>
      <meshStandardMaterial color="#52413c" side={THREE.DoubleSide} roughness={1} />
    </mesh>
    <mesh geometry={surface.mesh} onClick={edit ? pick : undefined}>
      <TerrainMaterial b={b} m={m} mask={mask} />
    </mesh>
    <lineSegments geometry={surface.rim} raycast={NO_RAYCAST}>
      <lineBasicMaterial color="#d5ba94" transparent opacity={.48} depthWrite={false} />
    </lineSegments>
    {!edit && stage === 77 && <FaceFit b={b} m={m} zone={zone} span={span} />}
    {!edit && stage === 78 && <>
      <JointPlane b={b} m={m} joint={c.j1} zone={zone} depth={c.depth} span={span} second={false} />
      <JointPlane b={b} m={m} joint={c.j2} zone={zone} depth={c.depth} span={span} second />
    </>}
    {!edit && (stage === 79 || stage === 82) && <BlockAndBase b={b} m={m} zone={zone} base={stage === 82} />}
    {!edit && stage === 81 && <Kinematics b={b} m={m} zone={zone} span={span} />}
    {stage === 84 && <Radar b={b} m={m} />}
    {(stage === 109 || stage === 110) && route.length > 1 && <>
      <Line points={route} color="#29242f" lineWidth={4.8} raycast={NO_RAYCAST} transparent opacity={.78} depthWrite={false} renderOrder={5} />
      <Line points={route} color={INK.selected} lineWidth={2.4} raycast={NO_RAYCAST} transparent toneMapped={false} depthWrite={false} renderOrder={6} />
    </>}
    {path && path.length > 1 && <Line points={path.map(p=>toScene(b,m.datum,p.x,p.y,p.z))} color="#ffcf85" lineWidth={2} raycast={NO_RAYCAST}/>}
    {fragments?.map((r,i)=><mesh key={i} position={toScene(b,m.datum,r.x,r.y,r.z)} raycast={NO_RAYCAST}>
      <sphereGeometry args={[r.d/2,16,10]}/>
      <meshStandardMaterial color={r.selected?'#ffcc7e':'#9cd8fa'}/>
    </mesh>)}
    {stage !== 114 && flow?.items.filter(p => p.state !== 'out' && (stage !== 110 || p.state === 'flight')).map(parcel => {
      const source = stage === 106
      const selected = parcel.id === flow.selected
      const radius = Math.max(b.resolution * .24, m.span * .0028) * (selected ? 1.58 : 1)
      const position = toScene(b, m.datum, parcel.x, parcel.y, parcel.z + (source ? radius : 0))
      const color = selected ? INK.selected : source ? INK.source : parcel.state === 'rest' ? INK.gain : INK.track
      return <mesh key={parcel.id} position={position} raycast={NO_RAYCAST}>
        {source ? <octahedronGeometry args={[radius]} /> : <sphereGeometry args={[radius, 12, 8]} />}
        <meshBasicMaterial color={color} toneMapped={false} />
      </mesh>
    })}
    {!fragments && (!flow || stage === 106) && outline.length > 0 && <>
      <Line points={outline} segments color="#372518" lineWidth={5} raycast={NO_RAYCAST} transparent opacity={.68} depthWrite={false} renderOrder={7} />
      <Line points={outline} segments color={INK.zone} lineWidth={2.3} raycast={NO_RAYCAST} transparent opacity={edit ? .62 : 1}
        depthWrite={false} toneMapped={false} renderOrder={8} />
    </>}
    {sketch.length > 0 && <Line points={sketch} segments color={INK.draft} lineWidth={2.65}
      raycast={NO_RAYCAST} depthWrite={false} transparent toneMapped={false} renderOrder={9} />}
    {dots.map((dot, i) => dot && <mesh position={dot} key={i} raycast={NO_RAYCAST} renderOrder={10}>
      <sphereGeometry args={[m.span * .005, 10, 8]} />
      <meshBasicMaterial color={INK.draft} toneMapped={false} />
    </mesh>)}
    <CameraRig m={m} view={view} bounds={bounds} compass={compass} revision={revision} />
  </>
}

const LEGEND: Record<number, ColorKey[]> = {
  77: [['Plano ajustado y descenso', INK.fit]],
  78: [['J1', INK.joint1], ['J2', INK.joint2]],
  79: [['Bloque sobre la base', INK.block]],
  81: [['Planar', INK.planar], ['Cuña', INK.wedge], ['Volcamiento', INK.topple]],
  82: [['Base teórica', INK.base]],
  83: [['Retiro neto', INK.loss], ['Depósito neto', INK.gain]],
  84: [['Visible', INK.visible], ['Sombra', INK.shadow], ['Gana visibilidad', INK.opened], ['Pierde visibilidad', INK.blocked], ['Otros estados', INK.other]],
  85: [['Retiro neto', INK.loss], ['Depósito neto', INK.gain]],
  106: [['Origen de fragmento', INK.source], ['Origen elegido', INK.selected]],
  109: [['En vuelo', INK.track], ['En reposo', INK.gain], ['Trayectoria elegida', INK.selected]],
  110: [['Retiro neto', INK.loss], ['Depósito neto', INK.gain], ['En vuelo', INK.track], ['Trayectoria elegida', INK.selected]],
}

function defaultView(stage: number): View {
  if (stage === 114) return 'plan'
  return stage === 76 || stage === 84 ? 'global' : 'zone'
}
const VIEWS = { global: 'Global', zone: 'Zona', plan: 'Planta' } as const

export function PitScene(props: Props) {
  const { b, edit, frame, stage, zone } = props
  const [camera, setCamera] = useState<{ view: View; stage: number; revision: number }>({ view: defaultView(stage), stage, revision: 0 })
  const view = camera.stage === stage ? camera.view : defaultView(stage)
  const revision = camera.stage === stage ? camera.revision : 0
  const press = useRef<{ id: number; x: number; y: number; dragged: boolean } | null>(null)
  const compass = useRef<HTMLDivElement>(null)
  const radarStage = stage === 84
  const legend: readonly ColorKey[] = props.fragments && stage === 83 ?
    [['Depósito',INK.gain],['En movimiento','#9cd8fa'],['Trayectoria elegida','#ffcf85']] : radarStage && frame.states.length === 0 ? [] : (LEGEND[stage] ?? [])
  const showBoundary = stage === 106 || (stage < 106 && !props.fragments)
  const webgl = typeof WebGL2RenderingContext !== 'undefined'

  function select(next: View) { setCamera({ view: next, stage, revision: revision + 1 }) }

  return <figure className="pit-scene" aria-label="Visor 3D del rajo sintético" data-edit={edit}>
    <div className="pit-scene__bar">
      <strong>Vista del rajo</strong>
      <div className="pit-scene__controls" role="group" aria-label="Cámara del rajo">
        {(Object.keys(VIEWS) as View[]).map(key => <button key={key} type="button" aria-pressed={key === view}
          disabled={!webgl} onClick={() => select(key)}>{VIEWS[key]}</button>)}
        <button type="button" className="pit-scene__reset" aria-label="Restablecer cámara" title="Restablecer cámara"
          disabled={!webgl} onClick={() => select(view)}>
          <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            <path d="M6 3H3v3m11-3h3v3M3 14v3h3m8 0h3v-3" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="10" cy="10" r="3.1" />
          </svg>
        </button>
      </div>
    </div>
    <div className="pit-scene__plot">
      {webgl ? <>
        <div className="pit-scene__canvas"
          onPointerDownCapture={event => {
            if (event.isPrimary) press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: event.button !== 0 }
            else if (press.current) press.current.dragged = true
          }}
          onPointerMoveCapture={event => {
            const current = press.current
            if (current?.id === event.pointerId && Math.hypot(event.clientX - current.x, event.clientY - current.y) > 6) current.dragged = true
          }} onPointerCancelCapture={() => { press.current = null }}>
          <Canvas orthographic camera={FALLBACK_CAMERA} dpr={[1, 1.5]} frameloop="demand">
            <Terrain {...props} view={view} canPick={() => press.current?.dragged === false} compass={compass} revision={revision} />
          </Canvas>
        </div>
        <div className="pit-scene__compass" ref={compass} aria-hidden="true"><i /><span>N</span></div>
        {edit && <p className="pit-scene__edit" role="status">Marca vértices sobre el terreno</p>}
      </> : <p className="pit-scene__fallback">El visor requiere WebGL 2.</p>}
    </div>
    <figcaption className="pit-scene__caption">
      <ul className="pit-scene__legend" aria-label="Leyenda del rajo">
        {([...(showBoundary ? [[edit ? 'Zona guardada' : stage === 106 ? 'Zona de salida' : 'Zona delimitada', INK.zone]] : []), ...(edit ? [['Borrador', INK.draft] as ColorKey] : legend)] as ColorKey[])
          .map(([label, color]) => <li key={label}><i style={{ backgroundColor: color }} />{label}</li>)}
        {stage === 80 && !edit && <li className="pit-scene__ramp"><span>Espesor</span>
          <i style={{ backgroundImage: `linear-gradient(90deg, ${THICKNESS.join(', ')})` }} />
          <span>0–{NUMBER.format(maxThickness(zone))} m</span></li>}
        {stage === 81 && !edit && <li className="pit-scene__dashed">Orientaciones · Discontinuo si incumple</li>}
        {radarStage && frame.states.length === 0 && <li>Cobertura pendiente</li>}
        {stage === 114 && <><li className="pit-scene__ramp pit-scene__ramp--probability"><span>&gt; 0 %</span>
          <i style={{ backgroundImage: `linear-gradient(90deg, ${PROBABILITY.join(', ')})` }} /><span>100 %</span></li>
          <li>Relieve visible · 0 %</li></>}
      </ul>
      <span className="pit-scene__distance">Malla {NUMBER.format(b.resolution)} m · ENU</span>
    </figcaption>
  </figure>
}
