/**
 * PlanMarkers — pins de los equipos del plan en el visor (DESIGN §8.1).
 *
 * Devuelve `null` salvo que `planStore.viewed` coincida con la clave activa del terreno: así no hay pines de un
 * período que el visor ya no muestra. Un pin por equipo instalado en el período visto, con el color del equipo y el
 * tamaño de los marcadores del visor. Los grupos se llaman `plan-radar-R#` (no empiezan con `radar-`, así los
 * selectores existentes no los cuentan). Una posición que ya no es operativa va con opacidad 0,45 a la cota de
 * instalación, para que se vea dónde estaba. Sin halos ni etiquetas DOM.
 *
 * §14.6 («Analizar en el visor»): mientras las entradas de una corrida completa de un equipo estén seleccionadas, su pin se
 * oculta, porque el visor ya muestra el marcador del análisis con el color de su «R n».
 */
import { useMemo } from "react";
import { planViewedPeriod, usePlanStore } from "../store/planStore";
import { useTerrainStore } from "../store/terrainStore";
import { planRadarStatus } from "../utils/planCalc";
import { radarMarkerRadii } from "./TerrainViewer";
import { usePlanViewerRelations } from "./PlanAnalyzeInViewer";

const NON_OPERATIONAL_OPACITY = 0.45;

interface PlanPin {
  readonly name: string;
  readonly color: string;
  readonly opacity: number;
  /** Marco local del visor: [x − min_x, z − min_z, min_y − y]. */
  readonly position: readonly [number, number, number];
}

export function PlanMarkers() {
  const plan = usePlanStore((s) => s.plan);
  const terrains = usePlanStore((s) => s.terrains);
  const viewed = usePlanStore((s) => planViewedPeriod(s));
  const metadata = useTerrainStore((s) => s.metadata);
  const terrainKey = useTerrainStore((s) => s.terrainKey);
  const terrainLoading = useTerrainStore((s) => s.loading);
  const relations = usePlanViewerRelations();
  // La clave de dependencia es una cadena porque `usePlanViewerRelations()` devuelve un arreglo nuevo en cada llamada.
  const shownKey = relations.filter((relation) => relation.shown).map((relation) => relation.radarId).join(",");

  const active = !!viewed && !!metadata && !!terrainKey && !terrainLoading &&
    terrainKey.terrain_id === viewed.terrainKey.terrain_id && terrainKey.epoch === viewed.terrainKey.epoch &&
    metadata.terrain_id === terrainKey.terrain_id;

  const pins = useMemo<PlanPin[]>(() => {
    if (!active || !viewed || !plan || !metadata) return [];
    const period = plan.periods.find((p) => p.id === viewed.periodId);
    const terrain = terrains.get(viewed.periodId);
    if (!period || !terrain) return [];
    const bounds = metadata.bounds;
    const hiddenRadars = new Set(shownKey === "" ? [] : shownKey.split(","));
    const result: PlanPin[] = [];
    plan.radars.forEach((radar, index) => {
      const entry = period.placements[index];
      if (!entry || entry.radarId !== radar.id || entry.placement.kind !== "installed") return;
      if (hiddenRadars.has(radar.id)) return;
      const { placement } = entry;
      const geometry = planRadarStatus(placement, terrain, plan.minedThresholdM);
      const operational = geometry.status === "OPERATIONAL";
      const ground = operational && geometry.groundZ !== null ? geometry.groundZ : placement.installGroundZ;
      const position: [number, number, number] = [
        placement.x - bounds.min_x, ground + placement.heightAboveGroundM - bounds.min_z, bounds.min_y - placement.y,
      ];
      if (!position.every(Number.isFinite)) return;
      result.push({ name: `plan-radar-${radar.id}`, color: radar.color, opacity: operational ? 1 : NON_OPERATIONAL_OPACITY, position });
    });
    return result;
  }, [active, shownKey, metadata, plan, terrains, viewed]);

  if (!active || !metadata || pins.length === 0) return null;
  const { core } = radarMarkerRadii(metadata.bounds);
  return (
    <>
      {pins.map((pin) => (
        <group key={pin.name} name={pin.name} position={pin.position as [number, number, number]}>
          <mesh>
            <sphereGeometry args={[core, 16, 16]} />
            <meshStandardMaterial color={pin.color} emissive={pin.color} emissiveIntensity={0.4}
              transparent={pin.opacity < 1} opacity={pin.opacity} />
          </mesh>
          <mesh position={[0, core * 1.5, 0]}>
            <cylinderGeometry args={[core / 8, core / 8, core * 3, 8]} />
            <meshStandardMaterial color={pin.color} transparent={pin.opacity < 1} opacity={pin.opacity} />
          </mesh>
        </group>
      ))}
    </>
  );
}
