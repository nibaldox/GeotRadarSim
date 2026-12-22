/**
 * InterferenceLines — líneas de riesgo de interferencia entre antenas, montadas en el visor junto a `RadarMarkers`.
 *
 * Lee solo `useInterferenceRisk` (la misma fuente que «Resultados», la barra de cifras y la sensibilidad 3D).
 * - Se dibujan los pares `alto`, `medio` y `bajo`; nunca `sin-riesgo` ni `sin-datos`.
 * - El trazo dice el nivel (no depende del color): alto continua de 3 px; medio discontinua (guion 6, hueco 4) de
 *   2,5 px; bajo punteada (guion 1,5, hueco 4) de 2 px. Un solo color para los tres.
 * - Con 1 radar seleccionado (alcance `anchor`) solo `alto` y `medio`, porque el otro extremo no tiene marcador:
 *   se dibuja una esfera de referencia (60 % del radio núcleo, color de identidad de esa entrada, sin poste).
 * - `depthTest` activo: en un par `bajo` la línea atraviesa el terreno y ese tramo queda oculto, como dice la cifra.
 * - Sin halos, contornos ni anillos.
 */

import { useMemo, useRef } from "react";
import type { ComponentRef } from "react";
import { Line } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { radarMarkerRadii } from "./TerrainViewer";
import { useInterferenceRisk } from "../hooks/useGlobalQuality";
import type { InterferenceView } from "../hooks/useGlobalQuality";
import { useTerrainStore } from "../store/terrainStore";
import type { InterferenceLevel } from "../utils/interference";
import type { Point3D } from "../types/api";

/** Color único de la línea: medido con `palette_contrast.py` (ver evidence/b1/palette_line.json). */
export const INTERFERENCE_LINE_COLOR = "#f20080";

/** Fracción del radio núcleo de `RadarMarkers` que mide la esfera de referencia. */
export const REFERENCE_RADIUS_FRACTION = 0.6;

export type DrawnLevel = "alto" | "medio" | "bajo";

export interface LineStyle {
  /** Ancho en píxeles. */
  widthPx: number;
  /** Guion y hueco en píxeles; null = continua. */
  dashPx: number | null;
  gapPx: number | null;
}

export const LINE_STYLES: Readonly<Record<DrawnLevel, LineStyle>> = {
  alto: { widthPx: 3, dashPx: null, gapPx: null },
  medio: { widthPx: 2.5, dashPx: 6, gapPx: 4 },
  bajo: { widthPx: 2, dashPx: 1.5, gapPx: 4 },
};

export interface InterferenceDrawable {
  key: string;
  name: string;
  level: DrawnLevel;
  from: Readonly<Point3D>;
  to: Readonly<Point3D>;
}

export interface InterferenceReference {
  name: string;
  position: Readonly<Point3D>;
  color: string;
}

export interface InterferenceDrawables {
  lines: InterferenceDrawable[];
  references: InterferenceReference[];
}

const isDrawnLevel = (level: InterferenceLevel): level is DrawnLevel =>
  level === "alto" || level === "medio" || level === "bajo";

const isFinitePoint = (point: Readonly<Point3D>): boolean =>
  Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);

/** Número que muestra la etiqueta («Radar 3» → «3»), para nombrar el marcador de referencia. */
const labelNumber = (label: string): string => /(\d+)$/.exec(label)?.[1] ?? label;

/** Qué se dibuja para una vista de interferencia. Puro: lo prueba el test sin montar el visor. */
export function interferenceDrawables(view: InterferenceView): InterferenceDrawables {
  const lines: InterferenceDrawable[] = [];
  const references = new Map<number, InterferenceReference>();
  for (const pair of view.assessment.pairs) {
    if (!isDrawnLevel(pair.level)) continue;
    // Con 1 seleccionado el otro extremo no tiene marcador: solo alto y medio, con referencia.
    if (view.scope === "anchor" && pair.level === "bajo") continue;
    const from = view.positions[pair.a];
    const to = view.positions[pair.b];
    if (!from || !to || !isFinitePoint(from) || !isFinitePoint(to)) continue;
    const name = `interference-line-${pair.level}-${view.keys[pair.a]}-${view.keys[pair.b]}`;
    lines.push({ key: name, name, level: pair.level, from, to });
    if (view.scope !== "anchor" || view.anchor === null) continue;
    const far = pair.a === view.anchor ? pair.b : pair.a;
    const farPosition = view.positions[far]!;
    const color = view.colors[far] ?? INTERFERENCE_LINE_COLOR;
    const referenceName = `radar-reference-${labelNumber(view.labels[far] ?? String(far))}`;
    references.set(far, { name: referenceName, position: farPosition, color });
  }
  return { lines, references: [...references.values()] };
}

type Vec3 = [number, number, number];

interface Bounds { min_x: number; min_y: number; min_z: number }

