/**
 * F4 (ARBITRAJE-R-B): orden canónico de los equipos al abrir un documento. Archivo nuevo: ningún test anterior cambia.
 * Solo datos sintéticos.
 */
import { describe, expect, it } from "vitest";
import { parsePlanDocument, PlanDocumentError, serializePlanDocument } from "./planDocument";

const TERRAIN = {
  format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8, resolution: 2, rows: 2, cols: 2,
  bounds: { min_x: 0, min_y: 0, max_x: 2, max_y: 2, min_z: 0, max_z: 10 }, gridSha256: "b".repeat(64),
};
const radar = (n: number) => ({
  id: `R${n}`, number: n,
  params: {
    modelId: "m", modelName: `Modelo ${n}`,
    overrides: { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null },
    scan: { timeMin: 4, overridden: false, factorySweepDeg: 150 },
    effective: {
      min_range_m: 0, max_range_m: 100, elevation_min_deg: -90, elevation_max_deg: 90, h_beam_width_deg: 150,
      scan_pattern: "RAR", azimuth_range_deg: [-75, 75],
    },
  },
});
/** Cada equipo queda en una posición distinta (x = 10 n) para reconocer a qué equipo pertenece cada colocación. */
const placement = (n: number, period: string) =>
  n === 3 && period === "P2"
    ? { radarId: "R3", kind: "not_installed" }
    : {
      radarId: `R${n}`, kind: "installed", x: 10 * n, y: 5 * n, heightAboveGroundM: 2, installGroundZ: 0,
      installedInPeriodId: "P1", azCenterDeg: null, source: "manual",
    };
function documentOf(order: readonly number[]): string {
  const period = (id: string, name: string) => ({
    id, name, date: null, terrain: TERRAIN, areas: [], placements: order.map((n) => placement(n, id)),
  });
  return JSON.stringify({
    format: "geotradar-radar-plan", version: 1, savedAt: "2026-12-04T15:30:00",
    plan: {
      name: "Plan", minedThresholdM: 2, nextPeriodNumber: 3, nextRadarNumber: 4,
      radars: order.map(radar), periods: [period("P1", "Actual"), period("P2", "+6 meses")],
    },
  });
}
const numbers = (text: string): number[] => parsePlanDocument(text).radars.map((r) => r.number);

describe("F4: parsePlanDocument devuelve los equipos en orden canónico", () => {
  it("un documento con los equipos desordenados da `radars` en orden 1..n", () => {
    expect(numbers(documentOf([3, 1, 2]))).toEqual([1, 2, 3]);
    expect(numbers(documentOf([2, 3, 1]))).toEqual([1, 2, 3]);
    expect(numbers(documentOf([1, 2, 3]))).toEqual([1, 2, 3]);
  });

  it("las colocaciones de cada período siguen a su equipo", () => {
    const plan = parsePlanDocument(documentOf([3, 1, 2]));
    for (const period of plan.periods) {
      expect(period.placements.map((p) => p.radarId)).toEqual(["R1", "R2", "R3"]);
    }
    const [first, second] = plan.periods;
    expect(first!.placements.map((p) => (p.placement.kind === "installed" ? p.placement.x : null))).toEqual([10, 20, 30]);
    expect(second!.placements[2]!.placement.kind).toBe("not_installed");
    expect(plan.radars.map((r) => r.params.modelName)).toEqual(["Modelo 1", "Modelo 2", "Modelo 3"]);
  });

  it("el plan abierto desordenado es idéntico al del documento ordenado (las cifras de la unión no cambian, R7)", () => {
    const ordered = parsePlanDocument(documentOf([1, 2, 3]));
    expect(parsePlanDocument(documentOf([3, 1, 2]))).toEqual(ordered);
    expect(parsePlanDocument(documentOf([2, 3, 1]))).toEqual(ordered);
    expect(ordered.radars.map((r) => r.color)).toEqual(parsePlanDocument(documentOf([3, 1, 2])).radars.map((r) => r.color));
  });

  it("guardar y volver a abrir conserva el orden", () => {
    const plan = parsePlanDocument(documentOf([3, 1, 2]));
    const saved = serializePlanDocument(plan, "2026-12-04T15:30:00");
    expect((JSON.parse(saved) as { plan: { radars: { number: number }[] } }).plan.radars.map((r) => r.number)).toEqual([1, 2, 3]);
    expect(parsePlanDocument(saved)).toEqual(plan);
    expect(serializePlanDocument(parsePlanDocument(saved), "2026-12-04T15:30:00")).toBe(saved);
  });

  it("control: las colocaciones que no siguen al orden de `radars` del archivo se siguen rechazando", () => {
    const doc = JSON.parse(documentOf([3, 1, 2])) as { plan: { periods: { placements: unknown[] }[] } };
    doc.plan.periods[0]!.placements.reverse();
    expect(() => parsePlanDocument(JSON.stringify(doc))).toThrow(PlanDocumentError);
  });
});
