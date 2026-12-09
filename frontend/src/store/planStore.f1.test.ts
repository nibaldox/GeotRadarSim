/**
 * F1 (ARBITRAJE-R-A2-L2-CVB): períodos atascados al abrir (L2-01), errores del importador en español (L2-02, L2-03),
 * azimut en la sugerencia (L2-04), aviso cerrable (L2-06), una sola lectura del archivo (L2-08) y las pruebas
 * permanentes de las mutaciones `sha` y `profile`. Archivo nuevo: ningún test anterior cambia.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planPeriodStatuses, usePlanStore } from "./planStore";
import { useAnalysisStore } from "./analysisStore";
import { useTerrainStore } from "./terrainStore";
import * as api from "../services/api";
import { CUSTOM_RADARS_STORAGE_KEY } from "../services/customRadars";
import { serializePlanDocument } from "../services/planDocument";
import { sha256Hex } from "../services/sampleTerrain";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import type { Plan, PlanPeriodId, PlanRadar } from "../types/plan";

const store = () => usePlanStore.getState();
const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const RADAR: PlanRadar = {
  id: "R1", number: 1, color: "#ff4444",
  params: {
    modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES, scan: null,
    effective: {
      min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60, h_beam_width_deg: 150,
      scan_pattern: "RAR", azimuth_range_deg: [-75, 75],
    },
  },
};
type Json = Record<string, unknown>;
type Asset = "base" | "t1" | "t2" | "t3";
const ASSETS: readonly Asset[] = ["base", "t1", "t2", "t3"];
const FORBIDDEN = /terrain_id|\bR\d+\b|\bP\d+\b|sample-pit|plan-|\.(stl|dxf)\b|rajo-sintetico|\bdtm-|los-job|import-/iu;
const BAD_SHA = "0".repeat(64);
const ARCHIVED_SAMPLE_CHANGED = (name: string): string =>
  `El terreno de ejemplo guardado para «${name}» no coincide con el de esta versión; usa «Usar otro terreno».`;

async function readSample(name: string): Promise<Uint8Array> {
  const fsName = "node:fs";
  const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string): Uint8Array };
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  return new Uint8Array(fs.readFileSync(`${cwd}/public/samples/${name}`));
}
function stubSampleFetch(): void {
  vi.stubGlobal("fetch", async (url: string) => {
    const bytes = await readSample(url.split("/").pop()!);
    return {
      ok: true, json: async () => JSON.parse(new TextDecoder().decode(bytes)), arrayBuffer: async () => bytes.buffer,
    };
  });
}
async function manifestOf(asset: Asset): Promise<Json> {
  const name = asset === "base" ? "rajo-sintetico-2m.json" : `rajo-sintetico-${asset}-2m.json`;
  return JSON.parse(new TextDecoder().decode(await readSample(name))) as Json;
}
function terrainRefOf(manifest: Json, asset: Asset, patch: Json = {}): Json {
  const data = manifest.data as { sha256: string; bytes: number };
  return {
    format: "SAMPLE", sampleAsset: asset, fileSha256: data.sha256, fileBytes: data.bytes,
    resolution: manifest.resolution, rows: manifest.ny, cols: manifest.nx, bounds: manifest.bounds,
    gridSha256: "f".repeat(64), ...patch,
  };
}
function planDocument(refs: Array<Json | null>, placements: Array<Json | undefined> = []): string {
  const plan = {
    name: "Hostil", minedThresholdM: 2, radars: [RADAR], nextRadarNumber: 2, nextPeriodNumber: refs.length + 1,
    periods: refs.map((_, i) => ({
      id: `P${i + 1}` as PlanPeriodId, name: `Período ${i + 1}`, date: null, terrainRef: null, areas: [],
      placements: [{ radarId: "R1" as const, placement: placements[i] ?? { kind: "not_installed" as const } }],
    })),
  } as unknown as Plan;
  const doc = JSON.parse(serializePlanDocument(plan, "2026-12-04T10:00:00")) as { plan: { periods: Json[] } };
  doc.plan.periods.forEach((period, i) => { period.terrain = refs[i] ?? null; });
  return JSON.stringify(doc);
}
async function openSamples(patches: Array<Json | null>): Promise<void> {
  const refs = await Promise.all(patches.map(async (patch, i) => {
    const asset = ASSETS[i]!;
    return patch === null ? null : terrainRefOf(await manifestOf(asset), asset, patch);
  }));
  await store().openPlanDocument(planDocument(refs));
}

beforeEach(() => {
  stubSampleFetch();
  store().clearPlan();
  useAnalysisStore.setState({ history: [], radarPosition: null });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.removeItem(CUSTOM_RADARS_STORAGE_KEY);
  store().clearPlan();
});

describe("F1 L2-01: un período que no se pudo cargar al abrir no se pierde", () => {
  it("R1: P1 con SHA falso y P2 válido → el error nombra a P1 y P2 sí se carga", async () => {
    await openSamples([{ fileSha256: BAD_SHA }, {}]);
    expect(store().error).toBe(ARCHIVED_SAMPLE_CHANGED("Período 1"));
    expect(store().pendingTerrains).toEqual(["P1"]);
    expect([...store().terrains.keys()]).toEqual(["P2"]);
    expect(store().terrainLoading).toBeNull();
  });

  it("R3: 4 períodos y solo P1 alterado → un solo error, y los demás cargados", async () => {
    await openSamples([{ fileSha256: BAD_SHA }, {}, {}, {}]);
    expect(store().error).toBe(ARCHIVED_SAMPLE_CHANGED("Período 1"));
    expect(store().pendingTerrains).toEqual(["P1"]);
    expect([...store().terrains.keys()]).toEqual(["P2", "P3", "P4"]);
  }, 60_000);

  it("el orden no importa: P2 malo y P1 bueno también deja el error", async () => {
    await openSamples([{}, { fileSha256: BAD_SHA }]);
    expect(store().error).toBe(ARCHIVED_SAMPLE_CHANGED("Período 2"));
    expect(store().pendingTerrains).toEqual(["P2"]);
  });

  it("varios períodos malos: un solo error con todos, y el éxito de uno posterior no lo borra", async () => {
    await openSamples([{ fileSha256: BAD_SHA }, { fileSha256: BAD_SHA }, {}]);
    expect(store().error).toBe(`${ARCHIVED_SAMPLE_CHANGED("Período 1")} ${ARCHIVED_SAMPLE_CHANGED("Período 2")}`);
    expect(store().pendingTerrains).toEqual(["P1", "P2"]);
    expect([...store().terrains.keys()]).toEqual(["P3"]);
  });

  it("los demás problemas conservan su texto con el prefijo del período", async () => {
    const bounds = (await manifestOf("base")).bounds as Record<string, number>;
    const shifted = { ...bounds, min_x: bounds.min_x! + 10, max_x: bounds.max_x! + 10 };
    await openSamples([{ bounds: shifted }, {}]);
    expect(store().error).toBe("Período 1: El terreno no tiene las dimensiones guardadas para «Período 1».");
    expect(store().pendingTerrains).toEqual(["P1"]);
    expect([...store().terrains.keys()]).toEqual(["P2"]);
  });

  it("un plan sin problemas se abre sin error", async () => {
    await openSamples([{}, {}]);
    expect(store().error).toBeNull();
    expect(store().pendingTerrains).toEqual([]);
    expect(store().terrains.size).toBe(2);
  });

  it("mutación `sha`: un SAMPLE con el SHA archivado falso no se adopta", async () => {
    await openSamples([{ fileSha256: BAD_SHA }]);
    expect(store().terrains.size).toBe(0);
    expect(store().plan!.periods[0]!.terrainRef!.fileSha256).toBe(BAD_SHA);
    expect(store().pendingTerrains).toEqual(["P1"]);
    expect(store().error).toBe(ARCHIVED_SAMPLE_CHANGED("Período 1"));
    expect(planPeriodStatuses("P1")).toEqual(["NOT_INSTALLED"]);
  });
});

describe("F1 L2-01: discardPendingTerrain", () => {
  it("SAMPLE atascado: descarta la huella y recarga el ejemplo de esta versión", async () => {
    await openSamples([{ fileSha256: BAD_SHA }]);
    await store().loadPeriodSample("P1", "base");
    expect(store().terrains.size).toBe(0);
    expect(store().pendingTerrains).toEqual(["P1"]);
    const manifest = await manifestOf("base");

    await store().discardPendingTerrain("P1");
    expect(store().error).toBeNull();
    expect(store().pendingTerrains).toEqual([]);
    expect(store().terrains.has("P1")).toBe(true);
    const ref = store().plan!.periods[0]!.terrainRef!;
    expect(ref.fileSha256).toBe((manifest.data as { sha256: string }).sha256);
    expect(ref.fileSha256).not.toBe(BAD_SHA);
    expect(ref.sampleAsset).toBe("base");
    expect(store().terrainLoading).toBeNull();
  });

  it("SAMPLE atascado con otros períodos: recarga con el mismo asset y la resolución del plan", async () => {
    await openSamples([{ fileSha256: BAD_SHA }, {}]);
    expect(store().pendingTerrains).toEqual(["P1"]);
    await store().discardPendingTerrain("P1");
    expect(store().error).toBeNull();
    expect(store().pendingTerrains).toEqual([]);
    expect(store().plan!.periods[0]!.terrainRef!.sampleAsset).toBe("base");
    expect(store().plan!.periods[0]!.terrainRef!.resolution).toBe(store().plan!.periods[1]!.terrainRef!.resolution);
    expect([...store().terrains.keys()].sort()).toEqual(["P1", "P2"]);
  });

  it("si la carga falla el período queda sin terreno, ya no pendiente, y el error se publica", async () => {
    await openSamples([{ fileSha256: BAD_SHA }]);
    vi.stubGlobal("fetch", async () => ({ ok: false }));
    await store().discardPendingTerrain("P1");
    expect(store().pendingTerrains).toEqual([]);
    expect(store().terrains.size).toBe(0);
    expect(store().plan!.periods[0]!.terrainRef).toBeNull();
    expect(store().error).toBe("No se pudo cargar el manifiesto del terreno de ejemplo.");
    expect(store().terrainLoading).toBeNull();
  });

  it("un archivo STL pendiente no cambia: solo descarta la huella y no carga nada", async () => {
    await openSamples([{ format: "STL", sampleAsset: null, fileSha256: "e".repeat(64) }]);
    expect(store().pendingTerrains).toEqual(["P1"]);
    await store().discardPendingTerrain("P1");
    expect(store().pendingTerrains).toEqual([]);
    expect(store().plan!.periods[0]!.terrainRef).toBeNull();
    expect(store().terrains.size).toBe(0);
    expect(store().error).toBeNull();
    await store().loadPeriodSample("P1", "t1");
    expect(store().error).toBeNull();
    expect(store().terrains.has("P1")).toBe(true);
  });

  it("en un período que no está pendiente no hace nada y deja un error", async () => {
    await openSamples([{}, null]);
    const before = store().plan;
    store().discardPendingTerrain("P1");
    expect(store().error).not.toBeNull();
    expect(store().plan).toBe(before);
    expect(store().terrains.has("P1")).toBe(true);
    store().discardPendingTerrain("P2");
    expect(store().plan).toBe(before);
    store().discardPendingTerrain("P9" as PlanPeriodId);
    expect(store().plan).toBe(before);
  });

  it("no actúa mientras se carga un terreno", async () => {
    await openSamples([{ fileSha256: BAD_SHA }]);
    usePlanStore.setState({ terrainLoading: "P1" });
    store().discardPendingTerrain("P1");
    expect(store().pendingTerrains).toEqual(["P1"]);
    expect(store().plan!.periods[0]!.terrainRef).not.toBeNull();
    expect(store().error).not.toBeNull();
  });
});

describe("F1 L2-02 y L2-03: los errores del importador no llegan en inglés ni con identificadores", () => {
  const IMPORT_FAILED = "No se pudo importar el terreno: el archivo no es un STL o DXF válido o está dañado.";
  const GRID_FAILED = "No se pudo recuperar la malla del terreno importado.";
  // El plan previsualiza la extensión antes de importar; aquí es sintética y cabe a la resolución preferida.
  beforeEach(() => {
    vi.spyOn(api, "previewTerrainBounds").mockResolvedValue({
      source: "STL", pointCount: 3, bbox: { minX: 0, maxX: 10, minY: 0, maxY: 10, minZ: 0, maxZ: 1 }, span: { x: 10, y: 10, z: 1 },
    });
  });

  const WORKER_MESSAGES = [
    "Invalid STL file size: binary header is truncated",
    "Truncated binary STL: expected 84 bytes, received 10",
    "Invalid ASCII STL: file is not valid UTF-8 text",
    "Invalid binary STL: vertex coordinates must be finite",
    "No usable points found in file",
    "Invalid DXF: vertex coordinates are missing",
  ];

  it("U1: cada mensaje del Worker se reemplaza y el detalle va a console.warn", async () => {
    store().newPlan();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const message of WORKER_MESSAGES) {
      warn.mockClear();
      vi.spyOn(api, "uploadSTL").mockRejectedValue(new Error(message));
      await store().loadPeriodTerrain("P1", new File([new Uint8Array([1])], "a.stl"));
      expect(store().error).toBe(IMPORT_FAILED);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]!.join(" "))).toContain(message);
    }
  });

  it("U1: también el importador de DXF", async () => {
    store().newPlan();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(api, "uploadDXF").mockRejectedValue(new Error("Invalid DXF: vertex coordinates are missing"));
    await store().loadPeriodTerrain("P1", new File([new Uint8Array([1])], "a.dxf"));
    expect(store().error).toBe(IMPORT_FAILED);
  });

  it("K1: el error de getTerrainGrid no publica el terrain_id y lo libera igual", async () => {
    store().newPlan();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const release = vi.spyOn(api, "releaseTerrain").mockImplementation(() => undefined);
    vi.spyOn(api, "uploadSTL").mockResolvedValue({
      terrain_id: "dtm-import-abc", bounds: { min_x: 0, min_y: 0, max_x: 10, max_y: 10, min_z: 1, max_z: 2 },
      resolution: 10, grid_rows: 2, grid_cols: 2,
    } as never);
    vi.spyOn(api, "getTerrainGrid").mockRejectedValue(
      new Error("No se encontró el terreno 'dtm-import-abc' en este equipo."),
    );
    await store().loadPeriodTerrain("P1", new File([new Uint8Array([1])], "a.stl"));
    expect(store().error).toBe(GRID_FAILED);
    expect(store().error).not.toMatch(FORBIDDEN);
    expect(warn.mock.calls.some((call) => call.join(" ").includes("dtm-import-abc"))).toBe(true);
    expect(release).toHaveBeenCalledWith("dtm-import-abc");
  });

  it("ningún error del store contiene la higiene R12 en los caminos de carga", async () => {
    store().newPlan();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(api, "uploadSTL").mockRejectedValue(new Error("Invalid STL file size: dtm-import-abc plan-1-P1 a.stl"));
    await store().loadPeriodTerrain("P1", new File([new Uint8Array([1])], "a.stl"));
    expect(store().error).not.toMatch(FORBIDDEN);
    await store().loadPeriodTerrain("P1", new File([new Uint8Array([1])], "a.txt"));
    expect(store().error).toBe("Elige un archivo STL o DXF.");
    await openSamples([{ fileSha256: BAD_SHA }, { rows: 5 }]);
    expect(store().error).not.toMatch(FORBIDDEN);
  });
});

describe("F1 L2-08: el archivo se lee una sola vez y el tamaño se valida antes de leer", () => {
  const BOUNDS = { min_x: 0, min_y: 0, max_x: 10, max_y: 10, min_z: 1, max_z: 2 };
  // El plan previsualiza la extensión antes de importar; aquí es sintética y cabe a la resolución preferida.
  beforeEach(() => {
    vi.spyOn(api, "previewTerrainBounds").mockResolvedValue({
      source: "STL", pointCount: 3, bbox: { minX: 0, maxX: 10, minY: 0, maxY: 10, minZ: 0, maxZ: 1 }, span: { x: 10, y: 10, z: 1 },
    });
  });

  const reading = (name: string, size: number, bytes: Uint8Array) => {
    const reads: string[] = [];
    const file = {
      name, size, arrayBuffer: async () => { reads.push("arrayBuffer"); return bytes.buffer; },
    } as unknown as File;
    return { file, reads };
  };
  function mockImporter(): void {
    vi.spyOn(api, "uploadSTL").mockResolvedValue({
      terrain_id: "dtm-import-x", bounds: BOUNDS, resolution: 10, grid_rows: 2, grid_cols: 2,
    } as never);
    vi.spyOn(api, "getTerrainGrid").mockResolvedValue({
      terrain_id: "dtm-import-x", metadata: { terrain_id: "dtm-import-x", bounds: BOUNDS, resolution: 10, grid_rows: 2, grid_cols: 2 },
      grid: [[1, 2], [3, 4]],
    } as never);
    vi.spyOn(api, "releaseTerrain").mockImplementation(() => undefined);
  }
  async function seedPending(bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    const ref = {
      format: "STL", sampleAsset: null, fileSha256: await sha256Hex(bytes), fileBytes: bytes.byteLength, resolution: 10,
      rows: 2, cols: 2, bounds: BOUNDS, gridSha256: "b".repeat(64),
    };
    await store().openPlanDocument(planDocument([ref]));
  }

  it("P2: con el período pendiente, una sola lectura y el terreno se acepta", async () => {
    mockImporter();
    const bytes = new Uint8Array([1, 2, 3]);
    await seedPending(bytes);
    expect(store().pendingTerrains).toEqual(["P1"]);
    const { file, reads } = reading("a.stl", 3, bytes);
    await store().loadPeriodTerrain("P1", file);
    expect(reads).toHaveLength(1);
    expect(store().error).toBeNull();
    expect(store().pendingTerrains).toEqual([]);
    expect(store().terrains.has("P1")).toBe(true);
  });

  it("sin período pendiente también es una sola lectura", async () => {
    mockImporter();
    store().newPlan();
    const { file, reads } = reading("a.stl", 3, new Uint8Array([1, 2, 3]));
    await store().loadPeriodTerrain("P1", file);
    expect(reads).toHaveLength(1);
    expect(store().error).toBeNull();
    expect(store().terrains.has("P1")).toBe(true);
  });

  it("T1: un archivo sobre el tope se rechaza sin ninguna lectura, con o sin período pendiente", async () => {
    const huge = 2 * 1024 * 1024 * 1024;
    store().newPlan();
    const free = reading("enorme.stl", huge, new Uint8Array(8));
    await store().loadPeriodTerrain("P1", free.file);
    expect(free.reads).toHaveLength(0);
    expect(store().error).toMatch(/^El archivo de terreno mide 2048\.00 MB/u);
    expect(store().terrains.size).toBe(0);

    await seedPending(new Uint8Array([1, 2, 3]));
    const pending = reading("enorme.stl", huge, new Uint8Array(8));
    await store().loadPeriodTerrain("P1", pending.file);
    expect(pending.reads).toHaveLength(0);
    expect(store().error).toMatch(/^El archivo de terreno mide/u);
    expect(store().pendingTerrains).toEqual(["P1"]);
  });

  it("un archivo pendiente con otro SHA se rechaza con una sola lectura y sin importar", async () => {
    mockImporter();
    await seedPending(new Uint8Array([1, 2, 3]));
    const { file, reads } = reading("otro.stl", 3, new Uint8Array([9, 9, 9]));
    await store().loadPeriodTerrain("P1", file);
    expect(reads).toHaveLength(1);
    expect(api.uploadSTL).not.toHaveBeenCalled();
    expect(store().error).toBe("Este archivo no es el terreno guardado para «Período 1».");
  });
});

describe("F1 L2-04: prepareSuggestionFor aplica el azimut de la colocación", () => {
  const GRID = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => 100));
  async function viewedPlan(azCenterDeg: number | null, overrides: Json = {}): Promise<void> {
    useAnalysisStore.getState().selectRadar("groundprobe-ssr-fx");
    store().newPlan();
    store().addRadarFromCurrent();
    const terrain = createPlanPeriodTerrain(GRID, {
      format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8, resolution: 10, rows: 30,
      cols: 30, bounds: { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: 100, max_z: 100 }, gridSha256: "b".repeat(64),
    }, { terrain_id: "plan-f1-P1", epoch: 1 });
    const plan = store().plan!;
    const radars = plan.radars.map((r) => ({ ...r, params: { ...r.params, overrides: { ...r.params.overrides, ...overrides } } }));
    const placement = {
      kind: "installed" as const, x: 150, y: 150, heightAboveGroundM: 2, installGroundZ: 100,
      installedInPeriodId: "P1" as PlanPeriodId, azCenterDeg, source: "manual" as const,
    };
    usePlanStore.setState({
      terrains: new Map([["P1" as PlanPeriodId, terrain]]),
      plan: {
        ...plan, radars,
        periods: plan.periods.map((p) => ({ ...p, terrainRef: terrain.ref, placements: [{ radarId: "R1" as const, placement }] })),
      },
    });
    await useTerrainStore.getState().activatePlanPeriodTerrain({
      grid: GRID as number[][],
      metadata: { bounds: { ...terrain.ref.bounds }, resolution: 10, grid_rows: 30, grid_cols: 30 },
    });
    usePlanStore.setState({
      viewed: { periodId: "P1", terrainKey: useTerrainStore.getState().terrainKey!, revision: terrain.key.epoch },
    });
  }

  it("S1: con azCenterDeg = 45 el Radar queda con centro 45 y el ancho del plan", async () => {
    await viewedPlan(45);
    expect(store().prepareSuggestionFor("R1")).toBe(true);
    const analysis = useAnalysisStore.getState();
    expect(analysis.azCenterOverride).toBe(45);
    expect(analysis.azWidthOverride).toBe(150);
  });

  it("usa la anulación de ancho del equipo y el centro anulado del equipo cuando la colocación no trae azimut", async () => {
    await viewedPlan(null, { azCenter: 30, azWidth: 60 });
    expect(store().prepareSuggestionFor("R1")).toBe(true);
    expect(useAnalysisStore.getState().azCenterOverride).toBe(30);
    expect(useAnalysisStore.getState().azWidthOverride).toBe(60);
  });

  it("la colocación manda sobre el centro del equipo y conserva el ancho anulado", async () => {
    await viewedPlan(45, { azCenter: 30, azWidth: 60 });
    expect(store().prepareSuggestionFor("R1")).toBe(true);
    expect(useAnalysisStore.getState().azCenterOverride).toBe(45);
    expect(useAnalysisStore.getState().azWidthOverride).toBe(60);
  });

  it("sin azimut propio ni anulado el Radar sigue con el sector de fábrica", async () => {
    await viewedPlan(null);
    expect(store().prepareSuggestionFor("R1")).toBe(true);
    expect(useAnalysisStore.getState().azCenterOverride).toBeNull();
    expect(useAnalysisStore.getState().azWidthOverride).toBeNull();
  });

  it("mutación `profile`: con el perfil borrado devuelve false, deja el error y no toca el Radar", async () => {
    const record = {
      model_id: "custom-f1", name: "F1", manufacturer: "X", minRangeM: 50, maxRangeM: 2500, elMinDeg: -60, elMaxDeg: 60,
      pattern: "RAR", apertureDeg: 150, scanTimeMin: 4,
    };
    localStorage.setItem(CUSTOM_RADARS_STORAGE_KEY, JSON.stringify([record]));
    useAnalysisStore.getState().selectRadar("custom-f1");
    store().newPlan();
    store().addRadarFromCurrent();
    expect(store().plan!.radars[0]!.params.modelId).toBe("custom-f1");
    const terrain = createPlanPeriodTerrain(GRID, {
      format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8, resolution: 10, rows: 30,
      cols: 30, bounds: { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: 100, max_z: 100 }, gridSha256: "b".repeat(64),
    }, { terrain_id: "plan-f1-P1", epoch: 1 });
    usePlanStore.setState({ terrains: new Map([["P1" as PlanPeriodId, terrain]]) });
    await useTerrainStore.getState().activatePlanPeriodTerrain({
      grid: GRID as number[][],
      metadata: { bounds: { ...terrain.ref.bounds }, resolution: 10, grid_rows: 30, grid_cols: 30 },
    });
    usePlanStore.setState({
      viewed: { periodId: "P1", terrainKey: useTerrainStore.getState().terrainKey!, revision: terrain.key.epoch },
    });
    expect(store().prepareSuggestionFor("R1")).toBe(true);
    useAnalysisStore.getState().selectRadar("groundprobe-ssr-fx");
    localStorage.removeItem(CUSTOM_RADARS_STORAGE_KEY);
    expect(store().prepareSuggestionFor("R1")).toBe(false);
    expect(store().error).toBe("Perfil no instalado en este equipo.");
    expect(useAnalysisStore.getState().selectedRadarId).toBe("groundprobe-ssr-fx");
  });
});

describe("F1 L2-06: el aviso se cierra solo cuando el usuario lo cierra", () => {
  async function openWithNotice(): Promise<void> {
    await openSamples([{}, {}]);
    expect(store().notice).toBe("El terreno se reconstruyó distinto que al guardar; las cifras se recalculan.");
  }

  it("Q1: sigue visible tras renombrar, cambiar el umbral y recargar otro período; dismissNotice lo cierra", async () => {
    await openWithNotice();
    store().renamePeriod("P1", "Actual");
    store().setMinedThreshold(3);
    await store().loadPeriodSample("P2", "t1");
    expect(store().notice).not.toBeNull();
    store().dismissNotice();
    expect(store().notice).toBeNull();
  });

  it("dismissNotice no toca el plan ni el error", async () => {
    await openWithNotice();
    const plan = store().plan;
    usePlanStore.setState({ error: "Algo" });
    store().dismissNotice();
    expect(store().plan).toBe(plan);
    expect(store().error).toBe("Algo");
  });

  it("newPlan, clearPlan y openPlanDocument lo siguen limpiando", async () => {
    const clearers = [() => store().newPlan(), () => store().clearPlan(), () => store().openPlanDocument(planDocument([null]))];
    for (const clear of clearers) {
      await openWithNotice();
      await clear();
      expect(store().notice).toBeNull();
    }
  });
});
