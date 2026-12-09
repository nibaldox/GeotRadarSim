/**
 * Resolución del terreno en el plan: el primer terreno elige la más fina que quepa (con aviso) y los siguientes
 * deben caber a esa resolución (mensaje claro). Sin terrenos reales: `api` se mockea con extensiones sintéticas.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePlanStore } from "./planStore";
import { useTerrainStore } from "./terrainStore";
import * as api from "../services/api";
import { sha256Hex } from "../services/sampleTerrain";
import { serializePlanDocument } from "../services/planDocument";
import type { Plan } from "../types/plan";

const store = () => usePlanStore.getState();
const IMPORT_FAILED = "No se pudo importar el terreno: el archivo no es un STL o DXF válido o está dañado.";
const FORBIDDEN = /terrain_id|\bR\d+\b|\bP\d+\b|sample-pit|plan-|\.(stl|dxf)\b|rajo-sintetico|\bdtm-|los-job|import-/iu;

function previewOf(x: number, y: number) {
  return { source: "STL" as const, pointCount: 3, bbox: { minX: 0, maxX: x, minY: 0, maxY: y, minZ: 0, maxZ: 5 }, span: { x, y, z: 5 } };
}
function mockImport(span: { x: number; y: number }) {
  const preview = vi.spyOn(api, "previewTerrainBounds").mockResolvedValue(previewOf(span.x, span.y));
  const upload = vi.spyOn(api, "uploadSTL").mockImplementation(async (_file, resolution) => ({
    terrain_id: "dtm-import-x", resolution: resolution as number, grid_rows: 2, grid_cols: 2,
    bounds: { min_x: 0, min_y: 0, max_x: resolution as number, max_y: resolution as number, min_z: 1, max_z: 2 },
  }) as never);
  vi.spyOn(api, "getTerrainGrid").mockImplementation(async () => {
    const r = upload.mock.calls[upload.mock.calls.length - 1]![1] as number;
    const metadata = { terrain_id: "dtm-import-x", resolution: r, grid_rows: 2, grid_cols: 2,
      bounds: { min_x: 0, min_y: 0, max_x: r, max_y: r, min_z: 1, max_z: 2 } };
    return { terrain_id: "dtm-import-x", metadata, grid: [[1, 2], [3, 4]] } as never;
  });
  vi.spyOn(api, "releaseTerrain").mockImplementation(() => undefined);
  return { preview, upload };
}
const stl = (name = "a.stl") => new File([new Uint8Array([1, 2, 3])], name);

beforeEach(() => {
  store().clearPlan();
  useTerrainStore.setState({ preferredResolution: 1 });
  store().newPlan();
});
afterEach(() => {
  vi.restoreAllMocks();
  store().clearPlan();
  useTerrainStore.setState({ preferredResolution: 1 });
});

describe("primer terreno del plan (resolución libre)", () => {
  it("terreno ancho: usa la más fina que cabe, avisa exactamente y no da error", async () => {
    const { upload } = mockImport({ x: 2000, y: 1600 });
    await store().loadPeriodTerrain("P1", stl());
    expect(store().error).toBeNull();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0]![1]).toBe(2);
    expect(store().plan!.periods[0]!.terrainRef!.resolution).toBe(2);
    expect(store().notice).toBe(
      "El terreno de «Actual» no cabe a 1 m (máximo 1.000.000 celdas): se importó a 2 m. Todos los períodos del plan usan esa resolución.",
    );
    expect(store().notice).not.toMatch(FORBIDDEN);
    expect(useTerrainStore.getState().preferredResolution).toBe(1);
  });

  it("formatea decimales con coma (2,5 m) y la preferida sin ceros sobrantes", async () => {
    const { upload } = mockImport({ x: 2254, y: 1896 });
    await store().loadPeriodTerrain("P1", stl());
    expect(upload.mock.calls[0]![1]).toBe(2.5);
    expect(store().notice).toBe(
      "El terreno de «Actual» no cabe a 1 m (máximo 1.000.000 celdas): se importó a 2,5 m. Todos los períodos del plan usan esa resolución.",
    );
  });

  it("cabe a la preferida: sin aviso", async () => {
    const { upload } = mockImport({ x: 900, y: 900 });
    await store().loadPeriodTerrain("P1", stl());
    expect(store().error).toBeNull();
    expect(upload.mock.calls[0]![1]).toBe(1);
    expect(store().notice).toBeNull();
  });

  it("la vista previa va antes de leer el archivo", async () => {
    const order: string[] = [];
    mockImport({ x: 900, y: 900 });
    vi.spyOn(api, "previewTerrainBounds").mockImplementation(async () => { order.push("preview"); return previewOf(900, 900); });
    const file = { name: "a.stl", size: 3, arrayBuffer: async () => { order.push("bytes"); return new Uint8Array([1, 2, 3]).buffer; } } as unknown as File;
    await store().loadPeriodTerrain("P1", file);
    expect(order).toEqual(["preview", "bytes"]);
  });

  it("nada cabe: error claro y sin importar", async () => {
    const { upload } = mockImport({ x: 1e9, y: 1e9 });
    await store().loadPeriodTerrain("P1", stl());
    expect(store().error).toMatch(/no cabe/u);
    expect(store().error).not.toMatch(FORBIDDEN);
    expect(upload).not.toHaveBeenCalled();
    expect(store().terrains.size).toBe(0);
  });

  it("si la vista previa falla: mensaje genérico, sin detalle interno", async () => {
    mockImport({ x: 900, y: 900 });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(api, "previewTerrainBounds").mockRejectedValue(new Error("Invalid STL file size: dtm-import-abc a.stl"));
    await store().loadPeriodTerrain("P1", stl());
    expect(store().error).toBe(IMPORT_FAILED);
    expect(api.uploadSTL).not.toHaveBeenCalled();
    expect(store().terrainLoading).toBeNull();
  });

  it("reemplazar el único terreno del plan vuelve a ser resolución libre", async () => {
    const { upload } = mockImport({ x: 2000, y: 1600 });
    await store().loadPeriodTerrain("P1", stl());
    expect(store().plan!.periods[0]!.terrainRef!.resolution).toBe(2);
    store().dismissNotice();
    mockImport({ x: 900, y: 900 });
    await store().loadPeriodTerrain("P1", stl());
    expect(store().error).toBeNull();
    expect(store().plan!.periods[0]!.terrainRef!.resolution).toBe(1);
    expect(store().notice).toBeNull();
    expect(upload).toBeDefined();
  });
});

describe("períodos siguientes (resolución fija)", () => {
  async function twoPeriods(): Promise<void> {
    mockImport({ x: 2000, y: 1600 });
    await store().loadPeriodTerrain("P1", stl());
    expect(store().plan!.periods[0]!.terrainRef!.resolution).toBe(2);
    store().addPeriod();
    store().dismissNotice();
  }

  it("no cabe a la resolución del plan: error exacto, período intacto, sin importar", async () => {
    await twoPeriods();
    vi.restoreAllMocks();
    const { upload } = mockImport({ x: 4000, y: 3000 });
    const before = store().plan;
    const second = store().plan!.periods[1]!.name;
    await store().loadPeriodTerrain("P2", stl());
    expect(store().error).toBe(
      `«${second}»: a la resolución del plan (2 m) este terreno necesita 2.001 × 1.501 = 3.003.501 celdas y el máximo es 1.000.000. Todos los períodos usan la resolución del primer terreno cargado.`,
    );
    expect(store().error).not.toMatch(FORBIDDEN);
    expect(upload).not.toHaveBeenCalled();
    expect(store().plan!.periods[1]!.terrainRef).toBeNull();
    expect(store().plan).toBe(before);
    expect(store().terrains.has("P2")).toBe(false);
    expect(store().terrainLoading).toBeNull();
  });

  it("si cabe a la resolución del plan: se importa a esa resolución y sin aviso", async () => {
    await twoPeriods();
    vi.restoreAllMocks();
    const { upload } = mockImport({ x: 1500, y: 1200 });
    await store().loadPeriodTerrain("P2", stl());
    expect(store().error).toBeNull();
    expect(upload.mock.calls[0]![1]).toBe(2);
    expect(store().notice).toBeNull();
  });
});

describe("período con terreno guardado (plan reabierto)", () => {
  it("no previsualiza: mismo SHA ⇒ misma malla", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const bounds = { min_x: 0, min_y: 0, max_x: 2, max_y: 2, min_z: 1, max_z: 2 };
    const ref = {
      format: "STL", sampleAsset: null, fileSha256: await sha256Hex(bytes), fileBytes: 3, resolution: 2, rows: 2, cols: 2,
      bounds, gridSha256: "b".repeat(64),
    };
    const plan = { name: "P", minedThresholdM: 2, radars: [], nextRadarNumber: 1, nextPeriodNumber: 2,
      periods: [{ id: "P1", name: "Actual", date: null, terrainRef: null, areas: [], placements: [] }] } as unknown as Plan;
    const doc = JSON.parse(serializePlanDocument(plan, "2026-12-09T10:00:00")) as { plan: { periods: Array<Record<string, unknown>> } };
    doc.plan.periods[0]!.terrain = ref;
    await store().openPlanDocument(JSON.stringify(doc));
    expect(store().pendingTerrains).toEqual(["P1"]);
    const { preview, upload } = mockImport({ x: 4000, y: 3000 });
    await store().loadPeriodTerrain("P1", new File([bytes], "a.stl"));
    expect(preview).not.toHaveBeenCalled();
    expect(upload.mock.calls[0]![1]).toBe(2);
    expect(store().error).toBeNull();
  });
});
