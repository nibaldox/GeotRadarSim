import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Line } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useAoiStore } from '../store/aoiStore';
import { useTerrainStore } from '../store/terrainStore';
import { buildTerrainMeshGeometry } from './TerrainViewer';
import { getMinElevation } from '../utils/terrain';
import { pointInAoiPolygon, validateAoiPolygon } from '../utils/aoi';
import { usePlaybackFrame } from '../geolab/playbackFrame';
import { pickColors, writePixelColors } from '../geolab/pixelColors';
import type { TemporalProfile } from '../geolab/temporal';
import { localFactor } from '../geolab/mechanisms';

const fillAlpha = (fraction: number | null) => fraction === null ? 0.32 : 0.14 + 0.56 * fraction;

const profileCodes: Record<TemporalProfile, number> = {
  estable: 0,
  lineal: 1,
  progresivo: 2,
  regresivo: 3,
  falla: 4,
};

const vertexShader = `
  attribute vec2 fieldNode;
  uniform float fieldFactor;
  uniform float frameTime;
  uniform float durationHours;
  uniform int localProfile;
  varying float weight;
  varying float activation;
  varying vec2 p;
  void main() {
    float factor = fieldFactor;
    activation = 1.0;
    if (localProfile >= 0) {
      float onset = fieldNode.y;
      activation = step(onset, frameTime);
      float remaining = durationHours - onset;
      float u = remaining > 0.0
        ? clamp((frameTime - onset) / remaining, 0.0, 1.0)
        : step(onset, frameTime);
      if (localProfile == 0) factor = 0.0;
      else if (localProfile == 1) factor = u;
      else if (localProfile == 2) factor = u * u;
      else if (localProfile == 4) {
        float collapse = remaining + 0.5;
        factor = log(collapse / (collapse - u * remaining)) / log(collapse / 0.5);
      } else factor = u * (2.0 - u);
    }
    weight = fieldNode.x * factor;
    p = vec2(position.x, -position.z);
    vec3 point = position;
    point.y += 0.1;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(point, 1.0);
  }
`;

const fragmentShader = `
  varying vec2 p;
  varying float weight;
  varying float activation;
  uniform vec2 poly[64];
  uniform int count;
  uniform float alpha;
  uniform float fieldFactor;
  uniform bool showPixels;
  uniform sampler2D pixelMap;
  uniform vec2 pixelMapSize;
  uniform float pixelsPerRow;
  uniform float pixelResolution;
  void main() {
    bool inside = false;
    for (int i = 0; i < 64; i++) {
      if (i >= count) break;
      int j = i == 0 ? count - 1 : i - 1;
      vec2 a = poly[i], b = poly[j];
      if ((a.y > p.y) != (b.y > p.y) && p.x < (b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) {
        inside = !inside;
      }
    }
    if (!inside) discard;

    if (showPixels) {
      vec2 cell = floor(p / pixelResolution + 0.5);
      float index = cell.y * pixelsPerRow + cell.x;
      vec2 texel = vec2(mod(index, pixelMapSize.x), floor(index / pixelMapSize.x));
      vec4 color = texture2D(pixelMap, (texel + 0.5) / pixelMapSize);
      if (color.a == 0.0) discard;
      gl_FragColor = color;
      return;
    }

    if (fieldFactor >= 0.0) {
      float level = clamp(weight, 0.0, 1.0);
      vec3 low = vec3(54.0, 23.0, 130.0) / 255.0;
      vec3 mid = vec3(215.0, 40.0, 125.0) / 255.0;
      vec3 high = vec3(255.0, 230.0, 67.0) / 255.0;
      vec3 color = level < 0.5
        ? mix(low, mid, level * 2.0)
        : mix(mid, high, level * 2.0 - 1.0);
      vec3 pending = vec3(80.0, 93.0, 112.0) / 255.0;
      gl_FragColor = vec4(mix(pending, color, activation), 1.0);
    } else {
      gl_FragColor = vec4(0.0, 0.85, 1.0, alpha);
    }
  }
`;


