/**
 * F1 (ARBITRAJE-R-A2-L2-CVB): `loadPlanFileTerrain` libera el terreno provisional en toda salida (mutación `release`),
 * reemplaza los errores del importador y de `getTerrainGrid` y no vuelve a leer el archivo si ya se leyó.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as api from "./api";
import { loadPlanFileTerrain } from "./planTerrains";

const BOUNDS = { min_x: 0, min_y: 0, max_x: 10, max_y: 10, min_z: 1, max_z: 2 };
const META = { terrain_id: "dtm-import-ctl", bounds: BOUNDS, resolution: 10, grid_rows: 2, grid_cols: 2 };
const IMPORT_FAILED = "No se pudo importar el terreno: el archivo no es un STL o DXF válido o está dañado.";
const GRID_FAILED = "No se pudo recuperar la malla del terreno importado.";

function mockImport(): ReturnType<typeof vi.spyOn> {
  vi.spyOn(api, "uploadSTL").mockResolvedValue(META as never);
  return vi.spyOn(api, "releaseTerrain").mockImplementation(() => undefined);
}
const stl = (bytes = [1, 2, 3]): File => new File([new Uint8Array(bytes)], "a.stl");

afterEach(() => { vi.restoreAllMocks(); });

describe("loadPlanFileTerrain: releaseTerrain en toda salida", () => {
  it("mutación `release`: en éxito libera el terreno provisional una vez", async () => {
    const release = mockImport();
    vi.spyOn(api, "getTerrainGrid").mockResolvedValue({ terrain_id: "dtm-import-ctl", metadata: META, grid: [[1, 2], [3, 4]] } as never);
    const terrain = await loadPlanFileTerrain(stl(), 10, 1, "P1");
    expect(terrain.ref.rows).toBe(2);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith("dtm-import-ctl");
  });

  it("mutación `release`: si getTerrainGrid falla también lo libera", async () => {
    const release = mockImport();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(api, "getTerrainGrid").mockRejectedValue(new Error("fallo"));
    await expect(loadPlanFileTerrain(stl(), 10, 1, "P1")).rejects.toThrow(GRID_FAILED);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith("dtm-import-ctl");
  });

  it("mutación `release`: si la huella o el terreno del plan fallan también lo libera", async () => {
    const release = mockImport();
    vi.spyOn(api, "getTerrainGrid").mockResolvedValue({ terrain_id: "dtm-import-ctl", metadata: META, grid: [[1, 2], [3]] } as never);
    await expect(loadPlanFileTerrain(stl(), 10, 1, "P1")).rejects.toThrow("La grilla del terreno debe ser rectangular.");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("si el importador falla no hay terreno que liberar", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const release = vi.spyOn(api, "releaseTerrain").mockImplementation(() => undefined);
    vi.spyOn(api, "uploadSTL").mockRejectedValue(new Error("Invalid STL file size"));
    await expect(loadPlanFileTerrain(stl(), 10, 1, "P1")).rejects.toThrow(IMPORT_FAILED);
    expect(release).not.toHaveBeenCalled();
  });
});

describe("loadPlanFileTerrain: mensajes en español y detalle en console.warn", () => {
  it("U1: el error del importador (STL y DXF) se reemplaza y el original va a console.warn", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(api, "uploadSTL").mockRejectedValue(new Error("Truncated binary STL: expected 84 bytes, received 10"));
    vi.spyOn(api, "uploadDXF").mockRejectedValue(new Error("Invalid DXF: vertex coordinates are missing"));
    await expect(loadPlanFileTerrain(stl(), 10, 1, "P1")).rejects.toThrow(IMPORT_FAILED);
    await expect(loadPlanFileTerrain(new File([new Uint8Array([1])], "a.dxf"), 10, 1, "P1")).rejects.toThrow(IMPORT_FAILED);
    expect(warn.mock.calls.map((call) => call.join(" ")).join("\n"))
      .toMatch(/Truncated binary STL[\s\S]*Invalid DXF/u);
  });

  it("K1: el error de getTerrainGrid no lleva el terrain_id y este va a console.warn", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mockImport();
    vi.spyOn(api, "getTerrainGrid").mockRejectedValue(new Error("No se encontró el terreno 'dtm-import-abc' en este equipo."));
    const error = (await loadPlanFileTerrain(stl(), 10, 1, "P1").catch((value: unknown) => value)) as Error;
    expect(error.message).toBe(GRID_FAILED);
    expect(error.message).not.toMatch(/dtm-|import-/u);
    expect(warn.mock.calls.some((call) => call.join(" ").includes("dtm-import-abc"))).toBe(true);
  });

  it("los mensajes propios del plan no cambian", async () => {
    await expect(loadPlanFileTerrain(new File([new Uint8Array([1])], "a.txt"), 10, 1, "P1"))
      .rejects.toThrow("Elige un archivo STL o DXF.");
  });
});

describe("loadPlanFileTerrain: bytes ya leídos", () => {
  it("con los bytes entregados no vuelve a leer el archivo", async () => {
    mockImport();
    vi.spyOn(api, "getTerrainGrid").mockResolvedValue({ terrain_id: "dtm-import-ctl", metadata: META, grid: [[1, 2], [3, 4]] } as never);
    const reads: string[] = [];
    const file = { name: "a.stl", size: 3, arrayBuffer: async () => { reads.push("lectura"); return new Uint8Array([1, 2, 3]).buffer; } } as unknown as File;
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    const terrain = await loadPlanFileTerrain(file, 10, 1, "P1", bytes);
    expect(reads).toHaveLength(0);
    expect(terrain.ref.fileBytes).toBe(3);
  });

  it("sin los bytes los lee una vez", async () => {
    mockImport();
    vi.spyOn(api, "getTerrainGrid").mockResolvedValue({ terrain_id: "dtm-import-ctl", metadata: META, grid: [[1, 2], [3, 4]] } as never);
    const reads: string[] = [];
    const file = { name: "a.stl", size: 3, arrayBuffer: async () => { reads.push("lectura"); return new Uint8Array([1, 2, 3]).buffer; } } as unknown as File;
    await loadPlanFileTerrain(file, 10, 1, "P1");
    expect(reads).toHaveLength(1);
  });
});