/** Mismas coordenadas que `RadarMarkers`: (x − min_x, z − min_z, min_y − y). */
const toLocal = (bounds: Bounds, position: Readonly<Point3D>): Vec3 => [
  position.x - bounds.min_x,
  position.z - bounds.min_z,
  bounds.min_y - position.y,
];

interface DashedMaterial { dashSize: number; gapSize: number }

function isDashedMaterial(value: unknown): value is DashedMaterial {
  if (typeof value !== "object" || value === null) return false;
  return "dashSize" in value && "gapSize" in value;
}

/** Un segmento. Si es discontinuo, el guion y el hueco se mantienen en píxeles a cualquier distancia de la cámara. */
function InterferenceSegment({ drawable, bounds }: { drawable: InterferenceDrawable; bounds: Bounds }) {
  const style = LINE_STYLES[drawable.level];
  const points = useMemo<[Vec3, Vec3]>(
    () => [toLocal(bounds, drawable.from), toLocal(bounds, drawable.to)],
    [bounds, drawable.from, drawable.to],
  );
  const middle = useMemo(
    () => new THREE.Vector3(
      (points[0][0] + points[1][0]) / 2,
      (points[0][1] + points[1][1]) / 2,
      (points[0][2] + points[1][2]) / 2,
    ),
    [points],
  );
  const lineRef = useRef<ComponentRef<typeof Line>>(null);
  useFrame((state) => {
    if (style.dashPx === null || style.gapPx === null) return;
    const material = lineRef.current?.material;
    const camera = state.camera;
    if (!isDashedMaterial(material) || !(camera instanceof THREE.PerspectiveCamera)) return;
    const distance = camera.position.distanceTo(middle);
    const worldPerPixel = (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / state.size.height;
    if (!Number.isFinite(worldPerPixel) || worldPerPixel <= 0) return;
    material.dashSize = style.dashPx * worldPerPixel;
    material.gapSize = style.gapPx * worldPerPixel;
  });
  return (
    <Line
      ref={lineRef}
      name={drawable.name}
      points={points}
      color={INTERFERENCE_LINE_COLOR}
      lineWidth={style.widthPx}
      dashed={style.dashPx !== null}
      dashSize={style.dashPx ?? undefined}
      gapSize={style.gapPx ?? undefined}
      depthTest
    />
  );
}

const LEVEL_ORDER: readonly DrawnLevel[] = ["alto", "medio", "bajo"];

/** Niveles con al menos una línea dibujada, en orden alto → bajo. Puro: lo comparten el visor y la leyenda. */
export function drawnLevels(drawables: InterferenceDrawables | null): DrawnLevel[] {
  if (!drawables) return [];
  return LEVEL_ORDER.filter((level) => drawables.lines.some((line) => line.level === level));
}

/** Qué hay dibujado ahora mismo; null si nada (misma fuente que `InterferenceLines`). */
function useInterferenceDrawables(): InterferenceDrawables | null {
  const view = useInterferenceRisk();
  return useMemo(() => (view ? interferenceDrawables(view) : null), [view]);
}

/** Niveles presentes para la leyenda del visor; vacío si no se dibuja ninguna línea. */
export function useDrawnInterferenceLevels(): DrawnLevel[] {
  const drawables = useInterferenceDrawables();
  return useMemo(() => drawnLevels(drawables), [drawables]);
}

/** Fila de la leyenda: título y una muestra del trazo por cada nivel presente (color vía `style.color`). */
export function InterferenceLegendRow({ levels }: { levels: readonly DrawnLevel[] }) {
  if (levels.length === 0) return null;
  return (
    <div
      className="legend-interference"
      data-testid="legend-interference"
      role="group"
      aria-label="Riesgo de interferencia"
    >
      <div className="legend-interference-title">Riesgo de interferencia</div>
      <div className="legend-interference-items">
        {levels.map((level) => (
          <div className="legend-interference-item" key={level}>
            <span
              className={`legend-line-sample legend-line-${level}`}
              style={{ color: INTERFERENCE_LINE_COLOR }}
              aria-hidden="true"
            />
            <span>{level}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function InterferenceLines() {
  const drawn = useInterferenceDrawables();
  const metadata = useTerrainStore((s) => s.metadata);
  if (!metadata || !drawn || drawn.lines.length === 0) return null;
  const radius = radarMarkerRadii(metadata.bounds).core * REFERENCE_RADIUS_FRACTION;
  return (
    <group name="interference-lines">
      {drawn.lines.map((drawable) => (
        <InterferenceSegment key={drawable.key} drawable={drawable} bounds={metadata.bounds} />
      ))}
      {drawn.references.map((reference) => (
        <mesh key={reference.name} name={reference.name} position={toLocal(metadata.bounds, reference.position)}>
          <sphereGeometry args={[radius, 16, 16]} />
          <meshStandardMaterial color={reference.color} emissive={reference.color} emissiveIntensity={0.4} />
        </mesh>
      ))}
    </group>
  );
}