export function AoiOverlay({active}: {active: boolean}) {
  const {vertices, polygon, drawing, moveVertex, closePolygon} = useAoiStore();
  const {grid, metadata, terrainKey} = useTerrainStore();
  const showVectors = usePlaybackFrame(state => state.arrows !== undefined);
  const picking = usePlaybackFrame(state => Boolean(state.pixels?.picking && state.pixels.onPick));
  const selected = usePlaybackFrame(state => state.pixels?.selected);
  const {gl, camera, scene, invalidate} = useThree();
  const columns = grid?.[0]?.length ?? 0;
  const material = useRef<THREE.ShaderMaterial>(null);
  const drag = useRef<number | null>(null);
  const selectionArea = useMemo(() => polygon && validateAoiPolygon(polygon), [polygon]);
  const geometry = useMemo(() => {
    if (!grid || !metadata) return null;
    // The overlay owns its mesh. DEM vertices and weights both follow row-major order.
    const mesh = buildTerrainMeshGeometry(grid, metadata.resolution, getMinElevation(grid));
    const nodes = new Float32Array(mesh.getAttribute('position').count * 2);
    mesh.setAttribute('fieldNode', new THREE.BufferAttribute(nodes, 2));
    return mesh;
  }, [grid, metadata]);
  const uploadedField = useRef<{ geometry: THREE.BufferGeometry; weights: Float32Array; onset?: Float64Array | Float32Array } | null>(null);
  const uniforms = useMemo(() => {
    const minX = metadata?.bounds.min_x ?? 0;
    const minY = metadata?.bounds.min_y ?? 0;
    return {
      alpha: { value: 0.32 },
      fieldFactor: { value: -1 },
      frameTime: { value: 0 },
      durationHours: { value: 0 },
      localProfile: { value: -1 },
      showPixels: { value: false },
      pixelMap: { value: null as THREE.DataTexture | null },
      pixelMapSize: { value: new THREE.Vector2() },
      pixelsPerRow: { value: columns },
      pixelResolution: { value: metadata?.resolution ?? 1 },
      count: { value: vertices.length },
      poly: { value: Array.from({ length: 64 }, (_, i) => {
        const vertex = vertices[i];
        return vertex ? new THREE.Vector2(vertex.x - minX, vertex.y - minY) : new THREE.Vector2();
      }) },
    };
  }, [vertices, metadata, columns]);
  useEffect(() => () => geometry?.dispose(),[geometry]);
  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (drag.current === null || !metadata) return;
      const rect = gl.domElement.getBoundingClientRect();
      const pointer = new THREE.Vector2((e.clientX-rect.left)/rect.width*2-1, -(e.clientY-rect.top)/rect.height*2+1);
      const ray = new THREE.Raycaster(); ray.setFromCamera(pointer,camera);
      const mesh = scene.getObjectByName('aoi-terrain-mesh');
      const hit = mesh && ray.intersectObject(mesh)[0];
      if (hit) moveVertex(drag.current,{x:hit.point.x+metadata.bounds.min_x,y:metadata.bounds.min_y-hit.point.z});
    };
    const up = () => { drag.current = null; };
    gl.domElement.addEventListener('pointermove',move); window.addEventListener('pointerup',up);
    return () => { gl.domElement.removeEventListener('pointermove',move); window.removeEventListener('pointerup',up); };
  },[gl,camera,scene,metadata,moveVertex]);
  useEffect(() => {
    if (!picking || !selectionArea || !grid || !metadata || !terrainKey) return;
    drag.current = null;

    const canvas = gl.domElement;
    const { bounds, resolution } = metadata;
    let tap: { pointerId: number; x: number; y: number } | null = null;
    const cancel = () => { tap = null; };
    const moved = (event: PointerEvent, start: NonNullable<typeof tap>) =>
      Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5;
    const down = (event: PointerEvent) => {
      // A second pointer cancels a tap even when it lands outside the canvas.
      if (event.target !== canvas || !event.isPrimary || event.button !== 0) {
        cancel();
        return;
      }
      tap = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    };
    const move = (event: PointerEvent) => {
      if (tap?.pointerId === event.pointerId && (event.buttons !== 1 || moved(event, tap))) cancel();
    };
    const up = (event: PointerEvent) => {
      if (tap?.pointerId !== event.pointerId) return;
      const start = tap;
      cancel();
      if (event.button !== 0 || moved(event, start)) return;

      const pixels = usePlaybackFrame.getState().pixels;
      if (!pixels?.picking || !pixels.onPick) return;
      const rect = canvas.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return;

      const mesh = scene.getObjectByName('aoi-terrain-mesh');
      if (!mesh) return;
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), camera);
      const hit = ray.intersectObject(mesh, false)[0];
      if (!hit || !pointInAoiPolygon(selectionArea, bounds.min_x + hit.point.x, bounds.min_y - hit.point.z)) return;

      // The pixel texture rounds local X/North to the nearest DTM node.
      const column = Math.round(hit.point.x / resolution);
      const row = Math.round(-hit.point.z / resolution);
      if (row < 0 || row >= grid.length || column < 0 || column >= columns) return;
      const flat = row * columns + column;
      if (pointInAoiPolygon(selectionArea, bounds.min_x + column * resolution, bounds.min_y + row * resolution) &&
          pixels.frame.indices.includes(flat)) pixels.onPick(flat);
    };

    // Window capture tracks the full gesture even when OrbitControls captures the pointer.
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('lostpointercapture', cancel, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('lostpointercapture', cancel, true);
      window.removeEventListener('blur', cancel);
    };
  }, [picking, selectionArea, grid, columns, metadata, terrainKey, gl, camera, scene]);
  useLayoutEffect(() => {
    if (!geometry || !polygon) {
      uploadedField.current = null;
      return;
    }
    const attribute = geometry.getAttribute('fieldNode');
    // A linear texture atlas preserves row-major DEM indices even on terrains
    // with one dimension longer than the GPU's texture limit.
    const maxTextureSize = gl.capabilities?.maxTextureSize ?? 2048;
    const width = Math.max(Math.min(columns, maxTextureSize), Math.ceil(attribute.count / maxTextureSize));
    const height = Math.ceil(attribute.count / width);
    let pixelMap: { texture: THREE.DataTexture; colors: Uint8Array } | undefined;
    let lastPixels: ReturnType<typeof usePlaybackFrame.getState>['pixels'];
    const syncFrame = ({ fraction, field, pixels }: ReturnType<typeof usePlaybackFrame.getState>) => {
      const shaderUniforms = material.current?.uniforms;
      if (!shaderUniforms?.alpha || !shaderUniforms.fieldFactor || !shaderUniforms.frameTime ||
          !shaderUniforms.durationHours || !shaderUniforms.localProfile || !shaderUniforms.showPixels ||
          !shaderUniforms.pixelMap || !shaderUniforms.pixelMapSize) return;

      shaderUniforms.showPixels.value = Boolean(pixels && width > 0 && width <= maxTextureSize && height > 0);
      if (pixels && shaderUniforms.showPixels.value) {
        if (!pixelMap) {
          const colors = new Uint8Array(width * height * 4);
          const texture = new THREE.DataTexture(colors, width, height);
          texture.minFilter = THREE.NearestFilter;
          texture.magFilter = THREE.NearestFilter;
          pixelMap = { texture, colors };
          shaderUniforms.pixelMap.value = texture;
          shaderUniforms.pixelMapSize.value.set(width, height);
        }
        if (lastPixels?.frame !== pixels.frame || lastPixels.metric !== pixels.metric || lastPixels.limit !== pixels.limit || lastPixels.bands !== pixels.bands) {
          const { frame, metric, limit } = pixels;
          writePixelColors(pixelMap.colors, frame.indices, frame[metric], limit, pixels.bands);
          pixelMap.texture.needsUpdate = true;
          lastPixels = pixels;
        }
        invalidate();
        return;
      }

      const weights = field?.weights;
      const local = field?.local;
      const onset = local?.onset;
      const compatible = weights !== undefined && weights.length === attribute.count;
      if (compatible && (uploadedField.current?.geometry !== geometry || uploadedField.current.weights !== weights ||
          uploadedField.current.onset !== onset)) {
        for (let index = 0; index < weights.length; index++) {
          const value = weights[index] ?? 0;
          attribute.setXY(index, Math.max(0, Math.min(1, value)), onset?.[index] ?? 0);
        }
        attribute.needsUpdate = true;
        uploadedField.current = { geometry, weights, onset };
      }
      if (!compatible) uploadedField.current = null;

      shaderUniforms.alpha.value = fillAlpha(fraction);
      shaderUniforms.fieldFactor.value = compatible && field ? field.factor : -1;
      shaderUniforms.frameTime.value = local?.timeHours ?? 0;
      shaderUniforms.durationHours.value = local?.durationHours ?? 0;
      shaderUniforms.localProfile.value = local ? profileCodes[local.profile] : -1;
      invalidate();
    };
    syncFrame(usePlaybackFrame.getState());
    const unsubscribe = usePlaybackFrame.subscribe(syncFrame);
    return () => {
      unsubscribe();
      const sampler = material.current?.uniforms?.pixelMap;
      if (sampler && sampler.value === pixelMap?.texture) sampler.value = null;
      pixelMap?.texture.dispose();
    };
  }, [geometry, polygon, uniforms, columns, gl, invalidate]);
  if (!grid || !metadata || !terrainKey || !geometry || vertices.length === 0) return null;
  const {bounds,resolution} = metadata; const min = getMinElevation(grid);
  const radius = Math.max((bounds.max_x-bounds.min_x),(bounds.max_y-bounds.min_y))*0.007;
  const point = (x:number,y:number): [number,number,number] => {
    const c = Math.max(0,Math.min((grid[0]?.length ?? 1)-1,(x-bounds.min_x)/resolution));
    const r = Math.max(0,Math.min(grid.length-1,(y-bounds.min_y)/resolution));
    const ci = Math.min(Math.floor(c),(grid[0]?.length ?? 2)-2); const ri = Math.min(Math.floor(r),grid.length-2);
    const dx=c-ci, dy=r-ri; const a=grid[ri]?.[ci] ?? 0, b=grid[ri]?.[ci+1] ?? a, d=grid[ri+1]?.[ci] ?? a, e=grid[ri+1]?.[ci+1] ?? a;
    const h=dx+dy<=1 ? a+(b-a)*dx+(d-a)*dy : e+(d-e)*(1-dx)+(b-e)*(1-dy);
    return [x-bounds.min_x,(Number.isFinite(h)?h:min)-min+resolution*0.12,bounds.min_y-y];
  };
  const points = vertices.map(v=>point(v.x,v.y));
  const positions = geometry.getAttribute('position');
  return <group>
    {polygon && <mesh geometry={geometry} raycast={() => null} renderOrder={2}>
      <shaderMaterial ref={material} transparent depthWrite={false}
        polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2}
        side={THREE.DoubleSide} uniforms={uniforms}
        vertexShader={vertexShader} fragmentShader={fragmentShader} />
    </mesh>}
    {polygon && showVectors && <MovementVectors geometry={geometry} span={Math.max(bounds.max_x - bounds.min_x, bounds.max_y - bounds.min_y)}
      resolution={resolution} />}
    {selectionArea && selected?.slice(0, pickColors.length).map((flat, slot) => {
      const column = flat % columns;
      const row = Math.floor(flat / columns);
      if (!Number.isInteger(flat) || !Number.isFinite(grid[row]?.[column]) || !pointInAoiPolygon(
        selectionArea, bounds.min_x + column * resolution, bounds.min_y + row * resolution,
      )) return null;
      return <PixelMarker key={slot} slot={slot} position={[
        positions.getX(flat), positions.getY(flat) + Math.max(0.15, resolution * 0.12), positions.getZ(flat),
      ]} />;
    })}
    {points.length > 1 && <Line points={polygon ? [...points,points[0]!] : points} color="#00eaff" lineWidth={3} />}
    {active && !picking && points.map((p,i)=><mesh key={i} position={p} onPointerDown={e=>{e.stopPropagation(); if (drawing && i===0) closePolygon(); else if (polygon) drag.current=i;}}><sphereGeometry args={[Math.max(radius,0.5),12,12]}/><meshBasicMaterial color="#00f4ff" /></mesh>)}
  </group>;
}

function PixelMarker({ slot, position }: { slot: number; position: [number, number, number] }) {
  const height = useThree(state => state.size.height);
  const camera = useThree(state => state.camera);
  const texture = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const context = canvas.getContext('2d');
    if (!context) return null;

    context.beginPath();
    context.arc(32, 32, 27, 0, 2 * Math.PI);
    context.fillStyle = pickColors[slot]!;
    context.fill();
    context.lineWidth = 6;
    context.strokeStyle = '#101820';
    context.stroke();
    context.fillStyle = context.strokeStyle;
    context.font = 'bold 37px sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(String(slot + 1), 32, 33);

    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    return map;
  }, [slot]);
  useEffect(() => () => texture?.dispose(), [texture]);
  if (!texture || height <= 0) return null;

  // With perspective attenuation off, the sprite occupies 24 CSS pixels at any zoom.
  const size = 48 / (height * camera.projectionMatrix.elements[5]!);
  return <sprite renderOrder={15} name={`pixel-selection-${slot + 1}`} position={position} center={[0.5, 0.2]}
    scale={[size, size, 1]} raycast={() => null}>
    <spriteMaterial map={texture} depthTest={false} sizeAttenuation={false} depthWrite={false} toneMapped={false} transparent />
  </sprite>;
}

const maxArrows = 32;

function MovementVectors({ geometry, span, resolution }: {
  geometry: THREE.BufferGeometry;
  span: number;
  resolution: number;
}) {
  const shaftMesh = useRef<THREE.InstancedMesh>(null);
  const headMesh = useRef<THREE.InstancedMesh>(null);
  const invalidate = useThree(state => state.invalidate);

  useLayoutEffect(() => {
    const shafts = shaftMesh.current;
    const heads = headMesh.current;
    if (!shafts?.instanceMatrix || !heads?.instanceMatrix) return;

    const positions = geometry.getAttribute('position');
    const up = new THREE.Vector3(0, 1, 0);
    const direction = new THREE.Vector3();
    const origin = new THREE.Vector3();
    const transform = new THREE.Object3D();
    const displayLength = Math.max(span * 0.022, resolution * 2);
    const lightArrow = new THREE.Color('#ffffff');
    const darkArrow = new THREE.Color('#091d3b');
    let previousVectors: Float64Array | undefined;
    let sampled: number[] = [];

    const show = ({ arrows }: ReturnType<typeof usePlaybackFrame.getState>) => {
      const vectors = arrows?.vectors;
      if (vectors !== previousVectors) {
        previousVectors = vectors;
        sampled = [];
        if (vectors?.length === positions.count * 3) {
          const moving: number[] = [];
          for (let index = 0; index < positions.count; index++) {
            const offset = index * 3;
            const east = vectors[offset] ?? 0;
            const north = vectors[offset + 1] ?? 0;
            const vertical = vectors[offset + 2] ?? 0;
            if (Number.isFinite(east) && Number.isFinite(north) && Number.isFinite(vertical) &&
                (east !== 0 || north !== 0 || vertical !== 0)) moving.push(index);
          }
          const count = Math.min(moving.length, maxArrows);
          for (let index = 0; index < count; index++) {
            sampled.push(moving[Math.floor((index + 0.5) * moving.length / count)]!);
          }
        }
      }

      let visible = 0;
      if (arrows && vectors && arrows.peakMm > 0) {
        for (const index of sampled) {
          const offset = index * 3;
          direction.set(vectors[offset]!, vectors[offset + 2]!, -vectors[offset + 1]!);
          const local = arrows.local;
          const onset = local?.onset?.[index] ?? 0;
          const factor = local ? localFactor(local.profile, local.timeHours, onset, local.durationHours) : arrows.factor;
          const normalized = (direction.length() / arrows.peakMm) * factor;
          const length = displayLength * normalized;
          if (!Number.isFinite(length) || length <= 0) continue;

          origin.set(positions.getX(index), positions.getY(index) + resolution * 0.3, positions.getZ(index));
          direction.normalize();
          transform.quaternion.setFromUnitVectors(up, direction);

          const shaftLength = length * 0.68;
          const headLength = length - shaftLength;
          const thickness = Math.min(length * 0.07, displayLength * 0.035);
          transform.position.copy(origin).addScaledVector(direction, shaftLength / 2);
          transform.scale.set(thickness, shaftLength, thickness);
          transform.updateMatrix();
          shafts.setMatrixAt(visible, transform.matrix);

          transform.position.copy(origin).addScaledVector(direction, shaftLength + headLength / 2);
          transform.scale.set(thickness * 2.25, headLength, thickness * 2.25);
          transform.updateMatrix();
          heads.setMatrixAt(visible, transform.matrix);
          const color = normalized > 0.65 ? darkArrow : lightArrow;
          shafts.setColorAt(visible, color);
          heads.setColorAt(visible, color);
          visible++;
        }
      }
      const changed = visible !== shafts.count || visible > 0;
      shafts.count = visible;
      heads.count = visible;
      if (changed) {
        shafts.instanceMatrix.needsUpdate = true;
        heads.instanceMatrix.needsUpdate = true;
        if (shafts.instanceColor) shafts.instanceColor.needsUpdate = true;
        if (heads.instanceColor) heads.instanceColor.needsUpdate = true;
        invalidate();
      }
    };
    show(usePlaybackFrame.getState());
    return usePlaybackFrame.subscribe(show);
  }, [geometry, invalidate, resolution, span]);

  return <>
    <instancedMesh args={[undefined, undefined, maxArrows]} renderOrder={9} ref={shaftMesh}
      frustumCulled={false} raycast={() => null}>
      <cylinderGeometry args={[1, 1, 1, 6]} />
      <meshBasicMaterial color="#ffffff" transparent depthTest={false} depthWrite={false} />
    </instancedMesh>
    <instancedMesh args={[undefined, undefined, maxArrows]} renderOrder={10} ref={headMesh}
      frustumCulled={false} raycast={() => null}>
      <coneGeometry args={[1, 1, 8]} />
      <meshBasicMaterial color="#ffffff" transparent depthTest={false} depthWrite={false} />
    </instancedMesh>
  </>;
}
